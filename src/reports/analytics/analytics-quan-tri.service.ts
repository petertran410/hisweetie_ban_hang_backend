import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AnalyticsPrismaService } from './analytics-prisma.service';
import {
  ANALYTICS_STATEMENT_TIMEOUT,
  AnalyticsReportsService,
  rangeDaysJoin,
  notExcludedSeller,
  OTHER_TEAM_NAME,
  productMultiConds,
} from '../analytics-reports.service';
import { AnalyticsBusinessQueryDto, SaleChannelGroup } from '../dto';
import {
  CALENDAR_START,
  CurrentPeriod,
  IsoDate,
  compareWindow,
  currentPeriod,
  daxDate,
  edate,
  parts,
  todayVn,
} from './analytics-period';
import {
  QtExclusionDto,
  QtExclusionUpdateDto,
  QtMetric,
  QtProfitQueryDto,
  QtQueryDto,
} from './analytics-quan-tri.dto';

// ═══════════════════════════════════════════════════════════════════════════
// Báo cáo Phân tích › Quản Trị — thay report Power BI "Báo Cáo Quản Trị"
// (dataset_sale, layout cũ). Cách tính chép Power BI:
//   • Filter toàn report: ngành hàng ∈ (Hàng OEM, Hàng thương hiệu, Hàng thương mại);
//     khách không thuộc danh sách loại trừ (is_include_from_report = 1, hoá đơn
//     không có khách cũng bị loại); người bán có trong bảng nhân viên (MỌI nhân
//     viên, không chỉ team sale); kênh bán có trong danh sách kênh.
//   • Vì filter ngành hàng nằm trên dim_product nên ISFILTERED(dim_product) luôn
//     đúng → mọi switch_* dùng số cấp DÒNG HÀNG (Revenue Detail, net_detail_profit,
//     product_margin). Số cấp hoá đơn chỉ còn ở AOV / ARPC / AOC / Revenue / khách.
//   • Giá vốn = số lượng × dim_product[cost_price] = MAX(inventories.cost) của mã
//     hàng (giá vốn HIỆN TẠI, không theo ngày bán). Cột invoice_detail[cost_price]
//     mà measure cost_amount gọi không còn trong model Power BI (measure đang lỗi).
//   • Trả hàng (net_profit, _margin, P&L): Power BI cộng TOÀN BỘ phiếu trả (bảng
//     return không nối ngày / khách / nhân viên) và giá vốn trả hàng lỗi. Ở đây
//     tính phiếu trả trong kỳ (ngày tạo phiếu), gắn nhân viên / khách theo hoá đơn
//     gốc (không có hoá đơn → người tạo phiếu, khách trên phiếu).
//   • Gộp hoá đơn hệ thống cũ (data_lake) như Kinh Doanh (quyết định 3).
// ═══════════════════════════════════════════════════════════════════════════

export const QT_PRODUCT_TYPES = [
  'Hàng OEM',
  'Hàng thương hiệu',
  'Hàng thương mại',
];
/** Top 10 Bán Chạy (trang Sản Phẩm) chỉ lấy 2 ngành này. */
const TOP10_PRODUCT_TYPES = ['Hàng thương hiệu', 'Hàng thương mại'];
/** dim_customer_type */
export const QT_CUSTOMER_TYPES = ['Khách buôn', 'Khách lẻ', 'Khách chuỗi'];
const BUON = 'Khách buôn';
export const CUSTOMER_STATUSES = [
  'New Customer',
  'Repeat Customer',
  'Reacquired Customer',
] as const;
/** Số khách của "Top 20 Khách Đem Lại Lợi Nhuận Cao Nhất" / "Mua Nhiều Nhưng Biên Mỏng". */
const TOP_CUSTOMERS = 20;
const VIP_LABEL = 'Chiến Lược';
const NORMAL_LABEL = 'Bình Thường';

// ─── Bộ tổng hợp chung ─────────────────────────────────────────────────────
/** retq: dòng trả có tiền theo khuôn qline — chỉ góp Sản lượng (âm), tự sinh kèm mỗi spec 'line'. */
type Src = 'line' | 'inv' | 'ret' | 'retl' | 'retq';
interface Spec {
  dim: string;
  src: Src;
  /** Khoá nhóm (tối đa 6) — trả về dạng text. */
  keys?: Prisma.Sql[];
  where?: Prisma.Sql;
  /** JOIN thêm sau "FROM <src> x" (vd khoảng ngày năm trước). */
  join?: Prisma.Sql;
  /** Tính thêm các cột *_all (bỏ mọi lọc sản phẩm — ALL(dim_product)). */
  all?: boolean;
  /** Đếm số đơn / số khách cấp dòng (COUNT DISTINCT — chậm, chỉ bật khi cần). */
  counts?: boolean;
}
const MAX_KEYS = 6;
const COLS = [
  'amount', // Revenue Detail
  'orders', // Total Orders in Detail
  'customers', // active_customer_in_detail
  'quantity', // Total Quantity
  'cost', // cost_amount
  'disc', // discount_product
  'before_disc', // revenue_detail_before_discount
  'disc_alloc', // giảm giá hoá đơn chia về dòng hàng (sổ bán hàng)
  'amount_all',
  'cost_all',
  'orders_all',
  'customers_all',
  'quantity_all',
  // Mọi mặt hàng (bỏ qua bộ lọc sản phẩm) — mẫu số "% đóng góp lợi nhuận", cùng công thức netProfit.
  'disc_alloc_all',
  'ret_cost_all',
  'ret_detail_all',
  'revenue', // Revenue (cấp hoá đơn)
  'inv_orders', // Total Orders
  'inv_customers', // Active Customer
  'inv_discount', // discount_invoice
  'new_customers', // New Customer
  'new_revenue', // revenue_new_customer
  'ret_amount', // return_amount
  'ret_cost', // cost_return_detail_amount
  'ret_detail', // return_detail_amount
  'qty_free', // SL dòng 0 đồng (hàng tặng, giảm 100%…)
  'ret_qty_free', // SL trả lại của dòng trả 0 đồng
] as const;
type Col = (typeof COLS)[number];
export type QtAgg = Record<Col, number>;

interface AggOut {
  dim: string;
  keys: (string | null)[];
  v: QtAgg;
}

const zeroAgg = (): QtAgg =>
  Object.fromEntries(COLS.map((c) => [c, 0])) as QtAgg;

class AggResult {
  private map = new Map<string, AggOut>();
  constructor(rows: Record<string, unknown>[]) {
    for (const r of rows) {
      const keys: (string | null)[] = [];
      for (let i = 1; i <= MAX_KEYS; i++) {
        // Khoá luôn được SELECT dạng ::text.
        const k = r[`k${i}`] as string | null | undefined;
        keys.push(k ?? null);
      }
      while (keys.length && keys[keys.length - 1] === null) keys.pop();
      const dim = String(r.dim);
      const id = this.id(dim, keys);
      let out = this.map.get(id);
      if (!out) {
        out = { dim, keys, v: zeroAgg() };
        this.map.set(id, out);
      }
      for (const c of COLS) out.v[c] += Number(r[c] ?? 0);
    }
  }
  private id(dim: string, keys: (string | null)[]) {
    return JSON.stringify([dim, ...keys]);
  }
  /** Số của 1 nhóm (0 nếu không có). Khoá null ở cuối có thể bỏ. */
  get(dim: string, ...keys: (string | null)[]): QtAgg {
    const k = [...keys];
    while (k.length && k[k.length - 1] === null) k.pop();
    return this.map.get(this.id(dim, k))?.v ?? zeroAgg();
  }
  list(dim: string): AggOut[] {
    return [...this.map.values()].filter((o) => o.dim === dim);
  }
}

// ─── Kiểu dữ liệu trả về ───────────────────────────────────────────────────
export interface QtMetricValues {
  amount: number; // Doanh số (Revenue Detail)
  orders: number;
  customers: number;
  quantity: number;
  profit: number; // net_detail_profit = Revenue Detail - cost_amount
  margin: number | null; // product_margin
}
export interface QtRow extends QtMetricValues {
  key: string | null;
}
export interface QtCard {
  current: number | null;
  previous: number | null;
  growth: number | null;
}

interface QtFilter {
  saleTeamId?: number;
  customerType?: string;
  parentName?: string;
  customerGroupId?: number;
  region?: string;
  channel?: SaleChannelGroup;
  productTypes?: string[];
  excludeInternal?: boolean;
  visualProductGroup?: string;
  productGroup?: string;
  productType?: string;
  category?: string;
  origin?: string;
  brand?: string;
  productCode?: string;
  /** Chọn nhiều: thương hiệu / danh mục / mã hàng. */
  brands?: string[];
  categories?: string[];
  productCodes?: string[];
}

interface CteOpts {
  returns?: boolean;
  /** Cột trạng thái khách (Is New Customer This Month, Customer_Status). */
  status?: boolean;
  /** Tỉnh/thành của khách. */
  province?: boolean;
}

