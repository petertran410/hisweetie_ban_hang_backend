import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { utcTs, vnTime } from '../common/sql-time';
import { LOCK_TTL_LONG, runExclusive } from '../redis/redis.service';
import {
  customerReorder,
  DAY_MS,
  isControlCustomer,
  median,
  MIN_PURCHASE_DAYS,
  productStocks,
  vnDay,
  type ProductStock,
  type ReorderStatus,
} from './reorder-cycle';
import type {
  ListFilter,
  ListSort,
  MarkRemindedDto,
  ReorderListQueryDto,
  ReorderMetricsQueryDto,
} from './customer-reorder.dto';

/** Hoá đơn 12 tháng để tính chu kỳ. */
const HISTORY_DAYS = 365;
/** Đơn đặt hàng còn mở: Phiếu tạm, Đã xác nhận, Đã ra 1 phần hoá đơn. */
const OPEN_ORDER_STATUSES = [1, 5, 6];
const ORDER_CANCELLED = 4;
const INVOICE_CANCELLED = 2;
/** Một khách chỉ ghi 1 lần nhắc trong chừng này (bấm gửi nhiều tin liền nhau). */
const REMIND_DEDUPE_MS = 3_600_000;
/** Tin nhắc dẫn tới đơn nếu khách đặt trong 7 ngày; so doanh thu 30 ngày sau ngày đến hạn. */
const ORDER_WINDOW_DAYS = 7;
const REVENUE_WINDOW_DAYS = 30;
const LOCK_NAME = 'customer-reorder-snapshot';
/** Lưu tối đa chừng này món đến hạn / khách. */
const MAX_ITEMS = 10;

/** Trạng thái của khách có món sắp hết / đã hết (còn trong ngưỡng nhắc). */
const DUE_STATUSES: ReorderStatus[] = [
  'due',
  'control',
  'skip_open_order',
  'skip_reminded',
];

const FILTER_STATUSES: Record<ListFilter, ReorderStatus[]> = {
  due: ['due'],
  reminded: ['skip_reminded'],
  open_order: ['skip_open_order'],
  control: ['control'],
  all: ['due', 'skip_reminded', 'skip_open_order'],
};

/** Người xem: `all` = xem mọi khách + nhóm đối chứng + số đo (Trưởng BP Sale); không thì chỉ khách mình phụ trách. */
export type ReorderActor = { id: number; name: string; all: boolean };

/** Món cần nhắc lưu trong cột `items` của ảnh chụp. */
export type SnapshotItem = Pick<
  ProductStock,
  | 'productId'
  | 'times'
  | 'lastDay'
  | 'daysSince'
  | 'perDay'
  | 'lastQty'
  | 'coverDays'
  | 'runOutDay'
  | 'daysLeft'
  | 'ratio'
>;

/** Cộng tiền hàng / ngày các món (bỏ món chưa có giá); không món nào có giá → null. */
const valuePerDay = (products: { valuePerDay: number | null }[]) =>
  products.some((p) => p.valuePerDay !== null)
    ? products.reduce((sum, p) => sum + (p.valuePerDay ?? 0), 0)
    : null;

const itemsOf = (v: Prisma.JsonValue) =>
  (Array.isArray(v) ? v : []) as unknown as SnapshotItem[];

/** Ngày lưu trong cột DATE (Prisma đọc / ghi theo 00:00 UTC). */
const dateCol = (day: string) => new Date(`${day}T00:00:00.000Z`);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Nhắc khách đặt hàng (Báo cáo → CSKH): mỗi sáng tính tốc độ dùng từng món của mọi khách → ngày dự kiến hết
 * hàng; Sale xem danh sách khách có món còn ≤ 2 ngày là hết (hoặc đã hết) để nhắc. Chỉ thống kê, không gọi AI; AI soạn tin ở `/ai/compose` (mode reorder).
 */
@Injectable()
export class CustomerReorderService {
  private readonly logger = new Logger(CustomerReorderService.name);
  private building: Promise<unknown> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  // ── Ảnh chụp hằng ngày ───────────────────────────────────────────

