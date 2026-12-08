import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeService } from '../../realtime/realtime.service';
import { INVOICE_STATUS } from '../../invoices/dto/invoice-status.constants';
import { decodePolyline } from '../geo';
import { TripPlannerService } from '../planning/trip-planner.service';
import {
  DELIVERY_TRIP_CHANGED_EVENT,
  type GpsPosition,
  type LatLng,
  type StopKind,
  type StopStatus,
  type TripStatus,
} from '../vehicle-tracking.types';
import {
  applyDelivered,
  closeForNextTrip,
  lastDepotArrival,
  pickTrackedTrips,
  trackTick,
  type TrackMemory,
  type TrackResult,
  type TrackTrip,
} from './trip-tracker';

const ACTIVE_STATUSES: TripStatus[] = ['planned', 'running'];
/** Bỏ trạng thái phụ của chuyến không được xét lại trong khoảng này */
const MEMORY_TTL_MS = 6 * 60 * 60_000;
/** Chuyến đã xong trong khoảng này vẫn nhận báo đơn nhập trễ (ghi giờ giao) */
const DONE_DELIVERED_WINDOW_MS = 24 * 60 * 60_000;

const TRIP_INCLUDE = {
  stops: { orderBy: { seq: 'asc' } },
  events: { where: { dedupeKey: { not: null } }, select: { dedupeKey: true } },
} satisfies Prisma.DeliveryTripInclude;

type TripRow = Prisma.DeliveryTripGetPayload<{ include: typeof TRIP_INCLUDE }>;

/**
 * Theo dõi chuyến theo GPS (plan v3.1 §5). Logic ở trip-tracker.ts (thuần); service chỉ đọc / ghi DB,
 * gọi planner, emit socket. Không ném lỗi ra luồng gọi.
 *
 * Trạng thái phụ (đếm tick trong geofence / lệch tuyến) giữ trong bộ nhớ theo tripId — mất khi restart
 * (chỉ đếm lại từ 0). Event 1-lần chống trùng bằng dedupe_key trong DB nên restart không phát lại.
 */
