import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AnalyticsPrismaService } from './analytics/analytics-prisma.service';
import { AnalyticsCacheService } from './analytics/analytics-cache';
import {
  ANALYTICS_VISUAL_GROUPS,
  AnalyticsAxis,
  AnalyticsBusinessQueryDto,
} from './dto';
import {
  VISUAL_GROUP_EXPR,
  visualGroupLateral,
} from './analytics/analytics-visual-group-rules';
import {
  KPI_RULES_OFF,
  KpiRuleSet,
  kpiOldInvoiceCond,
  kpiOwnerCtes,
  kpiRulesOn,
} from './analytics/analytics-kpi-rules';
import {
  CALENDAR_START,
  CurrentPeriod,
  IsoDate,
  compareWindow,
  currentPeriod,
  daxDate,
  isoWeekday,
  listDates,
  parts,
  sameYearRange,
  shiftYear,
  todayVn,
} from './analytics/analytics-period';

// ═══════════════════════════════════════════════════════════════════════════
// Báo cáo "Phân tích" — thay Power BI (dataset_sale, report "Báo Cáo Kinh
// Doanh" › Tổng Quan). Cách tính chép đúng Power BI:
//   • Hoá đơn status <> 2 (giữ cả status 8 "đã trả"), KHÔNG trừ đơn trả hàng.
//   • Ngày = (purchaseDate + 7 giờ)::date, chỉ tính tới hôm nay (dim_date).
//   • Chỉ tính hoá đơn của nhân viên thuộc team sale (analytics_sale_teams.is_sale).
//     Kinh Doanh / Định Kì từ 01/11/2026: hoá đơn khớp quy tắc tính KPI, team = team của
//     nhân viên gắn dòng KPI (xem analytics/analytics-kpi-rules.ts).
//   • Gộp hoá đơn cũ data_lake.invoice / invoice_detail (người bán cũ ghi bằng
//     mã KiotViet → nối users.kiot_viet_id).
//   • Doanh số / số đơn / số khách cấp hoá đơn; khi lọc theo sản phẩm hoặc
//     biểu đồ có trục sản phẩm → dùng số cấp dòng hàng (switch_dynamics_metrics).
// ═══════════════════════════════════════════════════════════════════════════

/** Nhóm khách Power BI loại khỏi bộ lọc "Nhóm khách" (dim_customer_group). */
const EXCLUDED_CUSTOMER_GROUP_IDS = [
  14, 20, 7, 4, 15, 31, 5, 17, 18, 19, 13, 21, 6,
];
const VIP_GROUP_NAME = 'Khách VIP Cty';
const CUSTOMER_TYPE_GROUPS = ['Khách chuỗi', 'Khách lẻ', 'Khách buôn'];
/** Giá trị đại diện cho "trống" khi đếm khách (DISTINCTCOUNT của DAX tính BLANK là 1 giá trị). */
const BLANK_KEY = '__blank__';
/**
 * Đánh dấu trong SQL: câu có dấu này chạy với enable_nestloop = off (chỉ trong
 * transaction của câu đó). baseCtes luôn gắn dấu này.
 * Lý do: ngày hoá đơn là biểu thức ((purchaseDate + 7 giờ)::date) nên Postgres không có
 * thống kê, đoán khoảng ngày chỉ còn ~2 hoá đơn (thực tế vài chục nghìn) rồi chọn ghép
 * từng dòng: tra index 1 lần cho mỗi hoá đơn / dòng hàng, quét lại CTE cho từng dòng.
 * Bảng nhỏ (vài trăm nghìn dòng) nên quét cả bảng + hash join luôn rẻ và ổn định hơn:
 * Tổng Quan cả năm 1,4 s → 1,0 s; lọc nhóm hàng 4,7 s → 0,55 s; lọc vùng / nhóm khách
 * từng mất 1–3 phút. Khoảng ngày rất ngắn chậm thêm vài chục ms (không đáng kể).
 */
export const NESTLOOP_OFF_MARK = '/* analytics:nestloop-off */';

/** Thiết lập cho 1 câu SQL báo cáo: tắt JIT, bộ nhớ sắp xếp 32MB, tắt nested loop nếu có dấu. */
/**
 * Câu báo cáo chạy quá 90 giây thì dừng: Cloudflare đã cắt request ở 100 giây,
 * chạy tiếp chỉ tốn CPU của DB.
 */
export const ANALYTICS_STATEMENT_TIMEOUT = '90s';

/**
 * JOIN dữ liệu (cột ngày col) với danh sách khoảng ngày VALUES (k, from, to) — một ngày
 * có thể thuộc nhiều khoảng. Trải mỗi khoảng thành từng ngày rồi nối bằng bằng nhau
 * (hash join), thay cho `ON x.d BETWEEN r.f AND r.t` (duyệt lồng nhau, mỗi dòng dữ liệu
 * so với mọi khoảng). Kết quả giống hệt; chỉ dùng được r.k sau khi nối.
 */
export function rangeDaysJoin(
  values: Prisma.Sql,
  col: Prisma.Sql = Prisma.raw('x.d'),
  alias = 'r',
): Prisma.Sql {
  return rangeDaysJoinFrom(
    Prisma.sql`(VALUES ${values}) rr(k, f, t)`,
    col,
    alias,
  );
}

/** Như rangeDaysJoin nhưng khoảng ngày lấy từ một quan hệ có cột (k, f, t), alias rr. */
export function rangeDaysJoinFrom(
  from: Prisma.Sql,
  col: Prisma.Sql = Prisma.raw('x.d'),
  alias = 'r',
): Prisma.Sql {
  const a = Prisma.raw(alias);
  return Prisma.sql`JOIN (
    SELECT rr.k, g.d::date AS d
    FROM ${from},
         generate_series(rr.f, rr.t, interval '1 day') g(d)
  ) ${a} ON ${a}.d = ${col}`;
}

export function analyticsSettings(sql: Prisma.Sql): Prisma.Sql {
  return sql.text.includes(NESTLOOP_OFF_MARK)
    ? Prisma.sql`SELECT set_config('jit', 'off', true), set_config('work_mem', '32MB', true),
        set_config('statement_timeout', ${ANALYTICS_STATEMENT_TIMEOUT}, true),
        set_config('enable_nestloop', 'off', true)`
    : Prisma.sql`SELECT set_config('jit', 'off', true), set_config('work_mem', '32MB', true),
        set_config('statement_timeout', ${ANALYTICS_STATEMENT_TIMEOUT}, true)`;
}

/**
 * Báo cáo Phân tích chỉ tính khách / sản phẩm CÒN HOẠT ĐỘNG (giống bộ lọc, chỉ liệt kê
 * mục đang hoạt động). Hoá đơn không có khách / dòng không khớp sản phẩm vẫn tính.
 * Dùng với LEFT JOIN customers c / products p.
 */