@Injectable()
export class AnalyticsQuanTriService {
  constructor(
    private prisma: AnalyticsPrismaService,
    private base: AnalyticsReportsService,
  ) {}

  // ═════════════════════════════════════════════════════════════════════════
  // Trang Tổng Quan
  // ═════════════════════════════════════════════════════════════════════════
  async getOverview(q: QtQueryDto) {
    const axis = q.axis ?? 'month';
    const updatedAt = new Date().toISOString();
    const period = this.period(q);
    if (!period) {
      return {
        period: null,
        compareLabel: null,
        compareRange: null,
        axis,
        updatedAt,
        cards: null,
        charts: null,
      };
    }
    const cmp = compareWindow(period);
    const cur = this.base.periodCond(period);
    const cmpCond = this.between(cmp.from, cmp.to);
    const sy = this.yearRanges(this.base.sameYearRanges(period, q.year, axis));
    const axisExpr = this.base.axisExpr(axis);
    const metric: QtMetric = q.metric ?? 'amount';
    const counts = this.needCounts(metric);

    const r = await this.run(
      this.filter(q),
      this.anyOf([cur, cmpCond, sy?.cond]),
      [
        ...this.at(this.totalSpecs('total'), cur),
        ...this.at(this.totalSpecs('cmp'), cmpCond),
        ...this.at(
          [
            {
              dim: 'year',
              src: 'line',
              counts,
              keys: [Prisma.sql`extract(year FROM x.d)::int`],
            },
            { dim: 'period', src: 'line', counts, keys: [axisExpr] },
            {
              dim: 'vip',
              src: 'line',
              counts,
              keys: [Prisma.sql`x.parent_name`],
              where: Prisma.sql`x.is_vip AND lower(COALESCE(x.customer_type, '')) = lower(${BUON})`,
            },
            {
              dim: 'ctype',
              src: 'line',
              counts,
              keys: [Prisma.sql`x.customer_type`],
            },
            {
              dim: 'ptype',
              src: 'line',
              counts,
              keys: [Prisma.sql`x.product_type`],
            },
            { dim: 'brand', src: 'line', counts, keys: [Prisma.sql`x.brand`] },
            {
              dim: 'category',
              src: 'line',
              counts,
              keys: [Prisma.sql`x.category`],
            },
          ],
          cur,
        ),
        ...(sy
          ? [
              {
                dim: 'sy',
                src: 'line' as const,
                counts,
                keys: [sy.key],
                join: sy.join,
              },
            ]
          : []),
      ],
    );

    const rows = (dim: string) =>
      r.list(dim).map((o) => this.row(o.keys[0] ?? null, o.v));
    // Năm trước chưa có dữ liệu → null (như Kinh Doanh › Tổng Quan).
    const noPrev = await this.base.noPreviousKeys(
      this.base.sameYearRanges(period, q.year, axis),
    );
    return {
      ...this.head(q, period),
      compareLabel: cmp.label,
      compareRange: { from: cmp.from, to: cmp.to },
      axis,
      metric,
      updatedAt,
      cards: this.growthCards(r.get('total'), r.get('cmp'), true),
      charts: {
        byYear: rows('year').sort((a, b) => Number(a.key) - Number(b.key)),
        byPeriod: this.base.axisKeys(period, q.year, axis).map((k) => ({
          key: k,
          label: this.base.axisLabel(axis, Number(k)),
          current: this.row(k, r.get('period', k)),
          previous: noPrev.has(k) ? null : this.row(k, r.get('sy', k)),
        })),
        byVipWholesale: rows('vip').filter((x) => x.key !== null),
        byCustomerType: rows('ctype'),
        byProductType: rows('ptype'),
        byBrand: rows('brand'),
        byCategory: rows('category'),
      },
    };
  }

  // ═════════════════════════════════════════════════════════════════════════
  // Trang Lợi Nhuận (các bookmark của Power BI)
  // ═════════════════════════════════════════════════════════════════════════
  async getProfit(q: QtProfitQueryDto) {
    const view = q.view ?? 'team';
    const updatedAt = new Date().toISOString();
    const period = this.period(q);
    if (!period) return { view, period: null, updatedAt };
    const f = this.filter(q);
    const date = this.base.periodCond(period);
    const head = { view, ...this.head(q, period), updatedAt };

    if (view === 'team') {
      // Bookmark "Nhóm Bán": Báo cáo kết quả kinh doanh (pl_value) theo nhóm bán.
      const team = Prisma.sql`x.team_name`;
      const r = await this.run(f, date, [
        ...this.totalSpecs('total'),
        ...this.totalSpecs('team').map((s) => ({ ...s, keys: [team] })),
      ]);
      const teams = r
        .list('team')
        .map((o) => o.keys[0])
        .filter((k): k is string => k !== null)
        .sort((a, b) => a.localeCompare(b, 'vi'));
      return {
        ...head,
        teams: teams.map((name) => this.plColumn(name, r.get('team', name))),
        total: this.plColumn(null, r.get('total')),
      };
    }

    if (view === 'customer') {
      // Bookmark "Khách Hàng Key".
      const parent = Prisma.sql`x.parent_name`;
      const vipKey = Prisma.sql`CASE WHEN x.is_vip THEN ${VIP_LABEL} ELSE ${NORMAL_LABEL} END`;
      const inTop = Prisma.sql`x.parent_name IN (SELECT parent_name FROM qtop)`;
      const r = await this.run(
        f,
        date,
        [
          ...this.totalSpecs('parent')
            .filter((s) => s.src !== 'inv')
            .map((s) => ({ ...s, keys: [parent] })),
          {
            dim: 'parentVip',
            src: 'inv',
            keys: [parent],
            where: Prisma.sql`x.is_vip`,
          },
          ...this.totalSpecs('vip')
            .filter((s) => s.src !== 'inv')
            .map((s) => ({ ...s, keys: [vipKey] })),
          {
            dim: 'cat',
            src: 'line',
            keys: [parent, Prisma.sql`x.category`],
            where: inTop,
          },
          {
            dim: 'prod',
            src: 'line',
            keys: [parent, Prisma.sql`x.product_name`],
            where: inTop,
          },
        ],
        {
          // Top 20 khách cha theo net_profit (lọc cho 2 biểu đồ "Họ thường mua …").
          extra: Prisma.sql`,
          qtop AS (
            SELECT parent_name FROM (
              SELECT u.parent_name, SUM(u.v) AS v FROM (
                SELECT x.parent_name, CASE WHEN x.ok THEN x.sub_total - x.disc_alloc - x.cost ELSE 0 END AS v
                FROM qline x WHERE x.inp
                UNION ALL SELECT x.parent_name, -x.amount FROM qretx x
                UNION ALL SELECT x.parent_name, x.cost FROM qretl x WHERE x.inp
              ) u WHERE u.parent_name IS NOT NULL GROUP BY u.parent_name
            ) t ORDER BY t.v DESC, t.parent_name LIMIT ${TOP_CUSTOMERS}
          )`,
        },
      );
      const vipParents = new Set(r.list('parentVip').map((o) => o.keys[0]));
      const parents = r
        .list('parent')
        .filter((o) => o.keys[0] !== null)
        .map((o) => ({
          name: o.keys[0] as string,
          isVip: vipParents.has(o.keys[0]),
          amount: o.v.amount,
          netProfit: this.netProfit(o.v),
          margin: this.netMargin(o.v),
        }));
      const byName = (a: { name: string }, b: { name: string }) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
      const topProfit = [...parents]
        .sort((a, b) => b.netProfit - a.netProfit || byName(a, b))
        .slice(0, TOP_CUSTOMERS);
      // "Khách Mua Nhiều Nhưng Biên Lợi Nhuận Mỏng": top 20 theo doanh số, biên tăng dần.
      const thinMargin = [...parents]
        .sort((a, b) => b.amount - a.amount || byName(a, b))
        .slice(0, TOP_CUSTOMERS)
        .sort((a, b) => (a.margin ?? 0) - (b.margin ?? 0));
      const pairs = (dim: string) =>
        r
          .list(dim)
          .filter((o) => o.v.quantity !== 0)
          .map((o) => ({
            parent: o.keys[0] ?? '',
            name: o.keys[1] ?? null,
            quantity: o.v.quantity,
          }));
      return {
        ...head,
        byVip: [VIP_LABEL, NORMAL_LABEL].map((k) => ({
          key: k,
          netProfit: this.netProfit(r.get('vip', k)),
        })),
        topProfit,
        thinMargin,
        categoryMix: pairs('cat'),
        productMix: pairs('prod'),
      };
    }

    if (view === 'product') {
      // Bookmark "Hàng Hóa" + cây lợi nhuận + "BC Chi Tiết Hàng Hóa".
      // Mỗi nhóm có thêm dòng trả (retl, cùng khoá) → lợi nhuận trừ hàng trả của đúng mặt hàng,
      // cộng lại khớp lợi nhuận gộp ở "Nhóm Bán". retl theo khoá lọc x.inp để mặt hàng ngoài bộ
      // lọc không sinh dòng rỗng.
      const prodKeys = [
        Prisma.sql`x.product_code`,
        Prisma.sql`x.product_name`,
        Prisma.sql`x.product_type`,
        Prisma.sql`x.origin`,
        Prisma.sql`x.category`,
        Prisma.sql`x.group2026`,
      ];
      const typeKeys = [
        Prisma.sql`x.product_code`,
        Prisma.sql`x.customer_type`,
      ];
      const inp = Prisma.sql`x.inp`;
      const r = await this.run(f, date, [
        { dim: 'total', src: 'line', all: true },
        { dim: 'total', src: 'retl', all: true },
        { dim: 'prod', src: 'line', keys: prodKeys },
        { dim: 'prod', src: 'retl', keys: prodKeys, where: inp },
        { dim: 'prodType', src: 'line', keys: typeKeys },
        { dim: 'prodType', src: 'retl', keys: typeKeys, where: inp },
      ]);
      const total = r.get('total');
      const byType = new Map<
        string,
        Record<string, { amount: number; profit: number }>
      >();
      for (const o of r.list('prodType')) {
        const t = o.keys[1];
        if (!t) continue;
        const code = o.keys[0] ?? '';
        const m = byType.get(code) ?? {};
        m[t] = { amount: o.v.amount, profit: this.netProfit(o.v) };
        byType.set(code, m);
      }
      return {
        ...head,
        /** Lợi nhuận mọi mặt hàng (ALL(dim_product)) — mẫu số contribute_profit_by_product. */
        allProductsProfit: this.netProfitAll(total),
        total: this.detailValues(total),
        products: r
          .list('prod')
          .map((o) => ({
            code: o.keys[0],
            name: o.keys[1],
            productType: o.keys[2],
            origin: o.keys[3],
            category: o.keys[4],
            productGroup: o.keys[5],
            ...this.detailValues(o.v),
            byCustomerType: byType.get(o.keys[0] ?? '') ?? {},
          }))
          .sort((a, b) => b.profit - a.profit),
      };
    }

    // "BC Chi Tiết Khách Hàng": Chiến Lược (is_customer_key = 1) › loại khách › khách cha.
    // Kèm dòng trả (retl) cùng khoá → lợi nhuận trừ hàng trả như "Khách Hàng Key".
    const custKeys = [Prisma.sql`x.customer_type`, Prisma.sql`x.parent_name`];
    const vip = Prisma.sql`x.is_vip`;
    const r = await this.run(f, date, [
      { dim: 'cust', src: 'line', keys: custKeys, where: vip, all: true },
      { dim: 'cust', src: 'retl', keys: custKeys, where: vip, all: true },
    ]);
    return {
      ...head,
      rows: r
        .list('cust')
        .map((o) => ({
          customerType: o.keys[0],
          parentName: o.keys[1],
          ...this.detailValues(o.v),
          allProductsProfit: this.netProfitAll(o.v),
        }))
        .filter((x) => x.amount !== 0 || x.quantity !== 0)
        .sort((a, b) => b.amount - a.amount),
    };
  }

