import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { PermissionCacheService } from '../permission-cache/permission-cache.service';
import { utcTs } from '../common/sql-time';
import {
  DAY_MS,
  LATE_MINUTES,
  MAX_RANGE_DAYS,
  ON_TIME_TOLERANCE_MINUTES,
  ON_TRUCK_HOURS,
  SAME_DAY_CUTOFF_HOUR,
  dayList,
  minutes,
  vnDayRange,
} from './kho-van-calc';
import type {
  DeliveryModeFilter,
  KhoVanIssueQueryDto,
  KhoVanQueryDto,
} from './kho-van.dto';

export const KHO_VAN_PERMISSION = 'reports:kho_van';
const SUPER_ADMIN_ROLE = 'Super Admin';
const INVOICE_CANCELLED = 2;

export type KhoVanUser = { id: number; roles?: string[] };

/** Phạm vi một lần xem: khoảng thời gian (UTC), chi nhánh được xem, kênh giao. */
type Scope = {
  from: string;
  to: string;
  start: Date;
  end: Date;
  branchIds: number[];
  mode?: DeliveryModeFilter;
  /** Lọc thời gian tạo phiếu (trang Đóng hàng / Loading / Giao hàng): chỉ phiếu loại `kind` lập trong khoảng này. */
  slip?: { kind: SlipKind; start: Date; end: Date };
};

/** 3 loại phiếu theo hoá đơn. */
export type SlipKind = 'dong' | 'loading' | 'delivery';
const SLIP: Record<SlipKind, { table: string; link: string; fk: string }> = {
  dong: {
    table: 'packing_hangs',
    link: 'packing_hang_invoices',
    fk: 'packingHangId',
  },
  loading: {
    table: 'packing_loadings',
    link: 'packing_loading_invoices',
    fk: 'packingLoadingId',
  },
  delivery: {
    table: 'packing_slips',
    link: 'packing_slip_invoices',
    fk: 'packingSlipId',
  },
};

const n = (v: unknown) => Number(v ?? 0);
const tz = Prisma.raw(`'Asia/Ho_Chi_Minh'`);
/** Cột TIMESTAMP (lưu UTC, không múi giờ) → timestamptz để so với cột timestamptz của chuyến GPS. */
const ts = (col: Prisma.Sql) => Prisma.sql`(${col} AT TIME ZONE 'UTC')`;
/** timestamptz → giờ VN (để lấy ngày / giờ trong ngày). */
const vn = (col: Prisma.Sql) => Prisma.sql`(${col} AT TIME ZONE ${tz})`;
const mins = (a: Prisma.Sql, b: Prisma.Sql) =>
  Prisma.sql`(extract(epoch FROM ${a} - ${b}) / 60)`;
/** Khoảng thời gian hằng số (ngưỡng trong code, không phải dữ liệu người dùng). */
const ivl = (v: number, unit: 'hours' | 'minutes') =>
  Prisma.raw(`interval '${Math.trunc(v)} ${unit}'`);
const median = (expr: Prisma.Sql, when: Prisma.Sql) =>
  Prisma.sql`percentile_cont(0.5) WITHIN GROUP (ORDER BY ${expr}) FILTER (WHERE ${when})`;

/**
 * Báo cáo Kho vận (Báo cáo → Kho vận, /bao-cao/kho-van): hoá đơn qua Phiếu đóng hàng → Phiếu loading → Phiếu
 * giao hàng, chuyến xe GPS, chi phí trên phiếu giao. Thời gian tính từ lúc tạo hoá đơn; hoá đơn sửa `HDxxx.01`
 * tính từ hoá đơn gốc `HDxxx` (đã huỷ). Chỉ số liệu các chi nhánh người xem có quyền `reports:kho_van`.
 */
