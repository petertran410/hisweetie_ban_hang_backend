import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AnalyticsPrismaService } from './analytics-prisma.service';
import {
  AnalyticsReportsService,
  LineAgg,
  VIP_GROUP_NAME,
  analyticsSettings,
  inRanges,
  notExcludedSeller,
  productMultiConds,
} from '../analytics-reports.service';
import { AnalyticsBusinessQueryDto } from '../dto';
import { pickSalesScope } from './analytics-sales-scope';
import {
  CALENDAR_START,
  CurrentPeriod,
  IsoDate,
  addDays,
  compareWindow,
  currentPeriod,
  daxDate,
  diffDays,
  edate,
  isoWeekday,
  listDates,
  parts,
  todayVn,
} from './analytics-period';
import {
  KhCustomerListItemDto,
  KhListKey,
  KhSalePicDto,
  KhSalePicUpdateDto,
  KhSaleRepRuleDto,
  KhSaleRepRuleUpdateDto,
  KhachHangQueryDto,
  KhachHangWeeklyQueryDto,
  KhMetric,
} from './analytics-khach-hang.dto';

// ═══════════════════════════════════════════════════════════════════════════
// Phân tích › Khách Hàng (report Power BI "Báo Cáo Khách Hàng", dataset_sale):
// trang Tất Cả, VIP, Key Persale, New / Repeat / Churn Customer, Demand.
// Dựa trên bộ tính chung AnalyticsReportsService.baseCtes (hoá đơn sale, status <> 2,
// ngày VN, gộp hoá đơn cũ) + CTE riêng:
//   kinv  = invx + bộ lọc khách riêng (loại khách, tên khách, nhóm VIP/KEY)
//           + cờ is_l1 (Key PerSale) / is_l2 (VIP lớp 2) / new_cust (khách mới trong tháng)
//   kline = dòng hàng (line_raw) + cùng bộ lọc khách + bộ lọc hàng (nhóm 2026, ngành
//           hàng, thương hiệu, giai đoạn SP mới, sản phẩm)
// Cấu hình thay Excel / DAX viết cứng: analytics_customer_lists, analytics_customer_sale_pics,
// analytics_customer_sale_rep_rules (pbi-extract/seed/khach-hang-tables.sql).
// ═══════════════════════════════════════════════════════════════════════════

const BLANK = '__blank__';
/** dim_customer_group của Power BI bỏ các nhóm này (power_query.m). */
const EXCLUDED_GROUP_IDS = [14, 20, 7, 4, 15, 31, 5, 17, 18, 19, 13, 21, 6];
const CUSTOMER_TYPES = ['Khách buôn', 'Khách chuỗi', 'Khách lẻ'];
/** dim_product[new_product_phase] (theo số ngày từ lần bán đầu tiên tới hôm nay). */
export const PRODUCT_PHASES = [
  'Mới (0-30 ngày)',
  'Giai đoạn 2 (31-60 ngày)',
  'Giai đoạn 3 (61-90 ngày)',
  'Ngoài 90 ngày',
  'Không Bán',
];

interface CteOpts {
  /** Thêm cờ new_cust (invoice[Is New Customer This Month]). */
  firstPurchase?: boolean;
  /** dim_customer_group[name] CONTAINS … (trang Key Persale). */
  groupContains?: string[];
  /**
   * Trang VIP: khách nhóm "Khách VIP Cty", gộp mã chính + mã phụ cùng mã gốc (KH005032 ↔ KH005032.1,
   * kể cả mã cùng gốc chưa thêm vào nhóm). kgrp có bc (mã gốc), row_name (tên mã chính), row_parent.
   */
  vipCustomers?: boolean;
  /**
   * Thêm kmoney (dòng bán + dòng trả đã qua mọi bộ lọc khách / hàng: tiền bán, giảm giá hoá đơn
   * chia về dòng, tiền trả, giá vốn — dòng trả mang giá vốn âm) và kinv_f (kinv theo bộ lọc hàng).
   */
  money?: boolean;
}

type Row = Record<string, unknown>;

// ── Tuần kiểu Power BI: WEEKNUM(date, 2) — tuần bắt đầu thứ 2, tuần 1 chứa ngày 1/1.
const jan1Dow = (year: number) => isoWeekday(`${year}-01-01`);
/** Số tuần trong năm của ngày (dim_date[Week Number]). */
export function weekNum(d: IsoDate): number {
  const y = parts(d).y;
  const doy = diffDays(`${y}-01-01`, d) + 1;
  return Math.floor((doy - 1 + jan1Dow(y) - 1) / 7) + 1;
}
/** dim_date[Week Visual]: "Tuần N (dd/MM - dd/MM)" theo thứ 2 – chủ nhật của tuần chứa ngày. */
function weekLabel(d: IsoDate): string {
  const mon = addDays(d, 1 - isoWeekday(d));
  const sun = addDays(mon, 6);
  const dm = (x: IsoDate) => `${x.slice(8, 10)}/${x.slice(5, 7)}`;
  return `Tuần ${weekNum(d)} (${dm(mon)} - ${dm(sun)})`;
}
/** Biểu thức SQL WEEKNUM(x.d, 2). */
const WEEK_SQL = Prisma.sql`((extract(doy FROM x.d)::int + extract(isodow FROM date_trunc('year', x.d))::int - 2) / 7 + 1)`;

/** Ô của bảng tổng hợp VIP / Key Persale (giá trị theo chỉ số đang chọn; null = không có số). */
export interface KhWeeklyCells {
  /** Kỳ này. */
  cur: number | null;
  /** Kỳ trước (cùng kỳ so sánh với 10 KH tăng / giảm). */
  prev: number | null;
  /** (kỳ này − kỳ trước) / kỳ trước; null khi kỳ trước không có số. */
  growth: number | null;
  /** Ngày mua gần nhất tới hết kỳ này (yyyy-mm-dd). */
  last: string | null;
  /** Cột xu hướng trong kỳ này: m:YYYY-MM (tháng) / w:N (tuần); thiếu khoá = không có số. */
  t: Record<string, number>;
}
export interface KhWeeklyCompare {
  label: string;
  previousLabel: string;
  from: IsoDate;
  to: IsoDate;
  prevFrom: IsoDate;
  prevTo: IsoDate;
}
export interface KhWeeklyTable {
  months: { key: string; label: string }[];
  weeks: { key: string; label: string }[];
  total: KhWeeklyCells;
  rows: {
    key: string;
    name: string;
    parent: string | null;
    cells: KhWeeklyCells;
    products: { code: string; name: string; cells: KhWeeklyCells }[];
  }[];
}

const num = (v: unknown) => Number(v ?? 0);
const str = (v: unknown) =>
  v === null || v === undefined ? '' : String(v as string | number);

@Injectable()
export class AnalyticsKhachHangService {
  constructor(
    private prisma: AnalyticsPrismaService,
    private base: AnalyticsReportsService,
  ) {}