  /**
   * Chụp trạng thái nhắc của mọi khách có món quen tại thời điểm `asOf` (ghi đè ảnh cùng ngày). Tính theo từng món
   * (món đang bán, mua ≥ 3 ngày khác nhau trong 12 tháng): tốc độ dùng → ngày hết hàng; khách cần nhắc khi có món
   * còn ≤ 2 ngày là hết.
   * `live = false` (chụp bù ngày cũ): không biết đơn nào đang mở lúc đó → bỏ qua đơn mở.
   */
  async buildSnapshot(asOf = new Date(), live = true) {
    const startedAt = Date.now();
    const today = vnDay(asOf);
    const since = new Date(asOf.getTime() - HISTORY_DAYS * DAY_MS);
    const purchaseDay = vnTime(Prisma.sql`i."purchaseDate"`);
    const invoiceRange = Prisma.sql`i.status <> ${INVOICE_CANCELLED}
          AND i."purchaseDate" >= ${utcTs(since)}
          AND i."purchaseDate" < ${utcTs(asOf)}`;
    const [productDays, customerDays, open, reminders, pics] =
      await Promise.all([
        // Số lượng (đơn vị cơ bản) khách mua mỗi món theo từng ngày
        this.prisma.$queryRaw<
          {
            customer_id: number;
            product_id: number;
            days: string[];
            qtys: number[];
          }[]
        >`
        WITH daily AS (
          SELECT i."customerId" AS customer_id, d."productId" AS product_id,
                 to_char(${purchaseDay}, 'YYYY-MM-DD') AS day, sum(d.quantity)::float8 AS qty
          FROM invoice_details d
          JOIN invoices i ON i.id = d."invoiceId"
          JOIN customers c ON c.id = i."customerId" AND c."isActive" = true
          JOIN products p ON p.id = d."productId" AND p."isActive" = true AND p."isDirectSale" = true
          WHERE ${invoiceRange} AND d."isGift" = false AND d."lineType" = 'normal'
          GROUP BY 1, 2, 3
        )
        SELECT customer_id, product_id,
               array_agg(day ORDER BY day) AS days, array_agg(qty ORDER BY day) AS qtys
        FROM daily
        GROUP BY customer_id, product_id
        HAVING count(*) >= ${MIN_PURCHASE_DAYS}`,
        this.prisma.$queryRaw<
          { customer_id: number; last_day: string; days: number }[]
        >`
        SELECT i."customerId" AS customer_id,
               to_char(max(${purchaseDay}), 'YYYY-MM-DD') AS last_day,
               count(DISTINCT ${purchaseDay}::date)::int AS days
        FROM invoices i
        WHERE ${invoiceRange} AND i."customerId" IS NOT NULL
        GROUP BY i."customerId"`,
        live ? this.openOrderCounts() : new Map<number, number>(),
        this.prisma.customerReorderReminder.groupBy({
          by: ['customerId'],
          where: { sentAt: { lt: asOf } },
          _max: { sentAt: true },
        }),
        this.prisma.customerDebtPolicy.findMany({
          where: { salePicId: { not: null } },
          select: { customerId: true, salePicId: true },
        }),
      ]);
    const reminded = new Map(
      reminders.map((r) => [r.customerId, r._max.sentAt]),
    );
    const pic = new Map(pics.map((p) => [p.customerId, p.salePicId]));
    const visits = new Map(customerDays.map((c) => [c.customer_id, c]));
    // khách → (món → các ngày mua kèm số lượng)
    const byCustomer = new Map<
      number,
      Map<number, { day: string; qty: number }[]>
    >();
    for (const r of productDays) {
      const products = byCustomer.get(r.customer_id) ?? new Map();
      products.set(
        r.product_id,
        r.days.map((day, i) => ({ day, qty: Number(r.qtys[i]) })),
      );
      byCustomer.set(r.customer_id, products);
    }

    const rows: Prisma.CustomerReorderSnapshotCreateManyInput[] = [];
    for (const [customerId, days] of byCustomer) {
      const visit = visits.get(customerId);
      if (!visit) continue;
      const isControl = isControlCustomer(customerId);
      const openOrderCount = open.get(customerId) ?? 0;
      const lastReminder = reminded.get(customerId);
      const result = customerReorder(productStocks(days, today), {
        today,
        lastPurchaseDay: visit.last_day,
        isControl,
        openOrders: openOrderCount,
        lastReminderDay: lastReminder ? vnDay(lastReminder) : null,
      });
      if (!result) continue;
      const { status, lead, dueItems } = result;
      rows.push({
        snapshotDate: dateCol(today),
        customerId,
        salePicId: pic.get(customerId) ?? null,
        // Cột cycleDays của khách = số ngày đủ dùng của món đại diện
        cycleDays: lead.coverDays,
        purchaseDays: visit.days,
        lastPurchaseAt: dateCol(visit.last_day),
        daysSince: lead.daysSince,
        ratio: lead.ratio,
        isControl,
        openOrderCount,
        status,
        items: dueItems.slice(0, MAX_ITEMS).map(
          (c): SnapshotItem => ({
            productId: c.productId,
            times: c.times,
            lastDay: c.lastDay,
            daysSince: c.daysSince,
            perDay: Math.round(c.perDay * 1000) / 1000,
            lastQty: c.lastQty,
            coverDays: c.coverDays,
            runOutDay: c.runOutDay,
            daysLeft: c.daysLeft,
            ratio: Math.round(c.ratio * 100) / 100,
          }),
        ),
      });
    }
    await this.prisma.$transaction(
      async (tx) => {
        await tx.customerReorderSnapshot.deleteMany({
          where: { snapshotDate: dateCol(today) },
        });
        for (let i = 0; i < rows.length; i += 2000)
          await tx.customerReorderSnapshot.createMany({
            data: rows.slice(i, i + 2000),
          });
      },
      { timeout: 120_000 },
    );
    const counts = rows.reduce<Record<string, number>>((acc, r) => {
      acc[r.status] = (acc[r.status] ?? 0) + 1;
      return acc;
    }, {});
    this.logger.log(
      `Ảnh nhắc đặt hàng ${today}: ${rows.length} khách có món quen ${JSON.stringify(counts)} (${Date.now() - startedAt}ms)`,
    );
    return { date: today, customers: rows.length, counts };
  }