@Injectable()
export class TripTrackerService {
  private readonly logger = new Logger(TripTrackerService.name);
  private readonly memory = new Map<
    number,
    { mem: TrackMemory; seenAt: number }
  >();
  private readonly routeCache = new Map<
    number,
    { geometry: string; points: LatLng[] }
  >();
  private busy = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly planner: TripPlannerService,
    private readonly realtime: RealtimeService,
  ) {}

  /** Gọi bởi GPS ingestor (leader) sau mỗi lần poll, với vị trí các xe đã gán */
  async onPositions(positions: GpsPosition[], now: Date): Promise<void> {
    if (!positions.length || this.busy) return;
    this.busy = true;
    try {
      const byVehicle = new Map<number, GpsPosition>();
      for (const p of positions) {
        const prev = byVehicle.get(p.vehicleId);
        if (!prev || p.gpsTime > prev.gpsTime) byVehicle.set(p.vehicleId, p);
      }
      const trips = await this.prisma.deliveryTrip.findMany({
        where: {
          vehicleId: { in: [...byVehicle.keys()] },
          status: { in: ACTIVE_STATUSES },
        },
        include: TRIP_INCLUDE,
      });

      const depots = await this.depotCoords(trips);
      const groups = new Map<number, TripRow[]>();
      for (const t of trips) {
        groups.set(t.vehicleId, [...(groups.get(t.vehicleId) ?? []), t]);
      }
      for (const [vehicleId, group] of groups) {
        const pos = byVehicle.get(vehicleId) ?? null;
        const { full, timeOnly } = pickTrackedTrips(group, now);
        const done = new Set<number>();
        let departed: { row: TripRow; at: Date } | null = null;
        const hasRunning = group.some((t) => t.status === 'running');
        for (const row of [...full, ...timeOnly]) {
          const trip = this.toTrackTrip(row, depots.get(row.branchId));
          const r = trackTick(
            trip,
            full.includes(row) ? pos : null,
            now,
            this.memory.get(row.id)?.mem,
            { afterRunningTrip: hasRunning },
          );
          this.memory.set(row.id, { mem: r.memory, seenAt: now.getTime() });
          if (r.trip?.status === 'done') {
            done.add(row.id);
            this.memory.delete(row.id);
            this.routeCache.delete(row.id);
          }
          if (row.status === 'planned' && r.trip?.status === 'running') {
            departed = { row, at: r.trip.actualDepartAt ?? now };
          }
          await this.persist(row, r);
        }
        // Chuyến mới rời kho → chuyến running cũ của cùng xe đã kết thúc (mất GPS lúc giao / báo đơn nhập trễ)
        if (departed && pos) {
          for (const row of group) {
            if (row.status !== 'running' || done.has(row.id)) continue;
            await this.closeForNext(
              row,
              departed.row.id,
              departed.at,
              pos.imei,
              depots.get(row.branchId),
            );
          }
        }
      }
      this.pruneMemory(now);
    } catch (error) {
      this.logger.warn(`onPositions lỗi: ${(error as Error).message ?? error}`);
    } finally {
      this.busy = false;
    }
  }

  /** Gọi sau khi tạo báo đơn giao hàng (PackingSlip) — đánh dấu điểm dừng đã giao */
  async onDelivered(
    invoiceIds: number[],
    consignmentIds: number[],
    at: Date,
  ): Promise<void> {
    try {
      if (!invoiceIds.length && !consignmentIds.length) return;
      const stopMatch: Prisma.DeliveryTripStopWhereInput[] = [];
      if (invoiceIds.length)
        stopMatch.push({ invoiceIds: { hasSome: invoiceIds } });
      if (consignmentIds.length) {
        stopMatch.push({ consignmentIds: { hasSome: consignmentIds } });
      }
      const trips = await this.prisma.deliveryTrip.findMany({
        where: {
          OR: [
            { status: { in: ACTIVE_STATUSES } },
            // Báo đơn nhập trễ sau khi chuyến đã xong vẫn ghi giờ giao
            {
              status: 'done',
              actualReturnAt: {
                gte: new Date(at.getTime() - DONE_DELIVERED_WINDOW_MS),
              },
            },
          ],
          stops: { some: { OR: stopMatch } },
        },
        include: TRIP_INCLUDE,
      });
      if (!trips.length) return;

      // Mọi hoá đơn / ký gửi của các điểm liên quan đã có báo đơn (chưa huỷ) — để biết điểm đã giao đủ chưa
      const allInvoiceIds = new Set<number>();
      const allConsignmentIds = new Set<number>();
      for (const t of trips) {
        for (const s of t.stops) {
          s.invoiceIds.forEach((id) => allInvoiceIds.add(id));
          s.consignmentIds.forEach((id) => allConsignmentIds.add(id));
        }
      }
      const delivered = await this.prisma.packingSlipInvoice.findMany({
        where: {
          OR: [
            { invoiceId: { in: [...allInvoiceIds] } },
            { consignmentId: { in: [...allConsignmentIds] } },
          ],
          packingSlip: { cancelledAt: null },
        },
        select: {
          invoiceId: true,
          consignmentId: true,
          packingSlip: { select: { createdAt: true } },
        },
      });

      // Hoá đơn đã huỷ không bao giờ có báo đơn → coi như xong, không giữ điểm ở trạng thái chưa giao đủ
      const cancelled = await this.prisma.invoice.findMany({
        where: {
          id: { in: [...allInvoiceIds] },
          status: INVOICE_STATUS.CANCELLED,
        },
        select: { id: true },
      });

      for (const row of trips) {
        // Chỉ tính báo đơn tạo từ lúc chuyến bắt đầu (bỏ lần giao cũ của hoá đơn giao nhiều đợt)
        const since = row.plannedDepartAt.getTime();
        const inv = new Set([...invoiceIds, ...cancelled.map((c) => c.id)]);
        const con = new Set(consignmentIds);
        for (const d of delivered) {
          if (d.packingSlip.createdAt.getTime() < since) continue;
          if (d.invoiceId != null) inv.add(d.invoiceId);
          if (d.consignmentId != null) con.add(d.consignmentId);
        }
        const r = applyDelivered(
          this.toTrackTrip(row),
          invoiceIds,
          consignmentIds,
          at,
          inv,
          con,
        );
        await this.persist(row, r);
      }
    } catch (error) {
      this.logger.warn(`onDelivered lỗi: ${(error as Error).message ?? error}`);
    }
  }

  /**
   * Đóng chuyến running `row` khi chuyến `nextTripId` của cùng xe rời kho lúc `departAt`. Giờ về = lần cuối xe vào
   * geofence kho (GPS từ lúc chuyến cũ rời kho tới lúc chuyến mới rời kho); không thấy thì lấy `departAt`
   */
  private async closeForNext(
    row: TripRow,
    nextTripId: number,
    departAt: Date,
    imei: string,
    depot?: LatLng,
  ): Promise<void> {
    const trip = this.toTrackTrip(row, depot);
    const depotIn = trip.stops.find((s) => s.kind === 'depot_in');
    let returnAt: Date | null = null;
    if (depotIn?.lat != null && depotIn.lng != null) {
      const ticks = await this.prisma.vehicleGpsTick.findMany({
        where: {
          imei,
          gpsTime: {
            gte: row.actualDepartAt ?? row.plannedDepartAt,
            lte: departAt,
          },
        },
        orderBy: { gpsTime: 'asc' },
        select: { lat: true, lng: true, gpsTime: true },
      });
      returnAt = lastDepotArrival(
        ticks,
        { lat: depotIn.lat, lng: depotIn.lng },
        depotIn.radiusM,
      );
    }
    this.memory.delete(row.id);
    this.routeCache.delete(row.id);
    await this.persist(
      row,
      closeForNextTrip(trip, returnAt ?? departAt, nextTripId),
    );
  }

  /**
   * Toạ độ kho hiện tại của chi nhánh, cho chuyến có điểm kho chưa có toạ độ (lập kế hoạch lúc kho chưa nhập
   * toạ độ → plan failed) — thiếu thì không bao giờ bắt được rời kho / về kho
   */
  private async depotCoords(rows: TripRow[]): Promise<Map<number, LatLng>> {
    const branchIds = [
      ...new Set(
        rows
          .filter((r) =>
            r.stops.some(
              (s) =>
                (s.kind === 'depot_out' || s.kind === 'depot_in') &&
                (s.lat == null || s.lng == null),
            ),
          )
          .map((r) => r.branchId),
      ),
    ];
    if (!branchIds.length) return new Map();
    const branches = await this.prisma.branch.findMany({
      where: { id: { in: branchIds } },
      select: { id: true, latitude: true, longitude: true },
    });
    const map = new Map<number, LatLng>();
    for (const b of branches) {
      if (b.latitude != null && b.longitude != null)
        map.set(b.id, { lat: b.latitude, lng: b.longitude });
    }
    return map;
  }

  private toTrackTrip(row: TripRow, depot?: LatLng): TrackTrip {
    return {
      id: row.id,
      status: row.status as TripStatus,
      plannedDepartAt: row.plannedDepartAt,
      actualDepartAt: row.actualDepartAt,
      actualReturnAt: row.actualReturnAt,
      route: this.route(row.id, row.routeGeometry),
      emittedKeys: row.events
        .map((e) => e.dedupeKey)
        .filter((k): k is string => !!k),
      stops: row.stops.map((s) => {
        const fallback =
          depot &&
          (s.kind === 'depot_out' || s.kind === 'depot_in') &&
          (s.lat == null || s.lng == null);
        return {
          id: s.id,
          seq: s.seq,
          kind: s.kind as StopKind,
          lat: fallback ? depot.lat : s.lat,
          lng: fallback ? depot.lng : s.lng,
          radiusM: s.radiusM,
          dwellMin: s.dwellMin,
          flag: s.flag,
          status: s.status as StopStatus,
          plannedArriveAt: s.plannedArriveAt,
          plannedDepartAt: s.plannedDepartAt,
          actualArriveAt: s.actualArriveAt,
          actualDepartAt: s.actualDepartAt,
          deliveredAt: s.deliveredAt,
          invoiceIds: s.invoiceIds,
          consignmentIds: s.consignmentIds,
        };
      }),
    };
  }

  /** Polyline đã decode, cache theo chuyến (đổi geometry → decode lại) */
  private route(tripId: number, geometry: string | null): LatLng[] {
    if (!geometry) return [];
    const cached = this.routeCache.get(tripId);
    if (cached?.geometry === geometry) return cached.points;
    let points: LatLng[] = [];
    try {
      points = decodePolyline(geometry);
    } catch {
      points = [];
    }
    this.routeCache.set(tripId, { geometry, points });
    return points;
  }

  /** Ghi thay đổi stop / trip + event, gọi planner theo effects, emit socket khi có thay đổi */
  private async persist(row: TripRow, r: TrackResult): Promise<void> {
    const changed = !!r.trip || r.stops.length > 0 || r.events.length > 0;
    if (changed) {
      const ops: Prisma.PrismaPromise<unknown>[] = r.stops.map((s) =>
        this.prisma.deliveryTripStop.updateMany({
          // Điều kiện status cũ: không đè thao tác tay (bỏ qua điểm) xảy ra cùng lúc
          where: { id: s.id, status: s.prevStatus },
          data: s.patch,
        }),
      );
      if (r.trip) {
        ops.push(
          this.prisma.deliveryTrip.updateMany({
            where: { id: row.id, status: row.status },
            data: r.trip,
          }),
        );
      }
      if (r.events.length) {
        ops.push(
          this.prisma.deliveryTripEvent.createMany({
            data: r.events.map((e) => ({
              tripId: row.id,
              stopId: e.stopId,
              type: e.type,
              at: e.at,
              detail: e.detail as Prisma.InputJsonValue,
              dedupeKey: e.dedupeKey,
            })),
            skipDuplicates: true,
          }),
        );
      }
      await this.prisma.$transaction(ops);
    }

    for (const effect of r.effects) {
      // Không chờ: recomputeEta / reoptimize gọi TrackAsia (tới 8s) — không chặn vòng poll
      void Promise.resolve()
        .then(() =>
          effect.kind === 'shiftEta'
            ? this.planner.shiftEta(row.id, effect.actualDepartAt)
            : effect.kind === 'reoptimize'
              ? this.planner.reoptimize(
                  row.id,
                  effect.stopId,
                  effect.expectedStopId,
                  effect.at,
                )
              : effect.kind === 'reoptimizeFrom'
                ? this.planner.reoptimizeFrom(
                    row.id,
                    effect.from,
                    effect.expectedStopId,
                    effect.offLegM,
                    effect.at,
                  )
                : this.planner.recomputeEta(row.id, effect.from, effect.at),
        )
        .catch((error) =>
          this.logger.warn(
            `${effect.kind} chuyến ${row.id} lỗi: ${(error as Error)?.message ?? error}`,
          ),
        );
    }

    if (changed) {
      this.realtime.emitVehicleTracking(
        row.branchId,
        DELIVERY_TRIP_CHANGED_EVENT,
        {
          tripId: row.id,
          branchId: row.branchId,
        },
      );
    }
  }

  private pruneMemory(now: Date) {
    for (const [id, m] of this.memory) {
      if (now.getTime() - m.seenAt > MEMORY_TTL_MS) {
        this.memory.delete(id);
        this.routeCache.delete(id);
      }
    }
  }
}