  // ─────────────────────────────────────────────────────────────────────────
  // Trang VIP / Key Persale (cùng bố cục): 10 KH tăng / giảm mua + bảng tổng hợp
  // (kỳ này / kỳ trước / +/− % / mua gần nhất + xu hướng theo tháng / tuần)
  // ─────────────────────────────────────────────────────────────────────────
  async getWeekly(q: KhachHangWeeklyQueryDto, kind: 'vip' | 'key') {
    const metric: KhMetric = q.metric ?? 'amount';
    const today = todayVn();
    const period = currentPeriod(
      { year: q.year, months: q.months ?? [] },
      today,
    );
    const productFilter = this.productFilter(q);
    const updatedAt = new Date().toISOString();
    const empty = {
      period: period ? this.periodInfo(period, q.year) : null,
      productFilter,
      metric,
      updatedAt,
      weekOptions: [] as { wk: number; label: string }[],
      /** Kỳ này / kỳ trước — dùng chung cho bảng tổng hợp và 10 KH tăng / giảm. */
      compare: null as KhWeeklyCompare | null,
      increase: [] as { name: string; value: number }[],
      decrease: [] as { name: string; value: number }[],
      table: null as KhWeeklyTable | null,
    };
    if (!period) return empty;

    // "Chọn Tuần" lấy theo các ngày đang lọc (năm + tháng).
    const allDates = listDates(period, q.year);
    const labelOf = new Map<number, string>();
    for (const d of allDates)
      if (!labelOf.has(weekNum(d))) labelOf.set(weekNum(d), weekLabel(d));
    empty.weekOptions = [...labelOf].map(([wk, label]) => ({ wk, label }));
    // Kỳ này: chọn tuần → các ngày của tuần đó; không chọn → mọi ngày đang lọc.
    const curDates = q.week
      ? allDates.filter((d) => weekNum(d) === q.week)
      : allDates;
    if (!curDates.length) return empty;
    const curFrom = curDates[0];
    const curTo = curDates[curDates.length - 1];
    // Kỳ trước: chọn tuần → cùng các thứ của tuần trước (lùi 7 ngày); không chọn → kỳ so sánh
    // của các thẻ (compareWindow: 1 tháng → tháng trước, còn lại → cùng các tháng năm trước;
    // tháng rời → nhiều khoảng).
    const cmpWin = q.week ? null : compareWindow(period);
    const prevFrom = cmpWin ? cmpWin.from : addDays(curFrom, -7);
    const prevTo = cmpWin ? cmpWin.to : addDays(curTo, -7);
    const prevRanges = cmpWin
      ? cmpWin.ranges
      : [{ from: prevFrom, to: prevTo }];
    const dmy = (d: IsoDate) =>
      `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
    const contiguous = period.months.every(
      (m, i) => i === 0 || m === period.months[i - 1] + 1,
    );
    const compare: KhWeeklyCompare = {
      label: q.week
        ? `Tuần ${q.week}: ${dmy(curFrom)} - ${dmy(curTo)}`
        : contiguous
          ? `${dmy(curFrom)} - ${dmy(curTo)}`
          : `Tháng ${period.months.join(', ')}/${q.year}`,
      previousLabel:
        cmpWin && cmpWin.ranges.length > 1
          ? `Tháng ${cmpWin.months.join(', ')}/${parts(prevFrom).y}`
          : `${dmy(prevFrom)} - ${dmy(prevTo)}`,
      from: curFrom,
      to: curTo,
      prevFrom,
      prevTo,
    };

    // VIP: mỗi dòng = 1 khách nhóm "Khách VIP Cty" (gộp mã chính + mã phụ, khoá = mã gốc);
    // Key Persale: nhóm có chữ KEY / VIP, dòng theo khách cha.
    const byVip = kind === 'vip';
    const cteOpts: CteOpts = byVip
      ? { vipCustomers: true }
      : { groupContains: ['KEY', 'VIP'] };
    const grp = byVip ? Prisma.sql`kg.bc` : Prisma.sql`x.parent_name`;
    const grpJoin = byVip
      ? Prisma.sql`JOIN kgrp kg ON kg.code = x.customer_code`
      : Prisma.empty;
    const full = metric === 'orders' || metric === 'customers';
    const cnt = (sql: Prisma.Sql) => (full ? sql : Prisma.sql`0`);
    // Mỗi dòng bán gắn các khoá: C (kỳ này), P (kỳ trước), m:YYYY-MM / w:NN (cột xu hướng, chỉ kỳ này).
    // Kỳ này liền mạch (hầu hết bộ lọc) → BETWEEN; chọn tháng rời (VD tháng 1, 3) → danh sách ngày.
    const inCur =
      diffDays(curFrom, curTo) + 1 === curDates.length
        ? Prisma.sql`x.d BETWEEN ${curFrom}::date AND ${curTo}::date`
        : Prisma.sql`x.d = ANY(${curDates}::date[])`;
    const keys = Prisma.sql`CROSS JOIN LATERAL (SELECT ${inCur} AS cur) AS ic
      CROSS JOIN LATERAL unnest(ARRAY[
        CASE WHEN ic.cur THEN 'C' END,
        CASE WHEN ${inRanges(prevRanges)} THEN 'P' END,
        CASE WHEN ic.cur THEN 'm:' || to_char(x.d, 'YYYY-MM') END,
        CASE WHEN ic.cur THEN 'w:' || ${WEEK_SQL}::text END
      ]) AS b(k)`;
    const dateCond = Prisma.sql`(x.d BETWEEN ${curFrom}::date AND ${curTo}::date
      OR ${inRanges(prevRanges)})`;
    const lake = await this.base.dataLakeReady();
    // Ngày mua gần nhất (tới hết kỳ này, mọi lúc trước đó): VIP theo mọi mã cùng gốc, Key theo mã có trong kỳ.
    const lastCodes = byVip
      ? Prisma.sql`SELECT c.code, k.bc AS g FROM customers c
          JOIN kvip k ON k.bc = regexp_replace(c.code, '\\.[0-9]+$', '')`
      : Prisma.sql`SELECT DISTINCT customer_code AS code, parent_name AS g
          FROM kline WHERE customer_code IS NOT NULL`;
    const lakeLast = lake
      ? Prisma.sql`UNION ALL
          SELECT o."customerCode", (o."purchaseDate" + interval '7 hour')::date, od."productCode"
          FROM data_lake.invoice o
          JOIN data_lake.invoice_detail od ON od."invoiceCode" = o.code
          WHERE o.status <> 2 AND o."customerCode" IN (SELECT code FROM klc)
            AND (o."purchaseDate" + interval '7 hour')::date <= ${curTo}::date`
      : Prisma.empty;

    const rows = await this.run(Prisma.sql`
      WITH ${await this.ctes(q, dateCond, cteOpts)},
      pname AS (SELECT DISTINCT ON (code) code, name FROM products ORDER BY code, id),
      klc AS (${lastCodes}),
      klast AS (
        SELECT CASE WHEN GROUPING(z.pc) = 0 THEN 'pp' ELSE 'p' END AS lvl,
               lc.g, z.pc AS product_code, MAX(z.d)::text AS last_d
        FROM (
          SELECT c.code, (i."purchaseDate" + interval '7 hour')::date AS d, dt."productCode" AS pc
          FROM invoices i
          JOIN customers c ON c.id = i."customerId"
          JOIN invoice_details dt ON dt."invoiceId" = i.id
          WHERE i.status <> 2 AND ${notExcludedSeller(Prisma.raw('i."soldById"'))}
            AND c.code IN (SELECT code FROM klc)
            AND (i."purchaseDate" + interval '7 hour')::date <= ${curTo}::date
          ${lakeLast}
        ) z
        JOIN klc lc ON lc.code = z.code
        GROUP BY GROUPING SETS ((lc.g, z.pc), (lc.g))
      )
      ${this.jsonSelect({
        line: Prisma.sql`
          SELECT CASE WHEN GROUPING(x.product_code) = 0 THEN 'pp'
                      WHEN GROUPING(x.grp) = 0 THEN 'p' ELSE 't' END AS lvl,
                 x.grp AS g, x.product_code, b.k,
                 COALESCE(SUM(x.sub_total) FILTER (WHERE x.ok), 0)::float8 AS amount,
                 ${cnt(Prisma.sql`COUNT(DISTINCT (x.code) COLLATE "C") FILTER (WHERE x.ok)`)}::int AS orders,
                 ${cnt(Prisma.sql`COUNT(DISTINCT (COALESCE(x.customer_code, ${BLANK})) COLLATE "C") FILTER (WHERE x.ok)`)}::int AS customers,
                 COALESCE(SUM(x.qty_net), 0)::float8 AS quantity
          FROM (SELECT x.*, ${grp} AS grp FROM kline x ${grpJoin}) x
          ${keys}
          WHERE b.k IS NOT NULL
          GROUP BY GROUPING SETS ((x.grp, x.product_code, b.k), (x.grp, b.k), (b.k))`,
        inv: Prisma.sql`
          SELECT CASE WHEN GROUPING(x.grp) = 0 THEN 'p' ELSE 't' END AS lvl,
                 x.grp AS g, b.k, ${this.base.invMetrics()}
          FROM (SELECT x.*, ${grp} AS grp FROM kinv x ${grpJoin}) x
          ${keys}
          WHERE b.k IS NOT NULL
          GROUP BY GROUPING SETS ((x.grp, b.k), (b.k))`,
        last: Prisma.sql`SELECT lvl, g, product_code, last_d FROM klast`,
        pnames: Prisma.sql`
          SELECT code, name FROM pname WHERE code IN (SELECT DISTINCT product_code FROM kline)`,
        ...(byVip
          ? {
              // Mọi khách VIP (kể cả khách chỉ mua ở kỳ trước → có trong 10 KH giảm mua).
              vnames: Prisma.sql`
                SELECT n.bc, n.name AS row_name, g.row_parent
                FROM kvipn n
                LEFT JOIN (SELECT DISTINCT bc, row_parent FROM kgrp) g ON g.bc = n.bc`,
            }
          : {}),
      })}`);
    const res = rows[0] ?? {};
    const lineRows = (res.line ?? []) as Row[];
    const invRows = (res.inv ?? []) as Row[];
    const pnames = new Map(
      ((res.pnames ?? []) as Row[]).map((r) => [str(r.code), str(r.name)]),
    );
    // VIP: khoá dòng là mã gốc → tên mã chính + khách cha (để tra người đại diện).
    const vnames = new Map(
      ((res.vnames ?? []) as Row[]).map((r) => [
        str(r.bc),
        {
          name: str(r.row_name) || str(r.bc),
          parent: (r.row_parent as string | null) ?? null,
        },
      ]),
    );
    const rowName = (g: string | null) =>
      byVip ? (vnames.get(g ?? '')?.name ?? g ?? '') : (g ?? '');

    const id = (lvl: string, g: unknown, code: unknown, k: unknown) =>
      `${lvl}|${str(g)}|${str(code)}|${str(k)}`;
    const line = new Map<string, Row>();
    for (const r of lineRows)
      line.set(id(str(r.lvl), r.g, r.product_code, r.k), r);
    const inv = new Map<string, Row>();
    for (const r of invRows) inv.set(id(str(r.lvl), r.g, '', r.k), r);
    const lastOf = new Map<string, string>();
    for (const r of (res.last ?? []) as Row[])
      lastOf.set(id(str(r.lvl), r.g, r.product_code, ''), str(r.last_d));

    /** Giá trị 1 ô: dòng sản phẩm = số cấp dòng; dòng khách / tổng = số cấp hoá đơn khi không lọc hàng. */
    const val = (
      lvl: string,
      g: unknown,
      code: unknown,
      k: string,
      m: KhMetric = metric,
    ): number | null => {
      const l = line.get(id(lvl, g, code, k));
      if (lvl === 'pp') return l ? this.agg(l)[m] : null;
      const i = inv.get(id(lvl, g, '', k));
      if (!i && !l) return null;
      return this.base.pick(
        i ? this.agg(i) : undefined,
        l ? this.agg(l) : undefined,
        productFilter,
        null,
      )[m];
    };
    const growth = (cur: number | null, prev: number | null) =>
      prev ? ((cur ?? 0) - prev) / prev : null;
    const months = [...new Set(curDates.map((d) => d.slice(0, 7)))].map(
      (ym) => ({ key: `m:${ym}`, label: `Tháng ${Number(ym.slice(5, 7))}` }),
    );
    const weeks = [...new Set(curDates.map(weekNum))].map((wk) => ({
      key: `w:${wk}`,
      label: labelOf.get(wk) ?? `Tuần ${wk}`,
    }));
    const trendKeys = [...months, ...weeks].map((c) => c.key);
    const cells = (lvl: string, g: unknown, code: unknown): KhWeeklyCells => {
      const cur = val(lvl, g, code, 'C');
      const prev = val(lvl, g, code, 'P');
      // Chỉ gửi ô có số (bỏ ô trống cho nhẹ: cả năm × từng sản phẩm có hàng chục nghìn ô).
      const t: Record<string, number> = {};
      for (const k of trendKeys) {
        const v = val(lvl, g, code, k);
        if (v !== null) t[k] = v;
      }
      return {
        cur,
        prev,
        growth: growth(cur, prev),
        last: lvl === 't' ? null : lastOf.get(id(lvl, g, code, '')) || null,
        t,
      };
    };
    const byCur = (
      a: { name: string; cells: KhWeeklyCells },
      b: { name: string; cells: KhWeeklyCells },
    ) =>
      (b.cells.cur ?? -Infinity) - (a.cells.cur ?? -Infinity) ||
      (b.cells.prev ?? 0) - (a.cells.prev ?? 0) ||
      a.name.localeCompare(b.name, 'vi');

    // Khách (VIP: mã gốc; Key: khách cha) / sản phẩm có số ở kỳ này hoặc kỳ trước.
    const groups = new Set<string | null>();
    const products = new Map<string | null, Set<string>>();
    for (const r of lineRows) {
      if (r.lvl === 't') continue;
      const g = (r.g as string | null) ?? null;
      groups.add(g);
      if (r.lvl === 'pp') {
        if (!products.has(g)) products.set(g, new Set());
        products.get(g)!.add(str(r.product_code));
      }
    }
    const tableRows = [...groups]
      .map((g) => {
        const prods = [...(products.get(g) ?? [])]
          .map((code) => ({
            code,
            name: pnames.get(code) ?? code,
            cells: cells('pp', g, code),
          }))
          .sort(byCur);
        const c = cells('p', g, '');
        // Đang lọc hàng: "mua gần nhất" của khách = lần mua gần nhất các sản phẩm đang hiện.
        if (productFilter)
          c.last =
            prods
              .map((x) => x.cells.last)
              .filter((d): d is string => !!d)
              .sort()
              .pop() ?? null;
        return {
          /** Khoá dòng (VIP: mã gốc; Key: tên khách cha). */
          key: g ?? '',
          name: rowName(g),
          /** Khách cha để tra người đại diện (VIP: khách cha của mã chính). */
          parent: byVip ? (vnames.get(g ?? '')?.parent ?? null) : g,
          cells: c,
          products: prods,
        };
      })
      .sort(byCur);

    // 10 KH tăng / giảm mua = đầu / cuối cột "+/− %" khi xem Doanh số (cùng kỳ này / kỳ trước).
    const changes = tableRows
      .map((r) => ({
        name: r.name,
        value: growth(
          val('p', r.key || null, '', 'C', 'amount'),
          val('p', r.key || null, '', 'P', 'amount'),
        ),
      }))
      .filter((r): r is { name: string; value: number } => r.value !== null);
    // TopN của Power BI giữ cả các khách bằng giá trị thứ 10.
    const topN = (list: { name: string; value: number }[], dir: 1 | -1) => {
      const sorted = list.sort(
        (a, b) =>
          dir * (b.value - a.value) || a.name.localeCompare(b.name, 'vi'),
      );
      const cut = sorted[Math.min(9, sorted.length - 1)]?.value;
      return sorted.filter((r, i) => i < 10 || r.value === cut);
    };

    return {
      ...empty,
      compare,
      increase: topN(
        changes.filter((r) => r.value > 0),
        1,
      ),
      decrease: topN(
        changes.filter((r) => r.value < 0),
        -1,
      ),
      table: {
        months,
        weeks,
        total: cells('t', '', ''),
        rows: tableRows,
      },
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Trang Repeat Customer (RC …): cần đúng 1 tháng (SELECTEDVALUE MonthStartDate)
  // ─────────────────────────────────────────────────────────────────────────
  async getRepeat(q: KhachHangQueryDto) {
    const today = todayVn();
    const updatedAt = new Date().toISOString();
    const productFilter = this.productFilter(q);
    const month = q.months?.length === 1 ? q.months[0] : null;
    const M = month ? daxDate(q.year, month, 1) : null;
    if (!month || !M || M > today || M < CALENDAR_START) {
      return { month: null, needMonth: !month, productFilter, updatedAt };
    }
    let mEnd = daxDate(q.year, month + 1, 0);
    if (mEnd > today) mEnd = today;
    const p1 = edate(M, -1); // tháng trước
    const p1End = addDays(M, -1);
    const p2 = edate(M, -2);
    const p3 = edate(M, -3);
    const bucket = Prisma.sql`CASE WHEN x.d >= ${M}::date THEN 2 WHEN x.d >= ${p1}::date THEN 1
      WHEN x.d >= ${p2}::date THEN 0 ELSE -1 END`;

    const [segRows, lineRows] = await Promise.all([
      // Khách cha theo tháng (M, M-1, M-2) × loại khách × team × vùng; mua lần đầu (trong bộ lọc).
      this.run(Prisma.sql`
        WITH ${await this.ctes(q, Prisma.sql`x.d <= ${mEnd}::date`)}
        ${this.jsonSelect({
          seg: Prisma.sql`
            SELECT x.parent_name, x.customer_type, kc.team_name, x.region, ${bucket} AS b
            FROM kinv x LEFT JOIN kcust kc ON kc.code = x.customer_code
            WHERE x.ok AND x.d >= ${p2}::date AND x.parent_name IS NOT NULL
            GROUP BY 1, 2, 3, 4, 5`,
          first: Prisma.sql`
            SELECT x.parent_name, MIN(x.d)::text AS first_d FROM kinv x
            WHERE x.ok AND x.parent_name IS NOT NULL
              AND x.parent_name IN (SELECT parent_name FROM kinv WHERE d >= ${M}::date)
            GROUP BY 1`,
          active: Prisma.sql`
            SELECT COUNT(DISTINCT (COALESCE(x.parent_name, ${BLANK})) COLLATE "C") FILTER (WHERE x.ok)::int AS n
            FROM kinv x WHERE x.d >= ${M}::date`,
        })}`),
      // Dòng hàng 3 tháng trước M: doanh số khách cần chăm sóc + danh sách hành động theo SKU.
      this.run(Prisma.sql`
        WITH ${await this.ctes(q, Prisma.sql`x.d BETWEEN ${p3}::date AND ${p1End}::date`)},
        pname AS (SELECT DISTINCT ON (code) code, name FROM products ORDER BY code, id)
        ${this.jsonSelect({
          sku: Prisma.sql`
            SELECT x.parent_name, kc.sale_rep, x.product_code, MAX(pn.name) AS product_name,
              COALESCE(SUM(x.qty_net) FILTER (WHERE x.d >= ${p1}::date), 0)::float8 AS qty_prev,
              COALESCE(SUM(x.sub_total) FILTER (WHERE x.ok AND x.d >= ${p1}::date), 0)::float8 AS rev_prev,
              COALESCE(SUM(x.sub_total) FILTER (WHERE x.ok), 0)::float8 AS rev_3m,
              MAX(x.d) FILTER (WHERE x.ok AND x.d >= ${p1}::date)::text AS last_d
            FROM kline x
            LEFT JOIN kcust kc ON kc.code = x.customer_code
            LEFT JOIN pname pn ON pn.code = x.product_code
            WHERE x.parent_name IS NOT NULL
            GROUP BY 1, 2, 3`,
        })}`),
    ]);

    const seg = (segRows[0]?.seg ?? []) as Row[];
    const firstD = new Map(
      ((segRows[0]?.first ?? []) as Row[]).map((r) => [
        str(r.parent_name),
        str(r.first_d),
      ]),
    );
    const active = num(((segRows[0]?.active ?? []) as Row[])[0]?.n);
    const sku = (lineRows[0]?.sku ?? []) as Row[];

    // Tập khách cha theo tháng (b = 2: M, 1: M-1, 0: M-2) cho 1 phân khúc.
    const sets = (pred: (r: Row) => boolean) => {
      const s = [new Set<string>(), new Set<string>(), new Set<string>()];
      for (const r of seg) {
        const b = num(r.b);
        if (b >= 0 && pred(r)) s[b].add(str(r.parent_name));
      }
      return { m2: s[0], m1: s[1], m0: s[2] };
    };
    const inter = (a: Set<string>, b: Set<string>) =>
      [...a].filter((x) => b.has(x)).length;
    const rate = (pred: (r: Row) => boolean) => {
      const s = sets(pred);
      return s.m1.size ? inter(s.m0, s.m1) / s.m1.size : null;
    };

    const all = sets(() => true);
    const repeat = inter(all.m0, all.m1);
    const repeatPrev = inter(all.m1, all.m2);
    const retention = all.m1.size ? repeat / all.m1.size : null;
    const retentionPrev = all.m2.size ? repeatPrev / all.m2.size : null;
    const isNew = (p: string) => (firstD.get(p) ?? '') >= M;
    const reacquired = [...all.m0].filter(
      (p) => !all.m1.has(p) && !isNew(p),
    ).length;
    const care = [...all.m1].filter((p) => !all.m0.has(p));
    const careSet = new Set(care);
    const careRevenue = sku
      .filter((r) => careSet.has(str(r.parent_name)))
      .reduce((s, r) => s + num(r.rev_prev), 0);

    // Retention theo phân khúc (cột + 2 bảng nhiệt).
    const val = (r: Row, k: string) => (r[k] ?? null) as string | null;
    const keysOf = (k: string) => [...new Set(seg.map((r) => val(r, k)))];
    const byType = keysOf('customer_type')
      .map((t) => ({
        key: t,
        rate: rate((r) => val(r, 'customer_type') === t),
      }))
      .filter((x) => x.rate !== null)
      .sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0));
    const types = byType.map((x) => x.key);
    const heat = (rowKey: string) => {
      const rows = keysOf(rowKey)
        .map((rk) => {
          const inRow = (r: Row) => val(r, rowKey) === rk;
          return {
            key: rk,
            total: rate(inRow),
            cells: Object.fromEntries(
              types.map((t) => [
                t ?? '',
                rate((r) => inRow(r) && val(r, 'customer_type') === t),
              ]),
            ),
          };
        })
        .filter((x) => x.total !== null)
        .sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
      return {
        columns: types,
        rows,
        totals: Object.fromEntries(
          types.map((t) => [
            t ?? '',
            rate((r) => val(r, 'customer_type') === t),
          ]),
        ),
        grand: retention,
      };
    };

    // Danh sách hành động: SKU có doanh số tháng trước, khách cha chưa mua tháng này.
    const actions = sku
      .filter((r) => num(r.rev_prev) > 0 && !all.m0.has(str(r.parent_name)))
      .map((r) => ({
        parentName: str(r.parent_name),
        saleRep: str(r.sale_rep),
        productCode: str(r.product_code),
        productName: str(r.product_name) || str(r.product_code),
        qtyPrev: num(r.qty_prev),
        revPrev: num(r.rev_prev),
        rev3m: num(r.rev_3m),
        lastDate: r.last_d ? str(r.last_d) : null,
      }));
    const parentRev = new Map<string, number>();
    for (const a of actions)
      parentRev.set(a.parentName, (parentRev.get(a.parentName) ?? 0) + a.rev3m);
    actions.sort(
      (a, b) =>
        (parentRev.get(b.parentName) ?? 0) -
          (parentRev.get(a.parentName) ?? 0) ||
        a.parentName.localeCompare(b.parentName, 'vi') ||
        b.rev3m - a.rev3m,
    );

    return {
      month: {
        year: q.year,
        month,
        from: M,
        to: mEnd,
        prevFrom: p1,
        prevTo: p1End,
      },
      needMonth: false,
      productFilter,
      updatedAt,
      cards: {
        retention,
        retentionDeltaPp:
          retention !== null && retentionPrev !== null
            ? retention - retentionPrev
            : null,
        repeat,
        previousCustomers: all.m1.size,
        repeatMoM: repeatPrev ? (repeat - repeatPrev) / repeatPrev : null,
        repeatShare: active ? repeat / active : null,
        reacquired,
        care: care.length,
        careRevenue,
      },
      byCustomerType: byType,
      byTeam: heat('team_name'),
      byRegion: heat('region'),
      actions,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Trang New Customer: trang Power BI chỉ có slicer (chưa có biểu đồ) → dựng từ các
  // measure khách mới của report: New Customer, revenue_new_customer (+ so kỳ trước).
  // ─────────────────────────────────────────────────────────────────────────
  async getNewCustomers(q: KhachHangQueryDto) {
    const today = todayVn();
    const updatedAt = new Date().toISOString();
    const period = currentPeriod(
      { year: q.year, months: q.months ?? [] },
      today,
    );
    if (!period)
      return { period: null, updatedAt, cards: null, byMonth: [], list: [] };
    const cmp = compareWindow(period);
    const opts: CteOpts = { firstPurchase: true, money: true };
    // Các khoản trừ của khách mới (doanh số lấy từ kinv_f, xem kmoney).
    const deductSums = Prisma.sql`
      COALESCE(SUM(x.disc), 0)::float8 AS disc,
      COALESCE(SUM(x.ret), 0)::float8 AS ret,
      COALESCE(SUM(x.cost), 0)::float8 AS cost`;
    const cmpCond = inRanges(cmp.ranges);
    const [curRows, cmpRows] = await Promise.all([
      this.run(Prisma.sql`
        WITH ${await this.ctes(q, this.base.periodCond(period), opts)},
        -- Tháng có mua của từng khách cha trên toàn bộ lịch sử (để biết khách quay lại).
        fp_pm AS (
          SELECT DISTINCT COALESCE(fc.parent_name, ${BLANK}) AS pkey, date_trunc('month', f.d)::date AS m
          FROM fp_inv f LEFT JOIN fp_cust fc ON fc.code = f.customer_code
        )
        ${this.jsonSelect({
          status: Prisma.sql`
            SELECT z.m, z.st, COUNT(DISTINCT (z.pkey) COLLATE "C")::int AS n FROM (
              SELECT extract(month FROM x.d)::int AS m, COALESCE(x.parent_name, ${BLANK}) AS pkey,
                CASE WHEN x.new_cust THEN 'new'
                     WHEN pm.pkey IS NOT NULL THEN 'repeat'
                     ELSE 'reacquired' END AS st
              FROM kinv_f x
              LEFT JOIN fp_pm pm ON pm.pkey = COALESCE(x.parent_name, ${BLANK})
                AND pm.m = (date_trunc('month', x.d) - interval '1 month')::date
              WHERE x.ok
            ) z GROUP BY 1, 2`,
          months: Prisma.sql`
            SELECT CASE WHEN GROUPING(x.m) = 0 THEN 'month' ELSE 'total' END AS dim, x.m,
                   ${this.base.invMetrics()}, ${this.extraMetrics()}
            FROM (SELECT x.*, extract(month FROM x.d)::int AS m FROM kinv_f x) x
            GROUP BY GROUPING SETS ((), (x.m))`,
          deducts: Prisma.sql`
            SELECT CASE WHEN GROUPING(x.m) = 0 THEN 'month' ELSE 'total' END AS dim, x.m, ${deductSums}
            FROM (SELECT x.*, extract(month FROM x.d)::int AS m FROM kmoney x WHERE x.new_cust) x
            GROUP BY GROUPING SETS ((), (x.m))`,
          // FULL JOIN: khách chỉ có dòng trả khớp bộ lọc hàng vẫn hiện, để cộng bảng = thẻ.
          list: Prisma.sql`
            SELECT NULLIF(fp.pkey, ${BLANK}) AS parent_name, fp.first_d::text AS first_d,
                   i.customer_type, i.region, i.orders, i.amount, m.disc, m.ret, m.cost
            FROM (
              SELECT COALESCE(x.parent_name, ${BLANK}) AS pkey,
                     STRING_AGG(DISTINCT x.customer_type, ', ') AS customer_type,
                     STRING_AGG(DISTINCT x.region, ', ') AS region,
                     COUNT(DISTINCT (x.code) COLLATE "C") FILTER (WHERE x.ok)::int AS orders,
                     COALESCE(SUM(x.total) FILTER (WHERE x.ok), 0)::float8 AS amount
              FROM kinv_f x WHERE x.new_cust GROUP BY 1
            ) i
            FULL JOIN (
              SELECT COALESCE(x.parent_name, ${BLANK}) AS pkey, ${deductSums}
              FROM kmoney x WHERE x.new_cust GROUP BY 1
            ) m ON m.pkey = i.pkey
            JOIN fp ON fp.pkey = COALESCE(i.pkey, m.pkey)`,
        })}`),
      this.run(Prisma.sql`
        WITH ${await this.ctes(q, cmpCond, opts)}
        SELECT i.*, m.* FROM (SELECT ${this.extraMetrics()} FROM kinv_f x) i
        CROSS JOIN (SELECT ${deductSums} FROM kmoney x WHERE x.new_cust) m`),
    ]);
    const months = (curRows[0]?.months ?? []) as Row[];
    const statusRows = (curRows[0]?.status ?? []) as Row[];
    const statusOf = (m: number, st: string) =>
      num(statusRows.find((r) => num(r.m) === m && r.st === st)?.n);
    const deducts = (curRows[0]?.deducts ?? []) as Row[];
    const total = months.find((r) => r.dim === 'total') ?? {};
    const c = cmpRows[0] ?? {};
    const cur = this.profitOf(
      num(total.rev_new),
      deducts.find((r) => r.dim === 'total'),
    );
    const prev = this.profitOf(num(c.rev_new), c);
    return {
      period: this.periodInfo(period, q.year),
      compareLabel: cmp.label,
      compareRange: { from: cmp.from, to: cmp.to, months: cmp.months },
      updatedAt,
      cards: {
        newCustomers: this.base.card(
          num(total.new_customers),
          num(c.new_customers),
        ),
        revenueNew: this.base.card(num(total.rev_new), num(c.rev_new)),
        netRevenue: this.base.card(cur.netRevenue, prev.netRevenue),
        profit: this.base.card(cur.profit, prev.profit),
        margin: this.base.card(cur.margin, prev.margin),
      },
      byMonth: period.months.map((m) => {
        const r = months.find((x) => x.dim === 'month' && num(x.m) === m) ?? {};
        return {
          m,
          newCustomers: num(r.new_customers),
          revenueNew: num(r.rev_new),
          activeCustomers: num(r.customers),
          ...this.profitOf(
            num(r.rev_new),
            deducts.find((x) => x.dim === 'month' && num(x.m) === m),
          ),
        };
      }),
      /** Khách cha mua trong tháng theo trạng thái (như Quản Trị › Khách Hàng): mới / quay lại
       *  (có mua tháng trước) / tái kích hoạt (không mua tháng trước, không phải khách mới). */
      byMonthStatus: period.months.map((m) => ({
        m,
        newCustomers: statusOf(m, 'new'),
        repeat: statusOf(m, 'repeat'),
        reacquired: statusOf(m, 'reacquired'),
      })),
      list: ((curRows[0]?.list ?? []) as Row[])
        .map((r) => ({
          parentName: (r.parent_name as string | null) ?? null,
          firstDate: r.first_d ? str(r.first_d) : null,
          customerType: (r.customer_type as string | null) ?? null,
          region: (r.region as string | null) ?? null,
          orders: num(r.orders),
          amount: num(r.amount),
          ...this.profitOf(num(r.amount), r),
        }))
        .sort((a, b) => b.amount - a.amount),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Danh sách cho bộ lọc
  // ─────────────────────────────────────────────────────────────────────────
  async getFilterOptions() {
    const lake = await this.base.dataLakeReady();
    const thisYear = parts(todayVn()).y;
    const years: number[] = [];
    for (let y = parts(CALENDAR_START).y; y <= thisYear; y++) years.push(y);

    const [groups, names, regions, productGroups, types, brands, products] =
      await Promise.all([
        this.prisma.$queryRaw<{ id: number; name: string }[]>`
          SELECT id, name FROM customer_groups
          WHERE id <> ALL(${EXCLUDED_GROUP_IDS}::int[]) ORDER BY name`,
        this.prisma.$queryRaw<{ name: string }[]>`
          SELECT DISTINCT c.name FROM customers c
          WHERE c.id IN (
              SELECT DISTINCT i."customerId" FROM invoices i
              JOIN analytics_sale_team_members m ON m.user_id = i."soldById"
              JOIN analytics_sale_teams t ON t.id = m.team_id AND t.is_sale
              WHERE i.status <> 2 AND i."customerId" IS NOT NULL)
            AND c.name IS NOT NULL AND c."isActive"
          ORDER BY 1`,
        lake
          ? this.prisma.$queryRaw<{ name: string }[]>`
            SELECT DISTINCT region AS name FROM data_lake.new_province WHERE region IS NOT NULL ORDER BY 1`
          : Promise.resolve([] as { name: string }[]),
        this.prisma.$queryRaw<{ name: string }[]>`
          SELECT DISTINCT group_name AS name FROM analytics_product_groups
          UNION SELECT unnest(ARRAY['Nhóm B','Nhóm C','Chưa Phân Loại'])
          ORDER BY 1`,
        this.prisma.$queryRaw<{ name: string }[]>`
          SELECT DISTINCT parent_name AS name FROM products
          WHERE parent_name IS NOT NULL AND "isActive" ORDER BY 1`,
        this.prisma.$queryRaw<{ name: string }[]>`
          SELECT DISTINCT tm.name FROM products p JOIN trade_marks tm ON tm.id = p."tradeMarkId"
          WHERE tm.name IS NOT NULL AND p."isActive" ORDER BY 1`,
        this.prisma.$queryRaw<{ code: string; name: string }[]>`
          SELECT DISTINCT ON (p.code) p.code, p.name FROM products p
          WHERE p."isActive"
            AND p.id IN (SELECT DISTINCT "productId" FROM invoice_details WHERE "productId" IS NOT NULL)
          ORDER BY p.code, p.id`,
      ]);

    return {
      years,
      customerTypes: CUSTOMER_TYPES,
      customerGroups: groups,
      customerNames: names.map((r) => r.name),
      regions: regions.map((r) => r.name),
      productGroups: productGroups.map((r) => r.name),
      productTypes: types.map((r) => r.name),
      brands: brands.map((r) => r.name),
      productPhases: PRODUCT_PHASES,
      products: products.sort((a, b) => a.name.localeCompare(b.name, 'vi')),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Cấu hình (bảng thay Excel dim_customer_key / DAX viết cứng)
  // ─────────────────────────────────────────────────────────────────────────
  async listCustomerList(listKey: KhListKey) {
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT l.id, l.customer_code, l.customer_name, l.note,
             (SELECT c.name FROM customers c WHERE c.code = l.customer_code ORDER BY c.id LIMIT 1) AS pos_name
      FROM analytics_customer_lists l
      WHERE l.list_key = ${listKey}
      ORDER BY l.customer_code`;
    return rows.map((r) => ({
      id: num(r.id),
      customerCode: str(r.customer_code),
      customerName: (r.pos_name ?? r.customer_name ?? null) as string | null,
      inPos: r.pos_name != null,
      note: (r.note as string | null) ?? null,
    }));
  }

