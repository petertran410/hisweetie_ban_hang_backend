import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AnalyticsReportsService,
  analyticsSettings,
  productMultiConds,
} from '../analytics-reports.service';
import { AnalyticsPrismaService } from './analytics-prisma.service';
import { hasSalesScope } from './analytics-sales-scope';
import {
  AnalyticsKinhDoanhService,
  type AggOut,
  type KRange,
} from './analytics-kinh-doanh.service';
import type {
  BcDinhKiQueryDto,
  BcDinhKiUnit,
  KdExpenseGroupDto,
} from './analytics-kinh-doanh.dto';
import { normalizeLabel } from '../../approval-lifecycle/approval-lifecycle.constants';
import {
  EXPENSE_GROUP_KIND,
  EXPENSE_GROUPS,
  POS_GO_LIVE,
  defaultExpenseGroup,
  expenseTotals,
  loadExpenseOverrides,
  pendingExpenses,
  resolveExpenseGroup,
  type ExpenseGroupOrUnmapped,
} from './analytics-expenses';
import {
  addDays,
  daxDate,
  diffDays,
  edate,
  isoWeekday,
  mergeRanges,
  parts,
  todayVn,
  type IsoDate,
} from './analytics-period';

// ═════════════════════════════════════════════════════════════════════════════
// Phân tích › Kinh Doanh › BC Định Kì (báo cáo cho sếp): tab Tóm tắt + Kinh doanh.
// Mọi số dựng trên sổ bán hàng chung (ledger): bỏ nội bộ, bỏ user 2, lọc loại hàng /
// thương hiệu / danh mục / mã hàng. Doanh số = Thành tiền (cùng cơ sở với KPI).
// ═════════════════════════════════════════════════════════════════════════════

export interface DkRange {
  from: IsoDate;
  to: IsoDate;
}

export interface DkPeriods {
  unit: BcDinhKiUnit;
  today: IsoDate;
  /** Cả kỳ (đầu → cuối kỳ, kể cả ngày chưa tới). */
  full: DkRange;
  /** Kỳ này: đầu kỳ → min(cuối kỳ, hôm nay). */
  current: DkRange;
  /** Kỳ trước: cùng số ngày đã qua tính từ đầu kỳ trước (không vượt cuối kỳ trước). */
  previous: DkRange;
  /** Cùng kỳ năm trước: tuần lùi 364 ngày (giữ thứ), tháng / quý / năm lùi 12 tháng. */
  lastYear: DkRange;
  elapsedDays: number;
  totalDays: number;
}

export interface Triple {
  current: number;
  previous: number;
  lastYear: number;
}

export interface DkPlan {
  planToDate: number | null;
  planFull: number | null;
}

export interface LedgerRow {
  k: string;
  team: string | null;
  amount: number;
  disc: number;
  ret: number;
  cost: number;
  retCost: number;
  /** Phí giao hàng khách trả (invoices.shippingFee) — chỉ khi withShipping. */
  ship: number;
}

const minDate = (a: IsoDate, b: IsoDate) => (a < b ? a : b);
const maxDate = (a: IsoDate, b: IsoDate) => (a > b ? a : b);
const daysInMonth = (y: number, m: number) => parts(daxDate(y, m + 1, 0)).d;

/** Đầu kỳ chứa ngày d. */
function periodStart(unit: BcDinhKiUnit, d: IsoDate): IsoDate {
  const { y, m } = parts(d);
  if (unit === 'week') return addDays(d, 1 - isoWeekday(d));
  if (unit === 'month') return daxDate(y, m, 1);
  if (unit === 'quarter') return daxDate(y, Math.floor((m - 1) / 3) * 3 + 1, 1);
  return daxDate(y, 1, 1);
}

/** Cuối kỳ bắt đầu từ start. */
function periodEnd(unit: BcDinhKiUnit, start: IsoDate): IsoDate {
  const { y, m } = parts(start);
  if (unit === 'week') return addDays(start, 6);
  if (unit === 'month') return daxDate(y, m + 1, 0);
  if (unit === 'quarter') return daxDate(y, m + 3, 0);
  return daxDate(y, 12, 31);
}

/** Đầu kỳ thứ n tính từ kỳ bắt đầu ở start (n âm = lùi). */
function shiftPeriod(unit: BcDinhKiUnit, start: IsoDate, n: number): IsoDate {
  const { y, m } = parts(start);
  if (unit === 'week') return addDays(start, 7 * n);
  if (unit === 'month') return daxDate(y, m + n, 1);
  if (unit === 'quarter') return daxDate(y, m + 3 * n, 1);
  return daxDate(y + n, 1, 1);
}

