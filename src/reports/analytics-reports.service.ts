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
import {
  PROVINCE_MERGE_KEYS,
  provinceKeySql,
} from './analytics/analytics-province';
import { AnalyticsDebtService } from './analytics/analytics-debt.service';
import {
  type DebtBases,
  EXCLUDED_CUSTOMER_GROUP_IDS,
  type SalesScope,
  customerScopeConds,
  hasDebtFilter,
} from './analytics/analytics-sales-scope';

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

/** Nhóm khách VIP của công ty (customer_groups.name). */
export const VIP_GROUP_NAME = 'Khách VIP Cty';

/**
 * Ngày (mặc định x.d) thuộc một trong các khoảng — kỳ so sánh có nhiều đoạn khi chọn tháng rời
 * (compareWindow(...).ranges).
 */
export function inRanges(
  ranges: { from: IsoDate; to: IsoDate }[],
  col = 'x.d',
): Prisma.Sql {
  return Prisma.sql`(${Prisma.join(
    ranges.map(
      (r) =>
        Prisma.sql`${Prisma.raw(col)} BETWEEN ${r.from}::date AND ${r.to}::date`,
    ),
    ' OR ',
  )})`;
}
const CUSTOMER_TYPE_GROUPS = ['Khách chuỗi', 'Khách lẻ', 'Khách buôn'];
/** Giá trị đại diện cho "trống" khi đếm khách (DISTINCTCOUNT của DAX tính BLANK là 1 giá trị). */
const BLANK_KEY = '__blank__';