  /** Chụp hôm nay nếu chưa có (deploy sau giờ cron / cron lỗi). Một slot chạy, các yêu cầu cùng lúc chờ chung. */
  private async ensureToday() {
    const today = vnDay(new Date());
    const has = await this.prisma.customerReorderSnapshot.findFirst({
      where: { snapshotDate: dateCol(today) },
      select: { id: true },
    });
    if (has) return today;
    this.building ??= runExclusive(LOCK_NAME, LOCK_TTL_LONG, () =>
      this.buildSnapshot(),
    ).finally(() => (this.building = null));
    await this.building;
    return today;
  }

  /** Chụp bù N ngày trước (lấy số "trước khi nhắc" cho số đo). Ngày đã có ảnh thì bỏ qua. */
  async backfill(days: number) {
    const today = vnDay(new Date());
    const existing = new Set(
      (
        await this.prisma.customerReorderSnapshot.groupBy({
          by: ['snapshotDate'],
          where: {
            snapshotDate: {
              gte: dateCol(vnDay(new Date(Date.now() - days * DAY_MS))),
            },
          },
        })
      ).map((r) => dayOf(r.snapshotDate)),
    );
    const done: string[] = [];
    for (let i = days; i >= 1; i--) {
      const day = vnDay(
        new Date(Date.parse(`${today}T06:30:00+07:00`) - i * DAY_MS),
      );
      if (existing.has(day)) continue;
      await this.buildSnapshot(new Date(`${day}T06:30:00+07:00`), false);
      done.push(day);
    }
    return { built: done.length, days: done };
  }

  // ── Danh sách ────────────────────────────────────────────────────