/** Ngày tương ứng năm trước. */
function lastYearDate(unit: BcDinhKiUnit, d: IsoDate): IsoDate {
  return unit === 'week' ? addDays(d, -364) : edate(d, -12);
}

/** Kỳ này / kỳ trước / cùng kỳ năm trước của kỳ chứa refDate (refDate ≥ hôm nay → hôm nay). */
export function dkPeriods(
  unit: BcDinhKiUnit,
  refDate?: string,
  today: IsoDate = todayVn(),
): DkPeriods {
  const ref = refDate && refDate < today ? refDate : today;
  const start = periodStart(unit, ref);
  const end = periodEnd(unit, start);
  const curTo = minDate(end, today);
  const elapsedDays = diffDays(start, curTo) + 1;
  const prevStart = shiftPeriod(unit, start, -1);
  const prevEnd = periodEnd(unit, prevStart);
  // Kỳ đã trọn → so trọn kỳ trước; kỳ đang chạy → cùng số ngày đã qua.
  const prevTo =
    curTo === end
      ? prevEnd
      : minDate(addDays(prevStart, elapsedDays - 1), prevEnd);
  return {
    unit,
    today,
    full: { from: start, to: end },
    current: { from: start, to: curTo },
    previous: { from: prevStart, to: prevTo },
    lastYear: {
      from: lastYearDate(unit, start),
      to: lastYearDate(unit, curTo),
    },
    elapsedDays,
    totalDays: diffDays(start, end) + 1,
  };
}

/** Các mốc của biểu đồ xu hướng (mốc cuối = kỳ này, cắt tới hôm nay) + mốc năm trước tương ứng. */
export function dkTrendBuckets(
  p: DkPeriods,
): { key: string; label: string; cur: DkRange; ly: DkRange }[] {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yy = (y: number) => String(y).slice(-2);
  // Năm: 12 tháng của năm (tới tháng hiện tại); các kỳ khác: N kỳ gần nhất.
  const unit: BcDinhKiUnit = p.unit === 'year' ? 'month' : p.unit;
  const n = { week: 13, month: 12, quarter: 8, year: 12 }[p.unit];
  const starts: IsoDate[] = [];
  if (p.unit === 'year') {
    for (let i = 0; i < 12; i++) {
      const s = shiftPeriod('month', p.full.from, i);
      if (s > p.current.to) break;
      starts.push(s);
    }
  } else {
    for (let i = n - 1; i >= 0; i--)
      starts.push(shiftPeriod(unit, p.current.from, -i));
  }
  return starts.map((s) => {
    const to = minDate(periodEnd(unit, s), p.current.to);
    const { y, m, d } = parts(s);
    const label =
      unit === 'week'
        ? `${pad(d)}/${pad(m)}`
        : unit === 'month'
          ? `${pad(m)}/${yy(y)}`
          : `Q${Math.floor((m - 1) / 3) + 1}/${yy(y)}`;
    return {
      key: s,
      label,
      cur: { from: s, to },
      ly: { from: lastYearDate(unit, s), to: lastYearDate(unit, to) },
    };
  });
}

/** Kế hoạch của khoảng ngày: chỉ tiêu tháng × số ngày của tháng nằm trong khoảng ÷ số ngày của tháng. */
export function dkPlanOf(
  monthly: Map<string, number>,
  range: DkRange,
): number | null {
  if (!monthly.size) return null;
  let total = 0;
  let any = false;
  const { y: y0, m: m0 } = parts(range.from);
  for (let i = 0; ; i++) {
    const first = daxDate(y0, m0 + i, 1);
    if (first > range.to) break;
    const { y, m } = parts(first);
    const v = monthly.get(`${y}-${m}`);
    if (v === undefined) continue;
    any = true;
    const last = daxDate(y, m + 1, 0);
    const days =
      diffDays(maxDate(first, range.from), minDate(last, range.to)) + 1;
    total += (v * days) / daysInMonth(y, m);
  }
  return any ? total : null;
}

/** Các (năm, tháng) mà khoảng ngày chạm tới. */
function monthsOf(range: DkRange): { y: number; m: number }[] {
  const out: { y: number; m: number }[] = [];
  const { y: y0, m: m0 } = parts(range.from);
  for (let i = 0; ; i++) {
    const first = daxDate(y0, m0 + i, 1);
    if (first > range.to) break;
    out.push(parts(first));
  }
  return out;
}

@Injectable()
export class AnalyticsBcDinhKiService {
  constructor(
    private prisma: AnalyticsPrismaService,
    private base: AnalyticsReportsService,
    private kd: AnalyticsKinhDoanhService,
  ) {}

