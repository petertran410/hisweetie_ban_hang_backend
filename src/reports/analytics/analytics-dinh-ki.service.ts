import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AnalyticsPrismaService } from './analytics-prisma.service';
import { AnalyticsReportsService } from '../analytics-reports.service';
import {
  CALENDAR_START,
  IsoDate,
  addDays,
  daxDate,
  edate,
  isoWeekday,
  parts,
  todayVn,
} from './analytics-period';
import {
  KpiRuleSet,
  kpiOldInvoiceCond,
  kpiOwnerCtes,
  kpiRulesApply,
  kpiTargetCodes,
} from './analytics-kpi-rules';
import { DkWeeklySellerDto, HangTuanQueryDto } from './analytics-dinh-ki.dto';

// ═══════════════════════════════════════════════════════════════════════════
// Báo cáo Phân tích › Hằng Tuần (dataset_sale - version 2) + cấu hình nhóm Định Kì.
// Các trang Định Kì (Tổng Quan, Đối Thủ, Tuần Này, Tuần Trước, Tháng, Vùng, Chi Tiết)
// đã gộp vào Phân tích › Kinh Doanh (Tổng Quan, BC Định Kì, Đối Thủ — chạy trên sổ
// bán hàng, analytics-kinh-doanh.service.ts); route cũ trên web chuyển hướng sang đó.
// Còn lại ở đây: Hằng Tuần (v2Daily) và cấu hình người bán Hằng Tuần. Chỉ tiêu nhóm hàng /
// vị mứt riêng của Định Kì đã bỏ (bảng analytics_dk_group_targets / _jam_flavors giữ nguyên).
// ═══════════════════════════════════════════════════════════════════════════

type Range = { from: IsoDate; to: IsoDate };

// dataset_sale - version 2 › Revenue: bỏ mã STTTW01 từ 01/07/2026.
const V2_EXCLUDED_PRODUCT = 'STTTW01';
const V2_EXCLUDE_FROM = '2026-07-01';
const BLANK = '__blank__';

const minD = (...d: IsoDate[]) => d.reduce((a, b) => (b < a ? b : a));
const maxD = (...d: IsoDate[]) => d.reduce((a, b) => (b > a ? b : a));
const monday = (d: IsoDate) => addDays(d, 1 - isoWeekday(d));
const monthStart = (d: IsoDate) => daxDate(parts(d).y, parts(d).m, 1);
const monthEnd = (d: IsoDate) => daxDate(parts(d).y, parts(d).m + 1, 0);
const ym = (d: IsoDate) => d.slice(0, 7);
const div = (a: number, b: number | null | undefined) => (b ? a / b : null);
const ddmm = (d: IsoDate) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

/** WEEKNUM(date, 2) của DAX: tuần bắt đầu thứ 2, tuần 1 chứa ngày 1/1. */
function weekNum(d: IsoDate): number {
  const { y, m, d: day } = parts(d);
  const doy = Math.round((Date.UTC(y, m - 1, day) - Date.UTC(y, 0, 1)) / 864e5);
  return Math.floor((doy + isoWeekday(daxDate(y, 1, 1)) - 1) / 7) + 1;
}

@Injectable()
export class AnalyticsDinhKiService {
  constructor(
    private prisma: AnalyticsPrismaService,
    private base: AnalyticsReportsService,
  ) {}