  async list(actor: ReorderActor, q: ReorderListQueryDto) {
    const today = await this.ensureToday();
    const filter: ListFilter =
      q.status === 'control' && !actor.all ? 'due' : (q.status ?? 'due');
    const salePicId = actor.all
      ? q.salePicId === undefined
        ? undefined
        : q.salePicId === 0
          ? null
          : q.salePicId
      : actor.id;
    const scope: Prisma.CustomerReorderSnapshotWhereInput = {
      snapshotDate: dateCol(today),
      ...(salePicId !== undefined ? { salePicId } : {}),
    };
    const [snapshots, counts] = await Promise.all([
      this.prisma.customerReorderSnapshot.findMany({
        where: { ...scope, status: { in: FILTER_STATUSES[filter] } },
        orderBy: [{ ratio: 'desc' }, { customerId: 'asc' }],
      }),
      this.prisma.customerReorderSnapshot.groupBy({
        by: ['status'],
        where: scope,
        _count: { _all: true },
      }),
    ]);
    const search = q.search?.trim();
    const customers = new Map(
      (
        await this.prisma.customer.findMany({
          where: {
            id: { in: snapshots.map((s) => s.customerId) },
            ...(q.branchId ? { branchId: q.branchId } : {}),
            ...(q.customerGroupId
              ? {
                  customerGroupDetails: {
                    some: { customerGroupId: q.customerGroupId },
                  },
                }
              : {}),
            ...(search
              ? {
                  OR: [
                    { code: { contains: search, mode: 'insensitive' } },
                    { name: { contains: search, mode: 'insensitive' } },
                    { phone: { contains: search } },
                    { contactNumber: { contains: search } },
                  ],
                }
              : {}),
          },
          select: {
            id: true,
            code: true,
            name: true,
            phone: true,
            contactNumber: true,
            branch: { select: { id: true, name: true } },
          },
        })
      ).map((c) => [c.id, c]),
    );
    const matched = await this.sortRows(
      snapshots.filter((s) => customers.has(s.customerId)),
      q.sort ?? 'late',
    );
    const pageSize = q.pageSize ?? 50;
    const page = q.page ?? 1;
    const slice = matched.slice((page - 1) * pageSize, page * pageSize);
    const ids = slice.map((s) => s.customerId);
    const [lastReminders, users, products] = await Promise.all([
      this.lastReminders(ids),
      this.userNames(slice.map((s) => s.salePicId)),
      this.itemProducts(slice),
    ]);
    const reminderUsers = await this.userNames(
      [...lastReminders.values()].map((r) => r.userId),
    );
    const countOf = (statuses: ReorderStatus[]) =>
      counts
        .filter((c) => statuses.includes(c.status as ReorderStatus))
        .reduce((s, c) => s + c._count._all, 0);
    return {
      date: today,
      total: matched.length,
      page,
      pageSize,
      counts: {
        due: countOf(['due']),
        reminded: countOf(['skip_reminded']),
        open_order: countOf(['skip_open_order']),
        all: countOf(FILTER_STATUSES.all),
        ...(actor.all ? { control: countOf(['control']) } : {}),
      },
      rows: slice.map((s) => {
        const c = customers.get(s.customerId)!;
        const r = lastReminders.get(s.customerId);
        return {
          customerId: s.customerId,
          code: c.code,
          name: c.name,
          phone: c.phone || c.contactNumber || null,
          branchName: c.branch?.name ?? null,
          salePicId: s.salePicId,
          salePicName: s.salePicId ? (users.get(s.salePicId) ?? null) : null,
          status: s.status,
          cycleDays: s.cycleDays,
          purchaseDays: s.purchaseDays,
          lastPurchaseAt: dayOf(s.lastPurchaseAt),
          daysSince: s.daysSince,
          ratio: Math.round(s.ratio * 100) / 100,
          openOrderCount: s.openOrderCount,
          products: products.get(s.customerId) ?? [],
          // Tiền hàng khách dùng / ngày (các món cần nhắc, theo giá niêm yết); null = món chưa có giá
          valuePerDay: valuePerDay(products.get(s.customerId) ?? []),
          lastReminder: r
            ? {
                sentAt: r.sentAt,
                channel: r.channel,
                userName: reminderUsers.get(r.userId) ?? null,
              }
            : null,
        };
      }),
    };
  }