/** Người bán (users.id) luôn bị loại khỏi mọi báo cáo Phân tích. */
export const EXCLUDED_SELLER_IDS = [2];
/** Điều kiện "người bán không bị loại" cho cột users.id (NULL = không có người bán → giữ). */
export function notExcludedSeller(col: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(${col} IS NULL OR ${col} NOT IN (${Prisma.join(EXCLUDED_SELLER_IDS)}))`;
}
/** Team của nhân viên không thuộc team sale nào (sổ bán hàng, Quản Trị). */
export const OTHER_TEAM_NAME = '6.Khác';
/** Phiếu trả được trừ: đã nhận hàng trả (2 = Nhập hàng trả, 4 = Hoàn thành). */
export const RETURN_COUNTED_STATUS = [2, 4];
/** Giá vốn hàng trả: bỏ tồn kho chi nhánh có mã KiotViet 631163 (Văn phòng Hà Nội). */
const RETURN_COST_EXCLUDED_BRANCH_KIOT_ID = '631163';

/**
 * Giá vốn lúc bán theo (hoá đơn, sản phẩm) từ thẻ kho: bình quân giá vốn các dòng xuất kho
 * của hoá đơn, theo số lượng. invoiceIds: câu SELECT id hoá đơn POS cần lấy.
 * Dùng chung cho sổ bán hàng (Phân tích) và trang Tổng quan.
 */
export const saleUnitCostCte = (
  name: string,
  invoiceIds: Prisma.Sql,
): Prisma.Sql => Prisma.sql`
      ${Prisma.raw(name)} AS (
        SELECT g."refId" AS invoice_id, g."productId" AS product_id,
               SUM(-g.quantity * g."costPrice") / NULLIF(SUM(-g.quantity), 0) AS unit_cost
        FROM inventory_logs g
        WHERE g."refType" = 'invoice' AND g."costPrice" > 0 AND g.quantity < 0
          AND g."refId" IN (${invoiceIds})
        GROUP BY g."refId", g."productId"
      )`;

/**
 * Giá vốn hiện tại theo mã hàng: cost_price = MAX giá vốn tồn kho các chi nhánh;
 * return_cost_price = như trên nhưng bỏ chi nhánh RETURN_COST_EXCLUDED_BRANCH_KIOT_ID.
 * Dùng chung cho sổ bán hàng (Phân tích) và trang Tổng quan.
 */
export const productCostSql = (name: string): Prisma.Sql => Prisma.sql`
      ${Prisma.raw(name)} AS (
        SELECT p.code, MAX(iv.cost)::float8 AS cost_price,
               MAX(iv.cost) FILTER (
                 WHERE COALESCE(b.kiot_viet_id::text, '') <> ${RETURN_COST_EXCLUDED_BRANCH_KIOT_ID}
               )::float8 AS return_cost_price
        FROM inventories iv
        JOIN products p ON p.id = iv."productId"
        LEFT JOIN branches b ON b.id = iv."branchId"
        GROUP BY p.code
      )`;

/**
 * Giá vốn dự phòng khi dòng không có giá vốn lúc bán trong thẻ kho — bậc 1 → 2 → 3:
 *  1. costAsOf: giá vốn thẻ kho gần nhất của sản phẩm ở chi nhánh, tại / trước thời điểm (chỉ xét khi
 *     thời điểm ≥ ngày có thẻ kho đầu tiên — logStartCte; trước khi lên POS không có thẻ kho);
 *  2. firstCostCte: giá vốn sớm nhất ghi nhận trên POS của sản phẩm (≈ giá vốn lúc chuyển từ KiotViet);
 *  3. giá vốn hiện tại (productCostSql).
 * Thẻ kho không đổi sau khi ghi → lợi nhuận các tháng đã qua không đổi theo giá vốn hôm nay.
 * Dùng chung cho sổ bán hàng (Phân tích) và trang Tổng quan.
 */
export const firstCostCte = (name: string): Prisma.Sql => Prisma.sql`
      ${Prisma.raw(name)} AS (
        SELECT DISTINCT ON (g."productId") g."productId" AS product_id, g."costPrice"::float8 AS cost
        FROM inventory_logs g WHERE g."costPrice" > 0
        ORDER BY g."productId", g."transactionDate", g.id
      )`;
export const logStartCte = (name: string): Prisma.Sql => Prisma.sql`
      ${Prisma.raw(name)} AS (
        SELECT MIN(g."transactionDate") AS s FROM inventory_logs g WHERE g."costPrice" > 0
      )`;
export const costAsOf = (
  startName: string,
  productId: Prisma.Sql,
  branchId: Prisma.Sql,
  at: Prisma.Sql,
): Prisma.Sql => Prisma.sql`(CASE WHEN ${at} >= (SELECT s FROM ${Prisma.raw(startName)}) THEN (
        SELECT g."costPrice"::float8 FROM inventory_logs g
        WHERE g."productId" = ${productId} AND g."branchId" = ${branchId}
          AND g."costPrice" > 0 AND g."transactionDate" <= ${at}
        ORDER BY g."transactionDate" DESC, g.id DESC LIMIT 1) END)`;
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
// Chỉ còn dùng cho baseCtes kiểu cũ (không còn nơi gọi). Sổ bán hàng tính MỌI khách / sản phẩm,
// kể cả đã ngừng hoạt động (doanh thu đã phát sinh giữ nguyên); danh sách chọn của bộ lọc chỉ hiện mục còn hoạt động.
export const ACTIVE_CUSTOMER = Prisma.sql`(c.id IS NULL OR c."isActive")`;
export const ACTIVE_PRODUCT = Prisma.sql`(p.id IS NULL OR p."isActive")`;

/**
 * Doanh số 1 dòng hàng = THÀNH TIỀN đã lưu trên hoá đơn (không tự tính lại từ đơn giá / giảm giá,
 * vì có hoá đơn lưu "giảm giá" cho cả dòng thay vì từng đơn vị).
 * posLineTotal: invoice_details."totalPrice" (alias t); lakeLineTotal: data_lake.invoice_detail."subTotal".
 */
export const posLineTotal = (t: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`COALESCE(${t}."totalPrice", 0)::float8`;
export const lakeLineTotal = (t: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`COALESCE(${t}."subTotal", COALESCE(${t}.quantity, 0) * (COALESCE(${t}.price, 0) - COALESCE(${t}.discount, 0)))::float8`;
/** Cột gom theo hoá đơn: tiền + số dòng của sản phẩm ngừng hoạt động, tổng số dòng (amount = thành tiền dòng, sản phẩm = p). */
const INACT_COLS = (amount: Prisma.Sql) => Prisma.sql`
  COALESCE(SUM(ROUND((${amount})::numeric))
    FILTER (WHERE p."isActive" IS FALSE), 0)::float8 AS off_amount,
  COUNT(*)::int AS n_all,
  COUNT(*) FILTER (WHERE p."isActive" IS FALSE)::int AS n_off`;

/** Danh sách khách cha trong bộ nhớ được tính lại sau 10 phút. */
const PARENT_MAP_TTL = 10 * 60_000;
/** Quy tắc KPI giữ trong bộ nhớ vài giây: một trang gọi baseCtes nhiều lần song song. */
const KPI_RULES_TTL = 5_000;

/** Mã hàng (codeExpr) thuộc các nguồn gốc này (products.middle_name, không phân biệt hoa thường). */
export function originCond(
  codeExpr: Prisma.Sql,
  origins: string[],
): Prisma.Sql {
  return Prisma.sql`${codeExpr} IN (SELECT po.code FROM products po
    WHERE lower(btrim(po.middle_name)) IN (${Prisma.join(
      origins.map((o) => o.trim().toLowerCase()),
    )}))`;
}

/**
 * Lọc sản phẩm chọn nhiều (thương hiệu / danh mục / nguồn gốc / mã hàng): điều kiện trên cột brand,
 * category của alias sản phẩm (prod hoặc dòng đã có cột này) và cột mã hàng. Rỗng khi không lọc.
 * Nguồn gốc (products.middle_name, không phân biệt hoa thường) lọc theo mã hàng nên dùng được với mọi alias.
 */
export function productMultiConds(
  q: {
    brands?: string[];
    categories?: string[];
    origins?: string[];
    productCodes?: string[];
  },
  alias: string,
  codeCol: string,
): Prisma.Sql[] {
  const a = (c: string) => Prisma.raw(`${alias}.${c}`);
  const out: Prisma.Sql[] = [];
  if (q.brands?.length)
    out.push(Prisma.sql`${a('brand')} IN (${Prisma.join(q.brands)})`);
  if (q.categories?.length)
    out.push(Prisma.sql`${a('category')} IN (${Prisma.join(q.categories)})`);
  if (q.origins?.length) out.push(originCond(Prisma.raw(codeCol), q.origins));
  if (q.productCodes?.length)
    out.push(
      Prisma.sql`${Prisma.raw(codeCol)} IN (${Prisma.join(q.productCodes)})`,
    );
  return out;
}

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
 *   - custCte(scope) / prodCte(): bảng khách (khách cha, loại khách, VIP, vùng, tỉnh mới) / sản phẩm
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
    @Optional() private debt?: AnalyticsDebtService,
  ) {}

  /** Mã gốc của khách theo bộ lọc Công nợ / Tình trạng nợ; null = không lọc công nợ. */
  async debtBases(q: SalesScope): Promise<DebtBases | null> {
    if (!hasDebtFilter(q)) return null;
    if (!this.debt)
      throw new Error('Thiếu AnalyticsDebtService để lọc công nợ');
    return this.debt.bases(q);
  }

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
    const productFilter =
      !!(q.productGroup || q.visualProductGroup) ||
      productMultiConds(q, 'x', 'x.product_code').length > 0;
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
    const cmpDate = inRanges(cmp.ranges);
    const sameYear = this.sameYearRanges(period, q.year, axis);

    const axisExpr = this.axisExpr(axis);
    const { invCur, lineCur, invCmp, lineCmp, invSy, lineSy, deduct, free } =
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
    // Doanh thu thuần = doanh số − giảm giá trên hoá đơn (chia về dòng) − hàng trả (theo ngày nhận
    // hàng trả) — cùng công thức thẻ Lợi nhuận / bảng kết quả kinh doanh.
    const cards = {
      revenue: this.card(revCur, revCmp),
      netRevenue: this.card(
        revCur - deduct.discCur - deduct.retCur,
        revCmp - deduct.discCmp - deduct.retCmp,
      ),
      // Sản lượng thuần = SL dòng có tiền − SL trả lại (dòng trả có tiền); dòng 0 đồng tính riêng.
      quantity: this.card(lineTotalCur?.quantity ?? 0, lineCmp.quantity),
      freeQuantity: this.card(free.cur, free.cmp),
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
    // Năm trước chưa có dữ liệu (trước hoá đơn đầu tiên) → null: biểu đồ ngắt đường, không vẽ 0.
    const noPrev = await this.noPreviousKeys(sameYear);
    const byPeriod = axisKeys.map((k) => {
      const cur = periodRows.find((r) => r.key === k);
      return {
        key: k,
        label: this.axisLabel(axis, Number(k)),
        current: cur ?? { ...this.zero(), key: k },
        previous: noPrev.has(k)
          ? null
          : (prevByKey.get(k) ?? { ...this.zero(), key: k }),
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
      compareRange: { from: cmp.from, to: cmp.to, months: cmp.months },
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

  private dataStartCache?: { at: number; d: IsoDate | null };

  /**
   * Ngày (VN) của hoá đơn sớm nhất trong nguồn của sổ bán hàng: hoá đơn POS + lịch sử KiotViet
   * (data_lake). Trước ngày này là "chưa có dữ liệu" (khác "không bán được"). Cache 30 phút.
   */
  async dataStart(): Promise<IsoDate | null> {
    const c = this.dataStartCache;
    if (c && Date.now() - c.at < 30 * 60_000) return c.d;
    const lake = await this.dataLakeReady();
    const r = await this.prisma.$queryRaw<{ d: string | null }[]>`
      SELECT to_char(LEAST(
        (SELECT MIN("purchaseDate") FROM invoices WHERE status <> 2),
        ${lake ? Prisma.sql`(SELECT MIN("purchaseDate") FROM data_lake.invoice WHERE status <> 2)` : Prisma.sql`NULL::timestamp`}
      ) + interval '7 hour', 'YYYY-MM-DD') AS d`;
    const d: IsoDate | null = r[0]?.d ?? null;
    this.dataStartCache = { at: Date.now(), d };
    return d;
  }

  /**
   * Điểm trục (khoá) không có dữ liệu năm trước: mọi khoảng năm trước của khoá đều kết thúc
   * trước ngày đầu có dữ liệu → biểu đồ "so với cùng kì" để trống thay vì vẽ 0.
   */
  async noPreviousKeys(ranges: Range[]): Promise<Set<string>> {
    const start = await this.dataStart();
    const has = new Set<string>();
    const all = new Set<string>();
    for (const r of ranges) {
      all.add(String(r.k));
      if (start && r.to >= start) has.add(String(r.k));
    }
    return new Set([...all].filter((k) => !has.has(k)));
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
   * Khách: khách cha (quy tắc), loại khách, VIP, vùng, tỉnh mới — tương đương dim_customers.
   * scope: điều kiện trên customers c để chỉ tính những khách cần.
   * Khách cha lấy từ danh sách trong bộ nhớ (xem parentMap) thay vì so 125 quy tắc
   * với từng khách. Giữ nguyên tên các CTE phụ (rules, addr_pick, ctype, vip,
   * cust_base) vì scope / báo cáo khác có thể dùng tới. Chỉ đọc, không ghi gì vào dữ liệu gốc.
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
      -- Tỉnh của khách: 1 địa chỉ có tỉnh / khách — địa chỉ mặc định trước, rồi địa chỉ có tỉnh
      -- mới (sau sáp nhập 2025), rồi địa chỉ sửa gần nhất. Mỗi địa chỉ lấy tỉnh mới, không có thì tỉnh cũ.
      addr_pick AS (
        SELECT DISTINCT ON (a."customerId") a."customerId", a.city
        FROM (
          SELECT "customerId", id, "isDefault", "updatedAt",
            ("newCityCode" IS NOT NULL AND NULLIF(trim("newCityName"), '') IS NOT NULL) AS has_new,
            COALESCE(CASE WHEN "newCityCode" IS NOT NULL THEN NULLIF(trim("newCityName"), '') END,
                     NULLIF(trim("cityName"), '')) AS city
          FROM customer_addresses
        ) a
        WHERE a.city IS NOT NULL
        ORDER BY a."customerId", a."isDefault" DESC, a.has_new DESC, a."updatedAt" DESC, a.id DESC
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
      )${this.hasDataLake ? Prisma.sql`, ${this.provRegionCte()}` : Prisma.empty}`;
  }

  /**
   * Khoá tỉnh → tên tỉnh mới + vùng: 34 tỉnh mới của data_lake.new_province + tên tỉnh cũ (trước
   * sáp nhập 2025) trỏ về tỉnh mới đã gộp nó (xem analytics-province.ts).
   */
  private provRegionCte(): Prisma.Sql {
    const key = provinceKeySql(Prisma.sql`p.name`);
    return Prisma.sql`
      prov_region AS MATERIALIZED (
        SELECT DISTINCT ON (t.k) t.k, t.name, t.region
        FROM (
          SELECT ${key} AS k, p.name, p.region, 0 AS pri FROM data_lake.new_province p
          UNION ALL
          SELECT m.old_key, p.name, p.region, 1
          FROM unnest(${PROVINCE_MERGE_KEYS.old}::text[], ${PROVINCE_MERGE_KEYS.new}::text[]) AS m(old_key, new_key)
          JOIN data_lake.new_province p ON ${key} = m.new_key
        ) t
        ORDER BY t.k, t.pri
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
    // Tỉnh trong địa chỉ (addr_pick: địa chỉ mặc định trước). Tỉnh / vùng báo cáo = tỉnh mới theo
    // prov_region (tỉnh cũ đã gộp → tỉnh mới, tên viết như data_lake.new_province); không tra được
    // thì giữ tên trong địa chỉ.
    const prov = Prisma.sql`ap.city`;
    const lake = this.hasDataLake;
    const regionJoin = lake
      ? Prisma.sql`LEFT JOIN prov_region pr ON pr.k = ${provinceKeySql(prov)}`
      : Prisma.empty;
    return Prisma.sql`
      SELECT cb.id, cb.code,
        ${parent} AS parent_name,
        ct.name AS customer_type,
        (v."customerId" IS NOT NULL) AS is_vip,
        ${lake ? Prisma.sql`pr.region` : Prisma.sql`NULL::text`} AS region,
        ${lake ? Prisma.sql`COALESCE(pr.name, ${prov})` : prov} AS province
      FROM cust_base cb
      LEFT JOIN parent_map pm ON pm.customer_id = cb.id
      LEFT JOIN addr_pick ap ON ap."customerId" = cb.id
      LEFT JOIN ctype ct ON ct."customerId" = cb.id
      LEFT JOIN vip v ON v."customerId" = cb.id
      ${regionJoin}`;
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
    /**
     * extraCustomers: câu SELECT mã khách cần thêm vào CTE cust (vd khách chỉ có phiếu trả).
     * ledger: dùng "sổ bán hàng" chung (xem ledgerCtes) — returns: thêm CTE phiếu trả.
     */
    opts: {
      kpiRules?: boolean;
      extraCustomers?: Prisma.Sql;
      ledger?: boolean;
      returns?: boolean;
    } = {},
  ): Promise<Prisma.Sql> {
    if (opts.ledger) return this.ledgerCtes(q, dateCond, opts);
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
    prodConds.push(...productMultiConds(q, 'pr', 'l.product_code'));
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
               ${lakeLineTotal(Prisma.sql`od`)} AS sub_total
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
               ${posLineTotal(Prisma.sql`d`)} AS sub_total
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
   * "Sổ bán hàng" chung của nhóm Kinh Doanh (Tổng Quan, Sản Phẩm, Khách Hàng, Lợi Nhuận, ĐLCL…).
   * Cùng tên CTE với baseCtes (prod, seller, inv_all, inv_rng, inv_raw, cust, invx, line_raw,
   * line) và giữ các cột cũ — chỉ thêm cột — nên nơi gọi chỉ cần bật { ledger: true }.
   * Khác cách cũ:
   *  • Không bỏ hoá đơn: mọi người bán (trừ EXCLUDED_SELLER_IDS); nhân viên không thuộc team
   *    sale → team 0 "6.Khác". Từ 01/11/2026 hoá đơn khớp quy tắc KPI tính cho dòng KPI (team
   *    của nhân viên gắn dòng); không khớp → người bán + team của họ. Giữ hoá đơn không có khách.
   *  • Phạm vi là bộ lọc: q.productTypes (loại hàng), q.excludeInternal (mặc định bật: bỏ
   *    khách / nhân viên trong analytics_management_exclusions), q.channel, q.saleTeamId (0 = Khác),
   *    q.sellerIds (người bán ghi trên hoá đơn; phiếu trả theo hoá đơn gốc) và bộ lọc khách của
   *    SalesScopeQueryDto (nhóm khách, công nợ, khách key — xem analytics-sales-scope.ts).
   *  • Tiền dòng (sub_total) = THÀNH TIỀN đã lưu (posLineTotal / lakeLineTotal), ROUND từng dòng.
   *    Tiền hoá đơn (invx.total) = tổng thành tiền các dòng còn hoạt động thuộc phạm vi loại hàng
   *    (trước giảm giá hoá đơn); hoá đơn không còn dòng nào trong phạm vi bị bỏ.
   *  • Dòng hàng có thêm: gross (sl × đơn giá), line_disc (= gross − thành tiền), disc_alloc (giảm giá hoá
   *    đơn chia theo tiền dòng), cost (giá vốn lúc bán từ thẻ kho; thiếu thì giá vốn hiện tại =
   *    MAX tồn kho các chi nhánh), team / người bán / kênh.
   *  • returns: ret_raw / ret_line = dòng phiếu trả đã nhận hàng (RETURN_COUNTED_STATUS), ngày =
   *    ngày nhận hàng trả (thiếu thì ngày tạo); dòng gắn hoá đơn chỉ tính khi hoá đơn đó có
   *    trong sổ (inv_all), team / kênh / nội bộ theo hoá đơn gốc (không có → người tạo phiếu).
   */
  private async ledgerCtes(
    q: AnalyticsBusinessQueryDto,
    dateCond: Prisma.Sql,
    opts: { extraCustomers?: Prisma.Sql; returns?: boolean },
  ): Promise<Prisma.Sql> {
    const lake = await this.dataLakeReady();
    const kpi = await this.kpiRules();
    const kpiOn = kpiRulesOn(kpi);
    const today = todayVn();
    const ok = (col: Prisma.Sql) =>
      Prisma.sql`(lower(COALESCE(${col}, '')) <> lower('Đã hủy'))`;
    const other = OTHER_TEAM_NAME;

    // Lọc hoá đơn (và phiếu trả) theo team / kênh / nội bộ — sau khi đã xác định team.
    const invConds: Prisma.Sql[] = [];
    if (q.saleTeamId !== undefined && q.saleTeamId !== null)
      invConds.push(Prisma.sql`x.team_id = ${q.saleTeamId}`);
    if (q.channel) invConds.push(Prisma.sql`x.channel = ${q.channel}`);
    if (q.sellerIds?.length)
      invConds.push(Prisma.sql`x.seller_id IN (${Prisma.join(q.sellerIds)})`);
    if (q.excludeInternal !== false)
      invConds.push(Prisma.sql`NOT x.is_internal`);
    const invAnd = invConds.length
      ? Prisma.sql`AND ${Prisma.join(invConds, ' AND ')}`
      : Prisma.empty;

    const custConds: Prisma.Sql[] = [];
    if (q.parentName)
      custConds.push(Prisma.sql`cu.parent_name = ${q.parentName}`);
    if (q.region) custConds.push(Prisma.sql`cu.region = ${q.region}`);
    if (q.customerGroupId) {
      custConds.push(Prisma.sql`EXISTS (SELECT 1 FROM customer_group_details g
        WHERE g."customerId" = cu.id AND g."customerGroupId" = ${q.customerGroupId})`);
    }
    custConds.push(
      ...customerScopeConds(
        q,
        { id: Prisma.sql`cu.id`, code: Prisma.sql`cu.code` },
        await this.debtBases(q),
      ),
    );
    const custAnd = custConds.length
      ? Prisma.sql`AND ${Prisma.join(custConds, ' AND ')}`
      : Prisma.empty;

    // Phạm vi loại hàng (pr = prod).
    const types = (q.productTypes ?? []).filter(Boolean);
    const scope = types.length
      ? Prisma.sql`lower(COALESCE(pr.product_type, '')) IN (${Prisma.join(
          types.map((t) => Prisma.sql`lower(${t})`),
        )})`
      : Prisma.sql`true`;

    const prodConds: Prisma.Sql[] = [];
    if (q.productGroup)
      prodConds.push(Prisma.sql`pr.group2026 = ${q.productGroup}`);
    if (q.visualProductGroup)
      prodConds.push(Prisma.sql`pr.visual_group = ${q.visualProductGroup}`);
    prodConds.push(...productMultiConds(q, 'pr', 'l.product_code'));
    const prodWhere = prodConds.length
      ? Prisma.sql`WHERE ${Prisma.join(prodConds, ' AND ')}`
      : Prisma.empty;

    // Từ 01/11/2026: dòng KPI khớp hoá đơn (kpi_own) quyết định người / team được tính.
    const kpiCtes = kpiOn ? Prisma.sql`${kpiOwnerCtes(kpi)},` : Prisma.empty;
    const kpiJoin = kpiOn
      ? Prisma.sql`LEFT JOIN kpi_own ko ON ko.invoice_id = i.id
        LEFT JOIN kpi_unit ku ON ku.id = ko.unit_id`
      : Prisma.empty;
    const teamCols = kpiOn
      ? Prisma.sql`
          CASE WHEN ku.id IS NOT NULL THEN COALESCE(ku.team_id, 0) ELSE COALESCE(s.team_id, 0) END AS team_id,
          CASE WHEN ku.id IS NOT NULL THEN COALESCE(ku.team_name, ${other}) ELSE COALESCE(s.team_name, ${other}) END AS team_name,
          COALESCE(ku.name, s.owner_name) AS owner_name`
      : Prisma.sql`
          COALESCE(s.team_id, 0) AS team_id, COALESCE(s.team_name, ${other}) AS team_name,
          s.owner_name`;

    const oldInvoices = lake
      ? Prisma.sql`
        UNION ALL
        SELECT NULL::int AS id, o.code, (o."purchaseDate" + interval '7 hour')::date AS d,
               ROUND(COALESCE(o.total, 0))::float8 AS total, ${ok(Prisma.sql`o."statusValue"`)} AS ok,
               c.code AS customer_code, false AS is_new,
               COALESCE(s.team_id, 0), COALESCE(s.team_name, ${other}), s.owner_name,
               COALESCE(o.discount, 0)::float8, COALESCE(ch.group_source, 'Other'),
               (COALESCE(s.is_internal, false) OR ec.code IS NOT NULL),
               o."purchaseDate", NULL::int, s.user_id
        FROM data_lake.invoice o
        LEFT JOIN seller_kiot s ON s.kiot_viet_id::text = o."soldById"
        LEFT JOIN customers c ON c.code = o."customerCode"
        LEFT JOIN lg_excl_cust ec ON ec.code = c.code
        LEFT JOIN chan ch ON ch.id = COALESCE(o."saleChannelId", 1)
        WHERE o.status <> 2
          AND COALESCE(o."soldById", '') NOT IN (
            SELECT u.kiot_viet_id::text FROM users u
            WHERE u.id IN (${Prisma.join(EXCLUDED_SELLER_IDS)}) AND u.kiot_viet_id IS NOT NULL)`
      : Prisma.empty;
    const oldLines = lake
      ? Prisma.sql`
        UNION ALL
        SELECT false, NULL::int, x.code, p.id, od."productCode",
               COALESCE(od.quantity, 0)::float8, COALESCE(od.price, 0)::float8, COALESCE(od.discount, 0)::float8,
               ${lakeLineTotal(Prisma.sql`od`)}
        FROM data_lake.invoice_detail od
        JOIN inv_rng x ON NOT x.is_new AND x.code = od."invoiceCode"
        LEFT JOIN products p ON p.code = od."productCode"`
      : Prisma.empty;

    const retDate = Prisma.sql`(COALESCE(ro."confirmedAt", ro."createdAt") + interval '7 hour')::date`;
    const returns = opts.returns
      ? Prisma.sql`
      ret_raw AS MATERIALIZED (
        SELECT x.* FROM (
          SELECT ro.id AS return_id, ro.code AS return_code, ${retDate} AS d,
                 COALESCE(c.code, ia.customer_code) AS customer_code,
                 COALESCE(p.code, rd."productCode") AS product_code,
                 COALESCE(rd."confirmedQuantity", 0)::float8 AS quantity,
                 COALESCE(rd."returnPrice", 0)::float8 AS price,
                 COALESCE(rd."invoiceId", ro."invoiceId") AS link_id, ia.id AS invoice_id,
                 rd."productId" AS product_id, ro."branchId" AS ret_branch_id,
                 COALESCE(ro."confirmedAt", ro."createdAt") AS ret_at,
                 ia.sold_at AS inv_sold_at, ia.branch_id AS inv_branch_id,
                 COALESCE(ia.team_id, rs.team_id, 0) AS team_id,
                 COALESCE(ia.team_name, rs.team_name, ${other}) AS team_name,
                 COALESCE(ia.owner_name, rs.owner_name) AS owner_name,
                 COALESCE(ia.channel, 'Direct Selling') AS channel,
                 CASE WHEN ia.id IS NOT NULL THEN ia.seller_id ELSE ro."createdBy" END AS seller_id,
                 (COALESCE(ia.is_internal, rs.is_internal, false) OR ec.code IS NOT NULL) AS is_internal
          FROM return_orders ro
          JOIN return_order_details rd ON rd."returnOrderId" = ro.id
          LEFT JOIN customers c ON c.id = ro."customerId"
          LEFT JOIN products p ON p.id = rd."productId"
          LEFT JOIN inv_all ia ON ia.is_new AND ia.id = COALESCE(rd."invoiceId", ro."invoiceId")
          LEFT JOIN seller rs ON rs.user_id = ro."createdBy"
          LEFT JOIN lg_excl_cust ec ON ec.code = COALESCE(c.code, ia.customer_code)
          WHERE ro.status IN (${Prisma.join(RETURN_COUNTED_STATUS)})
        ) x
        WHERE (x.link_id IS NULL OR x.invoice_id IS NOT NULL)
          AND x.d >= ${CALENDAR_START}::date AND x.d <= ${today}::date AND ${dateCond} ${invAnd}
      ),`
      : Prisma.empty;

    const custSrc = [
      Prisma.sql`SELECT customer_code FROM inv_raw WHERE customer_code IS NOT NULL`,
      ...(opts.returns
        ? [
            Prisma.sql`SELECT customer_code FROM ret_raw WHERE customer_code IS NOT NULL`,
          ]
        : []),
      ...(opts.extraCustomers ? [opts.extraCustomers] : []),
    ];
    const retLine = opts.returns
      ? Prisma.sql`,
      ${saleUnitCostCte('lg_rcost', Prisma.sql`SELECT invoice_id FROM ret_raw WHERE invoice_id IS NOT NULL`)},
      ret_line AS (
        SELECT x.return_id, x.return_code, x.d, x.customer_code, x.product_code, x.invoice_id,
               x.team_id, x.team_name, x.owner_name, x.channel,
               ROUND(x.quantity)::float8 AS quantity, ROUND(x.price)::float8 AS price,
               ROUND((x.quantity * x.price)::numeric)::float8 AS amount,
               -- Giá vốn hàng trả: phiếu gắn hoá đơn → giá vốn lúc bán của dòng gốc (thẻ kho, rồi bậc 1
               -- theo ngày bán); không gắn → bậc 1 theo ngày nhận trả; rồi bậc 2 → giá vốn trả hiện tại.
               ROUND(x.quantity) * COALESCE(
                 rc.unit_cost,
                 CASE WHEN x.invoice_id IS NOT NULL
                   THEN ${costAsOf('lg_start', Prisma.raw('x.product_id'), Prisma.raw('x.inv_branch_id'), Prisma.raw('x.inv_sold_at'))}
                   ELSE ${costAsOf('lg_start', Prisma.raw('x.product_id'), Prisma.raw('x.ret_branch_id'), Prisma.raw('x.ret_at'))} END,
                 lf.cost, pc.return_cost_price, 0) AS cost,
               cu.parent_name, cu.customer_type, cu.is_vip, cu.region,
               pr.product_type, pr.brand, pr.category, pr.group2026, pr.visual_group
        FROM ret_raw x
        LEFT JOIN cust cu ON cu.code = x.customer_code
        LEFT JOIN prod pr ON pr.code = x.product_code
        LEFT JOIN lg_pcost pc ON pc.code = x.product_code
        LEFT JOIN lg_rcost rc ON rc.invoice_id = x.invoice_id AND rc.product_id = x.product_id
        LEFT JOIN lg_first lf ON lf.product_id = x.product_id
        WHERE ${scope} ${custAnd}
      )`
      : Prisma.empty;

    // Luôn tắt nested loop cho câu dựng trên sổ (xem NESTLOOP_OFF_MARK).
    const mark = Prisma.raw(NESTLOOP_OFF_MARK);

    return Prisma.sql`
      ${mark}
      ${this.prodCte()},
      ${kpiCtes}
      lg_excl AS (
        SELECT kind, code FROM analytics_management_exclusions WHERE is_active
      ),
      lg_excl_cust AS (SELECT DISTINCT code FROM lg_excl WHERE kind = 'customer'),
      ${this.saleChannelCte()},
      seller AS (
        SELECT DISTINCT ON (u.id) u.id AS user_id, u.kiot_viet_id,
               t.id AS team_id, t.name AS team_name, u.name AS owner_name,
               (u.id::text IN (SELECT code FROM lg_excl WHERE kind = 'seller')) AS is_internal
        FROM users u
        LEFT JOIN analytics_sale_team_members m ON m.user_id = u.id
        LEFT JOIN analytics_sale_teams t ON t.id = m.team_id AND t.is_sale
        WHERE ${notExcludedSeller(Prisma.raw('u.id'))}
        ORDER BY u.id, (t.id IS NULL), t.id
      ),
      seller_kiot AS (
        SELECT DISTINCT ON (kiot_viet_id) * FROM seller
        WHERE kiot_viet_id IS NOT NULL ORDER BY kiot_viet_id, user_id
      ),
      inv_all AS (
        SELECT i.id, i.code, (i."purchaseDate" + interval '7 hour')::date AS d,
               ROUND(COALESCE(i."totalAmount", 0))::float8 AS total, ${ok(Prisma.sql`i."statusValue"`)} AS ok,
               c.code AS customer_code, true AS is_new,
               ${teamCols},
               COALESCE(i.discount, 0)::float8 AS discount,
               COALESCE(ch.group_source, 'Other') AS channel,
               (COALESCE(s.is_internal, false) OR ec.code IS NOT NULL) AS is_internal,
               i."purchaseDate" AS sold_at, i."branchId" AS branch_id, i."soldById" AS seller_id
        FROM invoices i
        LEFT JOIN seller s ON s.user_id = i."soldById"
        LEFT JOIN customers c ON c.id = i."customerId"
        LEFT JOIN lg_excl_cust ec ON ec.code = c.code
        LEFT JOIN chan ch ON ch.id = COALESCE(i."saleChannelId", 1)
        ${kpiJoin}
        WHERE i.status <> 2 AND ${notExcludedSeller(Prisma.raw('i."soldById"'))}
        ${oldInvoices}
      ),
      inv_rng AS (
        SELECT * FROM inv_all x
        WHERE x.d >= ${CALENDAR_START}::date AND x.d <= ${today}::date AND ${dateCond} ${invAnd}
      ),
      lg_line0 AS (
        SELECT true AS is_new, x.id AS invoice_id, x.code, d."productId" AS product_id,
               p.code AS product_code,
               COALESCE(d.quantity, 0)::float8 AS quantity, COALESCE(d.price, 0)::float8 AS price,
               COALESCE(d.discount, 0)::float8 AS discount,
               ${posLineTotal(Prisma.sql`d`)} AS line_total
        FROM invoice_details d
        JOIN inv_rng x ON x.is_new AND x.id = d."invoiceId"
        LEFT JOIN products p ON p.id = d."productId"
        ${oldLines}
      ),
      lg_line1 AS MATERIALIZED (
        -- Làm tròn trên numeric (0.5 → lên); ROUND(float8) của Postgres làm tròn 0.5 về số chẵn.
        SELECT l.*, ROUND(l.line_total::numeric)::float8 AS sub_total,
               ${scope} AS in_scope
        FROM lg_line0 l
        LEFT JOIN prod pr ON pr.code = l.product_code
      ),
      lg_tot AS (
        SELECT is_new, code, SUM(sub_total) AS total_all,
               SUM(sub_total) FILTER (WHERE in_scope) AS total_scope,
               COUNT(*) FILTER (WHERE in_scope) AS n_scope
        FROM lg_line1 GROUP BY is_new, code
      ),
      inv_raw AS (
        SELECT x.id, x.code, x.d, COALESCE(t.total_scope, 0)::float8 AS total, x.ok,
               x.customer_code, x.is_new, x.team_id, x.team_name, x.owner_name,
               x.discount, x.channel, x.is_internal, COALESCE(t.total_all, 0)::float8 AS lines_total,
               x.sold_at, x.branch_id
        FROM inv_rng x
        JOIN lg_tot t ON t.is_new = x.is_new AND t.code = x.code
        WHERE t.n_scope > 0
      ),
      ${returns}
      ${this.custCte(Prisma.sql`c.code IN (${Prisma.join(custSrc, ' UNION ')})`)},
      invx AS (
        SELECT x.*, cu.parent_name, cu.customer_type, cu.is_vip, cu.region
        FROM inv_raw x
        LEFT JOIN cust cu ON cu.code = x.customer_code
        WHERE true ${custAnd}
      ),
      ${saleUnitCostCte('lg_cost', Prisma.sql`SELECT id FROM invx WHERE is_new`)},
      ${firstCostCte('lg_first')},
      ${logStartCte('lg_start')},
      ${this.productCostCte('lg_pcost')},
      line_raw AS (
        SELECT x.code, x.d, x.ok, x.customer_code, x.parent_name, x.customer_type, x.is_vip,
               l.product_code, l.quantity, l.sub_total,
               ROUND((l.quantity * l.price)::numeric)::float8 AS gross,
               -- Giảm giá dòng = tiền trước giảm − thành tiền (đúng cả khi giảm giá lưu cho cả dòng).
               (ROUND((l.quantity * l.price)::numeric) - l.sub_total)::float8 AS line_disc,
               (CASE WHEN x.lines_total > 0 THEN x.discount * l.sub_total / x.lines_total ELSE 0 END)::float8 AS disc_alloc,
               -- Giá vốn: lúc bán (thẻ kho của hoá đơn) → bậc 1 → 2 → 3 (xem costAsOf).
               (ROUND(l.quantity) * COALESCE(
                 lc.unit_cost,
                 CASE WHEN x.is_new THEN ${costAsOf('lg_start', Prisma.raw('l.product_id'), Prisma.raw('x.branch_id'), Prisma.raw('x.sold_at'))} END,
                 lf.cost, pc.cost_price, 0))::float8 AS cost,
               x.id AS invoice_id, x.is_new, x.team_id, x.team_name, x.owner_name, x.channel, x.region
        FROM lg_line1 l
        JOIN invx x ON x.is_new = l.is_new AND x.code = l.code
        LEFT JOIN lg_cost lc ON lc.invoice_id = l.invoice_id AND lc.product_id = l.product_id
        LEFT JOIN lg_pcost pc ON pc.code = l.product_code
        LEFT JOIN lg_first lf ON lf.product_id = l.product_id
        WHERE l.in_scope
      ),
      line AS (
        SELECT l.code, l.d, l.ok, l.customer_code, l.parent_name, l.customer_type, l.is_vip,
               ROUND(l.quantity)::float8 AS quantity, l.sub_total,
               pr.product_type, pr.brand, pr.category, pr.group2026, pr.visual_group,
               l.product_code, l.gross, l.line_disc, l.disc_alloc, l.cost,
               l.team_id, l.team_name, l.owner_name, l.channel, l.region
        FROM line_raw l
        LEFT JOIN prod pr ON pr.code = l.product_code
        ${prodWhere}
      )${retLine}`;
  }

  /** dim_sale_channel: kênh bán POS → nhóm Direct Selling / Online / Other (theo tên kênh). */
  saleChannelCte(): Prisma.Sql {
    return Prisma.sql`
      chan AS (
        SELECT sc.id,
          CASE
            WHEN sc.id = 1 OR lower(sc.name) = lower('Bán trực tiếp') THEN 'Direct Selling'
            WHEN lower(sc.name) ~ '(shopee|tiktok|facebook|lazada|instagram|website)' THEN 'Online'
            ELSE 'Other'
          END AS group_source
        FROM sale_channels sc
      )`;
  }

  /** Giá vốn hiện tại theo mã hàng (xem productCostSql). */
  productCostCte(name: string): Prisma.Sql {
    return productCostSql(name);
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
        SELECT od."invoiceCode" AS code, ${INACT_COLS(lakeLineTotal(Prisma.sql`od`))}
        FROM data_lake.invoice_detail od
        JOIN ${r} x ON NOT x.is_new AND x.code = od."invoiceCode"
        LEFT JOIN products p ON p.code = od."productCode"
        GROUP BY od."invoiceCode"
      )`
      : Prisma.empty;
    return Prisma.sql`
      inact_new AS (
        SELECT d."invoiceId" AS id, ${INACT_COLS(posLineTotal(Prisma.sql`d`))}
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
    // Như lineMetrics() nhưng sản lượng chỉ tính dòng có tiền (Thành tiền ≠ 0) của hoá đơn được
    // tính; dòng 0 đồng (hàng tặng, giảm 100%…) ra thẻ riêng; hàng trả trừ ở phần 'retq'.
    const lineM = Prisma.sql`
      COALESCE(SUM(x.sub_total) FILTER (WHERE x.ok), 0)::float8 AS amount,
      COUNT(DISTINCT (x.code) COLLATE "C") FILTER (WHERE x.ok)::int AS orders,
      COUNT(DISTINCT (COALESCE(x.customer_code, ${BLANK_KEY})) COLLATE "C") FILTER (WHERE x.ok)::int AS customers,
      COALESCE(SUM(x.quantity) FILTER (WHERE x.ok AND x.sub_total <> 0), 0)::float8 AS quantity`;
    const retQ = Prisma.sql`0::float8, 0::int, 0::int, COALESCE(SUM(x.quantity), 0)::float8`;
    // Phần trừ ra để có doanh thu thuần (để ở cột amount): giảm giá hoá đơn chia về dòng, hàng trả.
    const retProd: Prisma.Sql[] = [];
    if (q.productGroup)
      retProd.push(Prisma.sql`AND x.group2026 = ${q.productGroup}`);
    if (q.visualProductGroup)
      retProd.push(Prisma.sql`AND x.visual_group = ${q.visualProductGroup}`);
    for (const c of productMultiConds(q, 'x', 'x.product_code'))
      retProd.push(Prisma.sql`AND ${c}`);
    const retAnd = retProd.length ? Prisma.join(retProd, ' ') : Prisma.empty;
    // Dòng trả có tiền (trừ vào sản lượng thuần).
    const retPaid = Prisma.sql`(SELECT * FROM ret_line x WHERE x.amount <> 0 ${retAnd})`;
    const deductPart = (
      src: 'disc' | 'ret',
      win: 'cur' | 'cmp',
      date: Prisma.Sql,
    ) => {
      const tag = Prisma.raw(`'${src}', '${win}'`);
      return src === 'disc'
        ? Prisma.sql`
      SELECT ${tag}, 'total', NULL,
        COALESCE(SUM(x.disc_alloc) FILTER (WHERE x.ok), 0)::float8, 0::int, 0::int, ${noQty}
      FROM line x WHERE ${date}`
        : Prisma.sql`
      SELECT ${tag}, 'total', NULL,
        COALESCE(SUM(x.amount), 0)::float8, 0::int, 0::int, ${noQty}
      FROM ret_line x WHERE ${date} ${retAnd}`;
    };
    // Hàng tặng / 0 đồng = SL dòng 0 đồng − SL trả lại của dòng trả 0 đồng.
    const freePart = (win: 'cur' | 'cmp', date: Prisma.Sql) => Prisma.sql`
      SELECT 'free', ${Prisma.raw(`'${win}'`)}, 'total', NULL, 0::float8, 0::int, 0::int,
        ((SELECT COALESCE(SUM(x.quantity) FILTER (WHERE x.ok AND x.sub_total = 0), 0) FROM line x WHERE ${date})
         - (SELECT COALESCE(SUM(x.quantity), 0) FROM ret_line x WHERE x.amount = 0 AND ${date} ${retAnd}))::float8`;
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
        ${lineM}
      FROM ${withAxis(Prisma.sql`line`)}
      GROUP BY GROUPING SETS ((), (x.y), (x.k), (x.vip_parent), (x.customer_type),
                              (x.product_type), (x.brand), (x.category))`,
      Prisma.sql`
      SELECT 'inv', 'cmp', 'total', NULL, ${this.invMetrics()}, ${noQty}
      FROM invx x WHERE ${cmpDate}`,
      Prisma.sql`
      SELECT 'line', 'cmp', 'total', NULL, ${lineM}
      FROM line x WHERE ${cmpDate}`,
      Prisma.sql`
      SELECT 'retq', 'cur', ${lineDims},
        COALESCE(x.y::text, x.k::text, x.vip_parent, x.customer_type, x.product_type, x.brand, x.category),
        ${retQ}
      FROM ${withAxis(retPaid)}
      GROUP BY GROUPING SETS ((), (x.y), (x.k), (x.vip_parent), (x.customer_type),
                              (x.product_type), (x.brand), (x.category))`,
      Prisma.sql`
      SELECT 'retq', 'cmp', 'total', NULL, ${retQ}
      FROM ${retPaid} x WHERE ${cmpDate}`,
      freePart('cur', curDate),
      freePart('cmp', cmpDate),
      deductPart('disc', 'cur', curDate),
      deductPart('disc', 'cmp', cmpDate),
      deductPart('ret', 'cur', curDate),
      deductPart('ret', 'cmp', cmpDate),
    ];
    if (rs) {
      parts.push(
        Prisma.sql`
      SELECT 'inv', 'sy', 'range', r.k::text, ${this.invMetrics()}, ${noQty}
      FROM invx x ${rangeDaysJoin(rs.values)}
      GROUP BY r.k`,
        Prisma.sql`
      SELECT 'line', 'sy', 'range', r.k::text, ${lineM}
      FROM line x ${rangeDaysJoin(rs.values)}
      GROUP BY r.k`,
        Prisma.sql`
      SELECT 'retq', 'sy', 'range', r.k::text, ${retQ}
      FROM ${retPaid} x ${rangeDaysJoin(rs.values)}
      GROUP BY r.k`,
      );
    }
    const rows = await this.q<(AggRow & { src: string; win: string })[]>(
      Prisma.sql`
      WITH ${await this.baseCtes(q, anyDate, { ledger: true, returns: true })}
      ${Prisma.join(parts, ' UNION ALL ')}`,
    );
    const pickRows = (src: string, win: string) =>
      rows.filter((r) => r.src === src && r.win === win);
    const byKey = (src: string) =>
      new Map(
        pickRows(src, 'sy').map((r) => [String(r.key), this.num(r)] as const),
      );
    // Sản lượng thuần: SL dòng có tiền − SL trả lại (cùng chiều / khoá; khoá chỉ có hàng trả
    // vẫn hiện với SL âm để cộng các khoá = thẻ).
    const subtract = (
      target: Map<string | null, LineAgg>,
      ret: Map<string | null, LineAgg>,
    ) => {
      for (const [key, v] of ret) {
        const t = target.get(key);
        if (t) t.quantity -= v.quantity;
        else target.set(key, { ...this.zero(), quantity: -v.quantity });
      }
    };
    const lineCur = this.toDimMap<LineAgg>(pickRows('line', 'cur'));
    for (const [dim, ret] of this.toDimMap<LineAgg>(pickRows('retq', 'cur'))) {
      if (!lineCur.has(dim)) lineCur.set(dim, new Map());
      subtract(lineCur.get(dim)!, ret);
    }
    const lineCmp = this.num(pickRows('line', 'cmp')[0]) as LineAgg;
    lineCmp.quantity -= this.num(pickRows('retq', 'cmp')[0]).quantity;
    const lineSy = byKey('line') as Map<string | null, LineAgg>;
    subtract(lineSy, byKey('retq') as Map<string | null, LineAgg>);
    return {
      invCur: this.toDimMap<InvAgg>(pickRows('inv', 'cur')),
      lineCur,
      invCmp: this.num(pickRows('inv', 'cmp')[0]) as InvAgg,
      lineCmp,
      invSy: byKey('inv') as Map<string, InvAgg>,
      lineSy: lineSy as Map<string, LineAgg>,
      free: {
        cur: this.num(pickRows('free', 'cur')[0]).quantity,
        cmp: this.num(pickRows('free', 'cmp')[0]).quantity,
      },
      deduct: {
        discCur: this.num(pickRows('disc', 'cur')[0]).amount,
        discCmp: this.num(pickRows('disc', 'cmp')[0]).amount,
        retCur: this.num(pickRows('ret', 'cur')[0]).amount,
        retCmp: this.num(pickRows('ret', 'cmp')[0]).amount,
      },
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