@Injectable()
export class KhoVanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly permissionCache: PermissionCacheService,
  ) {}

  // ── Phạm vi ──────────────────────────────────────────────────────

  /** Chi nhánh (đang hoạt động) người xem có quyền xem báo cáo Kho vận. */
  async branches(user: KhoVanUser) {
    const all = await this.prisma.branch.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    });
    if (user.roles?.includes(SUPER_ADMIN_ROLE)) return all;
    const allowed: typeof all = [];
    for (const b of all) {
      let perms = this.permissionCache.getBranch(user.id, b.id);
      if (!perms) {
        perms = await this.auth.getPermissionsForBranch(user.id, b.id);
        this.permissionCache.setBranch(user.id, b.id, perms);
      }
      if (perms.includes(KHO_VAN_PERMISSION)) allowed.push(b);
    }
    return allowed;
  }

  private async scope(
    user: KhoVanUser,
    q: KhoVanQueryDto,
    kind?: SlipKind,
  ): Promise<Scope> {
    const { start, end, days } = vnDayRange(q.from, q.to);
    if (!(days >= 1)) throw new BadRequestException('Khoảng ngày không hợp lệ');
    if (days > MAX_RANGE_DAYS)
      throw new BadRequestException(
        `Chỉ xem tối đa ${MAX_RANGE_DAYS} ngày một lần`,
      );
    const allowed = (await this.branches(user)).map((b) => b.id);
    if (q.branchId && !allowed.includes(q.branchId))
      throw new ForbiddenException('Bạn không có quyền xem chi nhánh này');
    const branchIds = q.branchId ? [q.branchId] : allowed;
    if (!branchIds.length)
      throw new ForbiddenException(
        'Bạn chưa có quyền xem báo cáo Kho vận ở chi nhánh nào',
      );
    let slip: Scope['slip'];
    if (kind && (q.slipFrom || q.slipTo)) {
      if (!q.slipFrom || !q.slipTo)
        throw new BadRequestException(
          'Thời gian tạo phiếu cần đủ từ ngày và đến ngày',
        );
      const r = vnDayRange(q.slipFrom, q.slipTo);
      if (!(r.days >= 1) || r.days > MAX_RANGE_DAYS)
        throw new BadRequestException(
          `Thời gian tạo phiếu không hợp lệ (tối đa ${MAX_RANGE_DAYS} ngày)`,
        );
      slip = { kind, start: r.start, end: r.end };
    }
    return {
      from: q.from,
      to: q.to,
      start,
      end,
      branchIds,
      mode: q.mode,
      slip,
    };
  }

  private modeSql(
    mode: DeliveryModeFilter | undefined,
    col = Prisma.sql`i.delivery_mode`,
  ) {
    if (mode === 'none') return Prisma.sql`AND ${col} IS NULL`;
    if (mode) return Prisma.sql`AND ${col} = ${mode}`;
    return Prisma.empty;
  }

  /**
   * CTE `st`: hoá đơn (chưa huỷ) có mốc bắt đầu trong kỳ + mốc lập 3 loại phiếu (timestamptz, phiếu chưa huỷ).
   * t0 = lúc tạo hoá đơn, hoá đơn sửa thì lúc tạo hoá đơn gốc.
   */
  private base(s: Scope) {
    return Prisma.sql`
      inv AS (
        SELECT i.id, i.code, i."branchId" AS branch_id, i."customerId" AS customer_id, i.delivery_mode AS mode,
               COALESCE(i."grandTotal", 0)::float8 AS total,
               ${ts(Prisma.sql`COALESCE(o."createdAt", i."createdAt")`)} AS t0,
               (o.id IS NOT NULL) AS amended
        FROM invoices i
        LEFT JOIN invoices o
          ON i.code ~ '\\.[0-9]+$' AND o.code = regexp_replace(i.code, '\\.[0-9]+$', '')
        WHERE i.status <> ${INVOICE_CANCELLED}
          AND i."branchId" IN (${Prisma.join(s.branchIds)})
          AND i."createdAt" >= ${utcTs(s.start)}
          AND i."createdAt" < ${utcTs(new Date(s.end.getTime() + 31 * DAY_MS))}
          ${this.modeSql(s.mode)}
      ),
      st AS (
        SELECT inv.*,
          (SELECT min(${ts(Prisma.sql`h."createdAt"`)}) FROM packing_hang_invoices x
             JOIN packing_hangs h ON h.id = x."packingHangId" AND h."cancelledAt" IS NULL
            WHERE x."invoiceId" = inv.id ${this.slipTime(s, 'dong')}) AS dong,
          (SELECT min(${ts(Prisma.sql`h."createdAt"`)}) FROM packing_loading_invoices x
             JOIN packing_loadings h ON h.id = x."packingLoadingId" AND h."cancelledAt" IS NULL
            WHERE x."invoiceId" = inv.id ${this.slipTime(s, 'loading')}) AS ld,
          (SELECT min(${ts(Prisma.sql`h."createdAt"`)}) FROM packing_slip_invoices x
             JOIN packing_slips h ON h.id = x."packingSlipId" AND h."cancelledAt" IS NULL
            WHERE x."invoiceId" = inv.id ${this.slipTime(s, 'delivery')}) AS gh
        FROM inv
        WHERE inv.t0 >= ${s.start} AND inv.t0 < ${s.end}
      )`;
  }

  /** Điều kiện lọc thời gian tạo phiếu (chỉ cho loại phiếu của trang đang xem). */
  private slipTime(s: Scope, kind: SlipKind, alias = Prisma.sql`h`) {
    if (s.slip?.kind !== kind) return Prisma.empty;
    return Prisma.sql`AND ${alias}."createdAt" >= ${utcTs(s.slip.start)} AND ${alias}."createdAt" < ${utcTs(s.slip.end)}`;
  }

  /**
   * Phiếu (bảng `alias`, loại `kind`) của các hoá đơn đã lọc (CTE `st` — câu truy vấn phải có `WITH ${base}`),
   * cộng lọc thời gian tạo phiếu nếu có.
   */
  private slipIn(s: Scope, kind: SlipKind, alias = Prisma.sql`h`) {
    const { link, fk } = SLIP[kind];
    return Prisma.sql`${alias}.id IN (SELECT x.${Prisma.raw(`"${fk}"`)} FROM ${Prisma.raw(link)} x
        WHERE x."invoiceId" IN (SELECT id FROM st)) ${this.slipTime(s, kind, alias)}`;
  }

  /** Chuyến GPS của các phiếu loading (chưa huỷ) thuộc hoá đơn đã lọc. Câu truy vấn phải có `WITH ${base}`. */
  private tripIn(s: Scope, alias = Prisma.sql`t`) {
    return Prisma.sql`${alias}.status <> 'cancelled' AND ${alias}.packing_loading_id IN (
        SELECT h.id FROM packing_loadings h WHERE h."cancelledAt" IS NULL AND ${this.slipIn(s, 'loading')})`;
  }

  // ── Khối dùng chung ──────────────────────────────────────────────

  /** Số đếm & thời gian trung vị giữa các mốc của hoá đơn trong kỳ. */
  private async flow(s: Scope) {
    const tol = ON_TRUCK_HOURS;
    const [r] = await this.prisma.$queryRaw<Record<string, number | null>[]>`
      WITH ${this.base(s)}
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE amended)::int AS amended,
        count(dong)::int AS dong, count(ld)::int AS ld, count(gh)::int AS gh,
        ${median(mins(Prisma.sql`dong`, Prisma.sql`t0`), Prisma.sql`dong IS NOT NULL`)} AS t0_dong,
        ${median(mins(Prisma.sql`ld`, Prisma.sql`dong`), Prisma.sql`dong IS NOT NULL AND ld IS NOT NULL`)} AS dong_ld,
        ${median(mins(Prisma.sql`ld`, Prisma.sql`t0`), Prisma.sql`ld IS NOT NULL`)} AS t0_ld,
        ${median(mins(Prisma.sql`gh`, Prisma.sql`ld`), Prisma.sql`ld IS NOT NULL AND gh IS NOT NULL`)} AS ld_gh,
        ${median(mins(Prisma.sql`gh`, Prisma.sql`t0`), Prisma.sql`gh IS NOT NULL`)} AS t0_gh,
        count(*) FILTER (WHERE dong IS NOT NULL AND ld IS NOT NULL)::int AS dong_and_ld,
        count(*) FILTER (WHERE ld < dong)::int AS ld_before_dong,
        count(*) FILTER (WHERE ld IS NOT NULL AND gh IS NOT NULL)::int AS ld_and_gh,
        count(*) FILTER (WHERE gh < ld)::int AS gh_before_ld,
        count(*) FILTER (WHERE mode = 'direct')::int AS direct,
        count(*) FILTER (WHERE mode = 'direct' AND ld IS NULL)::int AS direct_no_ld,
        count(*) FILTER (WHERE ld IS NOT NULL AND gh IS NULL AND ld < now() - ${ivl(tol, 'hours')})::int AS on_truck,
        count(*) FILTER (WHERE dong IS NOT NULL AND ld IS NULL)::int AS dong_no_ld,
        count(*) FILTER (WHERE extract(hour FROM ${vn(Prisma.sql`t0`)}) < ${SAME_DAY_CUTOFF_HOUR})::int AS same_day_base,
        count(*) FILTER (WHERE extract(hour FROM ${vn(Prisma.sql`t0`)}) < ${SAME_DAY_CUTOFF_HOUR}
          AND gh IS NOT NULL AND ${vn(Prisma.sql`gh`)}::date = ${vn(Prisma.sql`t0`)}::date)::int AS same_day_ok
      FROM st`;
    return {
      total: n(r.total),
      amended: n(r.amended),
      withDong: n(r.dong),
      withLoading: n(r.ld),
      withDelivery: n(r.gh),
      minutes: {
        invoiceToDong: minutes(r.t0_dong),
        dongToLoading: minutes(r.dong_ld),
        invoiceToLoading: minutes(r.t0_ld),
        loadingToDelivery: minutes(r.ld_gh),
        invoiceToDelivery: minutes(r.t0_gh),
      },
      dongAndLoading: n(r.dong_and_ld),
      loadingBeforeDong: n(r.ld_before_dong),
      loadingAndDelivery: n(r.ld_and_gh),
      deliveryBeforeLoading: n(r.gh_before_ld),
      direct: n(r.direct),
      directNoLoading: n(r.direct_no_ld),
      onTruck: n(r.on_truck),
      dongNoLoading: n(r.dong_no_ld),
      sameDay: { base: n(r.same_day_base), ok: n(r.same_day_ok) },
    };
  }

  /** Theo chi nhánh của hoá đơn. */
  private async byBranch(s: Scope) {
    const rows = await this.prisma.$queryRaw<
      {
        branch_id: number;
        name: string;
        total: number;
        dong: number;
        ld: number;
        gh: number;
        amended: number;
      }[]
    >`
      WITH ${this.base(s)}
      SELECT st.branch_id, b.name, count(*)::int AS total, count(dong)::int AS dong, count(ld)::int AS ld,
             count(gh)::int AS gh, count(*) FILTER (WHERE amended)::int AS amended
      FROM st JOIN branches b ON b.id = st.branch_id
      GROUP BY st.branch_id, b.name ORDER BY total DESC`;
    return rows.map((r) => ({
      branchId: r.branch_id,
      name: r.name,
      total: n(r.total),
      withDong: n(r.dong),
      withLoading: n(r.ld),
      withDelivery: n(r.gh),
      amended: n(r.amended),
    }));
  }

  /** Số kiện trên phiếu loading khác số kiện trên phiếu giao của cùng hoá đơn (cả hai có số kiện từng hoá đơn). */
  private async packageMismatch(s: Scope) {
    const [r] = await this.prisma.$queryRaw<
      { compared: number; mismatch: number }[]
    >`
      WITH ${this.base(s)}
      SELECT count(*)::int AS compared, count(*) FILTER (WHERE l.npk <> g.npk)::int AS mismatch
      FROM st
      JOIN LATERAL (SELECT x.number_of_packages AS npk FROM packing_loading_invoices x
        JOIN packing_loadings h ON h.id = x."packingLoadingId" AND h."cancelledAt" IS NULL
        WHERE x."invoiceId" = st.id ORDER BY h."createdAt" DESC LIMIT 1) l ON true
      JOIN LATERAL (SELECT x."numberOfPackages" AS npk FROM packing_slip_invoices x
        JOIN packing_slips h ON h.id = x."packingSlipId" AND h."cancelledAt" IS NULL
        WHERE x."invoiceId" = st.id ORDER BY h."createdAt" DESC LIMIT 1) g ON true
      WHERE l.npk IS NOT NULL AND g.npk IS NOT NULL`;
    return { compared: n(r?.compared), mismatch: n(r?.mismatch) };
  }

  /** Chuyến GPS, điểm dừng (khách / chành), cảnh báo trong kỳ. */
  private async trips(s: Scope) {
    const tol = ON_TIME_TOLERANCE_MINUTES;
    const [[t], [p], events] = await Promise.all([
      this.prisma.$queryRaw<Record<string, number | null>[]>`
WITH ${this.base(s)}
        SELECT count(*)::int AS trips, count(*) FILTER (WHERE t.status = 'done')::int AS done,
          count(*) FILTER (WHERE t.actual_depart_at IS NOT NULL)::int AS departed,
          count(*) FILTER (WHERE t.actual_depart_at <= t.planned_depart_at + ${ivl(tol, 'minutes')})::int AS depart_on_time,
          ${median(mins(Prisma.sql`t.actual_return_at`, Prisma.sql`t.actual_depart_at`), Prisma.sql`t.actual_return_at IS NOT NULL AND t.actual_depart_at IS NOT NULL`)} AS duration
        FROM delivery_trips t WHERE ${this.tripIn(s)}`,
      this.prisma.$queryRaw<Record<string, number>[]>`
        WITH ${this.base(s)}
        SELECT count(*)::int AS stops,
          count(*) FILTER (WHERE sp.actual_arrive_at IS NOT NULL)::int AS arrived,
          count(*) FILTER (WHERE sp.actual_arrive_at IS NOT NULL AND sp.planned_arrive_at IS NOT NULL)::int AS timed,
          count(*) FILTER (WHERE sp.actual_arrive_at <= sp.planned_arrive_at + ${ivl(tol, 'minutes')})::int AS on_time,
          count(*) FILTER (WHERE sp.status = 'skipped')::int AS skipped
        FROM delivery_trip_stops sp JOIN delivery_trips t ON t.id = sp.trip_id
        WHERE sp.kind IN ('customer', 'carrier') AND ${this.tripIn(s)}`,
      this.prisma.$queryRaw<{ type: string; n: number }[]>`
WITH ${this.base(s)}
        SELECT e.type, count(*)::int AS n FROM delivery_trip_events e JOIN delivery_trips t ON t.id = e.trip_id
        WHERE ${this.tripIn(s)}
          AND e.type IN ('DELAY_10', 'DELAY_20', 'DELAY_30', 'OFF_ROUTE', 'DWELL_TOO_LONG', 'OFFLINE', 'EARLY')
        GROUP BY e.type`,
    ]);
    const ev = Object.fromEntries(events.map((e) => [e.type, n(e.n)]));
    return {
      trips: n(t.trips),
      done: n(t.done),
      departed: n(t.departed),
      departOnTime: n(t.depart_on_time),
      durationMinutes: minutes(t.duration),
      stops: n(p.stops),
      arrived: n(p.arrived),
      timed: n(p.timed),
      onTime: n(p.on_time),
      skipped: n(p.skipped),
      events: {
        delay10: ev.DELAY_10 ?? 0,
        delay20: ev.DELAY_20 ?? 0,
        delay30: ev.DELAY_30 ?? 0,
        offRoute: ev.OFF_ROUTE ?? 0,
        dwellTooLong: ev.DWELL_TOO_LONG ?? 0,
        offline: ev.OFFLINE ?? 0,
        early: ev.EARLY ?? 0,
      },
    };
  }

  /**
   * Phiếu giao hàng trong kỳ: số phiếu, huỷ, ảnh, phí, tiền mặt thu. Bảng ảnh phiếu không có chỉ mục theo phiếu →
   * kiểm "có ảnh" bằng `id IN (SELECT …)` (quét bảng ảnh 1 lần), không dùng EXISTS từng dòng.
   */
  private async deliveryCosts(s: Scope) {
    const [r] = await this.prisma.$queryRaw<Record<string, number>[]>`
      WITH ${this.base(s)}
      SELECT count(*) FILTER (WHERE h."cancelledAt" IS NULL)::int AS slips,
        count(*) FILTER (WHERE h."cancelledAt" IS NOT NULL)::int AS cancelled,
        count(*) FILTER (WHERE h."cancelledAt" IS NULL
          AND h.id IN (SELECT m."packingSlipId" FROM packing_slip_images m))::int AS with_images,
        COALESCE(sum(h."feeGuiBen") FILTER (WHERE h."cancelledAt" IS NULL), 0)::float8 AS fee_gui_ben,
        COALESCE(sum(h."feeGrab") FILTER (WHERE h."cancelledAt" IS NULL), 0)::float8 AS fee_grab,
        COALESCE(sum(h."cuocGuiHang") FILTER (WHERE h."cancelledAt" IS NULL), 0)::float8 AS cuoc_gui,
        COALESCE(sum(h."cuocNhanHang") FILTER (WHERE h."cancelledAt" IS NULL), 0)::float8 AS cuoc_nhan,
        COALESCE(sum(h."cashAmount") FILTER (WHERE h."cancelledAt" IS NULL), 0)::float8 AS cash,
        count(*) FILTER (WHERE h."cancelledAt" IS NULL AND h."cashAmount" > 0)::int AS cash_slips
      FROM packing_slips h WHERE ${this.slipIn(s, 'delivery')}`;
    return {
      slips: n(r.slips),
      cancelled: n(r.cancelled),
      withImages: n(r.with_images),
      feeGuiBen: n(r.fee_gui_ben),
      feeGrab: n(r.fee_grab),
      cuocGuiHang: n(r.cuoc_gui),
      cuocNhanHang: n(r.cuoc_nhan),
      cash: n(r.cash),
      cashSlips: n(r.cash_slips),
    };
  }

  /** Theo ngày (giờ VN): hoá đơn đã lọc theo ngày bắt đầu; số hoá đơn đó có từng loại phiếu theo ngày lập phiếu. */
  private async daily(s: Scope) {
    const day = (col: string) =>
      Prisma.sql`to_char(${vn(Prisma.raw(col))}::date, 'YYYY-MM-DD')`;
    const rows = await this.prisma.$queryRaw<
      { day: string; k: string; n: number }[]
    >`
      WITH ${this.base(s)}
      SELECT day, k, count(*)::int AS n FROM (
        SELECT ${day('t0')} AS day, 'invoices' AS k FROM st
        UNION ALL SELECT ${day('dong')}, 'dong' FROM st WHERE dong IS NOT NULL
        UNION ALL SELECT ${day('ld')}, 'loading' FROM st WHERE ld IS NOT NULL
        UNION ALL SELECT ${day('gh')}, 'delivery' FROM st WHERE gh IS NOT NULL
      ) d GROUP BY day, k`;
    const at = new Map(rows.map((r) => [`${r.day}|${r.k}`, n(r.n)]));
    return dayList(s.from, s.to).map((d) => ({
      day: d,
      invoices: at.get(`${d}|invoices`) ?? 0,
      dong: at.get(`${d}|dong`) ?? 0,
      loading: at.get(`${d}|loading`) ?? 0,
      delivery: at.get(`${d}|delivery`) ?? 0,
    }));
  }

  // ── Các trang ────────────────────────────────────────────────────

  /** Tổng quan. */
  async overview(user: KhoVanUser, q: KhoVanQueryDto) {
    const s = await this.scope(user, q);
    const [flow, branches, mismatch, trips, costs, daily] = await Promise.all([
      this.flow(s),
      this.byBranch(s),
      this.packageMismatch(s),
      this.trips(s),
      this.deliveryCosts(s),
      this.daily(s),
    ]);
    return {
      range: { from: s.from, to: s.to },
      thresholds: {
        onTruckHours: ON_TRUCK_HOURS,
        lateMinutes: LATE_MINUTES,
        sameDayCutoffHour: SAME_DAY_CUTOFF_HOUR,
        onTimeToleranceMinutes: ON_TIME_TOLERANCE_MINUTES,
      },
      flow,
      branches,
      packageMismatch: mismatch,
      trips,
      costs,
      daily,
      loadings: await this.loadingTotals(s),
    };
  }

  private async loadingTotals(s: Scope) {
    const [r] = await this.prisma.$queryRaw<Record<string, number | null>[]>`
      WITH ${this.base(s)}
      SELECT count(*) FILTER (WHERE h."cancelledAt" IS NULL)::int AS slips,
        count(*) FILTER (WHERE h."cancelledAt" IS NOT NULL)::int AS cancelled,
        count(DISTINCT h."vehicleId") FILTER (WHERE h."cancelledAt" IS NULL)::int AS vehicles,
        count(*) FILTER (WHERE h."cancelledAt" IS NULL AND h."vehicleId" IS NOT NULL)::int AS with_vehicle,
        count(*) FILTER (WHERE h."cancelledAt" IS NULL
          AND h.id IN (SELECT m."packingLoadingId" FROM packing_loading_images m))::int AS with_images,
        avg(h."numberOfPackages") FILTER (WHERE h."cancelledAt" IS NULL)::float8 AS packages,
        avg((SELECT count(*) FROM packing_loading_invoices x WHERE x."packingLoadingId" = h.id))
          FILTER (WHERE h."cancelledAt" IS NULL)::float8 AS invoices
      FROM packing_loadings h WHERE ${this.slipIn(s, 'loading')}`;
    return {
      slips: n(r.slips),
      cancelled: n(r.cancelled),
      vehicles: n(r.vehicles),
      withVehicle: n(r.with_vehicle),
      withImages: n(r.with_images),
      avgPackages:
        r.packages === null ? null : Math.round(Number(r.packages) * 10) / 10,
      avgInvoices:
        r.invoices === null ? null : Math.round(Number(r.invoices) * 10) / 10,
    };
  }

  /** Trang Đóng hàng. */
  async packing(user: KhoVanUser, q: KhoVanQueryDto) {
    const s = await this.scope(user, q, 'dong');
    const [
      flow,
      branches,
      [slips],
      buckets,
      byValue,
      byCold,
      byHour,
      byPerson,
    ] = await Promise.all([
      this.flow(s),
      this.byBranch(s),
      this.prisma.$queryRaw<Record<string, number>[]>`
        WITH ${this.base(s)}
        SELECT count(*) FILTER (WHERE h."cancelledAt" IS NULL)::int AS slips,
          count(*) FILTER (WHERE h."cancelledAt" IS NOT NULL)::int AS cancelled,
          count(*) FILTER (WHERE h."cancelledAt" IS NULL
            AND h.id IN (SELECT m."packingHangId" FROM packing_hang_images m))::int AS with_images,
          COALESCE(sum(h."numberOfPackages") FILTER (WHERE h."cancelledAt" IS NULL), 0)::int AS packages
        FROM packing_hangs h WHERE ${this.slipIn(s, 'dong')}`,
      this.prisma.$queryRaw<Record<string, number>[]>`
        WITH ${this.base(s)}
        SELECT
          count(*) FILTER (WHERE dong IS NOT NULL AND dong - t0 < interval '30 minutes')::int AS a_lt30,
          count(*) FILTER (WHERE dong - t0 >= interval '30 minutes' AND dong - t0 < interval '2 hours')::int AS a_lt2h,
          count(*) FILTER (WHERE dong - t0 >= interval '2 hours' AND dong - t0 < interval '4 hours')::int AS a_lt4h,
          count(*) FILTER (WHERE dong - t0 >= interval '4 hours' AND dong - t0 < interval '8 hours')::int AS a_lt8h,
          count(*) FILTER (WHERE dong - t0 >= interval '8 hours')::int AS a_gt8h,
          count(*) FILTER (WHERE ld < dong)::int AS b_before,
          count(*) FILTER (WHERE ld >= dong AND ld - dong < interval '5 minutes')::int AS b_lt5,
          count(*) FILTER (WHERE ld - dong >= interval '5 minutes' AND ld - dong < interval '30 minutes')::int AS b_lt30,
          count(*) FILTER (WHERE ld - dong >= interval '30 minutes' AND ld - dong < interval '2 hours')::int AS b_lt2h,
          count(*) FILTER (WHERE ld - dong >= interval '2 hours')::int AS b_gt2h
        FROM st`,
      this.prisma.$queryRaw<
        { bucket: string; total: number; checked: number }[]
      >`
        WITH ${this.base(s)}
        SELECT CASE WHEN total < 2000000 THEN 'lt2m' WHEN total < 10000000 THEN 'lt10m' ELSE 'gte10m' END AS bucket,
               count(*)::int AS total, count(dong)::int AS checked
        FROM st GROUP BY 1`,
      this.prisma.$queryRaw<
        { cold: boolean; total: number; checked: number }[]
      >`
        WITH ${this.base(s)}
        SELECT EXISTS (SELECT 1 FROM invoice_details d JOIN products p ON p.id = d."productId"
                        WHERE d."invoiceId" = st.id AND p.cargo_type = 'COLD') AS cold,
               count(*)::int AS total, count(dong)::int AS checked
        FROM st GROUP BY 1`,
      this.hourly('dong', s),
      this.prisma.$queryRaw<
        {
          user_id: number;
          name: string;
          slips: number;
          invoices: number;
          with_images: number;
        }[]
      >`
WITH ${this.base(s)}
        SELECT h."createdBy" AS user_id, u.name, count(DISTINCT h.id)::int AS slips, count(x.id)::int AS invoices,
          count(DISTINCT h.id) FILTER (WHERE h.id IN (SELECT m."packingHangId" FROM packing_hang_images m))::int AS with_images
        FROM packing_hangs h JOIN users u ON u.id = h."createdBy"
        LEFT JOIN packing_hang_invoices x ON x."packingHangId" = h.id
        WHERE h."cancelledAt" IS NULL AND ${this.slipIn(s, 'dong')}
        GROUP BY h."createdBy", u.name ORDER BY slips DESC LIMIT 20`,
    ]);
    const [b] = buckets;
    const v = Object.fromEntries(
      byValue.map((r) => [
        r.bucket,
        { total: n(r.total), checked: n(r.checked) },
      ]),
    );
    const c = Object.fromEntries(
      byCold.map((r) => [
        r.cold ? 'cold' : 'normal',
        { total: n(r.total), checked: n(r.checked) },
      ]),
    );
    const zero = { total: 0, checked: 0 };
    return {
      flow,
      branches,
      slips: {
        slips: n(slips.slips),
        cancelled: n(slips.cancelled),
        withImages: n(slips.with_images),
        packages: n(slips.packages),
      },
      invoiceToDong: [
        { key: 'lt30m', n: n(b.a_lt30) },
        { key: '30m-2h', n: n(b.a_lt2h) },
        { key: '2h-4h', n: n(b.a_lt4h) },
        { key: '4h-8h', n: n(b.a_lt8h) },
        { key: 'gt8h', n: n(b.a_gt8h) },
      ],
      dongToLoading: [
        { key: 'before', n: n(b.b_before) },
        { key: 'lt5m', n: n(b.b_lt5) },
        { key: '5m-30m', n: n(b.b_lt30) },
        { key: '30m-2h', n: n(b.b_lt2h) },
        { key: 'gt2h', n: n(b.b_gt2h) },
      ],
      byValue: {
        lt2m: v.lt2m ?? zero,
        lt10m: v.lt10m ?? zero,
        gte10m: v.gte10m ?? zero,
      },
      byCold: { cold: c.cold ?? zero, normal: c.normal ?? zero },
      byHour,
      byPerson: byPerson.map((r) => ({
        userId: r.user_id,
        name: r.name,
        slips: n(r.slips),
        invoices: n(r.invoices),
        withImages: n(r.with_images),
      })),
    };
  }

  /** Số phiếu theo giờ lập (giờ VN). */
  private async hourly(kind: 'dong' | 'loading', s: Scope) {
    const rows = await this.prisma.$queryRaw<{ hour: number; n: number }[]>`
      WITH ${this.base(s)}
      SELECT extract(hour FROM ${vn(ts(Prisma.sql`h."createdAt"`))})::int AS hour, count(*)::int AS n
      FROM ${Prisma.raw(SLIP[kind].table)} h WHERE h."cancelledAt" IS NULL AND ${this.slipIn(s, kind)}
      GROUP BY 1 ORDER BY 1`;
    return rows.map((r) => ({ hour: n(r.hour), n: n(r.n) }));
  }

  /** Trang Loading. */
  async loading(user: KhoVanUser, q: KhoVanQueryDto) {
    const s = await this.scope(user, q, 'loading');
    const [flow, totals, trips, stopsPerTrip, byMode, byHour, byVehicle] =
      await Promise.all([
        this.flow(s),
        this.loadingTotals(s),
        this.trips(s),
        this.prisma.$queryRaw<{ v: number | null }[]>`
WITH ${this.base(s)}
        SELECT avg((SELECT count(*) FROM delivery_trip_stops sp WHERE sp.trip_id = t.id AND sp.kind IN ('customer', 'carrier')))::float8 AS v
        FROM delivery_trips t WHERE ${this.tripIn(s)}`,
        this.byMode(s),
        this.hourly('loading', s),
        this.prisma.$queryRaw<Record<string, number | string | null>[]>`
        WITH ${this.base(s)},
        tl AS (SELECT t.* FROM delivery_trips t WHERE ${this.tripIn(s)}),
        tv AS (SELECT vehicle_id, count(*)::int AS trips,
                 count(*) FILTER (WHERE actual_depart_at IS NOT NULL)::int AS departed,
                 count(*) FILTER (WHERE actual_depart_at <= planned_depart_at + ${ivl(ON_TIME_TOLERANCE_MINUTES, 'minutes')})::int AS depart_on_time
               FROM tl GROUP BY vehicle_id),
        hl AS (SELECT h.* FROM packing_loadings h WHERE h."cancelledAt" IS NULL AND h."vehicleId" IS NOT NULL AND ${this.slipIn(s, 'loading')})
        SELECT hl."vehicleId" AS vehicle_id, v.label, b.name AS branch, count(DISTINCT hl.id)::int AS slips,
          count(x.id)::int AS invoices,
          (SELECT avg(h2."numberOfPackages") FROM hl h2 WHERE h2."vehicleId" = hl."vehicleId")::float8 AS packages,
          COALESCE(max(tv.trips), 0)::int AS trips, COALESCE(max(tv.departed), 0)::int AS departed,
          COALESCE(max(tv.depart_on_time), 0)::int AS depart_on_time
        FROM hl JOIN vehicles v ON v.id = hl."vehicleId" JOIN branches b ON b.id = v."branchId"
        LEFT JOIN packing_loading_invoices x ON x."packingLoadingId" = hl.id
        LEFT JOIN tv ON tv.vehicle_id = hl."vehicleId"
        GROUP BY hl."vehicleId", v.label, b.name ORDER BY slips DESC`,
      ]);
    return {
      flow,
      totals,
      trips,
      stopsPerTrip:
        stopsPerTrip[0]?.v === null || stopsPerTrip[0]?.v === undefined
          ? null
          : Math.round(Number(stopsPerTrip[0].v) * 10) / 10,
      byMode,
      byHour,
      byVehicle: byVehicle.map((r) => ({
        vehicleId: n(r.vehicle_id),
        label: String(r.label),
        branch: String(r.branch),
        slips: n(r.slips),
        invoices: n(r.invoices),
        avgPackages:
          r.packages === null ? null : Math.round(Number(r.packages)),
        trips: n(r.trips),
        departed: n(r.departed),
        departOnTime: n(r.depart_on_time),
      })),
    };
  }

  /** Hoá đơn có từng loại phiếu theo kênh giao. */
  private async byMode(s: Scope) {
    const rows = await this.prisma.$queryRaw<
      {
        mode: string | null;
        total: number;
        dong: number;
        ld: number;
        gh: number;
      }[]
    >`
      WITH ${this.base(s)}
      SELECT mode, count(*)::int AS total, count(dong)::int AS dong, count(ld)::int AS ld, count(gh)::int AS gh
      FROM st GROUP BY mode ORDER BY total DESC`;
    return rows.map((r) => ({
      mode: r.mode ?? 'none',
      total: n(r.total),
      withDong: n(r.dong),
      withLoading: n(r.ld),
      withDelivery: n(r.gh),
    }));
  }

  /** Trang Giao hàng. */
  async delivery(user: KhoVanUser, q: KhoVanQueryDto) {
    const s = await this.scope(user, q, 'delivery');
    const tol = ON_TIME_TOLERANCE_MINUTES;
    const [
      flow,
      trips,
      costs,
      mismatch,
      [lg],
      slipVsArrive,
      drivers,
      byBranch,
      payments,
    ] = await Promise.all([
      this.flow(s),
      this.trips(s),
      this.deliveryCosts(s),
      this.packageMismatch(s),
      this.prisma.$queryRaw<Record<string, number>[]>`
        WITH ${this.base(s)}
        SELECT
          count(*) FILTER (WHERE ld IS NOT NULL AND gh - ld < interval '1 hour')::int AS lt1h,
          count(*) FILTER (WHERE gh - ld >= interval '1 hour' AND gh - ld < interval '2 hours')::int AS lt2h,
          count(*) FILTER (WHERE gh - ld >= interval '2 hours' AND gh - ld < interval '4 hours')::int AS lt4h,
          count(*) FILTER (WHERE gh - ld >= interval '4 hours' AND gh - ld < interval '8 hours')::int AS lt8h,
          count(*) FILTER (WHERE gh - ld >= interval '8 hours' AND gh - ld < interval '24 hours')::int AS lt24h,
          count(*) FILTER (WHERE gh - ld >= interval '24 hours')::int AS gt24h
        FROM st`,
      this.prisma.$queryRaw<Record<string, number>[]>`
        WITH ${this.base(s)},
        g AS (
          SELECT sp.id, u.inv_id, sp.actual_arrive_at AS arrive,
            (SELECT min(${ts(Prisma.sql`h."createdAt"`)}) FROM packing_slip_invoices x
               JOIN packing_slips h ON h.id = x."packingSlipId" AND h."cancelledAt" IS NULL
              WHERE x."invoiceId" = u.inv_id ${this.slipTime(s, 'delivery')}) AS gh
          FROM delivery_trip_stops sp JOIN delivery_trips t ON t.id = sp.trip_id, unnest(sp.invoice_ids) AS u(inv_id)
          WHERE ${this.tripIn(s)} AND sp.actual_arrive_at IS NOT NULL
        )
        SELECT count(*) FILTER (WHERE gh < arrive)::int AS before,
          count(*) FILTER (WHERE gh >= arrive AND gh - arrive < interval '30 minutes')::int AS lt30,
          count(*) FILTER (WHERE gh - arrive >= interval '30 minutes' AND gh - arrive < interval '2 hours')::int AS lt2h,
          count(*) FILTER (WHERE gh - arrive >= interval '2 hours')::int AS gt2h
        FROM g WHERE gh IS NOT NULL`,
      this.prisma.$queryRaw<Record<string, number | string>[]>`
        WITH ${this.base(s)},
        tl AS (SELECT t.* FROM delivery_trips t WHERE ${this.tripIn(s)}),
        sp AS (SELECT trip_id, count(*)::int AS stops,
                 count(*) FILTER (WHERE actual_arrive_at IS NOT NULL)::int AS arrived,
                 count(*) FILTER (WHERE actual_arrive_at IS NOT NULL AND planned_arrive_at IS NOT NULL)::int AS timed,
                 count(*) FILTER (WHERE actual_arrive_at <= planned_arrive_at + ${ivl(tol, 'minutes')})::int AS on_time
               FROM delivery_trip_stops WHERE trip_id IN (SELECT id FROM tl) AND kind IN ('customer', 'carrier') GROUP BY trip_id),
        ev AS (SELECT trip_id, count(*) FILTER (WHERE type = 'DELAY_30')::int AS delay30,
                 count(*) FILTER (WHERE type = 'OFF_ROUTE')::int AS off_route
               FROM delivery_trip_events WHERE trip_id IN (SELECT id FROM tl) GROUP BY trip_id)
        SELECT pl."createdBy" AS user_id, u.name, min(b.name) AS branch,
          count(*)::int AS trips, count(DISTINCT tl.vehicle_id)::int AS vehicles,
          COALESCE(sum(sp.stops), 0)::int AS stops, COALESCE(sum(sp.arrived), 0)::int AS arrived,
          COALESCE(sum(sp.timed), 0)::int AS timed, COALESCE(sum(sp.on_time), 0)::int AS on_time,
          COALESCE(sum(ev.delay30), 0)::int AS delay30, COALESCE(sum(ev.off_route), 0)::int AS off_route,
          count(*) FILTER (WHERE tl.actual_depart_at IS NOT NULL)::int AS departed,
          count(*) FILTER (WHERE tl.actual_depart_at <= tl.planned_depart_at + ${ivl(tol, 'minutes')})::int AS depart_on_time
        FROM tl JOIN packing_loadings pl ON pl.id = tl.packing_loading_id
        JOIN users u ON u.id = pl."createdBy" JOIN branches b ON b.id = tl.branch_id
        LEFT JOIN sp ON sp.trip_id = tl.id LEFT JOIN ev ON ev.trip_id = tl.id
        GROUP BY pl."createdBy", u.name ORDER BY trips DESC`,
      this.prisma.$queryRaw<Record<string, number | string>[]>`
        WITH ${this.base(s)}
        SELECT b.name AS branch, count(*)::int AS slips,
          COALESCE(sum(h."feeGuiBen"), 0)::float8 AS fee_gui_ben, COALESCE(sum(h."feeGrab"), 0)::float8 AS fee_grab,
          COALESCE(sum(h."cuocGuiHang"), 0)::float8 AS cuoc_gui, COALESCE(sum(h."cashAmount"), 0)::float8 AS cash
        FROM packing_slips h JOIN branches b ON b.id = h."branchId"
        WHERE h."cancelledAt" IS NULL AND ${this.slipIn(s, 'delivery')}
        GROUP BY b.name ORDER BY slips DESC`,
      this.prisma.$queryRaw<
        { method: string; slips: number; amount: number }[]
      >`
        WITH ${this.base(s)}
        SELECT h."paymentMethod" AS method, count(*)::int AS slips, COALESCE(sum(h."cashAmount"), 0)::float8 AS amount
        FROM packing_slips h WHERE h."cancelledAt" IS NULL AND ${this.slipIn(s, 'delivery')}
        GROUP BY 1 ORDER BY slips DESC`,
    ]);
    const [sv] = slipVsArrive;
    return {
      flow,
      trips,
      costs,
      packageMismatch: mismatch,
      loadingToDelivery: [
        { key: 'lt1h', n: n(lg.lt1h) },
        { key: '1h-2h', n: n(lg.lt2h) },
        { key: '2h-4h', n: n(lg.lt4h) },
        { key: '4h-8h', n: n(lg.lt8h) },
        { key: '8h-24h', n: n(lg.lt24h) },
        { key: 'gt24h', n: n(lg.gt24h) },
      ],
      slipVsArrive: [
        { key: 'before', n: n(sv?.before) },
        { key: 'lt30m', n: n(sv?.lt30) },
        { key: '30m-2h', n: n(sv?.lt2h) },
        { key: 'gt2h', n: n(sv?.gt2h) },
      ],
      drivers: drivers.map((r) => ({
        userId: n(r.user_id),
        name: String(r.name),
        branch: String(r.branch),
        trips: n(r.trips),
        vehicles: n(r.vehicles),
        stops: n(r.stops),
        arrived: n(r.arrived),
        timed: n(r.timed),
        onTime: n(r.on_time),
        delay30: n(r.delay30),
        offRoute: n(r.off_route),
        departed: n(r.departed),
        departOnTime: n(r.depart_on_time),
      })),
      costsByBranch: byBranch.map((r) => ({
        branch: String(r.branch),
        slips: n(r.slips),
        feeGuiBen: n(r.fee_gui_ben),
        feeGrab: n(r.fee_grab),
        cuocGuiHang: n(r.cuoc_gui),
        cash: n(r.cash),
      })),
      payments: payments.map((r) => ({
        method: r.method,
        slips: n(r.slips),
        amount: n(r.amount),
      })),
    };
  }

  /** Trang Tuân thủ quy trình. */
  async compliance(user: KhoVanUser, q: KhoVanQueryDto) {
    const s = await this.scope(user, q);
    const [flow, weekly, byMode, order, [img]] = await Promise.all([
      this.flow(s),
      this.prisma.$queryRaw<
        { week: string; total: number; dong: number; ld: number; gh: number }[]
      >`
        WITH ${this.base(s)}
        SELECT to_char(date_trunc('week', ${vn(Prisma.sql`t0`)}), 'YYYY-MM-DD') AS week, count(*)::int AS total,
          count(dong)::int AS dong, count(ld)::int AS ld, count(gh)::int AS gh
        FROM st GROUP BY 1 ORDER BY 1`,
      this.byMode(s),
      this.prisma.$queryRaw<Record<string, number | string>[]>`
        WITH ${this.base(s)}
        SELECT b.name AS branch, count(*)::int AS total,
          count(*) FILTER (WHERE dong IS NOT NULL AND ld IS NOT NULL)::int AS dong_and_ld,
          count(*) FILTER (WHERE ld < dong)::int AS ld_before_dong,
          count(*) FILTER (WHERE ld IS NOT NULL AND gh IS NOT NULL)::int AS ld_and_gh,
          count(*) FILTER (WHERE gh < ld)::int AS gh_before_ld,
          count(*) FILTER (WHERE amended)::int AS amended
        FROM st JOIN branches b ON b.id = st.branch_id GROUP BY b.name ORDER BY total DESC`,
      this.prisma.$queryRaw<Record<string, number>[]>`
        WITH ${this.base(s)}
        SELECT
          (SELECT count(*) FROM packing_hangs h WHERE h."cancelledAt" IS NULL AND ${this.slipIn(s, 'dong')})::int AS dong,
          (SELECT count(*) FROM packing_hangs h WHERE h."cancelledAt" IS NULL AND ${this.slipIn(s, 'dong')}
            AND h.id IN (SELECT m."packingHangId" FROM packing_hang_images m))::int AS dong_img,
          (SELECT count(*) FROM packing_hangs h WHERE h."cancelledAt" IS NOT NULL AND ${this.slipIn(s, 'dong')})::int AS dong_cancel,
          (SELECT count(*) FROM packing_loadings h WHERE h."cancelledAt" IS NULL AND ${this.slipIn(s, 'loading')})::int AS ld,
          (SELECT count(*) FROM packing_loadings h WHERE h."cancelledAt" IS NULL AND ${this.slipIn(s, 'loading')}
            AND h.id IN (SELECT m."packingLoadingId" FROM packing_loading_images m))::int AS ld_img,
          (SELECT count(*) FROM packing_loadings h WHERE h."cancelledAt" IS NOT NULL AND ${this.slipIn(s, 'loading')})::int AS ld_cancel,
          (SELECT count(*) FROM packing_slips h WHERE h."cancelledAt" IS NULL AND ${this.slipIn(s, 'delivery')})::int AS gh,
          (SELECT count(*) FROM packing_slips h WHERE h."cancelledAt" IS NULL AND ${this.slipIn(s, 'delivery')}
            AND h.id IN (SELECT m."packingSlipId" FROM packing_slip_images m))::int AS gh_img,
          (SELECT count(*) FROM packing_slips h WHERE h."cancelledAt" IS NOT NULL AND ${this.slipIn(s, 'delivery')})::int AS gh_cancel`,
    ]);
    return {
      flow,
      weekly: weekly.map((r) => ({
        week: r.week,
        total: n(r.total),
        withDong: n(r.dong),
        withLoading: n(r.ld),
        withDelivery: n(r.gh),
      })),
      byMode,
      orderByBranch: order.map((r) => ({
        branch: String(r.branch),
        total: n(r.total),
        dongAndLoading: n(r.dong_and_ld),
        loadingBeforeDong: n(r.ld_before_dong),
        loadingAndDelivery: n(r.ld_and_gh),
        deliveryBeforeLoading: n(r.gh_before_ld),
        amended: n(r.amended),
      })),
      slips: {
        dong: {
          slips: n(img.dong),
          withImages: n(img.dong_img),
          cancelled: n(img.dong_cancel),
        },
        loading: {
          slips: n(img.ld),
          withImages: n(img.ld_img),
          cancelled: n(img.ld_cancel),
        },
        delivery: {
          slips: n(img.gh),
          withImages: n(img.gh_img),
          cancelled: n(img.gh_cancel),
        },
      },
    };
  }

  /** Danh sách hoá đơn của một mục "Cần xử lý" (phân trang). */
  async issues(user: KhoVanUser, q: KhoVanIssueQueryDto) {
    const s = await this.scope(user, q, q.slipKind);
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 50;
    const cond: Record<KhoVanIssueQueryDto['type'], Prisma.Sql> = {
      on_truck: Prisma.sql`ld IS NOT NULL AND gh IS NULL AND ld < now() - ${ivl(ON_TRUCK_HOURS, 'hours')}`,
      package_mismatch: Prisma.sql`lp.npk IS NOT NULL AND gp.npk IS NOT NULL AND lp.npk <> gp.npk`,
      direct_no_loading: Prisma.sql`mode = 'direct' AND ld IS NULL`,
      loading_before_dong: Prisma.sql`ld < dong`,
      amended: Prisma.sql`amended`,
      no_dong: Prisma.sql`dong IS NULL`,
    };
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      WITH ${this.base(s)}
      SELECT st.id, st.code, st.mode, st.amended, st.t0, st.dong, st.ld, st.gh, st.total,
        c.code AS customer_code, c.name AS customer_name, b.name AS branch,
        lp.code AS loading_code, lp.npk AS loading_packages, gp.code AS slip_code, gp.npk AS slip_packages,
        count(*) OVER ()::int AS full_count
      FROM st
      LEFT JOIN customers c ON c.id = st.customer_id
      JOIN branches b ON b.id = st.branch_id
      LEFT JOIN LATERAL (SELECT h.code, x.number_of_packages AS npk FROM packing_loading_invoices x
        JOIN packing_loadings h ON h.id = x."packingLoadingId" AND h."cancelledAt" IS NULL
        WHERE x."invoiceId" = st.id ORDER BY h."createdAt" DESC LIMIT 1) lp ON true
      LEFT JOIN LATERAL (SELECT h.code, x."numberOfPackages" AS npk FROM packing_slip_invoices x
        JOIN packing_slips h ON h.id = x."packingSlipId" AND h."cancelledAt" IS NULL
        WHERE x."invoiceId" = st.id ORDER BY h."createdAt" DESC LIMIT 1) gp ON true
      WHERE ${cond[q.type]}
      ORDER BY st.t0 DESC, st.id DESC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
    const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : null);
    return {
      type: q.type,
      total: rows.length ? n(rows[0].full_count) : 0,
      page,
      pageSize,
      rows: rows.map((r) => ({
        invoiceId: n(r.id),
        code: String(r.code),
        amended: !!r.amended,
        mode: (r.mode as string | null) ?? null,
        total: n(r.total),
        customerCode: (r.customer_code as string | null) ?? null,
        customerName: (r.customer_name as string | null) ?? null,
        branch: String(r.branch),
        startedAt: iso(r.t0),
        dongAt: iso(r.dong),
        loadingAt: iso(r.ld),
        deliveryAt: iso(r.gh),
        loadingCode: (r.loading_code as string | null) ?? null,
        loadingPackages:
          r.loading_packages === null ? null : n(r.loading_packages),
        slipCode: (r.slip_code as string | null) ?? null,
        slipPackages: r.slip_packages === null ? null : n(r.slip_packages),
      })),
    };
  }
}