  /** Sale có khách trong ảnh hôm nay (bộ lọc Sale của người xem tất cả). */
  async sales(actor: ReorderActor) {
    if (!actor.all) return [];
    const today = await this.ensureToday();
    const rows = await this.prisma.customerReorderSnapshot.groupBy({
      by: ['salePicId'],
      where: { snapshotDate: dateCol(today), status: { in: DUE_STATUSES } },
      _count: { _all: true },
    });
    const names = await this.userNames(rows.map((r) => r.salePicId));
    return rows
      .map((r) => ({
        id: r.salePicId ?? 0,
        name: r.salePicId
          ? (names.get(r.salePicId) ?? `#${r.salePicId}`)
          : 'Chưa có Sale phụ trách',
        customers: r._count._all,
      }))
      .sort((a, b) => b.customers - a.customers);
  }

  /**
   * Trạng thái hôm nay của 1 khách (khung chat POS, app Salo). Không có trong ảnh = chưa phải khách quen.
   * Người không xem tất cả: khách nhóm đối chứng hiện như chưa đến hạn (ẩn nhóm đối chứng).
   */
  async customerStatus(actor: ReorderActor, customerId: number) {
    const today = await this.ensureToday();
    const [snap, last] = await Promise.all([
      this.prisma.customerReorderSnapshot.findUnique({
        where: {
          snapshotDate_customerId: {
            snapshotDate: dateCol(today),
            customerId,
          },
        },
      }),
      this.lastReminders([customerId]),
    ]);
    const r = last.get(customerId);
    // Người không xem tất cả: khách nhóm đối chứng hiện như chưa đến hạn, không lộ món
    const hidden = snap?.status === 'control' && !actor.all;
    const products = snap && !hidden ? await this.itemProducts([snap]) : null;
    return {
      date: today,
      regular: !!snap,
      status: snap ? (hidden ? 'not_due' : snap.status) : null,
      cycleDays: snap?.cycleDays ?? null,
      daysSince: snap?.daysSince ?? null,
      lastPurchaseAt: snap ? dayOf(snap.lastPurchaseAt) : null,
      openOrderCount: snap?.openOrderCount ?? 0,
      lastReminder: r ? { sentAt: r.sentAt, channel: r.channel } : null,
      products: products?.get(customerId) ?? [],
    };
  }

  // ── Ghi nhận đã nhắc ─────────────────────────────────────────────

  /**
   * Ghi 1 lần nhắc (gửi tin từ chat POS, chèn tin trong Salo, đánh dấu tay) và chuyển khách sang "Đã nhắc"
   * trong ảnh hôm nay. Bấm nhiều lần trong 1 giờ chỉ ghi 1 lần.
   */
  async markReminded(
    actor: Pick<ReorderActor, 'id'>,
    customerId: number,
    dto: MarkRemindedDto,
    now = new Date(),
  ) {
    const recent = await this.prisma.customerReorderReminder.findFirst({
      where: {
        customerId,
        sentAt: { gt: new Date(now.getTime() - REMIND_DEDUPE_MS) },
      },
      orderBy: { sentAt: 'desc' },
    });
    if (recent)
      return { id: recent.id, sentAt: recent.sentAt, duplicate: true };
    const today = vnDay(now);
    const snap = await this.prisma.customerReorderSnapshot.findUnique({
      where: {
        snapshotDate_customerId: { snapshotDate: dateCol(today), customerId },
      },
    });
    const created = await this.prisma.customerReorderReminder.create({
      data: {
        customerId,
        userId: actor.id,
        sentAt: now,
        channel: dto.channel,
        pagePid: dto.pagePid ?? null,
        tid: dto.tid ?? null,
        cycleDays: snap?.cycleDays ?? null,
        daysSince: snap?.daysSince ?? null,
      },
    });
    if (snap?.status === 'due')
      await this.prisma.customerReorderSnapshot.update({
        where: { id: snap.id },
        data: { status: 'skip_reminded' },
      });
    return { id: created.id, sentAt: created.sentAt, duplicate: false };
  }

  // ── Số đo hiệu quả ───────────────────────────────────────────────