  // ─────────────────────────────────────────────────────────────────────────
  // Hằng Tuần › Kết Quả Hàng Tuần (dataset_sale - version 2)
  // ─────────────────────────────────────────────────────────────────────────
  async getHangTuan(q: HangTuanQueryDto) {
    const today = todayVn();
    const Y = q.year;
    const months = q.months?.length ? new Set(q.months) : null;
    const weekSet = q.weeks?.length ? new Set(q.weeks) : null;

    // Tập ngày đang lọc (dim_date ∩ Năm ∩ Tháng ∩ Tuần, tới hôm nay).
    const inMonths: IsoDate[] = [];
    for (
      let d = maxD(daxDate(Y, 1, 1), CALENDAR_START);
      d <= minD(daxDate(Y, 12, 31), today);
      d = addDays(d, 1)
    ) {
      if (!months || months.has(parts(d).m)) inMonths.push(d);
    }
    const weekOptions = [...new Set(inMonths.map(monday))]
      .sort()
      .reverse()
      .map((start) => {
        const inYear = inMonths.find((d) => monday(d) === start)!;
        return {
          start,
          label: `Tuần ${weekNum(inYear)} (${ddmm(start)} - ${ddmm(addDays(start, 6))})`,
        };
      });
    const dates = weekSet
      ? inMonths.filter((d) => weekSet.has(monday(d)))
      : inMonths;

    const kpi = await this.base.kpiRules();
    const sellers = await this.prisma.$queryRaw<
      {
        user_id: number;
        seller_group: string;
        name: string;
        sc: string | null;
        team_id: number | null;
        team_name: string | null;
        team_sort: number | null;
      }[]
    >`
      SELECT s.user_id, s.seller_group, u.name,
             lower(split_part(u.email, '@', 1)) AS sc,
             t.id AS team_id, t.name AS team_name, t.sort_order AS team_sort
      FROM analytics_dk_weekly_sellers s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN analytics_sale_team_members m ON m.user_id = s.user_id
      LEFT JOIN analytics_sale_teams t ON t.id = m.team_id
      ORDER BY s.sort_order, s.seller_group, u.name`;

    const r = dates[dates.length - 1];
    // Ngày mốc từ 01/11/2026: nhóm "Người Bán" = dòng KPI; nhóm cũ của nhân viên gắn dòng
    // KPI mang tên dòng đó để số tháng trước không tách thành dòng khác.
    const newEra = !!dates.length && kpiRulesApply(kpi, r);
    const oldGroupOf = new Map(sellers.map((s) => [s.user_id, s.seller_group]));
    const unitOfGroup = new Map(
      [...kpi.units]
        .reverse()
        .map((u) => [oldGroupOf.get(u.userId) ?? '', u] as const),
    );
    const groupLabel = (g: string) => (newEra && unitOfGroup.get(g)?.name) || g;
    const unitLabel = (u: KpiRuleSet['units'][number]) =>
      newEra ? u.name : (oldGroupOf.get(u.userId) ?? u.name);
    const teams = sellers
      .filter((s) => s.team_id !== null)
      .sort((a, b) => (a.team_sort ?? 0) - (b.team_sort ?? 0))
      .map((s) => ({ id: s.team_id!, name: s.team_name! }));
    if (newEra)
      for (const u of kpi.units)
        if (u.isActive && u.teamId !== null)
          teams.push({ id: u.teamId, name: u.teamName ?? '' });
    const activeLabels = newEra
      ? kpi.units.filter((u) => u.isActive).map(unitLabel)
      : [];
    const options = {
      weeks: weekOptions,
      teams: [...new Map(teams.map((t) => [t.id, t])).values()],
      sellerGroups: [
        ...new Set([
          ...activeLabels,
          ...sellers.map((s) => groupLabel(s.seller_group)),
        ]),
      ],
    };
    const updatedAt = new Date().toISOString();
    if (!dates.length) return { empty: true as const, options, updatedAt };

    const teamIds = q.saleTeamIds?.length ? new Set(q.saleTeamIds) : null;
    const groupNames = q.sellerGroups?.length ? new Set(q.sellerGroups) : null;
    const userFiltered = !!(teamIds || groupNames);
    const pass = (group: string, ...teamId: (number | null)[]) =>
      (!teamIds || teamId.some((t) => t !== null && teamIds.has(t))) &&
      (!groupNames || groupNames.has(group));

    // Các khoảng ngày cần doanh thu theo ngày.
    const pmDate = edate(r, -1);
    const prevMtd: Range = {
      from: monthStart(pmDate),
      to: daxDate(
        parts(pmDate).y,
        parts(pmDate).m,
        Math.min(parts(r).d, parts(monthEnd(pmDate)).d),
      ),
    };
    const weekR: Range = { from: monday(r), to: r };
    const lastWeekR: Range = {
      from: addDays(monday(r), -7),
      to: addDays(monday(r), -1),
    };
    const curWeek: Range = { from: monday(today), to: today };
    const lo = minD(
      monthStart(dates[0]),
      prevMtd.from,
      lastWeekR.from,
      curWeek.from,
    );
    const hi = maxD(r, today);

    const [daily, kpiRows] = await Promise.all([
      this.v2Daily(lo, hi, kpi),
      this.prisma.$queryRaw<
        { year: number; month: number; sc: string; v: number }[]
      >`
        SELECT year, month, lower(sale_code) AS sc, SUM(kpi_value)::float8 AS v
        FROM analytics_kpi_revenue_targets
        WHERE year BETWEEN ${parts(lo).y} AND ${parts(hi).y}
        GROUP BY year, month, lower(sale_code)`,
    ]);

    // Thành viên = (nhóm, người bán): nhóm Hằng Tuần trước 01/11/2026, dòng KPI từ đó.
    type Member = {
      key: string;
      group: string;
      userId: number;
      name: string;
      teams: (number | null)[];
      sc: string | null;
    };
    const members = new Map<string, Member>();
    const unitById = new Map(kpi.units.map((u) => [u.id, u]));
    const addMember = (
      group: string,
      userId: number,
      name: string,
      team: number | null,
      sc: string | null,
    ) => {
      const key = `${group}|${userId}`;
      const m = members.get(key);
      if (m) m.teams.push(team);
      else members.set(key, { key, group, userId, name, teams: [team], sc });
      return key;
    };
    const oldKey = new Map<number, string>();
    for (const u of kpi.units)
      if (newEra && u.isActive)
        addMember(unitLabel(u), u.userId, '', u.teamId, null);
    for (const x of sellers) {
      const g = groupLabel(x.seller_group);
      const key = addMember(g, x.user_id, x.name, x.team_id, x.sc);
      Object.assign(members.get(key)!, { name: x.name, sc: x.sc });
      oldKey.set(x.user_id, key);
    }

    // Doanh thu theo thành viên × ngày (amount) + phần của khách mới trong tháng (isNew).
    const dayRev = new Map<string, { amount: number; isNew: number }>();
    for (const row of daily) {
      const unit = row.unit_id === null ? null : unitById.get(row.unit_id);
      const uid = row.user_id ?? 0;
      const key = unit
        ? addMember(
            unitLabel(unit),
            uid,
            row.seller_name ?? '(Trống)',
            unit.teamId,
            null,
          )
        : oldKey.get(uid);
      if (!key) continue;
      const m = members.get(key)!;
      if (!m.name) m.name = row.seller_name ?? '(Trống)';
      dayRev.set(`${key}|${this.iso(row.d)}`, {
        amount: Number(row.amount),
        isNew: Number(row.new_amount),
      });
    }
    const all = [...members.values()];
    for (const m of all) m.name ||= m.group;
    const selected = all.filter((m) => pass(m.group, ...m.teams));
    const allIds = all.map((m) => m.key);
    const sumDays = (ids: string[], list: IsoDate[], newOnly = false) => {
      let s = 0;
      for (const d of list)
        for (const id of ids) {
          const v = dayRev.get(`${id}|${d}`);
          s += (newOnly ? v?.isNew : v?.amount) ?? 0;
        }
      return s;
    };
    const span = (from: IsoDate, to: IsoDate) => {
      const out: IsoDate[] = [];
      for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
      return out;
    };
    const rev = (ids: string[], from: IsoDate, to: IsoDate) =>
      sumDays(ids, span(from, to));

    // KPI tháng theo sale_code; không lọc người bán → mọi dòng KPI của tháng.
    // Trước 11/2026 theo mã của người bán, từ 11/2026 theo mã của dòng KPI.
    type KpiSel = { sc: (string | null)[]; units: string[] };
    const kpiOf = (sel: KpiSel | null, yy: number, mm: number) => {
      const allowed = kpiTargetCodes(kpi, yy, mm);
      const set = sel ? new Set(allowed ? sel.units : sel.sc) : null;
      return kpiRows
        .filter(
          (k) =>
            k.year === yy &&
            k.month === mm &&
            (!allowed || allowed.has(k.sc)) &&
            (!set || set.has(k.sc)),
        )
        .reduce((s, k) => s + Number(k.v), 0);
    };
    const unitCodes = (pred: (u: KpiRuleSet['units'][number]) => boolean) =>
      kpi.units.filter(pred).map((u) => u.code.toLowerCase());

    const ry = parts(r).y;
    const rm = parts(r).m;
    const selIds = selected.map((m) => m.key);
    const selKpi: KpiSel | null = userFiltered
      ? {
          sc: selected.map((m) => m.sc),
          units: unitCodes((u) => pass(unitLabel(u), u.teamId)),
        }
      : null;
    const weekStarts = new Set(dates.map(monday));
    // DS_selected_week: đúng 1 tuần đang lọc → doanh số tuần đó, ngược lại tuần hiện tại.
    const selectedWeek = (ids: string[]) =>
      weekStarts.size === 1
        ? sumDays(ids, dates)
        : rev(ids, curWeek.from, curWeek.to);

    const metrics = (ids: string[], sel: KpiSel | null) => {
      const kpi = kpiOf(sel, ry, rm);
      const ds = rev(ids, monthStart(r), r);
      const dsPrev = rev(ids, prevMtd.from, prevMtd.to);
      const wk = rev(ids, weekR.from, weekR.to);
      const lw = rev(ids, lastWeekR.from, lastWeekR.to);
      return {
        kpi,
        revenue: ds,
        kpiPct: div(ds, kpi),
        previousMtd: dsPrev,
        mom: div(ds - dsPrev, dsPrev),
        thisWeek: wk,
        lastWeek: lw,
        wow: div(wk - lw, lw),
      };
    };
    const nonEmpty = (x: ReturnType<typeof metrics>) =>
      !!(x.kpi || x.revenue || x.previousMtd || x.thisWeek || x.lastWeek);

    const self = metrics(selIds, selKpi);
    const deptKpi = kpiOf(null, ry, rm);
    const deptRevenue = rev(allIds, monthStart(r), r);
    const selWeek = selectedWeek(selIds);
    const deptWeek = selectedWeek(allIds);

    // Pivot "Hiệu suất nhân viên sale": Người Bán → Cá Nhân.
    const pivot = [...new Set(selected.map((m) => m.group))]
      .map((g) => {
        const list = selected.filter((m) => m.group === g);
        return {
          name: g,
          ...metrics(
            list.map((m) => m.key),
            {
              sc: list.map((m) => m.sc),
              units: unitCodes((u) => unitLabel(u) === g),
            },
          ),
          users: list
            .map((m) => ({
              name: m.name,
              ...metrics([m.key], {
                sc: [m.sc],
                units: unitCodes(
                  (u) => unitLabel(u) === g && u.userId === m.userId,
                ),
              }),
            }))
            .filter(nonEmpty),
        };
      })
      .filter(nonEmpty);
    // KPI của sale_code không thuộc người bán nào (Power BI hiện dòng trống).
    if (!userFiltered) {
      const allowed = kpiTargetCodes(kpi, ry, rm);
      const known = new Set([
        ...sellers.map((x) => x.sc),
        ...(allowed ? unitCodes(() => true) : []),
      ]);
      const orphan = kpiRows
        .filter(
          (k) =>
            k.year === ry &&
            k.month === rm &&
            (!allowed || allowed.has(k.sc)) &&
            !known.has(k.sc),
        )
        .reduce((s, k) => s + Number(k.v), 0);
      if (orphan)
        pivot.push({
          name: '(Trống)',
          ...metrics([], { sc: [], units: [] }),
          kpi: orphan,
          users: [],
        });
    }

    // Cột "Doanh số" theo Năm-Tháng của tập ngày đang lọc.
    const byMonth = new Map<string, number>();
    for (const d of dates)
      byMonth.set(ym(d), (byMonth.get(ym(d)) ?? 0) + sumDays(selIds, [d]));

    // "Doanh số lũy kế theo ngày": DS MTD tới từng ngày + KPI lũy kế (KPI/số ngày × ngày).
    const kpiByMonth = new Map<string, number>();
    const cumulative = dates.map((d) => {
      if (!kpiByMonth.has(ym(d)))
        kpiByMonth.set(ym(d), kpiOf(selKpi, parts(d).y, parts(d).m));
      return {
        date: d,
        label: ddmm(d),
        revenue: rev(selIds, monthStart(d), d),
        kpi: (kpiByMonth.get(ym(d))! / parts(monthEnd(d)).d) * parts(d).d,
      };
    });

    return {
      empty: false as const,
      options,
      updatedAt,
      refDate: r,
      selection: { from: dates[0], to: r, weeks: weekStarts.size },
      cards: {
        revenueMtd: self.revenue,
        previousMtd: self.previousMtd,
        mom: self.mom,
        kpi: self.kpi,
        remaining: self.kpi - self.revenue,
        achieved: self.kpiPct,
        revenueNew: sumDays(selIds, dates, true),
        deptKpi,
        deptRemaining: deptKpi - deptRevenue,
        selectedWeek: selWeek,
        selectedWeekRemaining: self.kpi / 4 - selWeek,
        deptSelectedWeek: deptWeek,
        deptSelectedWeekRemaining: deptKpi / 4 - deptWeek,
      },
      byMonth: [...byMonth].map(([key, revenue]) => ({ key, revenue })),
      pivot,
      total: self,
      cumulative,
    };
  }