export const ACTIVE_CUSTOMER = Prisma.sql`(c.id IS NULL OR c."isActive")`;
export const ACTIVE_PRODUCT = Prisma.sql`(p.id IS NULL OR p."isActive")`;
/** Cột gom theo hoá đơn: tiền + số dòng của sản phẩm ngừng hoạt động, tổng số dòng (alias dòng = t, sản phẩm = p). */
const INACT_COLS = (t: Prisma.Sql) => Prisma.sql`
  COALESCE(SUM(ROUND(COALESCE(${t}.quantity, 0) * COALESCE(${t}.price, 0) - COALESCE(${t}.quantity, 0) * COALESCE(${t}.discount, 0)))
    FILTER (WHERE p."isActive" IS FALSE), 0)::float8 AS off_amount,
  COUNT(*)::int AS n_all,
  COUNT(*) FILTER (WHERE p."isActive" IS FALSE)::int AS n_off`;

/** Danh sách khách cha trong bộ nhớ được tính lại sau 10 phút. */
const PARENT_MAP_TTL = 10 * 60_000;
/** Quy tắc KPI giữ trong bộ nhớ vài giây: một trang gọi baseCtes nhiều lần song song. */
const KPI_RULES_TTL = 5_000;

export const VISUAL_PRODUCT_GROUPS = ANALYTICS_VISUAL_GROUPS;

export interface MetricValues {
  amount: number; // Doanh số
  orders: number; // Số hoá đơn
  customers: number; // Số khách
  quantity: number; // Sản lượng
}
export interface MetricRow extends MetricValues {
  key: string | null;
}

export type Dim =
  | 'total'
  | 'year'
  | 'period'
  | 'vip'
  | 'ctype'
  | 'ptype'
  | 'brand'
  | 'category';
export type InvAgg = { amount: number; orders: number; customers: number };
export type LineAgg = InvAgg & { quantity: number };

export interface CardValue {
  current: number | null;
  previous: number | null;
  growth: number | null; // (hiện tại - kỳ trước) / kỳ trước; null nếu kỳ trước = 0
}

/**
 * Service Phân tích › Kinh Doanh › Tổng Quan, đồng thời là BỘ TÍNH TOÁN DÙNG CHUNG
 * cho các báo cáo Phân tích khác (inject AnalyticsReportsService rồi gọi):
 *   - baseCtes(q, dateCond): CTE cust, prod, seller, invx (hoá đơn đã lọc), line (dòng hàng đã lọc)
 *   - custCte(scope) / prodCte(): bảng khách (khách cha, loại khách, VIP, vùng) / sản phẩm
 *   - invMetrics() / lineMetrics(): công thức Revenue / Orders / Active Customer / Quantity của Power BI
 *   - periodCond / axisExpr / sameYearRanges / rangeSql: kỳ hiện tại, trục thời gian, kỳ so sánh
 * KHÔNG đổi chữ ký các hàm này khi làm báo cáo khác — viết CTE riêng nối thêm nếu cần.
 */