  /**
   * 1. Tỉ lệ khách quen quá 1,5 lần chu kỳ theo ngày (so trước / sau khi dùng tính năng).
   * 2. Tỉ lệ tin nhắc dẫn tới đơn trong 7 ngày.
   * 3. Nhóm nhắc vs nhóm đối chứng: khách mới đến hạn trong kỳ → tỉ lệ đặt lại và doanh thu 30 ngày sau.
   */
  async metrics(q: ReorderMetricsQueryDto, now = new Date()) {
    const from = vnDay(new Date(q.from));
    const to = vnDay(new Date(q.to));
    const sale =
      q.salePicId === undefined
        ? Prisma.empty
        : q.salePicId === 0
          ? Prisma.sql`AND s.sale_pic_id IS NULL`
          : Prisma.sql`AND s.sale_pic_id = ${q.salePicId}`;
    const [overdue, reminders, groups] = await Promise.all([
      this.overdueTrend(from, to, sale),
      this.reminderConversion(from, to, q.salePicId, now),
      this.groupComparison(from, to, sale, now),
    ]);
    return { from, to, overdue, reminders, groups };
  }

  private async overdueTrend(from: string, to: string, sale: Prisma.Sql) {
    const rows = await this.prisma.$queryRaw<
      { day: Date; regulars: bigint; over15: bigint; lost: bigint }[]
    >`
      SELECT s.snapshot_date AS day,
             count(*) AS regulars,
             count(*) FILTER (WHERE s.ratio > 1.5) AS over15,
             count(*) FILTER (WHERE s.status = 'lost') AS lost
      FROM customer_reorder_snapshots s
      WHERE s.snapshot_date BETWEEN ${from}::date AND ${to}::date ${sale}
      GROUP BY s.snapshot_date
      ORDER BY s.snapshot_date`;
    return rows.map((r) => ({
      date: dayOf(r.day),
      regulars: Number(r.regulars),
      over15: Number(r.over15),
      lost: Number(r.lost),
      rate: Number(r.regulars) ? Number(r.over15) / Number(r.regulars) : 0,
    }));
  }

  private async reminderConversion(
    from: string,
    to: string,
    salePicId: number | undefined,
    now: Date,
  ) {
    const sale =
      salePicId === undefined
        ? Prisma.empty
        : salePicId === 0
          ? Prisma.sql`AND p.sale_pic_id IS NULL`
          : Prisma.sql`AND p.sale_pic_id = ${salePicId}`;
    const start = new Date(`${from}T00:00:00+07:00`);
    const end = new Date(Date.parse(`${to}T00:00:00+07:00`) + DAY_MS);
    const ready = new Date(now.getTime() - ORDER_WINDOW_DAYS * DAY_MS);
    const [r] = await this.prisma.$queryRaw<
      { total: bigint; matured: bigint; converted: bigint }[]
    >`
      SELECT count(*) AS total,
             count(*) FILTER (WHERE r.sent_at <= ${utcTs(ready)}) AS matured,
             count(*) FILTER (WHERE r.sent_at <= ${utcTs(ready)} AND (
               EXISTS (SELECT 1 FROM orders o
                       WHERE o."customerId" = r.customer_id AND o.status <> ${ORDER_CANCELLED}
                         AND o."createdAt" > r.sent_at
                         AND o."createdAt" <= r.sent_at + ${ORDER_WINDOW_DAYS} * interval '1 day')
               OR EXISTS (SELECT 1 FROM invoices i
                       WHERE i."customerId" = r.customer_id AND i.status <> ${INVOICE_CANCELLED}
                         AND i."purchaseDate" > r.sent_at
                         AND i."purchaseDate" <= r.sent_at + ${ORDER_WINDOW_DAYS} * interval '1 day')
             )) AS converted
      FROM customer_reorder_reminders r
      LEFT JOIN customer_debt_policies p ON p.customer_id = r.customer_id
      WHERE r.sent_at >= ${utcTs(start)} AND r.sent_at < ${utcTs(end)} ${sale}`;
    const matured = Number(r?.matured ?? 0);
    const converted = Number(r?.converted ?? 0);
    return {
      total: Number(r?.total ?? 0),
      matured,
      converted,
      rate: matured ? converted / matured : null,
      windowDays: ORDER_WINDOW_DAYS,
    };
  }

