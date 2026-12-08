import { Injectable, Logger } from '@nestjs/common';
import {
  Prisma,
  type DeliveryTrip,
  type DeliveryTripStop,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeService } from '../../realtime/realtime.service';
import { pickCustomerAddress } from '../../common/address-resolver.util';
import { branchRegion } from '../../carriers/carriers.service';
import { INVOICE_STATUS } from '../../invoices/dto/invoice-status.constants';
import { CONSIGNMENT_STATUS } from '../../consignments/dto/consignment-status.constants';
import {
  DEPOT_RADIUS_M,
  ETA_RECOMPUTE_MIN_INTERVAL_MS,
  ROUTING_PROFILE_BY_VEHICLE_TYPE,
} from '../vehicle-tracking.constants';
import {
  DELIVERY_TRIP_CHANGED_EVENT,
  type LatLng,
  type RoutingProfile,
} from '../vehicle-tracking.types';
import { isCoreArea } from './area';
import { CustomerGeocoder, customerAddressQuery } from './customer-geocoder';
import { scheduleFromPosition, scheduleRoute } from './eta';
import {
  evaluateOrder,
  pickBest,
  solveRoute,
  type RouteCost,
} from './route-solver';
import {
  geocodeStatusOf,
  groupStops,
  joinAddress,
  type StopDraft,
  type StopItemInput,
} from './stop-builder';
import { TrackAsiaRoutingClient } from './trackasia-routing.client';
import {
  loadPeakFactors,
  MatrixTravelTimeProvider,
  type PeakFactor,
} from './travel-time.provider';

/** Hoá đơn / ký gửi đã giao xong → không đưa vào chuyến */
const DONE_INVOICE: number[] = [
  INVOICE_STATUS.DELIVERED,
  INVOICE_STATUS.COMPLETED,
  INVOICE_STATUS.CANCELLED,
];
const DONE_CONSIGNMENT: number[] = [
  CONSIGNMENT_STATUS.DELIVERED,
  CONSIGNMENT_STATUS.PARTIALLY_INVOICED,
  CONSIGNMENT_STATUS.COMPLETED,
  CONSIGNMENT_STATUS.CANCELLED,
];

const CARRIER_STOP_SELECT = {
  id: true,
  name: true,
  pickupAddress: true,
  latitude: true,
  longitude: true,
} as const;

const CUSTOMER_SELECT = {
  id: true,
  name: true,
  addresses: {
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      address: true,
      isDefault: true,
      wardName: true,
      districtName: true,
      cityName: true,
      newWardName: true,
      newCityName: true,
      latitude: true,
      longitude: true,
      geocodePrecision: true,
      geocodeProvider: true,
    },
  },
} satisfies Prisma.CustomerSelect;

const DELIVERY_SELECT = {
  receiver: true,
  address: true,
  wardName: true,
  newWardName: true,
  oldCityName: true,
} as const;

type AddressRow = Prisma.CustomerAddressGetPayload<{
  select: (typeof CUSTOMER_SELECT)['addresses']['select'];
}>;

const hasPoint = (s: {
  lat: number | null;
  lng: number | null;
}): s is { lat: number; lng: number } => s.lat != null && s.lng != null;
const coreOf = (p: { lat: number | null; lng: number | null }) =>
  isCoreArea({ lat: p.lat, lng: p.lng });
const toDate = (ms: number | null | undefined) =>
  ms == null ? null : new Date(ms);
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Lập chuyến từ phiếu loading, routing TrackAsia, ETA (plan v3.1 §4).
 * Hook phiếu loading (onLoading*) đồng bộ, không ném lỗi — chạy nền, lỗi ghi plan_status/plan_error.
 * Mọi thao tác trên cùng 1 chuyến chạy tuần tự (hàng đợi trong process).
 */