  /**
   * Doanh thu theo nhân viên × ngày của báo cáo Hằng Tuần (Revenue của version 2:
   * Σ sub_total không làm tròn, bỏ STTTW01 từ 01/07/2026, chỉ nhân viên trong
   * analytics_dk_weekly_sellers) + phần doanh thu của "khách mới trong tháng"
   * (tháng của hoá đơn = tháng mua đầu tiên của khách cha). Từ 01/11/2026: hoá đơn
   * khớp quy tắc tính KPI, kèm dòng KPI (unit_id; NULL = cách cũ).
   */
  private async v2Daily(lo: IsoDate, hi: IsoDate, kpi: KpiRuleSet) {
    const lake = await this.base.dataLakeReady();
    const on = kpiRulesApply(kpi, hi);
    const ownCtes = on
      ? Prisma.sql`${kpiOwnerCtes(kpi, { to: hi })},`
      : Prisma.empty;
    const oldCond = kpiOldInvoiceCond(kpi);
    const kpiRows = (cols: Prisma.Sql, cond: Prisma.Sql) =>
      on
        ? Prisma.sql`
        UNION ALL
        SELECT ${cols}
        FROM kpi_own o
        JOIN kpi_inv v ON v.id = o.invoice_id
        LEFT JOIN customers c ON c.id = v.customer_id
        WHERE o.unit_id IS NOT NULL ${cond}`
        : Prisma.empty;
    const oldInv = lake
      ? Prisma.sql`
        UNION ALL
        SELECT (o."purchaseDate" + interval '7 hour')::date AS d, c.code AS customer_code
        FROM data_lake.invoice o
        JOIN users ou ON ou.kiot_viet_id::text = o."soldById"
        JOIN analytics_dk_weekly_sellers s ON s.user_id = ou.id
        LEFT JOIN customers c ON c.code = o."customerCode"
        WHERE o.status <> 2`
      : Prisma.empty;
    return this.base.q<
      {
        unit_id: number | null;
        user_id: number | null;
        seller_name: string | null;
        d: Date;
        amount: number;
        new_amount: number;
      }[]
    >(Prisma.sql`
      WITH ${ownCtes}
      hist AS (
        SELECT (i."purchaseDate" + interval '7 hour')::date AS d, c.code AS customer_code
        FROM invoices i
        JOIN analytics_dk_weekly_sellers s ON s.user_id = i."soldById"
        LEFT JOIN customers c ON c.id = i."customerId"
        WHERE i.status <> 2 ${oldCond}
        ${oldInv}
        ${kpiRows(Prisma.sql`v.d, c.code AS customer_code`, Prisma.empty)}
      ),
      ${this.base.custCte(Prisma.sql`c.code IN (SELECT customer_code FROM hist WHERE customer_code IS NOT NULL)`)},
      first_p AS (
        SELECT COALESCE(cu.parent_name, ${BLANK}) AS p, MIN(h.d) AS fd
        FROM hist h LEFT JOIN cust cu ON cu.code = h.customer_code
        GROUP BY 1
      ),
      inv AS (
        SELECT NULL::int AS unit_id, i.id, i."soldById" AS user_id,
               (i."purchaseDate" + interval '7 hour')::date AS d, c.code AS customer_code
        FROM invoices i
        JOIN analytics_dk_weekly_sellers s ON s.user_id = i."soldById"
        LEFT JOIN customers c ON c.id = i."customerId"
        WHERE i.status <> 2 ${oldCond}
          AND (i."purchaseDate" + interval '7 hour')::date BETWEEN ${lo}::date AND ${hi}::date
        ${kpiRows(
          Prisma.sql`o.unit_id, v.id, v.seller_id, v.d, c.code`,
          Prisma.sql`AND v.d BETWEEN ${lo}::date AND ${hi}::date`,
        )}
      )
      SELECT x.unit_id, x.user_id, MAX(su.name) AS seller_name, x.d,
        COALESCE(SUM(v.sub_total), 0)::float8 AS amount,
        COALESCE(SUM(v.sub_total) FILTER (
          WHERE date_trunc('month', fp.fd) = date_trunc('month', x.d)), 0)::float8 AS new_amount
      FROM inv x
      JOIN invoice_details dd ON dd."invoiceId" = x.id
      LEFT JOIN users su ON su.id = x.user_id
      LEFT JOIN products p ON p.id = dd."productId"
      CROSS JOIN LATERAL (
        SELECT (COALESCE(dd.quantity, 0) * COALESCE(dd.price, 0)
                - COALESCE(dd.quantity, 0) * COALESCE(dd.discount, 0))::float8 AS sub_total
      ) v
      LEFT JOIN cust cu ON cu.code = x.customer_code
      LEFT JOIN first_p fp ON fp.p = COALESCE(cu.parent_name, ${BLANK})
      WHERE x.d < ${V2_EXCLUDE_FROM}::date OR COALESCE(p.code, '') <> ${V2_EXCLUDED_PRODUCT}
      GROUP BY x.unit_id, x.user_id, x.d`);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Cấu hình: người bán Hằng Tuần
  // ─────────────────────────────────────────────────────────────────────────
  /** Nhân viên thuộc team sale + nhóm "Người Bán" trong báo cáo Hằng Tuần (null = không tính). */
  listWeeklySellers() {
    return this.prisma.$queryRaw<
      {
        userId: number;
        name: string;
        email: string;
        teamName: string | null;
        sellerGroup: string | null;
        sortOrder: number | null;
      }[]
    >`
      SELECT u.id AS "userId", u.name, u.email, t.name AS "teamName",
             s.seller_group AS "sellerGroup", s.sort_order AS "sortOrder"
      FROM users u
      LEFT JOIN analytics_sale_team_members m ON m.user_id = u.id
      LEFT JOIN analytics_sale_teams t ON t.id = m.team_id
      LEFT JOIN analytics_dk_weekly_sellers s ON s.user_id = u.id
      WHERE s.user_id IS NOT NULL OR m.user_id IS NOT NULL
      ORDER BY (s.user_id IS NULL), s.sort_order, s.seller_group, u.name`;
  }

  async setWeeklySeller(userId: number, dto: DkWeeklySellerDto) {
    const u = await this.prisma.$queryRaw<{ id: number }[]>`
      SELECT id FROM users WHERE id = ${userId}`;
    if (!u.length) throw new NotFoundException('Không tìm thấy nhân viên');
    await this.prisma.$executeRaw`
      INSERT INTO analytics_dk_weekly_sellers (user_id, seller_group, sort_order)
      VALUES (${userId}, ${dto.sellerGroup.trim()}, ${dto.sortOrder ?? 0})
      ON CONFLICT (user_id)
      DO UPDATE SET seller_group = EXCLUDED.seller_group, sort_order = EXCLUDED.sort_order,
                    updated_at = CURRENT_TIMESTAMP`;
    return { success: true };
  }

  async removeWeeklySeller(userId: number) {
    await this.prisma
      .$executeRaw`DELETE FROM analytics_dk_weekly_sellers WHERE user_id = ${userId}`;
    return { success: true };
  }

  private iso(d: Date | string): IsoDate {
    return typeof d === 'string'
      ? d.slice(0, 10)
      : d.toISOString().slice(0, 10);
  }
}