  /**
   * Mỗi lần khách chuyển từ chưa đến hạn sang quá chu kỳ trong kỳ là 1 "lượt đến hạn". Chỉ tính lượt đã đủ
   * 30 ngày theo dõi. Nhóm nhắc tính theo ý định (cả khách Sale chưa nhắc), kèm riêng khách đã được nhắc thật.
   */
  private async groupComparison(
    from: string,
    to: string,
    sale: Prisma.Sql,
    now: Date,
  ) {
    const lastComplete = vnDay(
      new Date(now.getTime() - REVENUE_WINDOW_DAYS * DAY_MS),
    );
    const rows = await this.prisma.$queryRaw<
      { grp: string; complete: boolean; revenue: Prisma.Decimal | null }[]
    >`
      WITH marked AS (
        SELECT s.customer_id, s.snapshot_date, s.is_control, s.status,
               lag(s.status) OVER (PARTITION BY s.customer_id ORDER BY s.snapshot_date) AS prev
        FROM customer_reorder_snapshots s
        WHERE s.snapshot_date BETWEEN (${from}::date - 1) AND ${to}::date ${sale}
      ),
      episodes AS (
        SELECT customer_id, snapshot_date AS due_day, is_control,
               snapshot_date::timestamp - interval '7 hours' AS start_at
        FROM marked
        WHERE snapshot_date >= ${from}::date
          AND status IN ('due', 'control', 'skip_open_order', 'skip_reminded')
          AND prev = 'not_due'
      )
      SELECT
        CASE WHEN e.is_control THEN 'control'
             WHEN EXISTS (SELECT 1 FROM customer_reorder_reminders r
                          WHERE r.customer_id = e.customer_id
                            AND r.sent_at >= e.start_at
                            AND r.sent_at < e.start_at + ${REVENUE_WINDOW_DAYS} * interval '1 day')
               THEN 'reminded' ELSE 'not_reminded' END AS grp,
        e.due_day <= ${lastComplete}::date AS complete,
        (SELECT sum(i."grandTotal") FROM invoices i
          WHERE i."customerId" = e.customer_id AND i.status <> ${INVOICE_CANCELLED}
            AND i."purchaseDate" >= e.start_at
            AND i."purchaseDate" < e.start_at + ${REVENUE_WINDOW_DAYS} * interval '1 day') AS revenue
      FROM episodes e`;
    const stat = (groups: string[]) => {
      const picked = rows.filter((r) => groups.includes(r.grp));
      const done = picked
        .filter((r) => r.complete)
        .map((r) => Number(r.revenue ?? 0));
      const episodes = done.length;
      const reordered = done.filter((v) => v > 0).length;
      const revenue = done.reduce((s, v) => s + v, 0);
      return {
        episodes,
        reordered,
        reorderRate: episodes ? reordered / episodes : null,
        revenue,
        revenuePerCustomer: episodes ? revenue / episodes : null,
        /** Trung vị: ít bị vài khách rất lớn kéo lệch như trung bình. */
        revenueMedian: episodes ? median(done) : null,
        pending: picked.length - episodes,
      };
    };
    return {
      windowDays: REVENUE_WINDOW_DAYS,
      treatment: stat(['reminded', 'not_reminded']),
      reminded: stat(['reminded']),
      control: stat(['control']),
    };
  }

  // ── Phụ ──────────────────────────────────────────────────────────

  /** Số đơn đặt hàng còn mở theo khách. */
  private async openOrderCounts() {
    const rows = await this.prisma.order.groupBy({
      by: ['customerId'],
      where: {
        customerId: { not: null },
        status: { in: OPEN_ORDER_STATUSES },
      },
      _count: { _all: true },
    });
    return new Map(rows.map((o) => [o.customerId as number, o._count._all]));
  }