  /** $queryRaw kèm cài đặt phân tích (JIT tắt, tắt nested loop với câu dựng trên sổ). */
  private async qr<T>(sql: Prisma.Sql): Promise<T> {
    const [, rows] = await this.prisma.$transaction([
      this.prisma.$queryRaw(analyticsSettings(sql)),
      this.prisma.$queryRaw<T>(sql),
    ]);
    return rows;
  }

  /**
   * Khoảng c (kỳ này) / p (kỳ trước) / y (cùng kỳ năm trước). Kỳ năm: kỳ trước trùng cùng kỳ
   * năm trước → không tính 2 lần, yKey = 'p'.
   */
  private ranges(p: DkPeriods): { R: KRange[]; yKey: string } {
    const same =
      p.previous.from === p.lastYear.from && p.previous.to === p.lastYear.to;
    const R: KRange[] = [
      { k: 'c', ...p.current },
      { k: 'p', ...p.previous },
    ];
    if (!same) R.push({ k: 'y', ...p.lastYear });
    return { R, yKey: same ? 'p' : 'y' };
  }

  /**
   * Tổng trên sổ bán hàng theo từng khoảng (k) — và theo team nếu byTeam:
   * Thành tiền, giảm giá hoá đơn chia về dòng, tiền hàng trả; withCost thêm giá vốn lúc bán +
   * giá vốn hàng trả (công thức như Quản Trị). Dòng trả chịu cùng bộ lọc sản phẩm.
   */
  private async ledgerTotals(
    q: BcDinhKiQueryDto,
    ranges: KRange[],
    opts: { withCost: boolean; byTeam: boolean; withShipping?: boolean },
  ): Promise<LedgerRow[]> {
    // Chỉ quét các ngày thuộc khoảng (kỳ này / kỳ trước / năm trước cách xa nhau).
    const dateCond = Prisma.sql`(${Prisma.join(
      mergeRanges(ranges).map(
        (r) => Prisma.sql`x.d BETWEEN ${r.from}::date AND ${r.to}::date`,
      ),
      ' OR ',
    )})`;
    const ctes = await this.base.baseCtes(q, dateCond, {
      ledger: true,
      returns: true,
    });
    const values = Prisma.join(
      ranges.map(
        (r) => Prisma.sql`(${r.k}::text, ${r.from}::date, ${r.to}::date)`,
      ),
    );
    const retConds = productMultiConds(q, 'r', 'r.product_code');
    const retAnd = retConds.length
      ? Prisma.sql`AND ${Prisma.join(retConds, ' AND ')}`
      : Prisma.empty;
    // Không chọn giá vốn khi không cần → Postgres bỏ luôn bước tra giá vốn của sổ.
    const cost = opts.withCost
      ? Prisma.sql`CASE WHEN l.ok THEN l.cost ELSE 0 END`
      : Prisma.sql`0::float8`;
    const retCost = opts.withCost ? Prisma.sql`r.cost` : Prisma.sql`0::float8`;
    const groupBy = opts.byTeam
      ? Prisma.sql`GROUP BY GROUPING SETS ((u.k), (u.k, u.team_name))`
      : Prisma.sql`GROUP BY u.k`;
    const team = opts.byTeam
      ? Prisma.sql`CASE WHEN GROUPING(u.team_name) = 0 THEN COALESCE(u.team_name, '') END`
      : Prisma.sql`NULL::text`;
    // Phí giao hàng của hoá đơn POS đã tính trong sổ (bỏ HĐ hủy, user 2, nội bộ như sổ bán hàng).
    const ship = opts.withShipping
      ? Prisma.sql`
        UNION ALL
        SELECT rr.k, x.team_name, 0::float8, 0::float8, 0::float8, 0::float8, 0::float8,
               COALESCE(i."shippingFee", 0)::float8
        FROM invx x
        JOIN invoices i ON x.is_new AND i.id = x.id
        JOIN dk_rr rr ON x.d BETWEEN rr.f AND rr.t
        WHERE x.ok AND COALESCE(i."shippingFee", 0) <> 0`
      : Prisma.empty;
    const rows = await this.qr<Record<string, unknown>[]>(Prisma.sql`
      WITH ${ctes},
      dk_rr AS (SELECT * FROM (VALUES ${values}) v(k, f, t)),
      dk_u AS (
        SELECT rr.k, l.team_name,
               CASE WHEN l.ok THEN l.sub_total ELSE 0 END::float8 AS amount,
               CASE WHEN l.ok THEN l.disc_alloc ELSE 0 END::float8 AS disc,
               0::float8 AS ret, (${cost})::float8 AS cost, 0::float8 AS ret_cost,
               0::float8 AS ship
        FROM line l JOIN dk_rr rr ON l.d BETWEEN rr.f AND rr.t
        UNION ALL
        SELECT rr.k, r.team_name, 0::float8, 0::float8, r.amount::float8, 0::float8,
               (${retCost})::float8, 0::float8
        FROM ret_line r JOIN dk_rr rr ON r.d BETWEEN rr.f AND rr.t
        WHERE true ${retAnd}
        ${ship}
      )
      SELECT u.k, ${team} AS team,
             SUM(u.amount)::float8 AS amount, SUM(u.disc)::float8 AS disc,
             SUM(u.ret)::float8 AS ret, SUM(u.cost)::float8 AS cost,
             SUM(u.ret_cost)::float8 AS ret_cost, SUM(u.ship)::float8 AS ship
      FROM dk_u u ${groupBy}`);
    return rows.map((r) => ({
      k: String(r.k),
      team: (r.team as string | null) ?? null,
      amount: Number(r.amount ?? 0),
      disc: Number(r.disc ?? 0),
      ret: Number(r.ret ?? 0),
      cost: Number(r.cost ?? 0),
      retCost: Number(r.ret_cost ?? 0),
      ship: Number(r.ship ?? 0),
    }));
  }