  // ═════════════════════════════════════════════════════════════════════════
  // Trang Khách Hàng
  // ═════════════════════════════════════════════════════════════════════════
  async getCustomers(q: QtQueryDto) {
    const metric: QtMetric = q.metric ?? 'amount';
    const updatedAt = new Date().toISOString();
    const period = this.period(q);
    if (!period) return { period: null, metric, updatedAt };
    const cur = this.base.periodCond(period);
    const pivot = this.monthPivot(period);
    const month = Prisma.sql`extract(month FROM x.d)::int`;
    const ctype = Prisma.sql`x.customer_type`;
    // Visual Power BI lọc NOT dim_customers[customer_group] IN (null) (= loại khách).
    const typed = Prisma.sql`x.customer_type IS NOT NULL`;
    const curTyped = Prisma.sql`${cur} AND ${typed}`;
    const counts = this.needCounts(metric);

    const r = await this.run(
      this.filter(q),
      this.anyOf([cur, pivot.cond]),
      [
        { dim: 'total', src: 'inv', where: cur },
        ...this.at(this.totalSpecs('typedTotal'), curTyped),
        ...this.at(
          this.totalSpecs('type').map((s) => ({ ...s, keys: [ctype] })),
          curTyped,
        ),
        { dim: 'monthType', src: 'inv', keys: [month, ctype], where: curTyped },
        {
          dim: 'monthStatus',
          src: 'inv',
          keys: [month, Prisma.sql`x.cstatus`],
          where: curTyped,
        },
        {
          dim: 'typeRegion',
          src: 'line',
          counts,
          keys: [ctype, Prisma.sql`x.region`],
          where: curTyped,
        },
        {
          dim: 'region',
          src: 'line',
          counts,
          keys: [Prisma.sql`x.region`],
          where: cur,
        },
        {
          dim: 'province',
          src: 'inv',
          keys: [Prisma.sql`x.province`],
          where: Prisma.sql`${cur} AND x.province IS NOT NULL`,
        },
        {
          dim: 'cell',
          src: 'line',
          keys: [
            ctype,
            Prisma.sql`x.customer_code`,
            Prisma.sql`x.customer_name`,
            pivot.key,
          ],
          where: typed,
          join: pivot.join,
          counts,
        },
        {
          dim: 'typeMonth',
          src: 'line',
          counts,
          keys: [ctype, pivot.key],
          where: typed,
          join: pivot.join,
        },
        {
          dim: 'month',
          src: 'line',
          counts,
          keys: [pivot.key],
          where: typed,
          join: pivot.join,
        },
      ],
      { status: true, province: true },
    );

    const t = r.get('total');
    const pick = (v: QtAgg) => this.metricOf(v, metric);
    return {
      ...this.head(q, period),
      metric,
      updatedAt,
      cards: {
        activeCustomers: t.inv_customers,
        newCustomers: t.new_customers,
        newCustomerRevenue: t.new_revenue,
        aov: this.div(t.revenue, t.inv_orders),
        arpc: this.div(t.revenue, t.inv_customers),
      },
      byMonthType: r.list('monthType').map((o) => ({
        month: Number(o.keys[0]),
        key: o.keys[1],
        value: o.v.inv_customers,
      })),
      byMonthStatus: r.list('monthStatus').map((o) => ({
        month: Number(o.keys[0]),
        key: o.keys[1],
        value: o.v.inv_customers,
      })),
      byType: QT_CUSTOMER_TYPES.map((k) => ({
        key: k,
        ...this.customerTypeValues(r.get('type', k)),
      })),
      byTypeTotal: this.customerTypeValues(r.get('typedTotal')),
      byTypeRegion: r.list('typeRegion').map((o) => ({
        customerType: o.keys[0],
        region: o.keys[1],
        value: pick(o.v),
      })),
      byRegion: r.list('region').map((o) => ({
        key: o.keys[0],
        value: pick(o.v),
      })),
      byProvince: r
        .list('province')
        .map((o) => ({ key: o.keys[0], value: o.v.revenue }))
        .sort((a, b) => b.value - a.value),
      pivot: {
        months: pivot.months,
        ...this.pivotRows(r.list('cell'), pivot.months, pick),
        typeMonths: r.list('typeMonth').map((o) => ({
          customerType: o.keys[0],
          k: o.keys[1],
          value: pick(o.v),
        })),
        monthTotals: r.list('month').map((o) => ({
          k: o.keys[0],
          value: pick(o.v),
        })),
      },
    };
  }