  /** Món đến hạn của các khách (cột `items`) kèm mã, tên, đơn vị sản phẩm. */
  /**
   * Sắp xếp các dòng khớp bộ lọc (trước khi chia trang). Mặc định giữ thứ tự truy vấn (trễ nhất so với lượng hàng);
   * cùng giá trị thì trễ hơn trước.
   */
  private async sortRows<
    T extends {
      customerId: number;
      ratio: number;
      lastPurchaseAt: Date;
      items: Prisma.JsonValue;
    },
  >(rows: T[], sort: ListSort): Promise<T[]> {
    if (sort === 'late') return rows;
    let key: (r: T) => number;
    if (sort === 'run_out')
      key = (r) =>
        Math.min(Infinity, ...itemsOf(r.items).map((i) => i.daysLeft));
    else if (sort === 'items') key = (r) => -itemsOf(r.items).length;
    else if (sort === 'last_purchase') key = (r) => r.lastPurchaseAt.getTime();
    else {
      const prices = await this.basePrices(
        rows.flatMap((r) => itemsOf(r.items).map((i) => i.productId)),
      );
      key = (r) =>
        -itemsOf(r.items).reduce(
          (sum, i) => sum + i.perDay * (prices.get(i.productId) ?? 0),
          0,
        );
    }
    const keys = new Map(rows.map((r) => [r.customerId, key(r)]));
    return [...rows].sort(
      (a, b) =>
        keys.get(a.customerId)! - keys.get(b.customerId)! ||
        b.ratio - a.ratio ||
        a.customerId - b.customerId,
    );
  }

  /** Giá niêm yết (basePrice) của các món; 0 = chưa đặt giá. */
  private async basePrices(productIds: number[]) {
    const ids = [...new Set(productIds)];
    if (!ids.length) return new Map<number, number>();
    return new Map(
      (
        await this.prisma.product.findMany({
          where: { id: { in: ids } },
          select: { id: true, basePrice: true },
        })
      ).map((p) => [p.id, Number(p.basePrice)]),
    );
  }

  private async itemProducts(
    snapshots: { customerId: number; items: Prisma.JsonValue }[],
  ) {
    const ids = [
      ...new Set(
        snapshots.flatMap((s) => itemsOf(s.items).map((i) => i.productId)),
      ),
    ];
    const catalog = new Map(
      ids.length
        ? (
            await this.prisma.product.findMany({
              where: { id: { in: ids } },
              select: {
                id: true,
                code: true,
                name: true,
                unit: true,
                basePrice: true,
              },
            })
          ).map((p) => [p.id, p])
        : [],
    );
    return new Map(
      snapshots.map((s) => [
        s.customerId,
        itemsOf(s.items)
          .filter((i) => catalog.has(i.productId))
          .map((i) => {
            const p = catalog.get(i.productId)!;
            return {
              productId: i.productId,
              code: p.code,
              name: p.name,
              unit: p.unit,
              times: i.times,
              lastPurchaseAt: i.lastDay,
              daysSince: i.daysSince,
              perDay: i.perDay,
              lastQty: i.lastQty,
              coverDays: i.coverDays,
              runOutAt: i.runOutDay,
              daysLeft: i.daysLeft,
              ratio: i.ratio,
              // Tiền hàng khách dùng / ngày theo giá niêm yết; null = món chưa có giá
              valuePerDay:
                Number(p.basePrice) > 0
                  ? Math.round(i.perDay * Number(p.basePrice))
                  : null,
            };
          }),
      ]),
    );
  }

  private async lastReminders(customerIds: number[]) {
    const out = new Map<
      number,
      { sentAt: Date; channel: string; userId: number }
    >();
    if (!customerIds.length) return out;
    const rows = await this.prisma.customerReorderReminder.findMany({
      where: { customerId: { in: customerIds } },
      orderBy: { sentAt: 'desc' },
      distinct: ['customerId'],
      select: { customerId: true, sentAt: true, channel: true, userId: true },
    });
    for (const r of rows) out.set(r.customerId, r);
    return out;
  }

  private async userNames(ids: (number | null)[]) {
    const unique = [...new Set(ids.filter((id): id is number => !!id))];
    if (!unique.length) return new Map<number, string>();
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(users.map((u) => [u.id, u.name]));
  }
}