  async addCustomerList(dto: KhCustomerListItemDto) {
    const code = dto.customerCode.trim();
    const exists = await this.prisma.$queryRaw<Row[]>`
      SELECT id FROM analytics_customer_lists WHERE list_key = ${dto.listKey} AND customer_code = ${code}`;
    if (exists.length)
      throw new BadRequestException(`Mã khách "${code}" đã có trong danh sách`);
    const name = await this.prisma.$queryRaw<Row[]>`
      SELECT name FROM customers WHERE code = ${code} ORDER BY id LIMIT 1`;
    await this.prisma.$executeRaw`
      INSERT INTO analytics_customer_lists (list_key, customer_code, customer_name, note)
      VALUES (${dto.listKey}, ${code}, ${(name[0]?.name as string | undefined) ?? null}, ${dto.note ?? null})`;
    return { ok: true };
  }

  async deleteCustomerList(id: number) {
    const n = await this.prisma
      .$executeRaw`DELETE FROM analytics_customer_lists WHERE id = ${id}`;
    if (!n) throw new NotFoundException('Không tìm thấy dòng cấu hình');
    return { ok: true };
  }

  async listSalePics() {
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT id, group_name, team_name, sort_order FROM analytics_customer_sale_pics
      ORDER BY sort_order, group_name`;
    return rows.map((r) => ({
      id: num(r.id),
      groupName: str(r.group_name),
      teamName: (r.team_name as string | null) ?? null,
      sortOrder: num(r.sort_order),
    }));
  }

  async createSalePic(dto: KhSalePicDto) {
    const dup = await this.prisma.$queryRaw<Row[]>`
      SELECT id FROM analytics_customer_sale_pics WHERE lower(group_name) = lower(${dto.groupName.trim()})`;
    if (dup.length)
      throw new BadRequestException(`Nhóm "${dto.groupName}" đã có`);
    await this.prisma.$executeRaw`
      INSERT INTO analytics_customer_sale_pics (group_name, team_name, sort_order)
      VALUES (${dto.groupName.trim()}, ${dto.teamName?.trim() || null}, ${dto.sortOrder ?? 0})`;
    return { ok: true };
  }

  async updateSalePic(id: number, dto: KhSalePicUpdateDto) {
    const n = await this.prisma.$executeRaw`
      UPDATE analytics_customer_sale_pics SET
        group_name = COALESCE(${dto.groupName?.trim() ?? null}, group_name),
        team_name = CASE WHEN ${dto.teamName !== undefined} THEN ${dto.teamName?.trim() || null} ELSE team_name END,
        sort_order = COALESCE(${dto.sortOrder ?? null}::int, sort_order),
        updated_at = now()
      WHERE id = ${id}`;
    if (!n) throw new NotFoundException('Không tìm thấy dòng cấu hình');
    return { ok: true };
  }

  async deleteSalePic(id: number) {
    const n = await this.prisma
      .$executeRaw`DELETE FROM analytics_customer_sale_pics WHERE id = ${id}`;
    if (!n) throw new NotFoundException('Không tìm thấy dòng cấu hình');
    return { ok: true };
  }

  async listSaleRepRules() {
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT id, sale_pic, customer_type, region, sale_rep, priority
      FROM analytics_customer_sale_rep_rules ORDER BY priority, id`;
    return rows.map((r) => ({
      id: num(r.id),
      salePic: str(r.sale_pic),
      customerType: (r.customer_type as string | null) ?? null,
      region: (r.region as string | null) ?? null,
      saleRep: str(r.sale_rep),
      priority: num(r.priority),
    }));
  }