@Injectable()
export class TripPlannerService {
  private readonly logger = new Logger(TripPlannerService.name);
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly routing: TrackAsiaRoutingClient,
    private readonly geocoder: CustomerGeocoder,
    private readonly realtime: RealtimeService,
  ) {}

  /** Sau khi tạo phiếu loading có xe: tạo chuyến + lập kế hoạch bất đồng bộ */
  onLoadingCreated(packingLoadingId: number): void {
    this.fire(packingLoadingId, () => this.syncLoading(packingLoadingId));
  }

  /** Sau khi sửa phiếu loading (đổi xe / hoá đơn): cập nhật chuyến planned; bỏ xe → huỷ */
  onLoadingUpdated(packingLoadingId: number): void {
    this.fire(packingLoadingId, () => this.syncLoading(packingLoadingId));
  }

  /** Sau khi huỷ phiếu loading: chuyến → cancelled */
  onLoadingCancelled(packingLoadingId: number): void {
    this.fire(packingLoadingId, () => this.syncLoading(packingLoadingId));
  }

  /** Xe rời kho thật: dời toàn bộ ETA theo giờ đi thật (giữ thứ tự) */
  async shiftEta(tripId: number, actualDepartAt: Date): Promise<void> {
    try {
      await this.serial(`trip:${tripId}`, () =>
        this.shiftEtaNow(tripId, actualDepartAt),
      );
    } catch (error) {
      this.logger.error(`shiftEta chuyến ${tripId} lỗi: ${errorText(error)}`);
    }
  }

  /** Xe rời điểm / lệch tuyến: tính lại ETA các điểm còn lại từ vị trí hiện tại (Matrix 1×k, giới hạn tần suất) */
  async recomputeEta(tripId: number, from: LatLng, at: Date): Promise<void> {
    try {
      await this.serial(`trip:${tripId}`, () =>
        this.recomputeEtaNow(tripId, from, at),
      );
    } catch (error) {
      this.logger.warn(
        `recomputeEta chuyến ${tripId} lỗi: ${errorText(error)}`,
      );
    }
  }

  /**
   * Xe đến điểm `stopId` không đúng thứ tự dự kiến (điểm kế tiếp là `expectedStopId`): giữ thứ tự thực tế các
   * điểm đã thực hiện, tối ưu lại các điểm chưa thực hiện từ điểm vừa đến về kho, cập nhật quãng đường / ETA,
   * lưu phiên bản lộ trình + sự kiện ROUTE_REORDERED (1 lần cho mỗi điểm đến sai thứ tự).
   */
  async reoptimize(
    tripId: number,
    stopId: number,
    expectedStopId: number | null,
    at: Date,
  ): Promise<void> {
    try {
      await this.serial(`trip:${tripId}`, () =>
        this.reoptimizeNow(tripId, { stopId }, expectedStopId, at),
      );
    } catch (error) {
      this.logger.warn(`reoptimize chuyến ${tripId} lỗi: ${errorText(error)}`);
    }
  }

  /**
   * Xe chạy lệch hẳn chặng tới điểm dự kiến kế tiếp `expectedStopId` (tài xế đi thứ tự khác): tối ưu lại thứ tự
   * các điểm chưa thực hiện tính từ vị trí `from`. Thứ tự không đổi → chỉ tính lại ETA (không ghi phiên bản / sự kiện).
   * Ghi ROUTE_REORDERED (reason off_leg) 1 lần cho mỗi điểm dự kiến kế tiếp.
   */
  async reoptimizeFrom(
    tripId: number,
    from: LatLng,
    expectedStopId: number,
    offLegM: number,
    at: Date,
  ): Promise<void> {
    try {
      await this.serial(`trip:${tripId}`, () =>
        this.reoptimizeNow(tripId, { from, offLegM }, expectedStopId, at),
      );
    } catch (error) {
      this.logger.warn(
        `reoptimizeFrom chuyến ${tripId} lỗi: ${errorText(error)}`,
      );
    }
  }

  /** Lập lại kế hoạch (nút trên trang Tracking) — chờ xong, lỗi ghi plan_status=failed */
  async replan(tripId: number): Promise<void> {
    await this.serial(`trip:${tripId}`, () => this.planNow(tripId));
  }

  /**
   * Tính lại tuyến theo thứ tự hiện có (sau kéo đổi thứ tự / sửa toạ độ / bỏ điểm): Directions + ETA.
   * Trả lỗi (nếu có) — đã ghi vào plan_error.
   */
  async reroute(tripId: number): Promise<string | null> {
    return this.serial(`trip:${tripId}`, () => this.rerouteNow(tripId));
  }

  // ── Vòng đời chuyến theo phiếu loading ────────────────────────────

  private async syncLoading(packingLoadingId: number) {
    const loading = await this.prisma.packingLoading.findUnique({
      where: { id: packingLoadingId },
      select: {
        id: true,
        branchId: true,
        createdAt: true,
        cancelledAt: true,
        vehicle: { select: { id: true, driverId: true, vehicleType: true } },
      },
    });
    if (!loading) return;
    let trip = await this.prisma.deliveryTrip.findUnique({
      where: { packingLoadingId },
    });
    const vehicle = loading.vehicle;

    // Huỷ phiếu / bỏ xe → huỷ chuyến (chuyến đã xong giữ nguyên)
    if (loading.cancelledAt || !vehicle) {
      if (trip && trip.status !== 'cancelled' && trip.status !== 'done') {
        await this.prisma.deliveryTrip.update({
          where: { id: trip.id },
          data: { status: 'cancelled' },
        });
        this.emit(trip.id, trip.branchId);
      }
      return;
    }

    const routingProfile: RoutingProfile =
      ROUTING_PROFILE_BY_VEHICLE_TYPE[vehicle.vehicleType] ?? 'car';
    if (!trip) {
      try {
        trip = await this.prisma.deliveryTrip.create({
          data: {
            packingLoadingId,
            branchId: loading.branchId,
            vehicleId: vehicle.id,
            driverId: vehicle.driverId,
            status: 'planned',
            plannedDepartAt: loading.createdAt,
            routingProfile,
          },
        });
      } catch (error) {
        // Hook gọi trùng (tạo + sửa liền nhau) → chuyến đã có
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        )
          return;
        throw error;
      }
      this.emit(trip.id, trip.branchId);
      await this.replan(trip.id);
      return;
    }

    const vehicleChanged = trip.vehicleId !== vehicle.id;
    if (trip.status === 'planned' || trip.status === 'cancelled') {
      // Chuyến chưa chạy: cập nhật xe / chi nhánh rồi dựng lại điểm dừng (hoá đơn có thể đã đổi)
      await this.prisma.deliveryTrip.update({
        where: { id: trip.id },
        data: {
          status: 'planned',
          branchId: loading.branchId,
          vehicleId: vehicle.id,
          routingProfile,
          ...(vehicleChanged ? { driverId: vehicle.driverId } : {}),
        },
      });
      await this.replan(trip.id);
      return;
    }
    if (vehicleChanged) {
      // Đang chạy / đã xong: chỉ ghi nhận đổi xe, không xếp lại
      await this.prisma.deliveryTrip.update({
        where: { id: trip.id },
        data: {
          vehicleId: vehicle.id,
          driverId: vehicle.driverId,
          routingProfile,
        },
      });
      this.emit(trip.id, trip.branchId);
    }
  }

  // ── Lập kế hoạch ─────────────────────────────────────────────────

  private async planNow(tripId: number) {
    const trip = await this.prisma.deliveryTrip.findUnique({
      where: { id: tripId },
    });
    if (!trip || trip.status !== 'planned') return;
    try {
      await this.prisma.deliveryTrip.update({
        where: { id: tripId },
        data: { planStatus: 'pending', planError: null },
      });
      const branch = await this.prisma.branch.findUnique({
        where: { id: trip.branchId },
        select: {
          id: true,
          name: true,
          code: true,
          address: true,
          latitude: true,
          longitude: true,
        },
      });
      if (!branch) throw new Error('Không tìm thấy chi nhánh của chuyến');
      const drafts = await this.buildDrafts(
        trip.packingLoadingId,
        branchRegion(branch),
      );
      const routable = drafts.filter((d) => !d.flag);
      const flagged = drafts.filter((d) => d.flag);
      const depot = hasPoint({ lat: branch.latitude, lng: branch.longitude })
        ? { lat: branch.latitude!, lng: branch.longitude! }
        : null;
      const startMs = trip.plannedDepartAt.getTime();
      const profile = (trip.routingProfile as RoutingProfile) ?? 'car';

      let route: Awaited<ReturnType<TripPlannerService['optimize']>> | null =
        null;
      let error: string | null = null;
      if (!depot) error = 'Chưa nhập toạ độ kho';
      else if (routable.length)
        try {
          route = await this.optimize(profile, depot, routable, startMs);
        } catch (e) {
          error = errorText(e);
        }

      // Thất bại → giữ thứ tự gốc, không có chặng / ETA
      const ordered = route?.ordered ?? routable;
      const eta = route?.eta;
      const legs = route?.legs;
      const depotRow = {
        tripId,
        kind: 'depot_out',
        branchId: branch.id,
        name: branch.name,
        address: branch.address,
        lat: depot?.lat ?? null,
        lng: depot?.lng ?? null,
        radiusM: DEPOT_RADIUS_M,
        dwellMin: 0,
        geocodeStatus: depot ? 'ok' : 'missing',
      };
      const k = ordered.length;
      const rows: Prisma.DeliveryTripStopCreateManyInput[] = [
        {
          ...depotRow,
          seq: 0,
          seqSource: 0,
          plannedDepartAt: depot ? new Date(startMs) : null,
        },
        ...ordered.map((d, i) => ({
          ...this.draftRow(tripId, d),
          seq: i + 1,
          legDistanceM: legs ? Math.round(legs[i].distanceM) : null,
          legDurationS: legs ? Math.round(legs[i].durationS) : null,
          plannedArriveAt: toDate(eta?.[i + 1].arriveMs),
          plannedDepartAt: toDate(eta?.[i + 1].departMs),
        })),
        {
          ...depotRow,
          kind: 'depot_in',
          seq: k + 1,
          seqSource: drafts.length + 1,
          legDistanceM: legs ? Math.round(legs[k].distanceM) : null,
          legDurationS: legs ? Math.round(legs[k].durationS) : null,
          plannedArriveAt: toDate(eta?.[k + 1].arriveMs),
        },
        ...flagged.map((d, i) => ({
          ...this.draftRow(tripId, d),
          seq: k + 2 + i,
        })),
      ];

      const planStatus = error ? 'failed' : flagged.length ? 'partial' : 'ok';
      const planError =
        error ?? (flagged.length ? this.flagSummary(flagged) : null);
      await this.prisma.$transaction([
        this.prisma.deliveryTripStop.deleteMany({ where: { tripId } }),
        this.prisma.deliveryTripStop.createMany({ data: rows }),
        this.prisma.deliveryTrip.update({
          where: { id: tripId },
          data: {
            planStatus,
            planError,
            plannedAt: new Date(),
            routeGeometry: route?.polyline ?? null,
            plannedDistanceM: route ? Math.round(route.distanceM) : null,
            plannedDurationS: route ? Math.round(route.durationS) : null,
            savingM: route ? Math.round(route.savingM) : null,
            savingS: route ? Math.round(route.savingS) : null,
            etaUpdatedAt: route ? new Date() : null,
          },
        }),
      ]);
      if (error)
        this.logger.warn(`Lập kế hoạch chuyến ${tripId} lỗi: ${error}`);
    } catch (error) {
      this.logger.error(
        `Lập kế hoạch chuyến ${tripId} lỗi: ${errorText(error)}`,
      );
      await this.prisma.deliveryTrip
        .update({
          where: { id: tripId },
          data: { planStatus: 'failed', planError: errorText(error) },
        })
        .catch(() => undefined);
    }
    this.emit(tripId, trip.branchId);
  }

  /**
   * Điểm dừng → Matrix → thứ tự (VRP TrackAsia + solveRoute, chọn theo quy tắc chốt) → Directions → ETA;
   * saving so với thứ tự gốc
   */
  private async optimize(
    profile: RoutingProfile,
    depot: LatLng,
    routable: StopDraft[],
    startMs: number,
  ) {
    const factors = await this.peakFactors();
    const points: LatLng[] = [
      depot,
      ...routable.map((d) => ({ lat: d.lat!, lng: d.lng! })),
    ];
    const matrix = await this.routing.matrix(profile, points);
    const input = {
      n: routable.length,
      travel: new MatrixTravelTimeProvider(matrix, points, factors),
      startAtMs: startMs,
      dwellS: (i: number) => routable[i - 1].dwellMin * 60,
    };
    const solved = solveRoute(input);
    // VRP TrackAsia trên cùng ma trận (đã nhân hệ số cao điểm lúc xuất kho); so với solveRoute bằng mô hình phụ
    // thuộc giờ + quy tắc chốt → giữ phương án tốt hơn (≤ ROUTE_EXACT_MAX_STOPS điểm solveRoute đã tối ưu tuyệt đối)
    const candidates: (RouteCost & { order: number[] })[] = [solved];
    if (routable.length > 1) {
      const n = points.length;
      const at = (i: number, j: number) =>
        i === j ? null : input.travel.travel(i, j, startMs);
      try {
        const order = await this.routing.vrpOrder(
          profile,
          {
            durations: Array.from({ length: n }, (_, i) =>
              Array.from({ length: n }, (_, j) => at(i, j)?.durationS ?? 0),
            ),
            distances: Array.from({ length: n }, (_, i) =>
              Array.from({ length: n }, (_, j) => at(i, j)?.distanceM ?? 0),
            ),
          },
          routable.map((d) => d.dwellMin * 60),
        );
        candidates.push({ order, ...evaluateOrder(input, order) });
      } catch (error) {
        this.logger.warn(
          `VRP TrackAsia lỗi, dùng bộ giải nội bộ: ${errorText(error)}`,
        );
      }
    }
    const best = candidates[pickBest(candidates)];
    const source = evaluateOrder(
      input,
      routable.map((_, i) => i + 1),
    );
    const ordered = best.order.map((i) => routable[i - 1]);
    const path = [
      depot,
      ...ordered.map((d) => ({ lat: d.lat!, lng: d.lng! })),
      depot,
    ];
    const directions = await this.routing.directions(profile, path);
    const eta = scheduleRoute({
      startMs,
      legs: directions.legs.map((l, i) => ({
        baseDurationS: l.durationS,
        fromCore: coreOf(path[i]),
      })),
      dwellMin: [0, ...ordered.map((d) => d.dwellMin), 0],
      factors,
    });
    return {
      ordered,
      legs: directions.legs,
      polyline: directions.polyline,
      eta,
      distanceM: directions.legs.reduce((s, l) => s + l.distanceM, 0),
      durationS: (eta[eta.length - 1].arriveMs! - startMs) / 1000,
      savingS: source.durationS - best.durationS,
      savingM: source.distanceM - best.distanceM,
    };
  }

  /**
   * Hoá đơn / ký gửi của phiếu → điểm giao theo lựa chọn trên chứng từ (chành / tận nơi), địa chỉ, toạ độ
   * (geocode bổ sung cho điểm tận nơi) → gộp điểm
   */
  private async buildDrafts(
    packingLoadingId: number,
    region: 'SG' | 'HN' | null,
  ): Promise<StopDraft[]> {
    const rows = await this.prisma.packingLoadingInvoice.findMany({
      where: { packingLoadingId },
      orderBy: { id: 'asc' },
      select: {
        invoice: {
          select: {
            id: true,
            status: true,
            deliveryMode: true,
            deliveryCarrier: { select: CARRIER_STOP_SELECT },
            delivery: { select: DELIVERY_SELECT },
            customer: { select: CUSTOMER_SELECT },
          },
        },
        consignment: {
          select: {
            id: true,
            status: true,
            deliveryMode: true,
            deliveryCarrier: { select: CARRIER_STOP_SELECT },
            delivery: { select: DELIVERY_SELECT },
            customer: { select: CUSTOMER_SELECT },
          },
        },
      },
    });
    const geocoded = new Map<number, AddressRow>();
    const items: StopItemInput[] = [];
    for (const row of rows) {
      const doc = row.invoice ?? row.consignment;
      if (!doc) continue;
      const done = row.invoice ? DONE_INVOICE : DONE_CONSIGNMENT;
      if (done.includes(doc.status)) continue;
      const customer = doc.customer;
      const delivery = doc.delivery;
      // Điểm giao theo lựa chọn trên chứng từ (hoá đơn / ký gửi); chưa có lựa chọn (chứng từ cũ) → tận nơi
      const carrier: StopItemInput['carrier'] =
        doc.deliveryMode === 'carrier'
          ? (doc.deliveryCarrier ?? 'missing')
          : null;
      let addr = pickCustomerAddress(customer?.addresses ?? [], delivery);
      if (addr && geocoded.has(addr.id)) addr = geocoded.get(addr.id)!;
      const addressText = joinAddress(
        delivery?.address || addr?.address,
        delivery?.newWardName ||
          delivery?.wardName ||
          addr?.newWardName ||
          addr?.wardName,
      );
      let point: {
        lat: number;
        lng: number;
        precision: string | null;
        provider: string | null;
      } | null =
        addr && addr.latitude != null && addr.longitude != null
          ? {
              lat: addr.latitude,
              lng: addr.longitude,
              precision: addr.geocodePrecision,
              provider: addr.geocodeProvider,
            }
          : null;
      // Giao tận nơi thiếu toạ độ → geocode địa chỉ khách (giao chành dùng toạ độ chành)
      if (!point && !carrier) {
        const query = addr ? customerAddressQuery(addr) : (addressText ?? '');
        const found = await this.geocoder.geocode(query, region);
        if (found) {
          point = {
            lat: found.lat,
            lng: found.lng,
            precision: found.precision,
            provider: 'trackasia',
          };
          if (addr) {
            // Ghi ngược toạ độ vào địa chỉ khách để lần sau không phải geocode
            await this.prisma.customerAddress.update({
              where: { id: addr.id },
              data: {
                latitude: found.lat,
                longitude: found.lng,
                geocodePrecision: found.precision,
                geocodeProvider: 'trackasia',
                geocodedAt: new Date(),
              },
            });
            addr = {
              ...addr,
              latitude: found.lat,
              longitude: found.lng,
              geocodePrecision: found.precision,
              geocodeProvider: 'trackasia',
            };
            geocoded.set(addr.id, addr);
          }
        }
      }
      items.push({
        invoiceId: row.invoice?.id ?? null,
        consignmentId: row.consignment?.id ?? null,
        customer: customer ? { id: customer.id, name: customer.name } : null,
        carrier,
        delivery,
        customerAddressId: addr?.id ?? null,
        addressText,
        point: point
          ? {
              lat: point.lat,
              lng: point.lng,
              geocodeStatus: geocodeStatusOf(point.precision, point.provider),
            }
          : null,
      });
    }
    return groupStops(items);
  }

  private draftRow(tripId: number, d: StopDraft) {
    return {
      tripId,
      seqSource: d.seqSource,
      kind: d.kind,
      customerId: d.customerId,
      customerAddressId: d.customerAddressId,
      carrierId: d.carrierId,
      invoiceIds: d.invoiceIds,
      consignmentIds: d.consignmentIds,
      name: d.name,
      address: d.address,
      lat: d.lat,
      lng: d.lng,
      radiusM: d.radiusM,
      dwellMin: d.dwellMin,
      geocodeStatus: d.geocodeStatus,
      flag: d.flag,
    };
  }

  private flagSummary(flagged: { flag: string | null }[]) {
    const noCarrier = flagged.filter((f) => f.flag === 'no_carrier').length;
    const noCoords = flagged.filter((f) => f.flag === 'no_coords').length;
    return [
      noCarrier ? `${noCarrier} điểm chành không còn` : null,
      noCoords ? `${noCoords} điểm chưa có toạ độ` : null,
    ]
      .filter(Boolean)
      .join('; ');
  }

  // ── Tính lại theo thứ tự hiện có ─────────────────────────────────

  private async rerouteNow(tripId: number): Promise<string | null> {
    const trip = await this.prisma.deliveryTrip.findUnique({
      where: { id: tripId },
      include: { stops: { orderBy: { seq: 'asc' } } },
    });
    if (!trip) return 'Không tìm thấy chuyến';
    const branch = await this.prisma.branch.findUnique({
      where: { id: trip.branchId },
      select: { latitude: true, longitude: true },
    });
    const depot =
      branch && hasPoint({ lat: branch.latitude, lng: branch.longitude })
        ? { lat: branch.latitude!, lng: branch.longitude! }
        : null;
    const depotOut = trip.stops.find((s) => s.kind === 'depot_out');
    const depotIn = trip.stops.find((s) => s.kind === 'depot_in');
    const route = trip.stops.filter(
      (s) => !s.flag && (s.kind === 'customer' || s.kind === 'carrier'),
    );
    const flagged = trip.stops.filter((s) => s.flag);
    const active = route.filter((s) => s.status !== 'skipped' && hasPoint(s));
    const startMs = (trip.actualDepartAt ?? trip.plannedDepartAt).getTime();
    const profile = (trip.routingProfile as RoutingProfile) ?? 'car';
    try {
      if (!depot || !depotOut || !depotIn)
        throw new Error('Chưa nhập toạ độ kho');
      const path = [
        depot,
        ...active.map((s) => ({ lat: s.lat!, lng: s.lng! })),
        depot,
      ];
      const directions = active.length
        ? await this.routing.directions(profile, path)
        : null;
      const eta = directions
        ? scheduleRoute({
            startMs,
            legs: directions.legs.map((l, i) => ({
              baseDurationS: l.durationS,
              fromCore: coreOf(path[i]),
            })),
            dwellMin: [0, ...active.map((s) => s.dwellMin), 0],
            factors: await this.peakFactors(),
          })
        : null;
      const updates: Prisma.PrismaPromise<unknown>[] = [];
      const setStop = (id: number, data: Prisma.DeliveryTripStopUpdateInput) =>
        updates.push(
          this.prisma.deliveryTripStop.update({ where: { id }, data }),
        );
      setStop(depotOut.id, {
        seq: 0,
        lat: depot.lat,
        lng: depot.lng,
        plannedDepartAt: new Date(startMs),
      });
      route.forEach((s, i) => {
        const idx = active.indexOf(s);
        const on = idx >= 0 && directions && eta;
        setStop(s.id, {
          seq: i + 1,
          legDistanceM: on ? Math.round(directions.legs[idx].distanceM) : null,
          legDurationS: on ? Math.round(directions.legs[idx].durationS) : null,
          plannedArriveAt: on ? toDate(eta[idx + 1].arriveMs) : null,
          plannedDepartAt: on ? toDate(eta[idx + 1].departMs) : null,
        });
      });
      const last = active.length;
      setStop(depotIn.id, {
        seq: route.length + 1,
        lat: depot.lat,
        lng: depot.lng,
        legDistanceM: directions
          ? Math.round(directions.legs[last].distanceM)
          : null,
        legDurationS: directions
          ? Math.round(directions.legs[last].durationS)
          : null,
        plannedArriveAt: eta ? toDate(eta[last + 1].arriveMs) : null,
      });
      flagged.forEach((s, i) => setStop(s.id, { seq: route.length + 2 + i }));
      updates.push(
        this.prisma.deliveryTrip.update({
          where: { id: tripId },
          data: {
            planStatus: flagged.length ? 'partial' : 'ok',
            planError: flagged.length ? this.flagSummary(flagged) : null,
            routeGeometry: directions?.polyline ?? null,
            plannedDistanceM: directions
              ? Math.round(directions.legs.reduce((s, l) => s + l.distanceM, 0))
              : 0,
            plannedDurationS: eta
              ? Math.round((eta[eta.length - 1].arriveMs! - startMs) / 1000)
              : 0,
            etaUpdatedAt: new Date(),
          },
        }),
      );
      await this.prisma.$transaction(updates);
      this.emit(tripId, trip.branchId);
      return null;
    } catch (error) {
      const message = `Chưa tính lại được tuyến: ${errorText(error)}`;
      this.logger.warn(`Chuyến ${tripId}: ${message}`);
      await this.prisma.deliveryTrip.update({
        where: { id: tripId },
        data: { planError: message },
      });
      this.emit(tripId, trip.branchId);
      return message;
    }
  }

  // ── ETA khi xe chạy ──────────────────────────────────────────────

  /** Điểm trong tuyến (không cờ, không bỏ qua), theo seq — gồm kho đi / kho về */
  private async routeStops(tripId: number): Promise<DeliveryTripStop[]> {
    return this.prisma.deliveryTripStop.findMany({
      where: { tripId, flag: null, status: { not: 'skipped' } },
      orderBy: { seq: 'asc' },
    });
  }

  private async shiftEtaNow(tripId: number, actualDepartAt: Date) {
    const trip = await this.prisma.deliveryTrip.findUnique({
      where: { id: tripId },
    });
    if (!trip || trip.status === 'cancelled' || trip.status === 'done') return;
    const stops = await this.routeStops(tripId);
    const startMs = actualDepartAt.getTime();
    const legsOk =
      stops.length >= 2 && stops.slice(1).every((s) => s.legDurationS != null);
    const updates: Prisma.PrismaPromise<unknown>[] = [];
    if (stops[0]?.kind === 'depot_out')
      updates.push(
        this.prisma.deliveryTripStop.update({
          where: { id: stops[0].id },
          data: { plannedDepartAt: actualDepartAt },
        }),
      );
    if (legsOk) {
      const eta = scheduleRoute({
        startMs,
        legs: stops.slice(1).map((s, i) => ({
          baseDurationS: s.legDurationS!,
          fromCore: coreOf(stops[i]),
        })),
        dwellMin: stops.map((s) => s.dwellMin),
        factors: await this.peakFactors(),
      });
      stops.slice(1).forEach((s, i) =>
        updates.push(
          this.prisma.deliveryTripStop.update({
            where: { id: s.id },
            data: {
              plannedArriveAt: toDate(eta[i + 1].arriveMs),
              plannedDepartAt: toDate(eta[i + 1].departMs),
            },
          }),
        ),
      );
    }
    updates.push(
      this.prisma.deliveryTrip.update({
        where: { id: tripId },
        data: { etaUpdatedAt: new Date() },
      }),
    );
    await this.prisma.$transaction(updates);
    // Lộ trình kế hoạch ban đầu = thứ tự + ETA lúc xe rời kho (giữ lại, không bị ghi đè khi tối ưu lại)
    await this.ensurePlannedVersion(tripId, await this.allStops(tripId), {
      routeGeometry: trip.routeGeometry,
      distanceM: trip.plannedDistanceM,
      durationS: trip.plannedDurationS,
    });
    this.emit(tripId, trip.branchId);
  }

  private async recomputeEtaNow(tripId: number, from: LatLng, at: Date) {
    const trip: DeliveryTrip | null = await this.prisma.deliveryTrip.findUnique(
      {
        where: { id: tripId },
      },
    );
    if (!trip || (trip.status !== 'planned' && trip.status !== 'running'))
      return;
    if (
      trip.etaUpdatedAt &&
      at.getTime() - trip.etaUpdatedAt.getTime() < ETA_RECOMPUTE_MIN_INTERVAL_MS
    )
      return;
    const remaining = (await this.routeStops(tripId)).filter(
      (s) => s.kind !== 'depot_out' && s.status === 'pending' && hasPoint(s),
    );
    if (!remaining.length) return;
    const profile = (trip.routingProfile as RoutingProfile) ?? 'car';
    const matrix = await this.routing.matrix(
      profile,
      [from, ...remaining.map((s) => ({ lat: s.lat!, lng: s.lng! }))],
      { sources: [0], destinations: remaining.map((_, i) => i + 1) },
    );
    const direct = matrix.durations[0];
    const eta = scheduleFromPosition({
      atMs: at.getTime(),
      firstBaseS: direct[0],
      fromCore: isCoreArea(from),
      // Chặng sau điểm kế tiếp: dùng chặng Directions đã lưu, thiếu thì hiệu thời gian trực tiếp
      legs: remaining.map((s, i) => ({
        baseDurationS:
          i === 0
            ? direct[0]
            : (s.legDurationS ?? Math.max(0, direct[i] - direct[i - 1])),
        fromCore: i === 0 ? isCoreArea(from) : coreOf(remaining[i - 1]),
      })),
      dwellMin: remaining.map((s) => s.dwellMin),
      lastIsDepot: remaining[remaining.length - 1].kind === 'depot_in',
      factors: await this.peakFactors(),
    });
    await this.prisma.$transaction([
      ...remaining.map((s, i) =>
        this.prisma.deliveryTripStop.update({
          where: { id: s.id },
          data: {
            plannedArriveAt: toDate(eta[i].arriveMs),
            plannedDepartAt: toDate(eta[i].departMs),
          },
        }),
      ),
      this.prisma.deliveryTrip.update({
        where: { id: tripId },
        data: { etaUpdatedAt: at },
      }),
    ]);
    this.emit(tripId, trip.branchId);
  }

  // ── Tối ưu lại khi xe đến sai thứ tự ─────────────────────────────

  private async reoptimizeNow(
    tripId: number,
    /** Điểm xe vừa đến sai thứ tự, hoặc vị trí xe khi chạy lệch chặng */
    start: { stopId: number } | { from: LatLng; offLegM: number },
    expectedStopId: number | null,
    at: Date,
  ) {
    const byPosition = 'from' in start;
    const dedupeKey = byPosition
      ? `${tripId}:${expectedStopId ?? 'trip'}:ROUTE_REORDERED_OFF_LEG`
      : `${tripId}:${start.stopId}:ROUTE_REORDERED`;
    const [trip, done] = await Promise.all([
      this.prisma.deliveryTrip.findUnique({
        where: { id: tripId },
        include: { stops: { orderBy: { seq: 'asc' } } },
      }),
      this.prisma.deliveryTripEvent.findUnique({ where: { dedupeKey } }),
    ]);
    // Lệch chặng: vẫn tìm đường lại khi đã có sự kiện (sự kiện ghi 1 lần — skipDuplicates)
    if (!trip || trip.status !== 'running' || (done && !byPosition)) return;
    const trigger = byPosition
      ? null
      : (trip.stops.find((s) => s.id === start.stopId) ?? null);
    const depotOut = trip.stops.find((s) => s.kind === 'depot_out');
    const depotIn = trip.stops.find((s) => s.kind === 'depot_in');
    if (!byPosition && (!trigger || !hasPoint(trigger))) return;
    if (!depotOut || !depotIn) return;
    const branch = await this.prisma.branch.findUnique({
      where: { id: trip.branchId },
      select: { latitude: true, longitude: true },
    });
    const depot =
      branch && hasPoint({ lat: branch.latitude, lng: branch.longitude })
        ? { lat: branch.latitude!, lng: branch.longitude! }
        : hasPoint(depotIn)
          ? { lat: depotIn.lat!, lng: depotIn.lng! }
          : null;
    if (!depot) return;

    const route = trip.stops.filter(
      (s) => !s.flag && (s.kind === 'customer' || s.kind === 'carrier'),
    );
    const flagged = trip.stops.filter((s) => s.flag);
    const executedAt = (s: DeliveryTripStop) =>
      (s.actualArriveAt ?? s.deliveredAt ?? s.actualDepartAt)?.getTime() ??
      Infinity;
    // Điểm đã thực hiện: giữ theo thứ tự thực tế (giờ tới), điểm vừa đến sai thứ tự đứng cuối
    const executed = [
      ...route
        .filter(
          (s) =>
            s.id !== trigger?.id &&
            s.status !== 'skipped' &&
            (s.status !== 'pending' || !!s.actualArriveAt || !!s.deliveredAt),
        )
        .sort((a, b) => executedAt(a) - executedAt(b) || a.seq - b.seq),
      ...(trigger ? [trigger] : []),
    ];
    const remaining = route.filter(
      (s) => !executed.includes(s) && s.status === 'pending' && hasPoint(s),
    );
    // Điểm bỏ qua (tay) giữ nguyên, xếp sau các điểm còn phải giao
    const others = route.filter(
      (s) => !executed.includes(s) && !remaining.includes(s),
    );
    const before = this.versionStops(route);

    const profile = (trip.routingProfile as RoutingProfile) ?? 'car';
    const factors = await this.peakFactors();
    // Xe rời điểm vừa đến sau thời gian dừng dự kiến (không sớm hơn lúc tính); lệch chặng: xe đang chạy từ vị trí
    const startMs = Math.max(
      Date.now(),
      at.getTime() + (trigger ? trigger.dwellMin * 60_000 : 0),
    );
    const here = trigger
      ? { lat: trigger.lat!, lng: trigger.lng! }
      : (start as { from: LatLng }).from;
    let ordered = remaining;
    let optimized = false;
    const problems: string[] = [];
    if (remaining.length > 1) {
      // Nút 0 = điểm vừa đến, 1..k = điểm chưa thực hiện, k+1 = kho về (tuyến mở)
      const points: LatLng[] = [
        here,
        ...remaining.map((s) => ({ lat: s.lat!, lng: s.lng! })),
        depot,
      ];
      try {
        const matrix = await this.routing.matrix(profile, points);
        const solved = solveRoute({
          n: remaining.length,
          travel: new MatrixTravelTimeProvider(matrix, points, factors),
          startAtMs: startMs,
          dwellS: (i) => remaining[i - 1].dwellMin * 60,
          endNode: remaining.length + 1,
        });
        ordered = solved.order.map((i) => remaining[i - 1]);
        optimized = true;
      } catch (error) {
        problems.push(`chưa tối ưu được thứ tự (${errorText(error)})`);
      }
    } else optimized = true;

    // Lệch chặng mà thứ tự tối ưu vẫn như cũ (tài xế chỉ đi đường khác / đang về kho): chỉ tìm đường lại từ vị trí
    // xe (đường dự kiến luôn là đường đi được) + ETA; không đổi thứ tự, không ghi phiên bản / sự kiện
    const sameOrder =
      byPosition &&
      ordered.map((s) => s.id).join() === remaining.map((s) => s.id).join();
    if (!sameOrder) await this.ensurePlannedVersion(tripId, trip.stops, trip);

    // Tuyến hiện hành: kho → điểm đã thực hiện (thực tế) → [vị trí xe khi lệch chặng] → điểm còn lại (tối ưu) → kho
    const path = [
      depot,
      ...executed.map((s) => ({ lat: s.lat!, lng: s.lng! })),
      ...(byPosition ? [here] : []),
      ...ordered.map((s) => ({ lat: s.lat!, lng: s.lng! })),
      depot,
    ];
    let directions: Awaited<
      ReturnType<TrackAsiaRoutingClient['directions']>
    > | null = null;
    try {
      directions = await this.routing.directions(profile, path);
    } catch (error) {
      problems.push(`chưa tính được đường đi (${errorText(error)})`);
    }
    // Không tìm được đường mới khi thứ tự không đổi → giữ đường cũ, chỉ tính lại ETA
    if (sameOrder && !directions) {
      await this.recomputeEtaNow(tripId, here, at);
      return;
    }
    // Chặng từ điểm vừa đến / vị trí xe trở đi (→ điểm còn lại → kho) và ETA tương ứng
    const from = executed.length + (byPosition ? 1 : 0);
    const legs = directions?.legs.slice(from) ?? null;
    const eta = legs
      ? scheduleRoute({
          startMs,
          legs: legs.map((l, i) => ({
            baseDurationS: l.durationS,
            fromCore: coreOf(path[from + i]),
          })),
          dwellMin: [0, ...ordered.map((s) => s.dwellMin), 0],
          factors,
        })
      : null;

    const seqOf = new Map<number, number>();
    [...executed, ...ordered, ...others].forEach((s, i) =>
      seqOf.set(s.id, i + 1),
    );
    const routeLen = route.length;
    const updates: Prisma.PrismaPromise<unknown>[] = [];
    const setStop = (id: number, data: Prisma.DeliveryTripStopUpdateInput) =>
      updates.push(
        this.prisma.deliveryTripStop.update({ where: { id }, data }),
      );
    // Thứ tự không đổi (chỉ tìm đường lại) → giữ nguyên seq
    const seq = (value: number) => (sameOrder ? {} : { seq: value });
    // Điểm đã thực hiện / bỏ qua: chỉ đổi thứ tự, không đụng dữ liệu thực tế
    if (!sameOrder)
      for (const s of [...executed, ...others])
        setStop(s.id, { seq: seqOf.get(s.id)! });
    ordered.forEach((s, i) =>
      setStop(s.id, {
        ...seq(seqOf.get(s.id)!),
        ...(legs && eta
          ? {
              legDistanceM: Math.round(legs[i].distanceM),
              legDurationS: Math.round(legs[i].durationS),
              plannedArriveAt: toDate(eta[i + 1].arriveMs),
              plannedDepartAt: toDate(eta[i + 1].departMs),
            }
          : {}),
      }),
    );
    const back = ordered.length;
    setStop(depotIn.id, {
      ...seq(routeLen + 1),
      ...(legs && eta
        ? {
            legDistanceM: Math.round(legs[back].distanceM),
            legDurationS: Math.round(legs[back].durationS),
            plannedArriveAt: toDate(eta[back + 1].arriveMs),
          }
        : {}),
    });
    if (!sameOrder)
      flagged.forEach((s, i) => setStop(s.id, { seq: routeLen + 2 + i }));

    const distanceM = directions
      ? Math.round(directions.legs.reduce((sum, l) => sum + l.distanceM, 0))
      : null;
    const tripStart = (trip.actualDepartAt ?? trip.plannedDepartAt).getTime();
    const durationS = eta
      ? Math.round((eta[eta.length - 1].arriveMs! - tripStart) / 1000)
      : null;
    updates.push(
      this.prisma.deliveryTrip.update({
        where: { id: tripId },
        data: {
          // Không có đường mới → bỏ polyline cũ (sai thứ tự), bản đồ nối thẳng các điểm theo thứ tự mới
          routeGeometry: directions?.polyline ?? null,
          ...(distanceM != null ? { plannedDistanceM: distanceM } : {}),
          ...(durationS != null ? { plannedDurationS: durationS } : {}),
          etaUpdatedAt: new Date(),
          ...(problems.length
            ? { planError: `Tối ưu lại lộ trình: ${problems.join('; ')}` }
            : {}),
        },
      }),
    );
    if (sameOrder) {
      await this.prisma.$transaction(updates);
      this.emit(tripId, trip.branchId);
      return;
    }

    const arriveOf = new Map<number, Date | null>();
    ordered.forEach((s, i) =>
      arriveOf.set(s.id, eta ? toDate(eta[i + 1].arriveMs) : s.plannedArriveAt),
    );
    const after = this.versionStops(
      [...executed, ...ordered, ...others].map((s) => ({
        ...s,
        seq: seqOf.get(s.id)!,
        plannedArriveAt: arriveOf.has(s.id)
          ? arriveOf.get(s.id)!
          : s.plannedArriveAt,
      })),
    );
    const last = await this.prisma.deliveryTripRouteVersion.findFirst({
      where: { tripId },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (last?.version ?? 0) + 1;
    updates.push(
      this.prisma.deliveryTripRouteVersion.create({
        data: {
          tripId,
          version,
          kind: 'optimized',
          triggerStopId: trigger?.id ?? null,
          expectedStopId,
          stops: after as unknown as Prisma.InputJsonValue,
          routeGeometry: directions?.polyline ?? null,
          distanceM,
          durationS,
        },
      }),
    );
    const [loading, vehicle] = await Promise.all([
      this.prisma.packingLoading.findUnique({
        where: { id: trip.packingLoadingId },
        select: { code: true },
      }),
      this.prisma.vehicle.findUnique({
        where: { id: trip.vehicleId },
        select: { plate: true },
      }),
    ]);
    const expected = trip.stops.find((s) => s.id === expectedStopId) ?? null;
    updates.push(
      this.prisma.deliveryTripEvent.createMany({
        data: [
          {
            tripId,
            stopId: trigger?.id ?? expectedStopId,
            type: 'ROUTE_REORDERED',
            at,
            dedupeKey,
            detail: {
              message: trigger
                ? 'Xe thực hiện điểm không đúng thứ tự dự kiến. Hệ thống đã tự động cập nhật và tối ưu lại lộ trình theo thực tế.'
                : 'Xe đi lệch chặng tới điểm dự kiến kế tiếp. Hệ thống đã tối ưu lại thứ tự các điểm còn lại theo vị trí xe.',
              reason: trigger ? 'out_of_order' : 'off_leg',
              ...(byPosition ? { from: here, offLegM: start.offLegM } : {}),
              tripCode: loading?.code ?? null,
              plate: vehicle?.plate ?? null,
              expectedStopId,
              expectedStopName: expected?.name ?? null,
              actualStopId: trigger?.id ?? null,
              actualStopName: trigger?.name ?? null,
              before,
              after,
              version,
              optimized,
              distanceM,
              durationS,
              ...(problems.length ? { problems } : {}),
            } as Prisma.InputJsonValue,
          },
        ],
        skipDuplicates: true,
      }),
    );
    await this.prisma.$transaction(updates);
    this.emit(tripId, trip.branchId);
  }

  /** Tất cả điểm của chuyến theo seq */
  private async allStops(tripId: number): Promise<DeliveryTripStop[]> {
    return this.prisma.deliveryTripStop.findMany({
      where: { tripId },
      orderBy: { seq: 'asc' },
    });
  }

  /** Điểm khách / chành (không cờ) → dữ liệu lưu trong phiên bản lộ trình */
  private versionStops(
    stops: Pick<
      DeliveryTripStop,
      'id' | 'seq' | 'kind' | 'name' | 'flag' | 'plannedArriveAt'
    >[],
  ) {
    return stops
      .filter((s) => !s.flag && (s.kind === 'customer' || s.kind === 'carrier'))
      .sort((a, b) => a.seq - b.seq)
      .map((s) => ({
        stopId: s.id,
        seq: s.seq,
        kind: s.kind,
        name: s.name,
        plannedArriveAt: s.plannedArriveAt?.toISOString() ?? null,
      }));
  }

  /** Lưu lộ trình kế hoạch ban đầu (bản 0) nếu chưa có — không bao giờ ghi đè */
  private async ensurePlannedVersion(
    tripId: number,
    stops: DeliveryTripStop[],
    route: {
      routeGeometry: string | null;
      plannedDistanceM?: number | null;
      plannedDurationS?: number | null;
      distanceM?: number | null;
      durationS?: number | null;
    },
  ) {
    const exists = await this.prisma.deliveryTripRouteVersion.count({
      where: { tripId },
    });
    if (exists) return;
    await this.prisma.deliveryTripRouteVersion.createMany({
      data: [
        {
          tripId,
          version: 0,
          kind: 'planned',
          stops: this.versionStops(stops) as unknown as Prisma.InputJsonValue,
          routeGeometry: route.routeGeometry,
          distanceM: route.distanceM ?? route.plannedDistanceM ?? null,
          durationS: route.durationS ?? route.plannedDurationS ?? null,
        },
      ],
      skipDuplicates: true,
    });
  }

  // ── Tiện ích ─────────────────────────────────────────────────────

  private async peakFactors(): Promise<PeakFactor[]> {
    const runtime = await this.prisma.vehicleTrackingRuntime.findUnique({
      where: { id: 1 },
      select: { peakFactors: true },
    });
    return loadPeakFactors(runtime?.peakFactors);
  }

  /** Báo client (socket) chuyến vừa đổi */
  emit(tripId: number, branchId: number) {
    this.realtime.emitVehicleTracking(branchId, DELIVERY_TRIP_CHANGED_EVENT, {
      tripId,
      branchId,
    });
  }

  /** Chạy nền theo phiếu loading, không ném lỗi ra luồng gọi */
  private fire(packingLoadingId: number, fn: () => Promise<unknown>) {
    this.serial(`loading:${packingLoadingId}`, fn).catch((error) =>
      this.logger.error(
        `Đồng bộ chuyến của phiếu loading ${packingLoadingId} lỗi: ${errorText(error)}`,
      ),
    );
  }

  /** Hàng đợi tuần tự theo khoá (trong 1 process) */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.queues.set(key, next);
    next
      .catch(() => undefined)
      .finally(() => {
        if (this.queues.get(key) === next) this.queues.delete(key);
      });
    return next;
  }
}