  /** Số khách key có mua trong kỳ so với kỳ trước (cùng cách tính với các trang Kinh Doanh khác). */
  getKeyCustomers(q: BcDinhKiQueryDto) {
    const p = dkPeriods(q.unit, q.refDate);
    return this.kd.countKeyCustomers(
      q,
      [{ k: 'c', ...p.current }],
      [{ k: 'p', ...p.previous }],
      'kỳ trước',
    );
  }

  /** Chỉ tiêu tháng theo team (KPI Sale) cho các tháng của cả kỳ. */
  private async teamPlans(
    q: BcDinhKiQueryDto,
    p: DkPeriods,
  ): Promise<{
    total: Map<string, number>;
    byTeam: Map<string, Map<string, number>>;
  }> {
    const byYear = new Map<number, number[]>();
    for (const { y, m } of monthsOf(p.full))
      byYear.set(y, [...(byYear.get(y) ?? []), m]);
    const lists = await Promise.all(
      [...byYear].map(async ([y, months]) =>
        (await this.kd.teamTargets(q, y, months)).map((r) => ({ ...r, y })),
      ),
    );
    const total = new Map<string, number>();
    const byTeam = new Map<string, Map<string, number>>();
    for (const r of lists.flat()) {
      const key = `${r.y}-${r.month}`;
      total.set(key, (total.get(key) ?? 0) + r.value);
      const t = byTeam.get(r.team) ?? new Map<string, number>();
      t.set(key, (t.get(key) ?? 0) + r.value);
      byTeam.set(r.team, t);
    }
    return { total, byTeam };
  }

  /** Chỉ tiêu tháng theo nhóm hàng 2026 cho các tháng của cả kỳ. */
  private async groupPlans(
    p: DkPeriods,
  ): Promise<Map<string, Map<string, number>>> {
    const months = monthsOf(p.full);
    const maps = await Promise.all(
      months.map(({ y, m }) => this.kd.group2026Targets(y, m)),
    );
    const out = new Map<string, Map<string, number>>();
    months.forEach(({ y, m }, i) => {
      for (const [g, v] of maps[i]) {
        const t = out.get(g) ?? new Map<string, number>();
        t.set(`${y}-${m}`, v);
        out.set(g, t);
      }
    });
    return out;
  }