  async createSaleRepRule(dto: KhSaleRepRuleDto) {
    await this.prisma.$executeRaw`
      INSERT INTO analytics_customer_sale_rep_rules (sale_pic, customer_type, region, sale_rep, priority)
      VALUES (${dto.salePic.trim()}, ${dto.customerType?.trim() || null}, ${dto.region?.trim() || null},
              ${dto.saleRep.trim()}, ${dto.priority})`;
    return { ok: true };
  }

  async updateSaleRepRule(id: number, dto: KhSaleRepRuleUpdateDto) {
    const n = await this.prisma.$executeRaw`
      UPDATE analytics_customer_sale_rep_rules SET
        sale_pic = COALESCE(${dto.salePic?.trim() ?? null}, sale_pic),
        customer_type = CASE WHEN ${dto.customerType !== undefined} THEN ${dto.customerType?.trim() || null} ELSE customer_type END,
        region = CASE WHEN ${dto.region !== undefined} THEN ${dto.region?.trim() || null} ELSE region END,
        sale_rep = COALESCE(${dto.saleRep?.trim() ?? null}, sale_rep),
        priority = COALESCE(${dto.priority ?? null}::int, priority),
        updated_at = now()
      WHERE id = ${id}`;
    if (!n) throw new NotFoundException('Không tìm thấy dòng cấu hình');
    return { ok: true };
  }