@Injectable()
export class AnalyticsReportsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AnalyticsReportsService.name);
  private hasDataLake?: boolean;
  /**
   * Khách được quy tắc gộp vào khách cha KHÁC tên mình (vài trăm khách) — giữ trong
   * bộ nhớ, tính lại 10 phút/lần hoặc khi sửa quy tắc. maxId: khách tạo sau lần tính
   * (id lớn hơn) thì vẫn so quy tắc trực tiếp.
   */
  private parentMap?: {
    at: number;
    maxId: number;
    ids: number[];
    names: string[];
  };
  private parentMapPending?: Promise<void>;
  private parentMapGen = 0;
  private kpiTables = false;
  private kpiCache?: { at: number; data: Promise<KpiRuleSet> };

  constructor(
    private prisma: AnalyticsPrismaService,
    @Optional() private cache?: AnalyticsCacheService,
  ) {}

  // ─────────────────────────────────────────────────────────────────────────
  // Trang Kinh Doanh › Tổng Quan
  // ─────────────────────────────────────────────────────────────────────────
  async getBusinessOverview(q: AnalyticsBusinessQueryDto) {
    const axis: AnalyticsAxis = q.axis ?? 'month';
    const today = todayVn();
    const period = currentPeriod(
      { year: q.year, months: q.months ?? [] },
      today,
    );
    const productFilter = !!(q.productGroup || q.visualProductGroup);
    const updatedAt = new Date().toISOString();

    if (!period) {
      return {
        period: null,
        compareLabel: null,
        productFilter,
        axis,
        updatedAt,
        cards: null,
        charts: null,
      };
    }
    const cmp = compareWindow(period);
    const curDate = this.periodCond(period);
    const cmpDate = Prisma.sql`x.d BETWEEN ${cmp.from}::date AND ${cmp.to}::date`;
    const sameYear = this.sameYearRanges(period, q.year, axis);

    const axisExpr = this.axisExpr(axis);
    const { invCur, lineCur, invCmp, lineCmp, invSy, lineSy } =
      await this.overviewAggregates(q, curDate, cmpDate, sameYear, axisExpr);

    // Ghép số cấp hoá đơn + cấp dòng cho từng biểu đồ.
    const merged = (dim: Dim): MetricRow[] => {
      const inv = invCur.get(dim) ?? new Map<string | null, InvAgg>();
      const line = lineCur.get(dim) ?? new Map<string | null, LineAgg>();
      const keys = new Set<string | null>([...inv.keys(), ...line.keys()]);
      const productDim =
        dim === 'ptype' || dim === 'brand' || dim === 'category';
      return [...keys].map((key) =>
        this.pick(
          inv.get(key),
          line.get(key),
          productFilter || productDim,
          key,
        ),
      );
    };
    const total =
      merged('total')[0] ??
      this.pick(undefined, undefined, productFilter, null);

    // Thẻ: Doanh số theo switch_revenue; AOV/ARPC luôn cấp hoá đơn.
    const invTotalCur = invCur.get('total')?.get(null);
    const lineTotalCur = lineCur.get('total')?.get(null);
    const revCur = productFilter
      ? (lineTotalCur?.amount ?? 0)
      : (invTotalCur?.amount ?? 0);
    const revCmp = productFilter ? lineCmp.amount : invCmp.amount;
    const cards = {
      revenue: this.card(revCur, revCmp),
      quantity: this.card(lineTotalCur?.quantity ?? 0, lineCmp.quantity),
      aov: this.card(
        this.div(invTotalCur?.amount ?? 0, invTotalCur?.orders ?? 0),
        this.div(invCmp.amount, invCmp.orders),
      ),
      arpc: this.card(
        this.div(invTotalCur?.amount ?? 0, invTotalCur?.customers ?? 0),
        this.div(invCmp.amount, invCmp.customers),
      ),
    };

    // Biểu đồ theo kỳ + "năm trước" theo từng điểm trục.
    const periodRows = merged('period');
    const prevByKey = new Map<string, MetricRow>();
    for (const key of new Set([...invSy.keys(), ...lineSy.keys()])) {
      prevByKey.set(
        key,
        this.pick(invSy.get(key), lineSy.get(key), productFilter, key),
      );
    }
    const axisKeys = this.axisKeys(period, q.year, axis);
    const byPeriod = axisKeys.map((k) => {
      const cur = periodRows.find((r) => r.key === k);
      return {
        key: k,
        label: this.axisLabel(axis, Number(k)),
        current: cur ?? { ...this.zero(), key: k },
        previous: prevByKey.get(k) ?? { ...this.zero(), key: k },
      };
    });

    return {
      period: {
        from: period.min,
        to: period.max,
        months: period.months,
        year: q.year,
      },
      compareLabel: cmp.label,
      compareRange: { from: cmp.from, to: cmp.to },
      productFilter,
      axis,
      updatedAt,
      cards,
      charts: {
        total,
        byYear: merged('year').sort((a, b) => Number(a.key) - Number(b.key)),
        byPeriod,
        byVipCustomer: merged('vip').filter((r) => r.key !== null),
        byCustomerType: merged('ctype'),
        byProductType: merged('ptype'),
        byBrand: merged('brand'),
        byCategory: merged('category'),
      },
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Danh sách cho bộ lọc
  // ─────────────────────────────────────────────────────────────────────────
  async getFilterOptions() {
    const lake = await this.dataLakeReady(); // phải chạy trước custCte()
    const thisYear = parts(todayVn()).y;
    const years: number[] = [];
    for (let y = parts(CALENDAR_START).y; y <= thisYear; y++) years.push(y);

    const [teams, groups, productGroups, vipParents, regions] =
      await Promise.all([
        this.prisma.analyticsSaleTeam.findMany({
          where: { isSale: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          select: { id: true, code: true, name: true },
        }),
        this.prisma.$queryRaw<{ id: number; name: string }[]>`
        SELECT id, name FROM customer_groups
        WHERE id <> ALL(${EXCLUDED_CUSTOMER_GROUP_IDS}::int[])
        ORDER BY name`,
        this.prisma.$queryRaw<{ name: string }[]>`
        SELECT DISTINCT group_name AS name FROM analytics_product_groups
        UNION SELECT unnest(ARRAY['Nhóm B','Nhóm C','Chưa Phân Loại'])
        ORDER BY 1`,
        this.prisma.$queryRaw<{ name: string }[]>`
        WITH ${this.custCte(Prisma.sql`c."isActive" AND c.id IN (SELECT "customerId" FROM vip)`)}
        SELECT DISTINCT parent_name AS name FROM cust WHERE parent_name IS NOT NULL ORDER BY 1`,
        lake
          ? this.prisma.$queryRaw<{ name: string }[]>`
            SELECT DISTINCT region AS name FROM data_lake.new_province WHERE region IS NOT NULL ORDER BY 1`
          : Promise.resolve([] as { name: string }[]),
      ]);

    return {
      years,
      saleTeams: teams,
      customerGroups: groups,
      productGroups: productGroups.map((r) => r.name),
      visualProductGroups: VISUAL_PRODUCT_GROUPS,
      vipParents: vipParents.map((r) => r.name),
      regions: regions.map((r) => r.name),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // SQL
  // ─────────────────────────────────────────────────────────────────────────
  /**
   * Kiểm tra (1 lần) bảng data_lake (hoá đơn cũ) và nạp danh sách khách cha.
   * Phải gọi trước custCte() / baseCtes().
   */
  async dataLakeReady(): Promise<boolean> {
    if (this.hasDataLake === undefined) {
      const r = await this.prisma.$queryRaw<{ ok: boolean }[]>`
        SELECT to_regclass('data_lake.invoice') IS NOT NULL
           AND to_regclass('data_lake.invoice_detail') IS NOT NULL
           AND to_regclass('data_lake.new_province') IS NOT NULL AS ok`;
      this.hasDataLake = !!r[0]?.ok;
    }
    await this.ensureParentMap();
    return this.hasDataLake;
  }

  /** Chạy 1 câu SQL báo cáo với analyticsSettings (tắt JIT, sort không tràn ra đĩa…). */
  async q<T>(sql: Prisma.Sql): Promise<T> {
    const [, rows] = await this.prisma.$transaction([
      this.prisma.$queryRaw(analyticsSettings(sql)),
      this.prisma.$queryRaw<T>(sql),
    ]);
    return rows as T;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Danh sách khách cha (trong bộ nhớ)
  // ─────────────────────────────────────────────────────────────────────────
  onApplicationBootstrap() {
    // Nạp sẵn để lần mở báo cáo đầu tiên không phải chờ; lỗi chỉ ghi log.
    setTimeout(() => void this.loadParentMap(), 5_000);
  }

  /** Gọi sau khi thêm / sửa / xoá quy tắc khách cha. */
  invalidateParentMap() {
    this.parentMapGen++;
    this.parentMap = undefined;
    this.parentMapPending = undefined;
  }

  /** Lần đầu: chờ nạp. Quá 10 phút: dùng bản cũ, nạp lại ở nền. */
  private async ensureParentMap(): Promise<void> {
    const m = this.parentMap;
    if (m && Date.now() - m.at < PARENT_MAP_TTL) return;
    const p = this.loadParentMap();
    if (!m) await p;
  }

  private loadParentMap(): Promise<void> {
    if (this.parentMapPending) return this.parentMapPending;
    const p: Promise<void> = this.fetchParentMap(this.parentMapGen).finally(
      () => {
        if (this.parentMapPending === p) this.parentMapPending = undefined;
      },
    );
    this.parentMapPending = p;
    return p;
  }

  private async fetchParentMap(gen: number): Promise<void> {
    try {
      const t = Date.now();
      // Đúng công thức khách cha của custCte, chỉ giữ khách có khách cha khác tên mình.
      // Ghép quy tắc theo tập thay vì dò ~125 quy tắc cho từng khách: lower() tính 1 lần
      // mỗi khách, quy tắc theo mã ghép bằng hash, rồi lấy quy tắc ưu tiên nhất
      // (priority, id) — kết quả giống hệt, nhanh hơn ~5 lần (2,2 s → 0,4 s).
      const rows = await this.q<
        { id: number; parent_name: string; max_id: number }[]
      >(Prisma.sql`
          WITH rules AS (
            SELECT id, match_type, lower(pattern) AS pat, parent_name, priority
            FROM analytics_customer_parent_rules WHERE is_active
          ),
          cb AS MATERIALIZED (
            SELECT DISTINCT ON (c.code) c.id, c.name,
                   lower(c.code) AS lcode, lower(c.name) AS lname
            FROM customers c ORDER BY c.code, c.id
          ),
          hit AS (
            SELECT cb.id, r.parent_name, r.priority, r.id AS rule_id
            FROM cb JOIN rules r ON r.match_type = 'code' AND r.pat = cb.lcode
            UNION ALL
            SELECT cb.id, r.parent_name, r.priority, r.id
            FROM cb JOIN rules r ON r.match_type = 'name_contains' AND strpos(cb.lname, r.pat) > 0
          ),
          best AS (
            SELECT DISTINCT ON (id) id, parent_name
            FROM hit ORDER BY id, priority, rule_id
          ),
          m AS (
            SELECT cb.id, cb.name, b.parent_name
            FROM cb LEFT JOIN best b ON b.id = cb.id
          )
          SELECT m.id, m.parent_name, (SELECT COALESCE(MAX(id), 0) FROM customers)::int AS max_id
          FROM m WHERE m.parent_name IS NOT NULL AND m.parent_name IS DISTINCT FROM m.name
          UNION ALL
          SELECT NULL, NULL, (SELECT COALESCE(MAX(id), 0) FROM customers)::int`);
      if (gen !== this.parentMapGen) return; // quy tắc vừa đổi → lần sau nạp lại
      const list = rows.filter((r) => r.id != null);
      this.parentMap = {
        at: Date.now(),
        maxId: Number(rows[0]?.max_id ?? 0),
        ids: list.map((r) => Number(r.id)),
        names: list.map((r) => r.parent_name),
      };
      this.logger.log(
        `Nạp ${list.length} khách cha theo quy tắc: ${Date.now() - t} ms`,
      );
    } catch (e) {
      this.logger.warn(
        `Không nạp được danh sách khách cha: ${(e as Error).message}`,
      );
    }
  }

  /**
   * Khách: khách cha (quy tắc), loại khách, VIP, vùng — tương đương dim_customers.
   * scope: điều kiện trên customers c để chỉ tính những khách cần.
   * Khách cha lấy từ danh sách trong bộ nhớ (xem parentMap) thay vì so 125 quy tắc
   * với từng khách. Giữ nguyên tên các CTE phụ (rules, addr_new, addr_old, ctype,
   * vip, cust_base) vì scope / báo cáo khác có thể dùng tới.
   */
  custCte(scope: Prisma.Sql): Prisma.Sql {
    return Prisma.sql`
      ${this.custHelperCtes()},
      cust_base AS (
        SELECT DISTINCT ON (c.code) c.id, c.code, c.name
        FROM customers c WHERE ${scope}
        ORDER BY c.code, c.id
      ),
      cust AS (${this.custSelect()})`;
  }

  /** Các CTE phụ của custCte (chỉ chạy khi được dùng tới). */
  private custHelperCtes(): Prisma.Sql {
    return Prisma.sql`
      rules AS (
        SELECT id, match_type, lower(pattern) AS pat, parent_name, priority
        FROM analytics_customer_parent_rules WHERE is_active
      ),
      addr_new AS (
        SELECT DISTINCT ON ("customerId") "customerId", "newCityName"
        FROM customer_addresses WHERE "newCityCode" IS NOT NULL
        ORDER BY "customerId", "updatedAt" DESC, id DESC
      ),
      addr_old AS (
        SELECT DISTINCT ON ("customerId") "customerId", "cityName"
        FROM customer_addresses
        ORDER BY "customerId", "updatedAt" DESC, id DESC
      ),
      ctype AS (
        SELECT DISTINCT ON (g."customerId") g."customerId", cg.name
        FROM customer_group_details g JOIN customer_groups cg ON cg.id = g."customerGroupId"
        WHERE cg.name IN (${Prisma.join(CUSTOMER_TYPE_GROUPS)})
        ORDER BY g."customerId", cg.name
      ),
      vip AS (
        SELECT DISTINCT g."customerId"
        FROM customer_group_details g JOIN customer_groups cg ON cg.id = g."customerGroupId"
        WHERE cg.name = ${VIP_GROUP_NAME}
      ),
      parent_map AS (
        SELECT * FROM unnest(${this.parentMap?.ids ?? []}::int[], ${this.parentMap?.names ?? []}::text[])
          AS t(customer_id, parent_name)
      )`;
  }

  /**
   * Khách cha = quy tắc đầu tiên khớp (theo priority), không khớp thì chính tên khách.
   * Có danh sách trong bộ nhớ → tra parent_map; chỉ khách tạo sau lần nạp mới so quy tắc.
   */
  private custSelect(): Prisma.Sql {
    const live = Prisma.sql`COALESCE((
          SELECT r.parent_name FROM rules r
          WHERE (r.match_type = 'code' AND lower(cb.code) = r.pat)
             OR (r.match_type = 'name_contains' AND strpos(lower(cb.name), r.pat) > 0)
          ORDER BY r.priority, r.id LIMIT 1
        ), cb.name)`;
    const pm = this.parentMap;
    const parent = pm
      ? Prisma.sql`CASE WHEN cb.id > ${pm.maxId}::int THEN ${live}
          ELSE COALESCE(pm.parent_name, cb.name) END`
      : live;
    const region = this.hasDataLake
      ? Prisma.sql`(SELECT p.region FROM data_lake.new_province p
                    WHERE lower(p.name) = lower(COALESCE(na."newCityName", oa."cityName")) LIMIT 1)`
      : Prisma.sql`NULL::text`;
    return Prisma.sql`
      SELECT cb.id, cb.code,
        ${parent} AS parent_name,
        ct.name AS customer_type,
        (v."customerId" IS NOT NULL) AS is_vip,
        ${region} AS region
      FROM cust_base cb
      LEFT JOIN parent_map pm ON pm.customer_id = cb.id
      LEFT JOIN addr_new na ON na."customerId" = cb.id
      LEFT JOIN addr_old oa ON oa."customerId" = cb.id
      LEFT JOIN ctype ct ON ct."customerId" = cb.id
      LEFT JOIN vip v ON v."customerId" = cb.id`;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Quy tắc tính KPI (cấu hình KPI Sale › Quy tắc tính KPI)
  // ─────────────────────────────────────────────────────────────────────────
  /** Gọi sau khi sửa dòng KPI / điều kiện hoặc chốt, mở chốt tháng. */
  invalidateKpiRules() {
    this.kpiCache = undefined;
  }

  /** Quy tắc tính KPI + tháng đã chốt. Chưa tạo bảng hoặc chưa khai → KPI_RULES_OFF (cách cũ). */
  kpiRules(): Promise<KpiRuleSet> {
    const c = this.kpiCache;
    if (c && Date.now() - c.at < KPI_RULES_TTL) return c.data;
    const data = this.loadKpiRules();
    const entry = { at: Date.now(), data };
    this.kpiCache = entry;
    data.catch(() => {
      if (this.kpiCache === entry) this.kpiCache = undefined;
    });
    return data;
  }

  /** Đã tạo 3 bảng quy tắc tính KPI chưa (SQL chạy tay khi deploy). */
  async kpiTablesReady(): Promise<boolean> {
    if (!this.kpiTables) {
      const r = await this.prisma.$queryRaw<{ ok: boolean }[]>`
        SELECT to_regclass('analytics_kpi_units') IS NOT NULL
           AND to_regclass('analytics_kpi_rules') IS NOT NULL
           AND to_regclass('analytics_kpi_locked_invoices') IS NOT NULL AS ok`;
      this.kpiTables = !!r[0]?.ok;
    }
    return this.kpiTables;
  }

  private async loadKpiRules(): Promise<KpiRuleSet> {
    if (!(await this.kpiTablesReady())) return KPI_RULES_OFF;
    const [units, rules, lockedUnits] = await Promise.all([
      this.prisma.$queryRaw<Omit<KpiRuleSet['units'][number], 'rules'>[]>`
        SELECT k.id, k.priority, k.name, k.user_id AS "userId",
               split_part(u.email, '@', 1) AS code,
               t.id AS "teamId", t.name AS "teamName", k.is_active AS "isActive"
        FROM analytics_kpi_units k
        JOIN users u ON u.id = k.user_id
        LEFT JOIN analytics_sale_team_members m ON m.user_id = u.id
        LEFT JOIN analytics_sale_teams t ON t.id = m.team_id AND t.is_sale
        ORDER BY k.priority, k.id`,
      this.prisma.$queryRaw<
        (KpiRuleSet['units'][number]['rules'][number] & { unitId: number })[]
      >`
        SELECT id, unit_id AS "unitId", COALESCE(seller_ids, '{}') AS "sellerIds",
               COALESCE(sale_pic_ids, '{}') AS "salePicIds",
               COALESCE(customer_group_ids, '{}') AS "customerGroupIds",
               COALESCE(group_name_contains, '{}') AS "groupNameContains",
               COALESCE(name_contains, '{}') AS "nameContains",
               valid_from::text AS "validFrom", valid_to::text AS "validTo",
               is_active AS "isActive"
        FROM analytics_kpi_rules ORDER BY id`,
      this.prisma.$queryRaw<KpiRuleSet['lockedUnits']>`
        SELECT DISTINCT unit_id AS "unitId", year, month
        FROM analytics_kpi_locked_invoices`,
    ]);
    return {
      units: units.map((u) => ({
        ...u,
        rules: rules.filter((r) => r.unitId === u.id),
      })),
      lockedUnits: lockedUnits.filter((l) => l.unitId !== null),
      lockedSql: lockedUnits.length
        ? Prisma.sql`SELECT invoice_id, unit_id, rule_id FROM analytics_kpi_locked_invoices`
        : null,
    };
  }

  /** Sản phẩm: ngành hàng, thương hiệu, danh mục, nhóm hiển thị, nhóm 2026 — dim_product. */
  prodCte(): Prisma.Sql {
    return Prisma.sql`
      prod AS (
        SELECT DISTINCT ON (p.code)
          p.code,
          p.parent_name AS product_type,
          p.child_name AS category,
          tm.name AS brand,
          COALESCE(g.group_name, CASE
            WHEN (p."createdAt" + interval '7 hour')::date > date '2025-12-01'
                 AND lower(p.parent_name) = lower('Hàng thương hiệu') THEN 'Nhóm C'
            WHEN (p."createdAt" + interval '7 hour')::date > date '2025-12-01'
                 AND lower(p.parent_name) IN (lower('Hàng thương mại'), lower('Hàng OEM')) THEN 'Nhóm B'
            ELSE 'Chưa Phân Loại' END) AS group2026,
          -- Nhóm hiển thị: quy tắc trong Cấu hình › Nhóm hàng hiển thị (bản dataset_sale).
          ${VISUAL_GROUP_EXPR} AS visual_group
        FROM products p
        LEFT JOIN trade_marks tm ON tm.id = p."tradeMarkId"
        LEFT JOIN analytics_product_groups g ON g.product_code = p.code
        ${visualGroupLateral('sale')}
        ORDER BY p.code, p.id
      )`;
  }

  /**
   * CTE chung: cust, prod, seller, invx (hoá đơn đã lọc) và line (dòng hàng đã lọc).
   * dateCond dùng alias x.d (ngày VN của hoá đơn).
   * invx có thêm team_id, team_name, owner_name (người được tính doanh số): trước
   * 01/11/2026 là người bán + team của họ. kpiRules = true (Kinh Doanh, Định Kì): từ
   * 01/11/2026 là dòng KPI khớp hoá đơn + team của nhân viên gắn dòng KPI.
   */
  async baseCtes(
    q: AnalyticsBusinessQueryDto,
    dateCond: Prisma.Sql,
    /** extraCustomers: câu SELECT mã khách cần thêm vào CTE cust (vd khách chỉ có phiếu trả). */
    opts: { kpiRules?: boolean; extraCustomers?: Prisma.Sql } = {},
  ): Promise<Prisma.Sql> {
    const lake = await this.dataLakeReady();
    const kpi = opts.kpiRules ? await this.kpiRules() : KPI_RULES_OFF;
    const teamCond = q.saleTeamId
      ? Prisma.sql`AND t.id = ${q.saleTeamId}`
      : Prisma.empty;
    const kpiCtes = kpiRulesOn(kpi)
      ? Prisma.sql`${kpiOwnerCtes(kpi)},`
      : Prisma.empty;

    const custConds: Prisma.Sql[] = [];
    if (q.parentName)
      custConds.push(Prisma.sql`cu.parent_name = ${q.parentName}`);
    if (q.region) custConds.push(Prisma.sql`cu.region = ${q.region}`);
    if (q.customerGroupId) {
      custConds.push(Prisma.sql`EXISTS (SELECT 1 FROM customer_group_details g
        WHERE g."customerId" = cu.id AND g."customerGroupId" = ${q.customerGroupId})`);
    }
    const custAnd = custConds.length
      ? Prisma.sql`AND ${Prisma.join(custConds, ' AND ')}`
      : Prisma.empty;

    const prodConds: Prisma.Sql[] = [];
    if (q.productGroup)
      prodConds.push(Prisma.sql`pr.group2026 = ${q.productGroup}`);
    if (q.visualProductGroup)
      prodConds.push(Prisma.sql`pr.visual_group = ${q.visualProductGroup}`);
    const prodWhere = prodConds.length
      ? Prisma.sql`WHERE ${Prisma.join(prodConds, ' AND ')}`
      : Prisma.empty;

    const okExpr = (col: Prisma.Sql) =>
      Prisma.sql`(lower(COALESCE(${col}, '')) <> lower('Đã hủy'))`;

    const unitTeamCond = q.saleTeamId
      ? Prisma.sql`AND u.team_id = ${q.saleTeamId}`
      : Prisma.empty;
    const kpiInvoices = kpiRulesOn(kpi)
      ? Prisma.sql`
        UNION ALL
        SELECT i.id, i.code, (i."purchaseDate" + interval '7 hour')::date AS d,
               ROUND(COALESCE(i."totalAmount", 0))::float8 AS total,
               ${okExpr(Prisma.sql`i."statusValue"`)} AS ok,
               c.code AS customer_code, true AS is_new,
               u.team_id, u.team_name, u.name AS owner_name
        FROM kpi_own o
        JOIN kpi_unit u ON u.id = o.unit_id AND u.team_id IS NOT NULL ${unitTeamCond}
        JOIN invoices i ON i.id = o.invoice_id
        LEFT JOIN customers c ON c.id = i."customerId"
        WHERE ${ACTIVE_CUSTOMER}`
      : Prisma.empty;

    const oldInvoices = lake
      ? Prisma.sql`
        UNION ALL
        SELECT NULL::int AS id, o.code, (o."purchaseDate" + interval '7 hour')::date AS d,
               ROUND(COALESCE(o.total, 0))::float8 AS total, ${okExpr(Prisma.sql`o."statusValue"`)} AS ok,
               c.code AS customer_code, false AS is_new,
               s.team_id, s.team_name, s.owner_name
        FROM data_lake.invoice o
        JOIN seller s ON s.kiot_viet_id::text = o."soldById"
        LEFT JOIN customers c ON c.code = o."customerCode"
        WHERE o.status <> 2 AND ${ACTIVE_CUSTOMER}`
      : Prisma.empty;

    const lineCols = Prisma.sql`x.code, x.d, x.ok, x.customer_code, x.parent_name, x.customer_type, x.is_vip`;
    const oldLines = lake
      ? Prisma.sql`
        UNION ALL
        SELECT ${lineCols}, od."productCode" AS product_code,
               COALESCE(od.quantity, 0)::float8 AS quantity,
               (COALESCE(od.quantity, 0) * COALESCE(od.price, 0) - COALESCE(od.quantity, 0) * COALESCE(od.discount, 0))::float8 AS sub_total
        FROM data_lake.invoice_detail od
        JOIN invx x ON NOT x.is_new AND x.code = od."invoiceCode"
        LEFT JOIN products p ON p.code = od."productCode"
        WHERE ${ACTIVE_PRODUCT}`
      : Prisma.empty;

    // Luôn tắt nested loop cho câu dựng trên baseCtes (xem NESTLOOP_OFF_MARK).
    const mark = Prisma.raw(NESTLOOP_OFF_MARK);

    return Prisma.sql`
      ${mark}
      ${this.prodCte()},
      ${kpiCtes}
      seller AS (
        SELECT u.id AS user_id, u.kiot_viet_id,
               t.id AS team_id, t.name AS team_name, u.name AS owner_name
        FROM analytics_sale_team_members m
        JOIN analytics_sale_teams t ON t.id = m.team_id AND t.is_sale ${teamCond}
        JOIN users u ON u.id = m.user_id
      ),
      inv_all AS (
        SELECT i.id, i.code, (i."purchaseDate" + interval '7 hour')::date AS d,
               ROUND(COALESCE(i."totalAmount", 0))::float8 AS total, ${okExpr(Prisma.sql`i."statusValue"`)} AS ok,
               c.code AS customer_code, true AS is_new,
               s.team_id, s.team_name, s.owner_name
        FROM invoices i
        JOIN seller s ON s.user_id = i."soldById"
        LEFT JOIN customers c ON c.id = i."customerId"
        WHERE i.status <> 2 AND ${ACTIVE_CUSTOMER} ${kpiOldInvoiceCond(kpi)}
        ${oldInvoices}
        ${kpiInvoices}
      ),
      inv_rng AS (
        SELECT * FROM inv_all x
        WHERE x.d >= ${CALENDAR_START}::date AND x.d <= ${todayVn()}::date AND ${dateCond}
      ),
      ${this.inactiveLineCtes('inv_rng', lake)},
      inv_raw AS (${this.activeInvoiceSelect('inv_rng', lake, ['id', 'code', 'd', 'total', 'ok', 'customer_code', 'is_new', 'team_id', 'team_name', 'owner_name'])}),
      ${this.custCte(
        opts.extraCustomers
          ? Prisma.sql`(c.code IN (SELECT customer_code FROM inv_raw WHERE customer_code IS NOT NULL) OR c.code IN (${opts.extraCustomers}))`
          : Prisma.sql`c.code IN (SELECT customer_code FROM inv_raw WHERE customer_code IS NOT NULL)`,
      )},
      invx AS (
        SELECT x.*, cu.parent_name, cu.customer_type, cu.is_vip, cu.region
        FROM inv_raw x
        LEFT JOIN cust cu ON cu.code = x.customer_code
        WHERE true ${custAnd}
      ),
      line_raw AS (
        SELECT ${lineCols}, p.code AS product_code,
               COALESCE(d.quantity, 0)::float8 AS quantity,
               (COALESCE(d.quantity, 0) * COALESCE(d.price, 0) - COALESCE(d.quantity, 0) * COALESCE(d.discount, 0))::float8 AS sub_total
        FROM invoice_details d
        JOIN invx x ON x.is_new AND x.id = d."invoiceId"
        LEFT JOIN products p ON p.id = d."productId"
        WHERE ${ACTIVE_PRODUCT}
        ${oldLines}
      ),
      line AS (
        SELECT l.code, l.d, l.ok, l.customer_code, l.parent_name, l.customer_type, l.is_vip,
               ROUND(l.quantity)::float8 AS quantity, ROUND(l.sub_total)::float8 AS sub_total,
               pr.product_type, pr.brand, pr.category, pr.group2026, pr.visual_group
        FROM line_raw l
        LEFT JOIN prod pr ON pr.code = l.product_code
        ${prodWhere}
      )`;
  }

  /**
   * CTE inact_new / inact_old: theo từng hoá đơn của CTE `rng` (cột id, code, is_new) —
   * tiền + số dòng của sản phẩm ngừng hoạt động và tổng số dòng hàng.
   */
  inactiveLineCtes(rng: string, lake: boolean): Prisma.Sql {
    const r = Prisma.raw(rng);
    const old = lake
      ? Prisma.sql`,
      inact_old AS (
        SELECT od."invoiceCode" AS code, ${INACT_COLS(Prisma.sql`od`)}
        FROM data_lake.invoice_detail od
        JOIN ${r} x ON NOT x.is_new AND x.code = od."invoiceCode"
        LEFT JOIN products p ON p.code = od."productCode"
        GROUP BY od."invoiceCode"
      )`
      : Prisma.empty;
    return Prisma.sql`
      inact_new AS (
        SELECT d."invoiceId" AS id, ${INACT_COLS(Prisma.sql`d`)}
        FROM invoice_details d
        JOIN ${r} x ON x.is_new AND x.id = d."invoiceId"
        LEFT JOIN products p ON p.id = d."productId"
        GROUP BY d."invoiceId"
      )${old}`;
  }

  /**
   * SELECT hoá đơn từ CTE `rng` chỉ tính sản phẩm còn hoạt động: total trừ tiền các dòng
   * sản phẩm ngừng hoạt động; bỏ hoá đơn chỉ toàn sản phẩm ngừng hoạt động.
   * cols: cột giữ lại theo thứ tự (phải có 'total'). Cần inactiveLineCtes(rng) đứng trước.
   */
  activeInvoiceSelect(rng: string, lake: boolean, cols: string[]): Prisma.Sql {
    const pick = (c: string) =>
      lake
        ? Prisma.raw(`COALESCE(an.${c}, ao.${c}, 0)`)
        : Prisma.raw(`COALESCE(an.${c}, 0)`);
    const list = cols.map((c) =>
      c === 'total'
        ? Prisma.sql`(x.total - ${pick('off_amount')})::float8 AS total`
        : Prisma.raw(`x.${c}`),
    );
    return Prisma.sql`
      SELECT ${Prisma.join(list, ', ')}
      FROM ${Prisma.raw(rng)} x
      LEFT JOIN inact_new an ON x.is_new AND an.id = x.id
      ${lake ? Prisma.sql`LEFT JOIN inact_old ao ON NOT x.is_new AND ao.code = x.code` : Prisma.empty}
      WHERE NOT (${pick('n_all')} > 0 AND ${pick('n_all')} = ${pick('n_off')})`;
  }

  invMetrics(): Prisma.Sql {
    return Prisma.sql`
      COALESCE(SUM(x.total) FILTER (WHERE x.ok), 0)::float8 AS amount,
      COUNT(DISTINCT (x.code) COLLATE "C") FILTER (WHERE x.ok)::int AS orders,
      COUNT(DISTINCT (COALESCE(x.parent_name, ${BLANK_KEY})) COLLATE "C") FILTER (WHERE x.ok)::int AS customers`;
  }

  lineMetrics(): Prisma.Sql {
    return Prisma.sql`
      COALESCE(SUM(x.sub_total) FILTER (WHERE x.ok), 0)::float8 AS amount,
      COUNT(DISTINCT (x.code) COLLATE "C") FILTER (WHERE x.ok)::int AS orders,
      COUNT(DISTINCT (COALESCE(x.customer_code, ${BLANK_KEY})) COLLATE "C") FILTER (WHERE x.ok)::int AS customers,
      COALESCE(SUM(x.quantity), 0)::float8 AS quantity`;
  }

  /**
   * Toàn bộ số của trang Tổng Quan trong 1 câu SQL: dữ liệu nền (hoá đơn, dòng hàng,
   * khách cha, sản phẩm) dựng 1 lần cho hợp các khoảng ngày rồi gom theo từng khoảng:
   *   - kỳ hiện tại: cấp hoá đơn (tổng, năm, kỳ, khách VIP, loại khách) và cấp dòng
   *     (thêm ngành hàng, thương hiệu, danh mục);
   *   - kỳ so sánh: tổng cấp hoá đơn + cấp dòng;
   *   - "năm trước" theo từng điểm trục (mỗi điểm có khoảng ngày riêng).
   * Thuộc tính khách/sản phẩm không phụ thuộc ngày nên kết quả giống hệt khi tính
   * riêng từng khoảng (trước đây 6 câu, mỗi câu dựng lại dữ liệu nền).
   */
  async overviewAggregates(
    q: AnalyticsBusinessQueryDto,
    curDate: Prisma.Sql,
    cmpDate: Prisma.Sql,
    ranges: Range[],
    axisExpr: Prisma.Sql,
  ) {
    const rs = ranges.length ? this.rangeSql(ranges) : null;
    const anyDate = Prisma.sql`((${curDate}) OR (${cmpDate})${rs ? Prisma.sql` OR (${rs.cond})` : Prisma.empty})`;
    const invDims = Prisma.sql`
        CASE WHEN GROUPING(x.y) = 0 THEN 'year' WHEN GROUPING(x.k) = 0 THEN 'period'
             WHEN GROUPING(x.vip_parent) = 0 THEN 'vip' WHEN GROUPING(x.customer_type) = 0 THEN 'ctype'
             ELSE 'total' END`;
    const lineDims = Prisma.sql`
        CASE WHEN GROUPING(x.y) = 0 THEN 'year' WHEN GROUPING(x.k) = 0 THEN 'period'
             WHEN GROUPING(x.vip_parent) = 0 THEN 'vip' WHEN GROUPING(x.customer_type) = 0 THEN 'ctype'
             WHEN GROUPING(x.product_type) = 0 THEN 'ptype' WHEN GROUPING(x.brand) = 0 THEN 'brand'
             WHEN GROUPING(x.category) = 0 THEN 'category' ELSE 'total' END`;
    const withAxis = (src: Prisma.Sql) => Prisma.sql`(
        SELECT x.*, extract(year FROM x.d)::int AS y, ${axisExpr} AS k,
               CASE WHEN x.is_vip THEN x.parent_name END AS vip_parent
        FROM ${src} x WHERE ${curDate}
      ) x`;
    const noQty = Prisma.sql`NULL::float8 AS quantity`;
    const parts: Prisma.Sql[] = [
      Prisma.sql`
      SELECT 'inv' AS src, 'cur' AS win, ${invDims} AS dim,
        COALESCE(x.y::text, x.k::text, x.vip_parent, x.customer_type) AS key,
        ${this.invMetrics()}, ${noQty}
      FROM ${withAxis(Prisma.sql`invx`)}
      GROUP BY GROUPING SETS ((), (x.y), (x.k), (x.vip_parent), (x.customer_type))`,
      Prisma.sql`
      SELECT 'line', 'cur', ${lineDims},
        COALESCE(x.y::text, x.k::text, x.vip_parent, x.customer_type, x.product_type, x.brand, x.category),
        ${this.lineMetrics()}
      FROM ${withAxis(Prisma.sql`line`)}
      GROUP BY GROUPING SETS ((), (x.y), (x.k), (x.vip_parent), (x.customer_type),
                              (x.product_type), (x.brand), (x.category))`,
      Prisma.sql`
      SELECT 'inv', 'cmp', 'total', NULL, ${this.invMetrics()}, ${noQty}
      FROM invx x WHERE ${cmpDate}`,
      Prisma.sql`
      SELECT 'line', 'cmp', 'total', NULL, ${this.lineMetrics()}
      FROM line x WHERE ${cmpDate}`,
    ];
    if (rs) {
      parts.push(
        Prisma.sql`
      SELECT 'inv', 'sy', 'range', r.k::text, ${this.invMetrics()}, ${noQty}
      FROM invx x ${rangeDaysJoin(rs.values)}
      GROUP BY r.k`,
        Prisma.sql`
      SELECT 'line', 'sy', 'range', r.k::text, ${this.lineMetrics()}
      FROM line x ${rangeDaysJoin(rs.values)}
      GROUP BY r.k`,
      );
    }
    const rows = await this.q<(AggRow & { src: string; win: string })[]>(
      Prisma.sql`
      WITH ${await this.baseCtes(q, anyDate, { kpiRules: true })}
      ${Prisma.join(parts, ' UNION ALL ')}`,
    );
    const pickRows = (src: string, win: string) =>
      rows.filter((r) => r.src === src && r.win === win);
    const byKey = (src: string) =>
      new Map(
        pickRows(src, 'sy').map((r) => [String(r.key), this.num(r)] as const),
      );
    return {
      invCur: this.toDimMap<InvAgg>(pickRows('inv', 'cur')),
      lineCur: this.toDimMap<LineAgg>(pickRows('line', 'cur')),
      invCmp: this.num(pickRows('inv', 'cmp')[0]) as InvAgg,
      lineCmp: this.num(pickRows('line', 'cmp')[0]) as LineAgg,
      invSy: byKey('inv') as Map<string, InvAgg>,
      lineSy: byKey('line') as Map<string, LineAgg>,
    };
  }

  rangeSql(ranges: Range[]) {
    const from = ranges.reduce(
      (a, r) => (r.from < a ? r.from : a),
      ranges[0].from,
    );
    const to = ranges.reduce((a, r) => (r.to > a ? r.to : a), ranges[0].to);
    return {
      values: Prisma.join(
        ranges.map(
          (r) => Prisma.sql`(${r.k}::int, ${r.from}::date, ${r.to}::date)`,
        ),
      ),
      cond: Prisma.sql`x.d BETWEEN ${from}::date AND ${to}::date`,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Kỳ & trục thời gian
  // ─────────────────────────────────────────────────────────────────────────
  periodCond(p: CurrentPeriod): Prisma.Sql {
    return Prisma.sql`x.d BETWEEN ${p.min}::date AND ${p.max}::date
      AND extract(month FROM x.d)::int = ANY(${p.months}::int[])`;
  }

  axisExpr(axis: AnalyticsAxis): Prisma.Sql {
    if (axis === 'day') return Prisma.sql`extract(day FROM x.d)::int`;
    if (axis === 'weekday') return Prisma.sql`extract(isodow FROM x.d)::int`;
    return Prisma.sql`extract(month FROM x.d)::int`;
  }

  axisKeys(p: CurrentPeriod, year: number, axis: AnalyticsAxis): string[] {
    if (axis === 'month') return p.months.map(String);
    const set = new Set<number>();
    for (const d of listDates(p, year))
      set.add(axis === 'day' ? parts(d).d : isoWeekday(d));
    return [...set].sort((a, b) => a - b).map(String);
  }

  axisLabel(axis: AnalyticsAxis, k: number): string {
    if (axis === 'month') return `Tháng ${k}`;
    if (axis === 'weekday') return k === 7 ? 'Chủ Nhật' : `Thứ ${k + 1}`;
    return String(k);
  }

  /**
   * Khoảng ngày "năm trước" cho từng điểm trục.
   * - Trục Tháng: đúng DAX switch_dynamics_metrics_sameYear (min..max của tháng, lùi 1 năm).
   * - Trục Ngày / Thứ: lùi từng ngày đúng 1 năm. (DAX gốc lấy cả khoảng min..max nên
   *   cho số sai ở 2 trục này; ở đây tính đúng ngày tương ứng.)
   */
  sameYearRanges(p: CurrentPeriod, year: number, axis: AnalyticsAxis): Range[] {
    if (axis === 'month') {
      return p.months.map((m) => {
        let from = daxDate(year, m, 1);
        let to = daxDate(year, m + 1, 0);
        if (from < p.min) from = p.min;
        if (to > p.max) to = p.max;
        return { k: m, ...sameYearRange(from, to) };
      });
    }
    return listDates(p, year).map((d) => {
      const prev = shiftYear(d);
      return {
        k: axis === 'day' ? parts(d).d : isoWeekday(d),
        from: prev,
        to: prev,
      };
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Tiện ích
  // ─────────────────────────────────────────────────────────────────────────
  toDimMap<T>(rows: AggRow[]): Map<Dim, Map<string | null, T>> {
    const out = new Map<Dim, Map<string | null, T>>();
    for (const r of rows) {
      const dim = r.dim as Dim;
      if (!out.has(dim)) out.set(dim, new Map());
      out
        .get(dim)!
        .set(
          dim === 'total' || r.key == null ? null : String(r.key),
          this.num(r) as T,
        );
    }
    return out;
  }

  num(r: AggRow | undefined) {
    return {
      amount: Number(r?.amount ?? 0),
      orders: Number(r?.orders ?? 0),
      customers: Number(r?.customers ?? 0),
      quantity: Number(r?.quantity ?? 0),
    };
  }

  zero(): MetricValues {
    return { amount: 0, orders: 0, customers: 0, quantity: 0 };
  }

  /** Chọn số cấp hoá đơn hay cấp dòng (switch_dynamics_metrics). Sản lượng luôn cấp dòng. */
  pick(
    inv: InvAgg | undefined,
    line: LineAgg | undefined,
    useLine: boolean,
    key: string | null,
  ): MetricRow {
    const src = useLine ? line : inv;
    return {
      key,
      amount: src?.amount ?? 0,
      orders: src?.orders ?? 0,
      customers: src?.customers ?? 0,
      quantity: line?.quantity ?? 0,
    };
  }

  div(a: number, b: number): number | null {
    return b ? a / b : null;
  }

  card(current: number | null, previous: number | null): CardValue {
    const growth = previous ? ((current ?? 0) - previous) / previous : null;
    return { current, previous, growth };
  }
}

export type Range = { k: number; from: IsoDate; to: IsoDate };

/** Dòng trả về từ các câu SQL tổng hợp. */
export type AggRow = {
  dim?: string;
  key?: string | number | null;
  amount?: number | null;
  orders?: number | null;
  customers?: number | null;
  quantity?: number | null;
};