  // ═════════════════════════════════════════════════════════════════════════
  // Trang Sản Phẩm
  // ═════════════════════════════════════════════════════════════════════════
  async getProducts(q: QtQueryDto) {
    const metric: QtMetric = q.metric ?? 'amount';
    const axis = q.axis ?? 'day';
    const updatedAt = new Date().toISOString();
    const period = this.period(q);
    if (!period) return { period: null, metric, axis, updatedAt };
    const cmp = compareWindow(period);
    const cur = this.base.periodCond(period);
    const cmpCond = this.between(cmp.from, cmp.to);
    const pivot = this.monthPivot(period);
    const cat = Prisma.sql`x.category`;
    const counts = this.needCounts(metric);

    const [r, plan] = await Promise.all([
      this.run(this.filter(q), this.anyOf([cur, cmpCond, pivot.cond]), [
        ...this.at(this.totalSpecs('total'), cur),
        ...this.at(this.totalSpecs('cmp'), cmpCond),
        {
          dim: 'period',
          src: 'line',
          counts,
          keys: [this.base.axisExpr(axis)],
          where: cur,
        },
        {
          dim: 'top',
          src: 'line',
          counts,
          keys: [Prisma.sql`x.product_code`, Prisma.sql`x.product_name`],
          where: Prisma.sql`${cur} AND lower(COALESCE(x.product_type, '')) IN (${Prisma.join(
            TOP10_PRODUCT_TYPES.map((t) => t.toLowerCase()),
          )})`,
        },
        {
          dim: 'cell',
          src: 'line',
          keys: [
            cat,
            Prisma.sql`x.product_code`,
            Prisma.sql`x.product_name`,
            pivot.key,
          ],
          join: pivot.join,
          counts,
        },
        {
          dim: 'catMonth',
          src: 'line',
          counts,
          keys: [cat, pivot.key],
          join: pivot.join,
        },
        {
          dim: 'month',
          src: 'line',
          counts,
          keys: [pivot.key],
          all: true,
          join: pivot.join,
        },
        {
          dim: 'rowTotal',
          src: 'line',
          counts,
          keys: [cat, Prisma.sql`x.product_code`],
          where: cur,
        },
        { dim: 'catTotal', src: 'line', counts, keys: [cat], where: cur },
        { dim: 'grand', src: 'line', counts, where: cur, all: true },
      ]),
      this.cumulativeTarget(period),
    ]);
    const c = r.get('total');
    const pick = (v: QtAgg) => this.metricOf(v, metric);
    const pickAll = (v: QtAgg) => this.metricOfAll(v, metric);

    return {
      ...this.head(q, period),
      compareLabel: cmp.label,
      compareRange: { from: cmp.from, to: cmp.to },
      metric,
      axis,
      updatedAt,
      cards: {
        ...this.growthCards(c, r.get('cmp')),
        /** Thẻ "Doanh Thu Thuần" = switch_dynamics_metrics theo chỉ số đang chọn. */
        metricValue: pick(c),
        /** Thẻ "Biên Lợi Nhuận" trang này dùng _margin (có trừ trả hàng). */
        netMargin: this.netMargin(c),
        /** subtitle_revenue_actual_target: Revenue / chỉ tiêu luỹ kế tới tháng cuối kỳ. */
        target: {
          revenue: c.revenue,
          plan,
          rate: plan ? c.revenue / plan : null,
        },
      },
      trend: this.base.axisKeys(period, q.year, axis).map((k) => ({
        key: k,
        label: this.base.axisLabel(axis, Number(k)),
        ...this.metrics(r.get('period', k)),
      })),
      products: r.list('top').map((o) => ({
        code: o.keys[0],
        name: o.keys[1],
        ...this.metrics(o.v),
      })),
      pivot: {
        months: pivot.months,
        ...this.pivotRows(r.list('cell'), pivot.months, pick),
        categoryMonths: r.list('catMonth').map((o) => ({
          category: o.keys[0],
          k: o.keys[1],
          value: pick(o.v),
        })),
        monthTotals: r.list('month').map((o) => ({
          k: o.keys[0],
          value: pick(o.v),
          all: pickAll(o.v),
        })),
        rowTotals: r.list('rowTotal').map((o) => ({
          category: o.keys[0],
          code: o.keys[1],
          value: pick(o.v),
        })),
        categoryTotals: r.list('catTotal').map((o) => ({
          category: o.keys[0],
          value: pick(o.v),
        })),
        grandTotal: {
          value: pick(r.get('grand')),
          all: pickAll(r.get('grand')),
        },
      },
    };
  }
  // ═════════════════════════════════════════════════════════════════════════
  // Danh sách cho bộ lọc
  // ═════════════════════════════════════════════════════════════════════════
  async getFilterOptions() {
    const lake = await this.base.dataLakeReady();
    const thisYear = parts(todayVn()).y;
    const years: number[] = [];
    for (let y = parts(CALENDAR_START).y; y <= thisYear; y++) years.push(y);
    const typesLower = QT_PRODUCT_TYPES.map((t) => t.toLowerCase());
    const since = daxDate(thisYear - 1, 1, 1);
    const oldCustomers = lake
      ? Prisma.sql`UNION SELECT o."customerCode" FROM data_lake.invoice o
                   WHERE (o."purchaseDate" + interval '7 hour')::date >= ${since}::date`
      : Prisma.empty;

    const [teams, products, parents, channels] = await Promise.all([
      this.prisma.$queryRaw<{ id: number; name: string }[]>`
        SELECT id, name FROM analytics_sale_teams ORDER BY name`,
      this.prisma.$queryRaw<
        {
          code: string;
          name: string;
          product_type: string;
          origin: string | null;
          category: string | null;
          brand: string | null;
          group2026: string;
        }[]
      >`
        WITH ${this.base.prodCte()}
        SELECT DISTINCT ON (p.code) p.code, p.name, pr.product_type, p.middle_name AS origin,
               pr.category, pr.brand, pr.group2026
        FROM products p JOIN prod pr ON pr.code = p.code
        WHERE p."isActive" AND lower(pr.product_type) IN (${Prisma.join(typesLower)})
        ORDER BY p.code, p.id`,
      this.prisma.$queryRaw<
        { parent_name: string; customer_type: string | null; is_vip: boolean }[]
      >`
        WITH ${this.base.custCte(Prisma.sql`c."isActive" AND c.code IN (
          SELECT c2.code FROM invoices i JOIN customers c2 ON c2.id = i."customerId"
          WHERE i.status <> 2 AND (i."purchaseDate" + interval '7 hour')::date >= ${since}::date
          ${oldCustomers})`)}
        SELECT DISTINCT parent_name, customer_type, is_vip FROM cust WHERE parent_name IS NOT NULL`,
      this.prisma.$queryRaw<{ group_source: string }[]>`
        WITH ${this.base.saleChannelCte()} SELECT DISTINCT group_source FROM chan ORDER BY 1`,
    ]);

    const uniq = (list: (string | null | undefined)[]) =>
      [...new Set(list.filter((v): v is string => !!v))].sort((a, b) =>
        a.localeCompare(b, 'vi'),
      );
    const vipParents = (types: string[]) =>
      uniq(
        parents
          .filter(
            (p) =>
              p.is_vip && types.includes((p.customer_type ?? '').toLowerCase()),
          )
          .map((p) => p.parent_name),
      );

    return {
      years,
      saleTeams: [
        ...teams.map((t) => ({ id: t.id, name: t.name })),
        { id: 0, name: OTHER_TEAM_NAME },
      ],
      customerTypes: QT_CUSTOMER_TYPES,
      groupSources: channels.map((c) => c.group_source),
      /** Tổng Quan: khách buôn VIP. */
      vipWholesaleParents: vipParents([BUON.toLowerCase()]),
      /** Khách Hàng: khách buôn + chuỗi VIP. */
      vipParents: vipParents(['khách buôn', 'khách chuỗi']),
      /** Lợi Nhuận: mọi khách cha có mua từ năm trước. */
      parents: uniq(parents.map((p) => p.parent_name)),
      productTypes: QT_PRODUCT_TYPES,
      productGroups: uniq(products.map((p) => p.group2026)),
      categories: uniq(products.map((p) => p.category)),
      origins: uniq(products.map((p) => p.origin)),
      brands: uniq(products.map((p) => p.brand)),
      products: products
        .map((p) => ({
          code: p.code,
          name: p.name,
          category: p.category,
          brand: p.brand,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'vi')),
    };
  }

  // ═════════════════════════════════════════════════════════════════════════
  // Cấu hình: khách / nhân viên không tính vào báo cáo
  // ═════════════════════════════════════════════════════════════════════════
  listExclusions() {
    return this.prisma.$queryRaw<
      {
        id: number;
        kind: string;
        code: string;
        note: string | null;
        isActive: boolean;
        label: string | null;
      }[]
    >`
      SELECT e.id, e.kind, e.code, e.note, e.is_active AS "isActive",
             CASE WHEN e.kind = 'customer' THEN c.name ELSE COALESCE(u.name, u.email) END AS label
      FROM analytics_management_exclusions e
      LEFT JOIN customers c ON e.kind = 'customer' AND c.code = e.code
      LEFT JOIN users u ON e.kind = 'seller' AND u.id::text = e.code
      ORDER BY e.kind, e.code`;
  }

  async createExclusion(dto: QtExclusionDto) {
    const code = dto.code.trim();
    if (dto.kind === 'seller' && !/^\d+$/.test(code)) {
      throw new BadRequestException('Mã nhân viên phải là id (số)');
    }
    const dup = await this.prisma.$queryRaw<{ id: number }[]>`
      SELECT id FROM analytics_management_exclusions WHERE kind = ${dto.kind} AND code = ${code}`;
    if (dup.length) throw new BadRequestException('Đã có trong danh sách');
    const rows = await this.prisma.$queryRaw<{ id: number }[]>`
      INSERT INTO analytics_management_exclusions (kind, code, note, is_active, created_at, updated_at)
      VALUES (${dto.kind}, ${code}, ${dto.note?.trim() || null}, ${dto.isActive ?? true}, now(), now())
      RETURNING id`;
    return { id: rows[0]?.id };
  }

  async updateExclusion(id: number, dto: QtExclusionUpdateDto) {
    const n = await this.prisma.$executeRaw`
      UPDATE analytics_management_exclusions
      SET note = CASE WHEN ${dto.note !== undefined} THEN ${dto.note?.trim() || null} ELSE note END,
          is_active = COALESCE(${dto.isActive ?? null}::boolean, is_active),
          updated_at = now()
      WHERE id = ${id}`;
    if (!n) throw new NotFoundException('Không tìm thấy');
    return { id };
  }

  async deleteExclusion(id: number) {
    const n = await this.prisma
      .$executeRaw`DELETE FROM analytics_management_exclusions WHERE id = ${id}`;
    if (!n) throw new NotFoundException('Không tìm thấy');
    return { id };
  }

  // ═════════════════════════════════════════════════════════════════════════
  // SQL
  // ═════════════════════════════════════════════════════════════════════════
  private filter(q: QtQueryDto): QtFilter {
    return {
      saleTeamId: q.saleTeamId,
      customerType: q.customerType,
      parentName: q.parentName,
      customerGroupId: q.customerGroupId,
      region: q.region,
      channel: (q.channel ?? q.groupSource) as SaleChannelGroup | undefined,
      productTypes: q.productTypes,
      excludeInternal: q.excludeInternal,
      visualProductGroup: q.visualProductGroup,
      productGroup: q.productGroup,
      productType: q.productType,
      category: q.category,
      origin: q.origin,
      brand: q.brand,
      productCode: q.productCode,
      brands: q.brands,
      categories: q.categories,
      productCodes: q.productCodes,
    };
  }

  /**
   * CTE: hoá đơn (qinvx), dòng hàng (qline), phiếu trả (qretx, qretl) dựng trên "sổ bán hàng"
   * chung (baseCtes ledger — cùng phạm vi với Kinh Doanh: mọi người bán trừ user loại trừ,
   * team 0 = "6.Khác", bỏ nội bộ / loại hàng / kênh là bộ lọc, giá vốn lúc bán, phiếu trả đã
   * nhận hàng). dateCond dùng alias x.d (ngày VN).
   * qline.inp = dòng thuộc bộ lọc sản phẩm (phạm vi loại hàng đã áp trong sổ); *_all bỏ bộ lọc này.
   */
  private async ctes(
    f: QtFilter,
    dateCond: Prisma.Sql,
    o: CteOpts,
  ): Promise<Prisma.Sql> {
    const lake = await this.base.dataLakeReady();
    const baseQ = {
      saleTeamId: f.saleTeamId,
      parentName: f.parentName,
      customerGroupId: f.customerGroupId,
      region: f.region,
      channel: f.channel,
      productTypes: f.productTypes,
      excludeInternal: f.excludeInternal,
    } as AnalyticsBusinessQueryDto;

    // Lịch sử mua (Is New Customer This Month, Customer_Status): mọi hoá đơn status <> 2,
    // bỏ người bán loại trừ (cố định + danh sách loại trừ), gồm hoá đơn cũ.
    const histSrc = Prisma.sql`
        SELECT c.code AS customer_code, (i."purchaseDate" + interval '7 hour')::date AS d
        FROM invoices i JOIN customers c ON c.id = i."customerId"
        WHERE i.status <> 2 AND ${notExcludedSeller(Prisma.raw('i."soldById"'))}
          AND COALESCE(i."soldById"::text, '') NOT IN (
            SELECT code FROM analytics_management_exclusions WHERE is_active AND kind = 'seller')
        ${
          lake
            ? Prisma.sql`UNION ALL
        SELECT o."customerCode", (o."purchaseDate" + interval '7 hour')::date
        FROM data_lake.invoice o WHERE o.status <> 2`
            : Prisma.empty
        }`;
    const base = await this.base.baseCtes(baseQ, dateCond, {
      ledger: true,
      returns: o.returns,
      extraCustomers: o.status
        ? Prisma.sql`SELECT h.customer_code FROM (${histSrc}) h`
        : undefined,
    });

    // Lọc thêm của Quản Trị trên hoá đơn / phiếu trả (alias a).
    const custCond = (a: string) =>
      f.customerType
        ? Prisma.sql`AND lower(COALESCE(${Prisma.raw(a)}.customer_type, '')) = lower(${f.customerType})`
        : Prisma.empty;

    // Bộ lọc sản phẩm (inp; pr = prod, pi = pinfo).
    const prodConds: Prisma.Sql[] = [];
    if (f.productType)
      prodConds.push(
        Prisma.sql`lower(pr.product_type) = lower(${f.productType})`,
      );
    if (f.category) prodConds.push(Prisma.sql`pr.category = ${f.category}`);
    if (f.origin) prodConds.push(Prisma.sql`pi.origin = ${f.origin}`);
    if (f.brand) prodConds.push(Prisma.sql`pr.brand = ${f.brand}`);
    if (f.productGroup)
      prodConds.push(Prisma.sql`pr.group2026 = ${f.productGroup}`);
    if (f.visualProductGroup)
      prodConds.push(Prisma.sql`pr.visual_group = ${f.visualProductGroup}`);
    if (f.productCode) prodConds.push(Prisma.sql`pr.code = ${f.productCode}`);
    prodConds.push(...productMultiConds(f, 'pr', 'pr.code'));
    const inp = prodConds.length
      ? Prisma.sql`COALESCE(${Prisma.join(prodConds, ' AND ')}, false)`
      : Prisma.sql`true`;

    const hist = o.status
      ? Prisma.sql`,
      hist_inv AS (${histSrc}),
      hist_pm AS (
        SELECT DISTINCT cu.parent_name, date_trunc('month', h.d)::date AS m
        FROM hist_inv h JOIN qcust cu ON cu.code = h.customer_code
      ),
      hist_first AS (
        SELECT parent_name, MIN(m) AS first_m FROM hist_pm GROUP BY parent_name
      )`
      : Prisma.empty;
    const statusCols = o.status
      ? Prisma.sql`,
          (date_trunc('month', x.d)::date = hf.first_m) AS is_new_cust,
          CASE
            WHEN date_trunc('month', x.d)::date = hf.first_m THEN 'New Customer'
            WHEN pp.m IS NOT NULL THEN 'Repeat Customer'
            ELSE 'Reacquired Customer'
          END AS cstatus`
      : Prisma.sql`, false AS is_new_cust`;
    const statusJoin = o.status
      ? Prisma.sql`LEFT JOIN hist_first hf ON hf.parent_name = x.parent_name
        LEFT JOIN hist_pm pp ON pp.parent_name = x.parent_name
          AND pp.m = (date_trunc('month', x.d) - interval '1 month')::date`
      : Prisma.empty;
    const provCte = o.province
      ? Prisma.sql`,
      qaddr_new AS (
        SELECT DISTINCT ON ("customerId") "customerId", "newCityName"
        FROM customer_addresses WHERE "newCityCode" IS NOT NULL
        ORDER BY "customerId", "updatedAt" DESC
      ),
      qaddr_old AS (
        SELECT DISTINCT ON ("customerId") "customerId", "cityName"
        FROM customer_addresses ORDER BY "customerId", "updatedAt" DESC
      ),
      qprov AS (
        SELECT c.code, COALESCE(na."newCityName", oa."cityName") AS province
        FROM customers c
        LEFT JOIN qaddr_new na ON na."customerId" = c.id
        LEFT JOIN qaddr_old oa ON oa."customerId" = c.id
        WHERE c.code IN (SELECT customer_code FROM invx)
      )`
      : Prisma.empty;
    const provCol = o.province
      ? Prisma.sql`, qp.province`
      : Prisma.sql`, NULL::text AS province`;
    const provJoin = o.province
      ? Prisma.sql`LEFT JOIN qprov qp ON qp.code = x.customer_code`
      : Prisma.empty;

    const retTail = o.returns
      ? Prisma.sql`,
      qretl AS (
        SELECT r.return_id AS id, r.return_code AS code, r.d, r.customer_code, r.product_code,
               r.team_id, r.team_name, r.channel AS group_source,
               r.parent_name, r.customer_type, r.is_vip, r.region,
               r.product_type, r.category, r.brand, r.group2026,
               pi.name AS product_name, pi.origin,
               r.amount AS sub_total, r.cost::float8 AS cost, r.quantity,
               ${inp} AS inp
        FROM ret_line r
        LEFT JOIN prod pr ON pr.code = r.product_code
        LEFT JOIN pinfo pi ON pi.code = r.product_code
        WHERE true ${custCond('r')}
      ),
      -- Dòng trả có tiền theo khuôn qline (alias x để dùng lại statusCols / statusJoin):
      -- không tiền, ok = false, qty_net âm.
      qretq AS (
        SELECT x.return_code AS code, x.d, false AS ok, x.customer_code, x.team_id, x.product_code
               ${statusCols},
               0::float8 AS quantity_r, 0::float8 AS sub_total, 0::float8 AS cost, 0::float8 AS disc,
               0::float8 AS disc_alloc, 0::float8 AS before_disc,
               ${inp} AS inp,
               x.parent_name, x.customer_type, x.is_vip, x.region, cu.customer_name,
               x.team_name, pr.product_type, pr.category, pr.brand, pr.group2026,
               pi.name AS product_name, pi.origin, (-x.quantity)::float8 AS qty_net
        FROM ret_line x
        LEFT JOIN prod pr ON pr.code = x.product_code
        LEFT JOIN pinfo pi ON pi.code = x.product_code
        LEFT JOIN qcust cu ON cu.code = x.customer_code
        ${statusJoin}
        WHERE x.amount <> 0 ${custCond('x')}
      ),
      qretx AS (
        SELECT id, code, d, customer_code, team_id, team_name, group_source,
               parent_name, customer_type, is_vip, region,
               SUM(sub_total)::float8 AS amount
        FROM qretl
        GROUP BY id, code, d, customer_code, team_id, team_name, group_source,
                 parent_name, customer_type, is_vip, region
      )`
      : Prisma.empty;

    return Prisma.sql`
      ${base},
      pinfo AS (
        SELECT DISTINCT ON (p.code) p.code, p.name, p.middle_name AS origin,
               COALESCE(p."basePrice", 0)::float8 AS base_price, p."isActive" AS is_active
        FROM products p ORDER BY p.code, p.id
      ),
      -- MATERIALIZED: tra quy tắc khách cha 1 lần / khách (không lặp theo từng hoá đơn)
      qcust AS MATERIALIZED (
        SELECT cu.*, c.name AS customer_name FROM cust cu JOIN customers c ON c.id = cu.id
      )
      ${hist}
      ${provCte},
      qinvx AS (
        SELECT x.id, x.code, x.d, x.total, x.discount, x.ok, x.customer_code, x.is_new,
               x.team_id, x.team_name, x.channel AS group_source,
               x.parent_name, x.customer_type, x.is_vip, x.region, cu.customer_name
               ${statusCols} ${provCol}
        FROM invx x
        LEFT JOIN qcust cu ON cu.code = x.customer_code
        ${statusJoin}
        ${provJoin}
        WHERE true ${custCond('x')}
      ),
      qline AS (
        SELECT l.code, l.d, l.ok, l.customer_code, l.team_id, l.product_code,
               ${o.status ? Prisma.sql`x.cstatus,` : Prisma.empty}
               ROUND(l.quantity)::float8 AS quantity_r,
               l.sub_total, l.cost, l.line_disc AS disc, l.disc_alloc,
               (CASE WHEN l.gross = 0
                          AND lower(COALESCE(pr.product_type, '')) IN (lower('Hàng thương hiệu'), lower('Hàng thương mại'))
                     THEN ROUND(l.quantity) * COALESCE(pi.base_price, 0) ELSE l.gross END)::float8 AS before_disc,
               ${inp} AS inp,
               x.parent_name, x.customer_type, x.is_vip, x.region, x.customer_name,
               x.team_name, pr.product_type, pr.category, pr.brand, pr.group2026,
               pi.name AS product_name, pi.origin
        FROM line_raw l
        JOIN qinvx x ON x.is_new = l.is_new AND x.code = l.code
        LEFT JOIN prod pr ON pr.code = l.product_code
        LEFT JOIN pinfo pi ON pi.code = l.product_code
      )
      ${retTail}`;
  }

  /** Các cột số của một spec (cột không thuộc nguồn = 0). */
  private specCols(s: Spec): Prisma.Sql {
    const z = Prisma.sql`0::float8`;
    const m: Record<Col, Prisma.Sql> = Object.fromEntries(
      COLS.map((c) => [c, z]),
    ) as Record<Col, Prisma.Sql>;
    const sum = (expr: string, cond?: string) =>
      Prisma.raw(
        `COALESCE(SUM(${expr})${cond ? ` FILTER (WHERE ${cond})` : ''}, 0)::float8`,
      );
    const cnt = (expr: string, cond: string) =>
      Prisma.raw(
        `COUNT(DISTINCT (${expr}) COLLATE "C") FILTER (WHERE ${cond})::float8`,
      );
    if (s.src === 'line') {
      m.amount = sum('x.sub_total', 'x.inp AND x.ok');
      if (s.counts) {
        m.orders = cnt('x.code', 'x.inp AND x.ok');
        m.customers = cnt('x.customer_code', 'x.inp AND x.ok');
      }
      // Sản lượng thuần: dòng có tiền (hàng tặng / 0 đồng ở qty_free); hàng trả trừ qua spec 'retq'.
      m.quantity = sum('x.quantity_r', 'x.inp AND x.ok AND x.sub_total <> 0');
      m.cost = sum('x.cost', 'x.inp AND x.ok');
      m.disc = sum('x.disc', 'x.inp AND x.ok');
      m.before_disc = sum('x.before_disc', 'x.inp AND x.ok');
      m.disc_alloc = sum('x.disc_alloc', 'x.inp AND x.ok');
      m.qty_free = sum('x.quantity_r', 'x.inp AND x.ok AND x.sub_total = 0');
      if (s.all) {
        m.amount_all = sum('x.sub_total', 'x.ok');
        m.cost_all = sum('x.cost', 'x.ok');
        m.disc_alloc_all = sum('x.disc_alloc', 'x.ok');
        if (s.counts) {
          m.orders_all = cnt('x.code', 'x.ok');
          m.customers_all = cnt('x.customer_code', 'x.ok');
        }
        m.quantity_all = sum('x.quantity_r', 'x.ok AND x.sub_total <> 0');
      }
    } else if (s.src === 'inv') {
      m.revenue = sum('x.total', 'x.ok');
      m.inv_orders = cnt('x.code', 'x.ok');
      m.inv_customers = cnt('x.parent_name', 'x.ok');
      m.inv_discount = sum('x.discount');
      m.new_customers = cnt('x.parent_name', 'x.is_new_cust');
      m.new_revenue = sum('x.total', 'x.ok AND x.is_new_cust');
    } else if (s.src === 'ret') {
      m.ret_amount = sum('x.amount');
    } else if (s.src === 'retq') {
      m.quantity = sum('x.qty_net', 'x.inp');
      if (s.all) m.quantity_all = sum('x.qty_net');
    } else {
      m.ret_cost = sum('x.cost', 'x.inp');
      m.ret_qty_free = sum('x.quantity', 'x.inp AND x.sub_total = 0');
      m.ret_detail = sum('x.sub_total', 'x.inp');
      if (s.all) {
        m.ret_cost_all = sum('x.cost');
        m.ret_detail_all = sum('x.sub_total');
      }
    }
    return Prisma.join(
      COLS.map((c) => Prisma.sql`${m[c]} AS ${Prisma.raw(c)}`),
      ', ',
    );
  }

  /** FROM … WHERE … chung của một spec. */
  private specFrom(s: Spec): Prisma.Sql {
    const from = {
      line: Prisma.sql`qline x`,
      inv: Prisma.sql`qinvx x`,
      ret: Prisma.sql`qretx x`,
      retl: Prisma.sql`qretl x`,
      retq: Prisma.sql`qretq x`,
    }[s.src];
    const conds: Prisma.Sql[] = [];
    if ((s.src === 'line' || s.src === 'retq') && !s.all)
      conds.push(Prisma.sql`x.inp`);
    if (s.where) conds.push(Prisma.sql`(${s.where})`);
    const where = conds.length
      ? Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}`
      : Prisma.empty;
    return Prisma.sql`${from} ${s.join ?? Prisma.empty} ${where}`;
  }

  private specSql(s: Spec): Prisma.Sql {
    const keys = s.keys ?? [];
    if (keys.length > MAX_KEYS) throw new Error('too many keys');
    const kcols = Array.from({ length: MAX_KEYS }, (_, i) =>
      keys[i]
        ? Prisma.sql`(${keys[i]})::text AS ${Prisma.raw(`k${i + 1}`)}`
        : Prisma.sql`NULL::text AS ${Prisma.raw(`k${i + 1}`)}`,
    );
    const groupBy = keys.length
      ? Prisma.sql`GROUP BY ${Prisma.raw(keys.map((_, i) => String(i + 2)).join(', '))}`
      : Prisma.empty;
    return Prisma.sql`(SELECT ${s.dim}::text AS dim, ${Prisma.join(kcols, ', ')}, ${this.specCols(s)}
      FROM ${this.specFrom(s)} ${groupBy})`;
  }

  /**
   * Nhiều spec cùng nguồn + cùng điều kiện, không đếm phân biệt → 1 lần quét với
   * GROUPING SETS (mỗi spec có cột khoá riêng; nhận diện spec bằng GROUPING()).
   */
  private groupSql(group: Spec[]): Prisma.Sql {
    const names = group.map((s, i) =>
      (s.keys ?? []).map((_, j) => `g${i}_${j}`),
    );
    const all = names.flat();
    const keyCols = group.flatMap((s, i) =>
      (s.keys ?? []).map(
        (k, j) => Prisma.sql`(${k})::text AS ${Prisma.raw(names[i][j])}`,
      ),
    );
    // GROUPING(c1..cn): bit = 1 khi cột không thuộc nhóm (cột đầu là bit cao nhất).
    const mask = (i: number) =>
      all.reduce(
        (m, c, idx) =>
          names[i].includes(c) ? m : m | (1 << (all.length - 1 - idx)),
        0,
      );
    const g = Prisma.raw(`GROUPING(${all.join(', ')})`);
    const dim = Prisma.sql`CASE ${g} ${Prisma.join(
      group.map((s, i) => Prisma.sql`WHEN ${mask(i)} THEN ${s.dim}::text`),
      ' ',
    )} END`;
    const kcols = Array.from({ length: MAX_KEYS }, (_, j) => {
      const whens = group
        .map((_, i) =>
          names[i][j]
            ? Prisma.sql`WHEN ${mask(i)} THEN ${Prisma.raw(names[i][j])}`
            : null,
        )
        .filter((w): w is Prisma.Sql => w !== null);
      return whens.length
        ? Prisma.sql`CASE ${g} ${Prisma.join(whens, ' ')} END AS ${Prisma.raw(`k${j + 1}`)}`
        : Prisma.sql`NULL::text AS ${Prisma.raw(`k${j + 1}`)}`;
    });
    const sets = Prisma.raw(names.map((n) => `(${n.join(', ')})`).join(', '));
    // OFFSET 0: không cho Postgres gộp subquery vào câu ngoài. Khi gộp, 2 spec có khoá cùng biểu
    // thức (vd. x.parent_name ở cả "danh mục" lẫn "mặt hàng") thành 1 cột GROUP BY và khoá đó bị
    // NULL ở nhóm sau (đã thử trên Postgres 17) → mất khách cha / mã hàng của spec thứ hai.
    return Prisma.sql`(SELECT ${dim} AS dim, ${Prisma.join(kcols, ', ')}, ${this.specCols(group[0])}
      FROM (SELECT x.*, ${Prisma.join(keyCols, ', ')} FROM ${this.specFrom(group[0])} OFFSET 0) x
      GROUP BY GROUPING SETS (${sets}))`;
  }

  /** Gom spec gộp được (cùng nguồn / điều kiện / JOIN, không COUNT DISTINCT). */
  private plan(specs: Spec[]): Prisma.Sql[] {
    const sig = (s: Spec) =>
      JSON.stringify([
        s.src,
        !!s.all,
        s.where?.sql ?? null,
        s.where?.values ?? null,
        s.join?.sql ?? null,
        s.join?.values ?? null,
      ]);
    const groups = new Map<string, Spec[]>();
    const out: Prisma.Sql[] = [];
    for (const s of specs) {
      // inv luôn có COUNT DISTINCT; spec đếm số đơn / khách cũng không gộp.
      if (s.src === 'inv' || s.counts) {
        out.push(this.specSql(s));
        continue;
      }
      const k = sig(s);
      const list = groups.get(k) ?? [];
      // Mỗi nhóm chỉ 1 spec không khoá (GROUPING SETS chỉ có 1 tập rỗng).
      if (!(s.keys ?? []).length && list.some((x) => !(x.keys ?? []).length)) {
        out.push(this.specSql(s));
        continue;
      }
      list.push(s);
      groups.set(k, list);
    }
    for (const list of groups.values()) {
      const cols = list.reduce((n, s) => n + (s.keys ?? []).length, 0);
      if (list.length > 1 && cols > 0 && cols <= 30)
        out.push(this.groupSql(list));
      else out.push(...list.map((s) => this.specSql(s)));
    }
    return out;
  }

  /** Chạy nhiều spec trong 1 câu SQL (CTE tính 1 lần cho mọi spec). */
  private async run(
    f: QtFilter,
    dateCond: Prisma.Sql,
    specs: Spec[],
    o: CteOpts & { extra?: Prisma.Sql } = {},
  ): Promise<AggResult> {
    // Mỗi spec cấp dòng kèm 1 spec dòng trả (retq) cùng chiều / khoá: AggResult cộng 2 dòng cùng
    // khoá → Sản lượng thuần (bán có tiền − trả có tiền) ở mọi bảng / biểu đồ.
    const all = specs.flatMap((s) =>
      s.src === 'line'
        ? [s, { ...s, src: 'retq' as const, counts: false }]
        : [s],
    );
    const returns =
      o.extra !== undefined ||
      all.some((s) => s.src === 'ret' || s.src === 'retl' || s.src === 'retq');
    const ctes = await this.ctes(f, dateCond, { ...o, returns });
    const query = this.prisma.$queryRaw<Record<string, unknown>[]>`
      WITH ${ctes} ${o.extra ?? Prisma.empty}
      ${Prisma.join(this.plan(all), ' UNION ALL ')}`;
    // Ước lượng số dòng của CTE rất lệch → planner chọn nested loop và để CTE
    // tràn ra đĩa. Chỉ trong giao dịch này: tăng work_mem, tắt nested loop
    // (và JIT — chi phí ước lượng khổng lồ khiến JIT biên dịch mất vài giây).
    // set_config(…, true) = SET LOCAL, gộp 1 lượt gọi.
    const [, rows] = await this.prisma.$transaction([
      this.prisma.$queryRaw`
        SELECT set_config('work_mem', '128MB', true),
               set_config('statement_timeout', ${ANALYTICS_STATEMENT_TIMEOUT}, true),
               set_config('enable_nestloop', 'off', true),
               set_config('enable_mergejoin', 'off', true),
               set_config('jit', 'off', true)`,
      query,
    ]);
    return new AggResult(rows);
  }

  /**
   * Ô pivot (nhóm, mã, tên, k = "cur:YYYY-MM" | "prev:YYYY-MM") → mỗi mã 1 dòng kèm
   * mảng giá trị theo `keys` (null = không có ô). Gọn hơn nhiều so với 1 object mỗi ô
   * (vd. 24 nghìn ô khách × tháng). Mã trùng: ô sau ghi đè ô trước (như bảng cũ).
   */
  private pivotRows(
    cells: AggOut[],
    months: string[],
    pick: (v: QtAgg) => number | null,
  ) {
    const keys = months.flatMap((m) => [`cur:${m}`, `prev:${m}`]);
    const idx = new Map(keys.map((k, i) => [k, i]));
    const rows = new Map<
      string,
      {
        group: string | null;
        code: string | null;
        name: string | null;
        values: (number | null)[];
      }
    >();
    for (const o of cells) {
      const [group = null, code = null, name = null, k = null] = o.keys;
      const i = k === null ? undefined : idx.get(k);
      if (i === undefined) continue;
      const id = `${group}\u0001${code}`;
      let row = rows.get(id);
      if (!row) {
        row = { group, code, name, values: keys.map(() => null) };
        rows.set(id, row);
      }
      row.name = name;
      row.values[i] = pick(o.v);
    }
    return { keys, rows: [...rows.values()] };
  }

  /** Chỉ số Hóa Đơn / Khách Hàng cần COUNT DISTINCT cấp dòng. */
  private needCounts(metric: QtMetric): boolean {
    return metric === 'orders' || metric === 'customers';
  }

  private period(q: QtQueryDto): CurrentPeriod | null {
    return currentPeriod({ year: q.year, months: q.months ?? [] }, todayVn());
  }

  private head(q: QtQueryDto, p: CurrentPeriod) {
    return {
      period: { from: p.min, to: p.max, months: p.months, year: q.year },
    };
  }

  private between(from: IsoDate, to: IsoDate): Prisma.Sql {
    return Prisma.sql`x.d BETWEEN ${from}::date AND ${to}::date`;
  }

  /** Điều kiện ngày chung của câu SQL = hợp các kỳ (mỗi spec tự lọc kỳ của nó). */
  private anyOf(conds: (Prisma.Sql | undefined)[]): Prisma.Sql {
    const list = conds.filter((c): c is Prisma.Sql => !!c);
    return Prisma.sql`(${Prisma.join(
      list.map((c) => Prisma.sql`(${c})`),
      ' OR ',
    )})`;
  }

  /** Gắn thêm điều kiện (thường là kỳ) cho từng spec. */
  private at(specs: Spec[], where: Prisma.Sql): Spec[] {
    return specs.map((s) => ({
      ...s,
      where: s.where ? Prisma.sql`(${where}) AND (${s.where})` : where,
    }));
  }

  /** Đủ 4 nguồn (dòng hàng, hoá đơn, phiếu trả, dòng trả) cho net_profit / AOV. */
  private totalSpecs(dim: string): Spec[] {
    return [
      { dim, src: 'line' },
      { dim, src: 'inv' },
      { dim, src: 'ret' },
      { dim, src: 'retl' },
    ];
  }

  /** "Năm trước" theo từng điểm trục (switch_dynamics_metrics_sameYear). */
  private yearRanges(ranges: { k: number; from: IsoDate; to: IsoDate }[]) {
    if (!ranges.length) return null;
    const { values, cond } = this.base.rangeSql(ranges);
    return {
      key: Prisma.sql`r.k`,
      join: rangeDaysJoin(values),
      cond,
    };
  }
  /**
   * Khoảng ngày cho bảng tháng có MoM Growth: mỗi tháng đang chọn ("cur:YYYY-MM")
   * và tháng liền trước của nó ("prev:YYYY-MM") — DATEADD(dim_date, -1, MONTH):
   * tháng đủ → cả tháng trước; tháng đang dở (tới hôm nay) → cùng số ngày tháng trước.
   */
  private monthPivot(p: CurrentPeriod) {
    const year = parts(p.min).y;
    const ranges: { k: string; from: IsoDate; to: IsoDate }[] = [];
    const months: string[] = [];
    for (const m of p.months) {
      const from = daxDate(year, m, 1);
      const end = daxDate(year, m + 1, 0);
      const to = end > p.max ? p.max : end;
      const ym = from.slice(0, 7);
      months.push(ym);
      ranges.push({ k: `cur:${ym}`, from, to });
      ranges.push({
        k: `prev:${ym}`,
        from: daxDate(year, m - 1, 1),
        to: to === end ? daxDate(year, m, 0) : edate(to, -1),
      });
    }
    const min = ranges.reduce(
      (a, r) => (r.from < a ? r.from : a),
      ranges[0].from,
    );
    const max = ranges.reduce((a, r) => (r.to > a ? r.to : a), ranges[0].to);
    const values = Prisma.join(
      ranges.map(
        (r) => Prisma.sql`(${r.k}::text, ${r.from}::date, ${r.to}::date)`,
      ),
    );
    return {
      months,
      cond: Prisma.sql`x.d BETWEEN ${min}::date AND ${max}::date`,
      join: rangeDaysJoin(values),
      key: Prisma.sql`r.k`,
    };
  }

  /** cumulative_plan_revenue: tổng chỉ tiêu (KPI Sale) các tháng <= tháng cuối kỳ. */
  private async cumulativeTarget(p: CurrentPeriod): Promise<number | null> {
    const { y, m } = parts(p.max);
    const rows = await this.prisma.$queryRaw<{ v: number | null }[]>`
      SELECT SUM(kpi_value)::float8 AS v FROM analytics_kpi_revenue_targets
      WHERE year * 100 + month <= ${y * 100 + m}`;
    const v = rows[0]?.v;
    return v === null || v === undefined ? null : Number(v);
  }

  // ═════════════════════════════════════════════════════════════════════════
  // Công thức
  // ═════════════════════════════════════════════════════════════════════════
  private div(a: number, b: number): number | null {
    return b ? a / b : null;
  }

  /** DIVIDE(hiện tại - kỳ trước, kỳ trước): null khi kỳ trước = 0 / trống. */
  private card(cur: number | null, prev: number | null): QtCard {
    const growth = prev ? ((cur ?? 0) - prev) / prev : null;
    return { current: cur, previous: prev, growth };
  }

  /**
   * Doanh thu thuần = tiền hàng (sau giảm giá dòng) − giảm giá hoá đơn (chia về dòng) − hàng trả;
   * cùng bộ lọc sản phẩm (inp) cho cả 3 phần.
   */
  private netRevenue(v: QtAgg): number {
    return v.amount - v.disc_alloc - v.ret_detail;
  }

  /** Lợi nhuận gộp = doanh thu thuần − giá vốn hàng bán thuần (giá vốn − giá vốn hàng trả). */
  private netProfit(v: QtAgg): number {
    return this.netRevenue(v) - (v.cost - v.ret_cost);
  }

  /**
   * Lợi nhuận gộp của mọi mặt hàng (bỏ qua bộ lọc sản phẩm, vẫn trong phạm vi loại hàng) — cùng
   * công thức netProfit để "% đóng góp lợi nhuận" của các mặt hàng cộng lại đủ 100%.
   */
  private netProfitAll(v: QtAgg): number {
    return (
      v.amount_all -
      v.disc_alloc_all -
      v.ret_detail_all -
      (v.cost_all - v.ret_cost_all)
    );
  }

  /** Biên lợi nhuận = lợi nhuận gộp / doanh thu thuần. */
  private netMargin(v: QtAgg): number | null {
    return this.div(this.netProfit(v), this.netRevenue(v));
  }

  /** Chỉ số 1 nhóm: lợi nhuận / biên cùng công thức với thẻ và P&L (hàng trả có khi nhóm có số trả). */
  private metrics(v: QtAgg): QtMetricValues {
    return {
      amount: v.amount,
      orders: v.orders,
      customers: v.customers,
      quantity: v.quantity,
      profit: this.netProfit(v),
      margin: this.netMargin(v),
    };
  }

  private row(key: string | null, v: QtAgg): QtRow {
    return { key, ...this.metrics(v) };
  }

  /** switch_dynamics_metrics theo chỉ số đang chọn. */
  private metricOf(v: QtAgg, metric: QtMetric): number | null {
    const m = this.metrics(v);
    return m[metric];
  }

  private metricOfAll(v: QtAgg, metric: QtMetric): number | null {
    const profit = v.amount_all - v.cost_all;
    switch (metric) {
      case 'amount':
        return v.amount_all;
      case 'orders':
        return v.orders_all;
      case 'customers':
        return v.customers_all;
      case 'quantity':
        return v.quantity_all;
      case 'profit':
        return profit;
      default:
        return this.div(profit, v.amount_all);
    }
  }

  /** Hàng tặng / 0 đồng = SL dòng 0 đồng − SL trả lại của dòng trả 0 đồng. */
  private freeQuantity(v: QtAgg): number {
    return v.qty_free - v.ret_qty_free;
  }

  /**
   * Thẻ + % so kỳ trước (growth_*_samePeriod). Sản lượng = sản lượng thuần (run() cộng sẵn
   * dòng trả); withFree (trang Tổng Quan): thêm thẻ Hàng tặng / 0 đồng.
   */
  private growthCards(c: QtAgg, p: QtAgg, withFree = false) {
    const nmC = this.netMargin(c);
    const nmP = this.netMargin(p);
    return {
      revenue: this.card(c.amount, p.amount),
      /** Doanh thu thuần = doanh số − giảm giá hoá đơn − hàng trả. */
      netRevenue: this.card(this.netRevenue(c), this.netRevenue(p)),
      quantity: this.card(c.quantity, p.quantity),
      ...(withFree
        ? {
            freeQuantity: this.card(this.freeQuantity(c), this.freeQuantity(p)),
          }
        : {}),
      aov: this.card(
        this.div(c.revenue, c.inv_orders),
        this.div(p.revenue, p.inv_orders),
      ),
      arpc: this.card(
        this.div(c.revenue, c.inv_customers),
        this.div(p.revenue, p.inv_customers),
      ),
      /** Lợi nhuận gộp (netProfit: đã trừ giảm giá hoá đơn và hàng trả). */
      grossProfit: this.card(this.netProfit(c), this.netProfit(p)),
      /** Biên lợi nhuận = lợi nhuận gộp / doanh thu thuần. */
      margin: {
        current: nmC,
        previous: nmP,
        growth: this.card(nmC, nmP).growth,
      },
    };
  }

  /** Cột của "Báo cáo kết quả kinh doanh" (pl_value, nhánh không lọc product_group_lv2). */
  private plColumn(team: string | null, v: QtAgg) {
    // Giảm giá = phần chênh giữa giá trước giảm và tiền hàng (giảm giá dòng, hàng tặng tính theo
    // giá bán gốc) + giảm giá hoá đơn → tiền hàng trước giảm − giảm giá − hàng trả = doanh thu thuần.
    const discount = v.before_disc - v.amount + v.disc_alloc;
    return {
      team,
      grossRevenue: v.before_disc,
      discount,
      discountRate: this.div(discount, v.before_disc),
      returns: v.ret_detail,
      netRevenue: this.netRevenue(v),
      /** Giá vốn hàng bán thuần (đã trừ giá vốn hàng trả). */
      cost: v.cost - v.ret_cost,
      grossProfit: this.netProfit(v),
      margin: this.netMargin(v),
    };
  }

  /** Các giá trị của bảng "Báo cáo kết quả kinh doanh theo khách / hàng hoá". */
  private detailValues(v: QtAgg) {
    return {
      amount: v.amount,
      cost: v.cost,
      profit: this.netProfit(v),
      margin: this.netMargin(v),
      quantity: v.quantity,
      discount: v.disc + v.disc_alloc,
    };
  }

  /** Bảng theo loại khách (trang Khách Hàng). */
  private customerTypeValues(v: QtAgg) {
    return {
      aov: this.div(v.revenue, v.inv_orders),
      aoc: this.div(v.inv_orders, v.inv_customers),
      arpc: this.div(v.revenue, v.inv_customers),
      newCustomers: v.new_customers,
      quantity: v.quantity,
      orders: v.inv_orders,
      revenue: v.revenue,
      cost: v.cost,
      profit: this.netProfit(v),
      margin: this.netMargin(v),
    };
  }
}