  private plan(monthly: Map<string, number> | undefined, p: DkPeriods): DkPlan {
    if (!monthly) return { planToDate: null, planFull: null };
    return {
      planToDate: dkPlanOf(monthly, p.current),
      planFull: dkPlanOf(monthly, p.full),
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Tab Tóm tắt + Kinh doanh: số bán hàng theo kỳ
  // ───────────────────────────────────────────────────────────────────────────
  async getSales(q: BcDinhKiQueryDto) {
    const p = dkPeriods(q.unit, q.refDate);
    const { R, yKey } = this.ranges(p);
    const RP = R.slice(0, 2);
    const buckets = dkTrendBuckets(p);
    const TR: KRange[] = buckets.flatMap((b, i) => [
      { k: `t${i}`, ...b.cur },
      { k: `l${i}`, ...b.ly },
    ]);
    const BREAK = ['team', 'channel', 'region', 'group2026', 'brand'];

    const [[lines, parents, products], newCus, teamPlan, groupPlan, ledger] =
      await Promise.all([
        this.kd.aggMulti(q, [
          {
            level: 'line',
            sets: [[], ...BREAK.map((d) => [d])],
            ranges: R,
          },
          { level: 'line', sets: [['parent_name']], ranges: R },
          {
            level: 'line',
            sets: [['product_code', 'product_name']],
            ranges: RP,
          },
        ]),
        this.kd.firstOrderCustomers(q, R),
        this.teamPlans(q, p),
        // Chỉ tiêu nhóm hàng là của cả công ty → không so khi đang lọc khách / người bán.
        hasSalesScope(q)
          ? new Map<string, Map<string, number>>()
          : this.groupPlans(p),
        // Doanh thu thuần (c/p/y) + doanh số các mốc xu hướng: 1 câu trên sổ (nhẹ hơn aggMulti).
        this.ledgerTotals(q, [...R, ...TR], { withCost: false, byTeam: false }),
      ]);

    const total = (k: string) => lines.find((r) => r.set === 0 && r.k === k);
    const triple = (f: (k: string) => number): Triple => ({
      current: f('c'),
      previous: f('p'),
      lastYear: f(yKey),
    });
    const sales = triple((k) => total(k)?.amount ?? 0);
    const orders = triple((k) => total(k)?.orders ?? 0);
    const net = triple((k) => {
      const r = ledger.find((x) => x.k === k);
      return r ? r.amount - r.disc - r.ret : 0;
    });
    // Khách mua = số khách cha có đơn trong kỳ (theo bộ lọc sản phẩm).
    const customers = triple(
      (k) =>
        parents.filter((r) => r.k === k && r.orders > 0 && r.dims.parent_name)
          .length,
    );
    const newCustomers = triple(
      (k) => newCus.find((r) => r.team === null && r.k === k)?.n ?? 0,
    );
    const aov: Triple = {
      current: orders.current ? sales.current / orders.current : 0,
      previous: orders.previous ? sales.previous / orders.previous : 0,
      lastYear: orders.lastYear ? sales.lastYear / orders.lastYear : 0,
    };

    // Bảng theo 1 chiều: doanh số kỳ này / kỳ trước / cùng kỳ (+ số đơn).
    const breakdown = (dim: string) => {
      const set = BREAK.indexOf(dim) + 1;
      const rows = lines.filter((r) => r.set === set);
      const keys = [...new Set(rows.map((r) => r.dims[dim] ?? null))];
      const get = (key: string | null, k: string) =>
        rows.find((r) => r.k === k && (r.dims[dim] ?? null) === key);
      return keys
        .map((key) => ({
          key,
          current: get(key, 'c')?.amount ?? 0,
          previous: get(key, 'p')?.amount ?? 0,
          lastYear: get(key, yKey)?.amount ?? 0,
          orders: get(key, 'c')?.orders ?? 0,
        }))
        .filter((r) => r.current || r.previous || r.lastYear)
        .sort((a, b) => b.current - a.current || b.previous - a.previous);
    };

    const teamRows = breakdown('team');
    for (const t of teamPlan.byTeam.keys())
      if (!teamRows.some((r) => r.key === t))
        teamRows.push({
          key: t,
          current: 0,
          previous: 0,
          lastYear: 0,
          orders: 0,
        });
    const teams = teamRows.map((r) => ({
      ...r,
      newCustomers:
        newCus.find((x) => x.k === 'c' && x.team === (r.key ?? ''))?.n ?? 0,
      ...this.plan(r.key ? teamPlan.byTeam.get(r.key) : undefined, p),
    }));

    const groupRows = breakdown('group2026');
    for (const g of groupPlan.keys())
      if (!groupRows.some((r) => r.key === g))
        groupRows.push({
          key: g,
          current: 0,
          previous: 0,
          lastYear: 0,
          orders: 0,
        });
    const groups = groupRows
      .map((r) => ({
        ...r,
        ...this.plan(r.key ? groupPlan.get(r.key) : undefined, p),
      }))
      .sort((a, b) => (a.key ?? '').localeCompare(b.key ?? '', 'vi'));

    // Top tăng / giảm so với kỳ trước.
    const deltas = <T extends { current: number; previous: number }>(
      list: T[],
    ) => {
      const withDelta = list.map((x) => ({
        ...x,
        delta: x.current - x.previous,
      }));
      return {
        up: withDelta
          .filter((x) => x.delta > 0)
          .sort((a, b) => b.delta - a.delta)
          .slice(0, 10),
        down: withDelta
          .filter((x) => x.delta < 0)
          .sort((a, b) => a.delta - b.delta)
          .slice(0, 10),
      };
    };
    const byKey = (rows: AggOut[], keyOf: (r: AggOut) => string | null) => {
      const m = new Map<
        string,
        { key: string; name?: string | null; current: number; previous: number }
      >();
      for (const r of rows) {
        const key = keyOf(r);
        if (!key || (r.k !== 'c' && r.k !== 'p')) continue;
        const o = m.get(key) ?? { key, current: 0, previous: 0 };
        if (r.k === 'c') o.current += r.amount;
        else o.previous += r.amount;
        if (r.dims.product_name !== undefined) o.name = r.dims.product_name;
        m.set(key, o);
      }
      return [...m.values()];
    };
    const parentList = byKey(parents, (r) => r.dims.parent_name ?? null);
    const productList = byKey(products, (r) => r.dims.product_code ?? null);
    const cust = deltas(parentList);
    const prod = deltas(productList);

    return {
      unit: q.unit,
      today: p.today,
      updatedAt: new Date().toISOString(),
      period: {
        current: p.current,
        previous: p.previous,
        lastYear: p.lastYear,
        full: p.full,
        elapsedDays: p.elapsedDays,
        totalDays: p.totalDays,
      },
      cards: {
        sales: { ...sales, ...this.plan(teamPlan.total, p) },
        netRevenue: net,
        orders,
        aov,
        customers,
        newCustomers,
      },
      trend: buckets.map((b, i) => ({
        key: b.key,
        label: b.label,
        current: ledger.find((r) => r.k === `t${i}`)?.amount ?? 0,
        lastYear: ledger.find((r) => r.k === `l${i}`)?.amount ?? 0,
      })),
      teams,
      channels: breakdown('channel'),
      regions: breakdown('region'),
      groups,
      brands: breakdown('brand').slice(0, 10),
      customersUp: cust.up,
      customersDown: cust.down,
      productsUp: prod.up,
      productsDown: prod.down,
      /** 30 khách cha mua nhiều nhất kỳ trước (để tìm khách lớn giảm mạnh). */
      prevTopCustomers: [...parentList]
        .sort((a, b) => b.previous - a.previous)
        .slice(0, 30),
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Lợi nhuận gộp theo kỳ (cần quyền Quản Trị — endpoint riêng)
  // ───────────────────────────────────────────────────────────────────────────
  async getProfit(q: BcDinhKiQueryDto) {
    const p = dkPeriods(q.unit, q.refDate);
    const { R, yKey } = this.ranges(p);
    const rows = await this.ledgerTotals(q, R, {
      withCost: true,
      byTeam: true,
    });
    const pl = (r: LedgerRow | undefined) => {
      const netRevenue = r ? r.amount - r.disc - r.ret : 0;
      const cost = r ? r.cost - r.retCost : 0;
      const grossProfit = netRevenue - cost;
      return {
        netRevenue,
        cost,
        grossProfit,
        margin: netRevenue ? grossProfit / netRevenue : null,
      };
    };
    const at = (k: string, team: string | null) =>
      rows.find((r) => r.k === k && r.team === team);
    const teams = [
      ...new Set(
        rows.filter((r) => r.team !== null).map((r) => r.team as string),
      ),
    ];
    return {
      unit: q.unit,
      today: p.today,
      current: pl(at('c', null)),
      previous: pl(at('p', null)),
      lastYear: pl(at(yKey, null)),
      teams: teams.map((t) => ({
        key: t || null,
        current: pl(at('c', t)),
        previous: pl(at('p', t)),
      })),
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Tài chính: Lãi thuần (cần quyền Quản Trị). Tính cho toàn công ty — bỏ bộ lọc hàng hoá:
  //   Doanh thu thuần − Chiết khấu KH trả sau = Doanh thu sau CK; − giá vốn lúc bán = Lãi gộp;
  //   + phí giao hàng khách trả − chi phí nhập hàng / bán hàng / nhân sự / quản lý / chưa phân
  //   nhóm = Lãi thuần. Nhóm "Không tính vào lãi lỗ" (trả NCC, TSCĐ, tạm ứng…) báo riêng.
  // ───────────────────────────────────────────────────────────────────────────
  async getFinance(q: BcDinhKiQueryDto) {
    const p = dkPeriods(q.unit, q.refDate);
    const fq = {
      year: q.year,
      unit: q.unit,
      refDate: q.refDate,
    } as BcDinhKiQueryDto;
    const { R, yKey } = this.ranges(p);
    const buckets = dkTrendBuckets(p);
    const T: KRange[] = buckets.map((b) => ({ k: `t${b.key}`, ...b.cur }));
    // Chỉ tính từ ngày lên POS: khoảng cắt ngang thì bắt đầu từ ngày lên POS, khoảng nằm hẳn
    // trước đó thì bỏ (pl trả null).
    const all = [...R, ...T]
      .filter((r) => r.to >= POS_GO_LIVE)
      .map((r) => (r.from < POS_GO_LIVE ? { ...r, from: POS_GO_LIVE } : r));
    // Ghi rõ kiểu mảng rỗng: để TypeScript tự suy thì có lúc ra never[], lỗi build.
    const noRows: Awaited<ReturnType<typeof this.ledgerTotals>> = [];
    const [rows, exp, overrides, pending] = all.length
      ? await Promise.all([
          this.ledgerTotals(fq, all, {
            withCost: true,
            byTeam: false,
            withShipping: true,
          }),
          expenseTotals(this.prisma, all),
          loadExpenseOverrides(this.prisma),
          p.current.to >= POS_GO_LIVE
            ? pendingExpenses(this.prisma, {
                from: maxDate(p.current.from, POS_GO_LIVE),
                to: p.current.to,
              })
            : { count: 0, amount: 0 },
        ])
      : [noRows, [], new Map(), { count: 0, amount: 0 }];

    const groupCache = new Map<string, ExpenseGroupOrUnmapped>();
    const groupOf = (item: string) => {
      let g = groupCache.get(item);
      if (!g) {
        g = resolveExpenseGroup(item, overrides);
        groupCache.set(item, g);
      }
      return g;
    };
    const sums = new Map<string, Record<ExpenseGroupOrUnmapped, number>>();
    for (const e of exp) {
      let s = sums.get(e.k);
      if (!s) {
        s = {
          discount: 0,
          import: 0,
          selling: 0,
          staff: 0,
          admin: 0,
          writeoff: 0,
          excluded: 0,
          unmapped: 0,
        };
        sums.set(e.k, s);
      }
      s[groupOf(e.item)] += e.amount;
    }

    // Khoảng kết thúc trước ngày lên POS: chưa có giá vốn / chi phí đầy đủ → null.
    const pl = (k: string, range: DkRange) => {
      if (range.to < POS_GO_LIVE) return null;
      const r = rows.find((x) => x.k === k);
      const s = sums.get(k);
      const g = (key: ExpenseGroupOrUnmapped) => s?.[key] ?? 0;
      const netRevenue = r ? r.amount - r.disc - r.ret : 0;
      const customerDiscount = g('discount');
      const revenue = netRevenue - customerDiscount;
      const cost = r ? r.cost - r.retCost : 0;
      const grossProfit = revenue - cost;
      const shipping = r?.ship ?? 0;
      const expense =
        g('import') +
        g('selling') +
        g('staff') +
        g('admin') +
        g('writeoff') +
        g('unmapped');
      const netProfit = grossProfit + shipping - expense;
      return {
        netRevenue,
        customerDiscount,
        revenue,
        cost,
        grossProfit,
        grossMargin: revenue ? grossProfit / revenue : null,
        shipping,
        importCost: g('import'),
        sellingCost: g('selling'),
        staffCost: g('staff'),
        adminCost: g('admin'),
        writeoffCost: g('writeoff'),
        unmappedCost: g('unmapped'),
        expense,
        netProfit,
        netMargin: revenue ? netProfit / revenue : null,
        excluded: g('excluded'),
        /** Khoảng bắt đầu trước ngày lên POS: chỉ tính từ ngày lên POS. */
        partial: range.from < POS_GO_LIVE,
      };
    };
    const current = pl('c', p.current);
    const previous = pl('p', p.previous);
    const lastYear = pl(yKey, p.lastYear);

    // Chi tiết theo khoản mục: số tiền 3 kỳ + số phiếu kỳ này theo nguồn.
    type Item = {
      item: string;
      group: ExpenseGroupOrUnmapped;
      current: number;
      previous: number | null;
      lastYear: number | null;
      nInternal: number;
      nLark: number;
      nStock: number;
    };
    const items = new Map<string, Item>();
    for (const e of exp) {
      const slots: ('current' | 'previous' | 'lastYear')[] = [];
      if (e.k === 'c') slots.push('current');
      if (e.k === 'p') slots.push('previous');
      if (e.k === yKey) slots.push('lastYear');
      if (!slots.length) continue;
      const key = normalizeLabel(e.item);
      let it = items.get(key);
      if (!it) {
        it = {
          item: e.item,
          group: groupOf(e.item),
          current: 0,
          previous: previous ? 0 : null,
          lastYear: lastYear ? 0 : null,
          nInternal: 0,
          nLark: 0,
          nStock: 0,
        };
        items.set(key, it);
      }
      for (const slot of slots) {
        if (slot === 'current') {
          it.current += e.amount;
          if (e.source === 'internal') it.nInternal += e.n;
          else if (e.source === 'lark') it.nLark += e.n;
          else it.nStock += e.n;
        } else if (it[slot] !== null) it[slot] = (it[slot] ?? 0) + e.amount;
      }
    }

    return {
      unit: q.unit,
      today: p.today,
      startDate: POS_GO_LIVE,
      groups: EXPENSE_GROUPS,
      current,
      previous,
      lastYear,
      items: [...items.values()]
        .filter((i) => i.current || i.previous || i.lastYear)
        .sort((a, b) => b.current - a.current),
      trend: buckets.map((b) => {
        const v = pl(`t${b.key}`, b.cur);
        return {
          key: b.key,
          label: b.label,
          revenue: v?.revenue ?? null,
          grossProfit: v?.grossProfit ?? null,
          expense: v?.expense ?? null,
          netProfit: v?.netProfit ?? null,
        };
      }),
      pending,
    };
  }

  // ── Cấu hình: Khoản mục chi phí → nhóm (quyền reports:analytics_config) ─────
  /** Khoản mục gặp từ ngày lên POS (cả 2 nguồn) + khoản mục đã xếp nhóm, kèm số phiếu. */
  async listExpenseGroups() {
    const [exp, saved] = await Promise.all([
      expenseTotals(this.prisma, [
        { k: 'all', from: POS_GO_LIVE, to: todayVn() },
      ]),
      this.prisma.$queryRaw<{ code: string; note: string | null }[]>`
        SELECT code, note FROM analytics_management_exclusions
        WHERE kind = ${EXPENSE_GROUP_KIND} AND is_active`,
    ]);
    const overrides = new Map(
      saved.map((r) => [normalizeLabel(r.code), r.note ?? '']),
    );
    type Seen = {
      item: string;
      nInternal: number;
      nLark: number;
      nStock: number;
    };
    const items = new Map<string, Seen>();
    const blank = (item: string): Seen => ({
      item,
      nInternal: 0,
      nLark: 0,
      nStock: 0,
    });
    for (const e of exp) {
      const key = normalizeLabel(e.item);
      const it = items.get(key) ?? blank(e.item);
      if (e.source === 'internal') it.nInternal += e.n;
      else if (e.source === 'lark') it.nLark += e.n;
      else it.nStock += e.n;
      items.set(key, it);
    }
    for (const r of saved) {
      const key = normalizeLabel(r.code);
      if (!items.has(key)) items.set(key, blank(r.code));
    }
    const groupOrder = (g: string) =>
      g === 'unmapped' ? -1 : EXPENSE_GROUPS.findIndex((x) => x.key === g);
    return {
      groups: EXPENSE_GROUPS,
      items: [...items.entries()]
        .map(([key, it]) => {
          const defaultGroup = defaultExpenseGroup(it.item) ?? 'unmapped';
          const own = overrides.get(key);
          const overridden = !!own && own !== defaultGroup;
          return {
            ...it,
            group: overridden ? own : defaultGroup,
            defaultGroup,
            overridden,
          };
        })
        .sort(
          (a, b) =>
            groupOrder(a.group) - groupOrder(b.group) ||
            b.nInternal +
              b.nLark +
              b.nStock -
              (a.nInternal + a.nLark + a.nStock),
        ),
    };
  }

  /** Xếp một khoản mục vào nhóm; group = null hoặc trùng nhóm mặc định → bỏ ghi đè. */
  async setExpenseGroup(dto: KdExpenseGroupDto) {
    const item = dto.item.trim();
    const key = normalizeLabel(item);
    if (!key) throw new BadRequestException('Khoản mục trống');
    const rows = await this.prisma.$queryRaw<{ id: number; code: string }[]>`
      SELECT id, code FROM analytics_management_exclusions WHERE kind = ${EXPENSE_GROUP_KIND}`;
    const ids = rows
      .filter((r) => normalizeLabel(r.code) === key)
      .map((r) => r.id);
    const group =
      dto.group && dto.group !== defaultExpenseGroup(item) ? dto.group : null;
    const ops: Prisma.PrismaPromise<number>[] = [];
    if (ids.length)
      ops.push(
        this.prisma.$executeRaw`
          DELETE FROM analytics_management_exclusions WHERE id IN (${Prisma.join(ids)})`,
      );
    if (group)
      ops.push(
        this.prisma.$executeRaw`
          INSERT INTO analytics_management_exclusions (kind, code, note, is_active, created_at, updated_at)
          VALUES (${EXPENSE_GROUP_KIND}, ${item}, ${group}, true, now(), now())`,
      );
    if (ops.length) await this.prisma.$transaction(ops);
    return { item, group: group ?? defaultExpenseGroup(item) ?? 'unmapped' };
  }
}