  async deleteSaleRepRule(id: number) {
    const n = await this.prisma
      .$executeRaw`DELETE FROM analytics_customer_sale_rep_rules WHERE id = ${id}`;
    if (!n) throw new NotFoundException('Không tìm thấy dòng cấu hình');
    return { ok: true };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // CTE dùng chung của báo cáo Khách Hàng
  // ─────────────────────────────────────────────────────────────────────────
  /** ISFILTERED(dim_product): có lọc theo hàng → số cấp dòng hàng. */
  productFilter(q: KhachHangQueryDto): boolean {
    return !!(
      q.productGroup ||
      q.productType ||
      q.brand ||
      q.productPhase ||
      q.productCode ||
      productMultiConds(q, 'x', 'x.product_code').length > 0
    );
  }

  /**
   * WITH-chain: baseCtes (cust, prod, invx, line_raw …) + kgrp, kflag, fp*, ph, kname,
   * kinv, kline_all (mọi lọc hàng trừ thương hiệu), kline. Mọi SELECT dùng alias x.
   */
  async ctes(
    q: KhachHangQueryDto,
    dateCond: Prisma.Sql,
    opts: CteOpts = {},
  ): Promise<Prisma.Sql> {
    const lake = await this.base.dataLakeReady();
    // Phạm vi loại hàng là phạm vi của sổ (như các tab Kinh Doanh): tiền hoá đơn = các dòng trong phạm vi.
    const baseQ = {
      ...pickSalesScope(q),
      year: q.year,
      months: q.months,
      customerGroupId: q.customerGroupId,
      region: q.region,
      productTypes: q.productTypes,
    } as AnalyticsBusinessQueryDto;
    const base = await this.base.baseCtes(baseQ, dateCond, {
      ledger: true,
      returns: true,
    });

    const custConds = (alias: string): Prisma.Sql => {
      const t = Prisma.raw(alias);
      const c: Prisma.Sql[] = [];
      if (q.customerType)
        c.push(
          Prisma.sql`lower(${t}.customer_type) = lower(${q.customerType})`,
        );
      if (q.customerName)
        c.push(
          Prisma.sql`${t}.customer_code IN (SELECT code FROM cust_base WHERE name = ${q.customerName})`,
        );
      if (opts.groupContains?.length || opts.vipCustomers)
        c.push(Prisma.sql`${t}.customer_code IN (SELECT code FROM kgrp)`);
      return c.length ? Prisma.join(c, ' AND ') : Prisma.sql`true`;
    };

    const prodConds: Prisma.Sql[] = [];
    if (q.productGroup)
      prodConds.push(Prisma.sql`pr.group2026 = ${q.productGroup}`);
    if (q.productType)
      prodConds.push(Prisma.sql`pr.product_type = ${q.productType}`);
    if (q.productCode)
      prodConds.push(Prisma.sql`l.product_code = ${q.productCode}`);
    if (q.productPhase)
      prodConds.push(
        Prisma.sql`COALESCE(ph.phase, 'Không Bán') = ${q.productPhase}`,
      );
    // Chọn nhiều: danh mục / mã hàng cùng chỗ lọc hàng; thương hiệu tách riêng như bản 1 giá trị.
    prodConds.push(
      ...productMultiConds(
        { categories: q.categories, productCodes: q.productCodes },
        'pr',
        'l.product_code',
      ),
    );
    const prodWhere = prodConds.length
      ? Prisma.join(prodConds, ' AND ')
      : Prisma.sql`true`;
    const brandConds = productMultiConds(
      { brands: q.brands },
      'x',
      'x.product_code',
    );
    if (q.brand) brandConds.push(Prisma.sql`x.brand = ${q.brand}`);
    const brandWhere = brandConds.length
      ? Prisma.join(brandConds, ' AND ')
      : Prisma.sql`true`;

    const chain: Prisma.Sql[] = [base];

    if (opts.groupContains?.length) {
      const like = Prisma.join(
        opts.groupContains.map(
          (s) => Prisma.sql`strpos(lower(cg.name), lower(${s})) > 0`,
        ),
        ' OR ',
      );
      chain.push(Prisma.sql`
        kgrp AS (
          SELECT DISTINCT c.code FROM customer_group_details g
          JOIN customer_groups cg ON cg.id = g."customerGroupId"
          JOIN customers c ON c.id = g."customerId"
          WHERE cg.id <> ALL(${EXCLUDED_GROUP_IDS}::int[]) AND (${like})
        )`);
    } else if (opts.vipCustomers) {
      // Mã gốc = mã bỏ đuôi ".N"; tên dòng = tên mã chính (mã = mã gốc, không có thì mã ngắn nhất),
      // lấy trên cả bảng khách: cust_base của sổ chỉ có mã có hoá đơn trong kỳ, nếu kỳ đó chỉ
      // mã phụ mua thì tên sẽ đổi theo bộ lọc. Khách cha (tra người đại diện) theo mã có trong kỳ.
      const bc = (col: string) =>
        Prisma.sql`regexp_replace(${Prisma.raw(col)}, '\\.[0-9]+$', '')`;
      const mainFirst = (col: string) =>
        Prisma.sql`(${Prisma.raw(col)} = k.bc) DESC, length(${Prisma.raw(col)}), ${Prisma.raw(col)}`;
      chain.push(Prisma.sql`
        kvip AS (
          SELECT DISTINCT ${bc('c.code')} AS bc
          FROM customer_group_details g
          JOIN customer_groups cg ON cg.id = g."customerGroupId"
          JOIN customers c ON c.id = g."customerId"
          WHERE cg.name = ${VIP_GROUP_NAME}
        ),
        kvipn AS (
          SELECT DISTINCT ON (k.bc) k.bc, c.name
          FROM kvip k JOIN customers c ON ${bc('c.code')} = k.bc
          ORDER BY k.bc, ${mainFirst('c.code')}
        ),
        kgrp AS (
          SELECT cb.code, k.bc, n.name AS row_name,
                 first_value(cu.parent_name) OVER w AS row_parent
          FROM cust_base cb
          JOIN kvip k ON k.bc = ${bc('cb.code')}
          JOIN kvipn n ON n.bc = k.bc
          LEFT JOIN cust cu ON cu.id = cb.id
          WINDOW w AS (PARTITION BY k.bc ORDER BY ${mainFirst('cb.code')})
        )`);
    }

    // is_layer1_persale / is_layer2_vip: mã khách hoặc mã bỏ đuôi ".1…" có trong danh sách.
    chain.push(Prisma.sql`
      kflag AS (
        SELECT cb.code,
          bool_or(kl.list_key = 'key_persale') AS is_l1,
          bool_or(kl.list_key = 'vip_layer2') AS is_l2
        FROM cust_base cb
        JOIN analytics_customer_lists kl ON kl.list_key IN ('key_persale', 'vip_layer2')
          AND kl.customer_code IN (cb.code,
            CASE WHEN strpos(cb.code, '.1') > 0 THEN left(cb.code, strpos(cb.code, '.1') - 1) ELSE cb.code END)
        GROUP BY cb.code
      ),
      kname AS (
        SELECT cb.code, cb.name, cu.province
        FROM cust_base cb
        JOIN cust cu ON cu.id = cb.id
      ),
      ${this.salePicCtes(Prisma.sql`cust`)}`);

    if (opts.firstPurchase) {
      // invoice[Is New Customer This Month]: tháng mua đầu tiên của khách cha
      // trên TOÀN BỘ bảng invoice của Power BI (mọi người bán trừ soldById 2).
      chain.push(Prisma.sql`
        ${this.fpInvCte(lake)},
        fp_cb AS (
          SELECT DISTINCT ON (c.code) c.code, c.name, lower(c.code) AS lcode, lower(c.name) AS lname
          FROM customers c WHERE c.code IN (SELECT customer_code FROM fp_inv) ORDER BY c.code, c.id
        ),
        fp_rule AS (
          SELECT DISTINCT ON (cb.code) cb.code, r.parent_name
          FROM fp_cb cb JOIN rules r
            ON (r.match_type = 'code' AND cb.lcode = r.pat)
            OR (r.match_type = 'name_contains' AND strpos(cb.lname, r.pat) > 0)
          ORDER BY cb.code, r.priority, r.id
        ),
        fp_cust AS (
          SELECT cb.code, COALESCE(fr.parent_name, cb.name) AS parent_name
          FROM fp_cb cb LEFT JOIN fp_rule fr ON fr.code = cb.code
        ),
        fp AS (
          SELECT COALESCE(fc.parent_name, ${BLANK}) AS pkey, MIN(f.d) AS first_d
          FROM fp_inv f LEFT JOIN fp_cust fc ON fc.code = f.customer_code
          GROUP BY 1
        )`);
    }

    if (q.productPhase) {
      chain.push(Prisma.sql`
        ph AS (
          SELECT z.product_code,
            CASE WHEN ${todayVn()}::date - MIN(z.d) <= 30 THEN 'Mới (0-30 ngày)'
                 WHEN ${todayVn()}::date - MIN(z.d) <= 60 THEN 'Giai đoạn 2 (31-60 ngày)'
                 WHEN ${todayVn()}::date - MIN(z.d) <= 90 THEN 'Giai đoạn 3 (61-90 ngày)'
                 ELSE 'Ngoài 90 ngày' END AS phase
          FROM (
            SELECT p.code AS product_code, (i."purchaseDate" + interval '7 hour')::date AS d
            FROM invoice_details dd
            JOIN invoices i ON i.id = dd."invoiceId"
            JOIN customers c ON c.id = i."customerId"
            JOIN products p ON p.id = dd."productId"
            WHERE i.status <> 2 AND ${notExcludedSeller(Prisma.raw('i."soldById"'))}
              AND c.code NOT IN (SELECT code FROM analytics_management_exclusions WHERE is_active AND kind = 'customer')
            ${
              lake
                ? Prisma.sql`
            UNION ALL
            SELECT od."productCode", (o."purchaseDate" + interval '7 hour')::date
            FROM data_lake.invoice_detail od
            JOIN data_lake.invoice o ON o.code = od."invoiceCode"
            JOIN customers c ON c.code = o."customerCode"
            WHERE o.status <> 2
              AND c.code NOT IN (SELECT code FROM analytics_management_exclusions WHERE is_active AND kind = 'customer')`
                : Prisma.empty
            }
          ) z
          GROUP BY z.product_code
        )`);
    }

    const isNew = opts.firstPurchase
      ? Prisma.sql`(fp.first_d IS NOT NULL AND date_trunc('month', x.d) = date_trunc('month', fp.first_d))`
      : Prisma.sql`false`;
    const fpJoin = opts.firstPurchase
      ? Prisma.sql`LEFT JOIN fp ON fp.pkey = COALESCE(x.parent_name, ${BLANK})`
      : Prisma.empty;
    const phJoin = q.productPhase
      ? Prisma.sql`LEFT JOIN ph ON ph.product_code = l.product_code`
      : Prisma.empty;

    chain.push(Prisma.sql`
      kinv AS (
        SELECT x.*, COALESCE(kf.is_l1, false) AS is_l1, COALESCE(kf.is_l2, false) AS is_l2,
               ${isNew} AS new_cust
        FROM invx x
        LEFT JOIN kflag kf ON kf.code = x.customer_code
        ${fpJoin}
        WHERE ${custConds('x')}
      ),
      -- Dòng bán + dòng trả có tiền (ok = false, không tiền): qty_net = sản lượng thuần
      -- (dòng bán 0 đồng = hàng tặng không tính; dòng trả trừ đi).
      kline_all AS (
        SELECT l.code, l.d, l.ok, l.customer_code, l.parent_name, l.customer_type, l.product_code,
               ROUND(l.quantity)::float8 AS quantity, ROUND(l.sub_total)::float8 AS sub_total,
               pr.product_type, pr.brand, pr.category, pr.group2026, cu.region,
               (CASE WHEN l.ok AND ROUND(l.sub_total) <> 0 THEN ROUND(l.quantity) ELSE 0 END)::float8 AS qty_net
        FROM line_raw l
        LEFT JOIN prod pr ON pr.code = l.product_code
        LEFT JOIN cust cu ON cu.code = l.customer_code
        ${phJoin}
        WHERE ${custConds('l')} AND ${prodWhere}
        UNION ALL
        SELECT l.return_code, l.d, false, l.customer_code, l.parent_name, l.customer_type, l.product_code,
               0::float8, 0::float8,
               pr.product_type, pr.brand, pr.category, pr.group2026, cu.region,
               (-l.quantity)::float8
        FROM ret_line l
        LEFT JOIN prod pr ON pr.code = l.product_code
        LEFT JOIN cust cu ON cu.code = l.customer_code
        ${phJoin}
        WHERE l.amount <> 0 AND ${custConds('l')} AND ${prodWhere}
      ),
      kline AS (SELECT x.* FROM kline_all x WHERE ${brandWhere})`);

    if (opts.money) {
      // Cùng công thức Tổng quan Kinh Doanh: doanh thu thuần = amount − disc − ret (hàng trả theo
      // ngày nhận trả, tính cả dòng trả 0 đồng vì vẫn hoàn giá vốn); lợi nhuận gộp = thuần − cost.
      chain.push(Prisma.sql`
      kmoney AS (
        SELECT x.*, ${isNew} AS new_cust
        FROM (
          SELECT l.code, l.is_new, l.d, l.parent_name, l.product_code, pr.brand,
                 l.sub_total AS amount, l.disc_alloc AS disc, 0::float8 AS ret, l.cost
          FROM line_raw l
          LEFT JOIN prod pr ON pr.code = l.product_code
          ${phJoin}
          WHERE l.ok AND ${custConds('l')} AND ${prodWhere}
          UNION ALL
          SELECT NULL, NULL, l.d, l.parent_name, l.product_code, pr.brand,
                 0::float8, 0::float8, l.amount, -l.cost
          FROM ret_line l
          LEFT JOIN prod pr ON pr.code = l.product_code
          ${phJoin}
          WHERE ${custConds('l')} AND ${prodWhere}
        ) x
        ${fpJoin}
        WHERE ${brandWhere}
      ),
      ${
        this.productFilter(q)
          ? // Có lọc hàng: chỉ hoá đơn có dòng khớp, tiền hoá đơn = tiền các dòng khớp.
            Prisma.sql`
      kinv_f AS (
        SELECT x.code, x.d, x.ok, x.customer_code, x.parent_name, x.customer_type, x.region,
               x.is_l1, x.is_l2, x.new_cust, t.total
        FROM kinv x
        JOIN (
          SELECT m.is_new, m.code, SUM(m.amount)::float8 AS total
          FROM kmoney m WHERE m.code IS NOT NULL GROUP BY m.is_new, m.code
        ) t ON t.is_new = x.is_new AND t.code = x.code
      )`
          : Prisma.sql`kinv_f AS (SELECT x.* FROM kinv x)`
      }`);
    }

    return Prisma.join(chain, ',');
  }

  /**
   * kpic / kcust: sale phụ trách (dim_customers[sale_pic]), team (group_sale_name) và
   * sale đại diện (sale_rep) theo bảng cấu hình. src: CTE khách có cột id, code,
   * customer_type, region (cust của baseCtes / custCte).
   */
  salePicCtes(src: Prisma.Sql): Prisma.Sql {
    return Prisma.sql`
      kpic AS (
        SELECT g."customerId" AS cid, STRING_AGG(DISTINCT cg.name, ', ' ORDER BY cg.name) AS sale_pic
        FROM customer_group_details g
        JOIN customer_groups cg ON cg.id = g."customerGroupId"
        WHERE lower(cg.name) IN (SELECT lower(group_name) FROM analytics_customer_sale_pics)
        GROUP BY g."customerId"
      ),
      kcust AS (
        SELECT cu.code, cu.customer_type, cu.region, kp.sale_pic,
          (SELECT sp.team_name FROM analytics_customer_sale_pics sp
           WHERE lower(sp.group_name) = lower(kp.sale_pic) LIMIT 1) AS team_name,
          COALESCE((
            SELECT r.sale_rep FROM analytics_customer_sale_rep_rules r
            WHERE lower(r.sale_pic) = lower(kp.sale_pic)
              AND (r.customer_type IS NULL OR lower(r.customer_type) = lower(cu.customer_type))
              AND (r.region IS NULL OR lower(r.region) = lower(cu.region))
            ORDER BY r.priority, r.id LIMIT 1), 'noname') AS sale_rep
        FROM ${src} cu LEFT JOIN kpic kp ON kp.cid = cu.id
      )`;
  }

  /**
   * Lịch sử mua để tính khách mới (tháng mua đầu tiên của khách cha) — cùng phạm vi với Kinh Doanh:
   * mọi người bán trừ EXCLUDED_SELLER_IDS, khách đang hoạt động, gồm hoá đơn cũ.
   */
  fpInvCte(lake: boolean): Prisma.Sql {
    return Prisma.sql`
      fp_inv AS (
        SELECT (i."purchaseDate" + interval '7 hour')::date AS d, c.code AS customer_code
        FROM invoices i JOIN customers c ON c.id = i."customerId"
        WHERE i.status <> 2 AND ${notExcludedSeller(Prisma.raw('i."soldById"'))}
        ${
          lake
            ? Prisma.sql`
        UNION ALL
        SELECT (o."purchaseDate" + interval '7 hour')::date, c.code
        FROM data_lake.invoice o JOIN customers c ON c.code = o."customerCode"
        WHERE o.status <> 2`
            : Prisma.empty
        }
      )`;
  }

  /** Chỉ số cấp dòng; full = false: chỉ Doanh số + Sản lượng (đủ khi không lọc theo hàng). */
  lineMetrics(full: boolean): Prisma.Sql {
    // Sản lượng = sản lượng thuần (qty_net của kline); doanh số / số đơn / số khách lọc ok.
    if (full)
      return Prisma.sql`
      COALESCE(SUM(x.sub_total) FILTER (WHERE x.ok), 0)::float8 AS amount,
      COUNT(DISTINCT (x.code) COLLATE "C") FILTER (WHERE x.ok)::int AS orders,
      COUNT(DISTINCT (COALESCE(x.customer_code, ${BLANK})) COLLATE "C") FILTER (WHERE x.ok)::int AS customers,
      COALESCE(SUM(x.qty_net), 0)::float8 AS quantity`;
    return Prisma.sql`
      COALESCE(SUM(x.sub_total) FILTER (WHERE x.ok), 0)::float8 AS amount,
      0 AS orders, 0 AS customers,
      COALESCE(SUM(x.qty_net), 0)::float8 AS quantity`;
  }

  extraMetrics(): Prisma.Sql {
    return Prisma.sql`
      COUNT(DISTINCT (COALESCE(x.parent_name, ${BLANK})) COLLATE "C") FILTER (WHERE x.new_cust)::int AS new_customers,
      COALESCE(SUM(x.total) FILTER (WHERE x.ok AND x.new_cust), 0)::float8 AS rev_new,
      COALESCE(SUM(x.total) FILTER (WHERE x.ok AND x.is_l1), 0)::float8 AS rev_l1,
      COALESCE(SUM(x.total) FILTER (WHERE x.ok AND x.is_l2), 0)::float8 AS rev_l2`;
  }

  /** Chạy 1 câu SQL với JIT tắt (SET LOCAL trong transaction): câu CTE dài làm JIT tốn vài giây. */
  run(sql: Prisma.Sql): Promise<Row[]> {
    return this.prisma
      .$transaction([
        this.prisma.$queryRaw(analyticsSettings(sql)),
        this.prisma.$queryRaw<Row[]>(sql),
      ])
      .then(([, rows]) => rows);
  }

  /** SELECT (json_agg của từng câu con) AS <tên>, … — nhiều kết quả trong 1 câu, CTE tính 1 lần. */
  jsonSelect(parts: Record<string, Prisma.Sql>): Prisma.Sql {
    return Prisma.sql`SELECT ${Prisma.join(
      Object.entries(parts).map(
        ([name, sql]) =>
          Prisma.sql`(SELECT COALESCE(json_agg(t), '[]'::json) FROM (${sql}) t) AS ${Prisma.raw(`"${name}"`)}`,
      ),
    )}`;
  }

  periodInfo(p: CurrentPeriod, year: number) {
    return { from: p.min, to: p.max, months: p.months, year };
  }

  /** Doanh thu thuần / giá vốn / lợi nhuận gộp từ doanh số + các khoản trừ (disc, ret, cost của kmoney). */
  profitOf(amount: number, r: Row = {}) {
    const netRevenue = amount - num(r.disc) - num(r.ret);
    const cost = num(r.cost);
    const profit = netRevenue - cost;
    return {
      netRevenue,
      cost,
      profit,
      margin: netRevenue ? profit / netRevenue : null,
    };
  }

  agg(r: Row): LineAgg {
    return {
      amount: num(r.amount),
      orders: num(r.orders),
      customers: num(r.customers),
      quantity: num(r.quantity),
    };
  }
}
