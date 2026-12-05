import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  DeliveryTrip,
  DeliveryTripEvent,
  DeliveryTripStop,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { branchRegion } from '../../carriers/carriers.service';
import { CARRIER_BRIEF_SELECT } from '../../carriers/delivery-choice';
import { outsideRegionCore } from './area';
import { CARRIER_RADIUS_M } from '../vehicle-tracking.constants';
import { dedupeKey } from '../tracker/trip-tracker';
import { dwellFor, normalizeAddressKey } from './stop-builder';
import { TripPlannerService } from './trip-planner.service';
import { actualLegs, type ActualLeg } from './actual-legs';

const VN_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;
const MISSING_CARRIER_DAYS = 30;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** [đầu ngày, đầu ngày hôm sau) theo giờ VN của `date` (YYYY-MM-DD); thiếu → hôm nay */
export function vnDayRange(date: string | undefined, now = new Date()) {
  const day =
    date ?? new Date(now.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
  const start = new Date(Date.parse(`${day}T00:00:00Z`) - VN_OFFSET_MS);
  return { gte: start, lt: new Date(start.getTime() + DAY_MS) };
}

const isRouteStop = (s: DeliveryTripStop) =>
  s.kind === 'customer' || s.kind === 'carrier';

/** Chỉ số tổng hợp của chuyến cho danh sách (hàm thuần) */
export function tripSummary(
  trip: Pick<DeliveryTrip, 'status'>,
  stops: DeliveryTripStop[],
  now = new Date(),
) {
  const points = stops.filter(isRouteStop);
  const delays = points
    .filter(
      (s) =>
        !s.flag &&
        s.status === 'pending' &&
        !s.deliveredAt &&
        s.plannedArriveAt,
    )
    .map((s) => (now.getTime() - s.plannedArriveAt!.getTime()) / 60_000);
  // Trễ chỉ tính khi xe đã chạy (khớp tracker: DELAY chỉ phát khi running); chuyến chờ chạy chưa dời ETA theo giờ đi thật
  const active = trip.status === 'running';
  return {
    stopCount: points.length,
    doneCount: points.filter(
      (s) =>
        !!s.deliveredAt || s.status === 'departed' || s.status === 'skipped',
    ).length,
    flaggedCount: points.filter((s) => !!s.flag).length,
    maxDelayMin:
      active && delays.length ? Math.round(Math.max(...delays)) : null,
  };
}

/** Điểm dừng dạng gọn cho stepper tiến độ ở danh sách chuyến (theo thứ tự tuyến) */
export function tripSteps(
  stops: DeliveryTripStop[],
  legs: Map<number, ActualLeg> = new Map(),
) {
  return [...stops]
    .sort((a, b) => a.seq - b.seq)
    .map((s) => ({
      id: s.id,
      seq: s.seq,
      kind: s.kind,
      name: s.name,
      status: s.status,
      flag: s.flag,
      /** Chặng thực tế đã đi tới điểm này (GPS) — hiện trên line stepper; chưa tới → null */
      actualLegDistanceM: legs.get(s.id)?.distanceM ?? null,
      actualLegDurationS: legs.get(s.id)?.durationS ?? null,
      plannedArriveAt: iso(s.plannedArriveAt),
      actualArriveAt: iso(s.actualArriveAt),
      deliveredAt: iso(s.deliveredAt),
    }));
}

type SlipLink = {
  invoiceId: number | null;
  consignmentId: number | null;
  packingSlip: {
    id: number;
    code: string;
    createdAt: Date;
    numberOfPackages: number;
    paymentMethod: string;
    cashAmount: { toString(): string } | null;
    note: string | null;
    creator: { name: string } | null;
    _count: { images: number };
  };
};

/**
 * Báo đơn giao hàng của 1 điểm dừng (hàm thuần): báo đơn gắn với hoá đơn / ký gửi của điểm, mỗi báo đơn 1 lần
 * (kèm mã chứng từ của điểm mà nó báo), theo giờ tạo.
 */
export function stopPackingSlips(
  stop: Pick<DeliveryTripStop, 'invoiceIds' | 'consignmentIds'>,
  links: SlipLink[],
  docCode: (l: SlipLink) => string,
) {
  const inv = new Set(stop.invoiceIds);
  const con = new Set(stop.consignmentIds);
  const byId = new Map<
    number,
    { slip: SlipLink['packingSlip']; docs: string[] }
  >();
  for (const l of links) {
    const mine =
      (l.invoiceId != null && inv.has(l.invoiceId)) ||
      (l.consignmentId != null && con.has(l.consignmentId));
    if (!mine) continue;
    const cur = byId.get(l.packingSlip.id);
    if (cur) cur.docs.push(docCode(l));
    else
      byId.set(l.packingSlip.id, { slip: l.packingSlip, docs: [docCode(l)] });
  }
  return [...byId.values()]
    .sort((a, b) => a.slip.createdAt.getTime() - b.slip.createdAt.getTime())
    .map(({ slip, docs }) => ({
      id: slip.id,
      code: slip.code,
      createdAt: slip.createdAt.toISOString(),
      creatorName: slip.creator?.name ?? null,
      numberOfPackages: slip.numberOfPackages,
      paymentMethod: slip.paymentMethod,
      cashAmount: Number(slip.cashAmount ?? 0),
      note: slip.note,
      imageCount: slip._count.images,
      docs,
    }));
}

/** Biểu phí bến bãi của chành theo loại xe giao (carriers.fee_*) + bến (yard / địa chỉ nhận hàng) */
export type CarrierFees = {
  feeXeMay: number | null;
  feeBanTai: number | null;
  feeTaiNho: number | null;
  feeTaiLon: number | null;
  yard: string | null;
  pickupAddress: string | null;
};
/** Loại xe → cột phí của chành; loại không có cột (CAR) → chưa có biểu phí */
const FEE_BY_VEHICLE: Partial<Record<string, keyof CarrierFees>> = {
  MOTORBIKE: 'feeXeMay',
  PICKUP: 'feeBanTai',
  TRUCK_SMALL: 'feeTaiNho',
  TRUCK_LARGE: 'feeTaiLon',
};

/** Bến của chành: "Bến bãi" (yard) → địa chỉ nhận hàng → chính chành đó (chuẩn hoá bỏ dấu / hoa thường) */
const benKey = (carrierId: number, c: CarrierFees | undefined) =>
  normalizeAddressKey(c?.yard) ||
  normalizeAddressKey(c?.pickupAddress) ||
  `carrier:${carrierId}`;

/**
 * Phí vào chành dự kiến (hàm thuần): mỗi bến tính 1 lần theo loại xe của chuyến — các chành cùng 1 bến (cùng "Bến
 * bãi", không có thì cùng địa chỉ nhận hàng) dù nằm ở nhiều điểm dừng chỉ trả 1 lần, ghi ở điểm ghé bến đầu tiên;
 * chành cùng bến nhập phí khác nhau → lấy mức cao nhất. Bỏ điểm đã bỏ qua và điểm chưa gắn chành.
 * `stopFee`: điểm tính phí → `fee` (null = bến chưa có biểu phí cho loại xe); điểm cùng bến sau → `sharedWith` = seq
 * điểm đã tính.
 */
export function entryFees(
  vehicleType: string | undefined,
  stops: Pick<
    DeliveryTripStop,
    'id' | 'seq' | 'kind' | 'carrierId' | 'status'
  >[],
  carriers: Map<number, CarrierFees>,
) {
  const col = vehicleType ? FEE_BY_VEHICLE[vehicleType] : undefined;
  const bens = new Map<
    string,
    { stops: { id: number; seq: number }[]; fee: number | null }
  >();
  for (const s of [...stops].sort((a, b) => a.seq - b.seq)) {
    if (s.kind !== 'carrier' || !s.carrierId || s.status === 'skipped')
      continue;
    const c = carriers.get(s.carrierId);
    const fee = col ? ((c?.[col] as number | null | undefined) ?? null) : null;
    const key = benKey(s.carrierId, c);
    const ben = bens.get(key);
    if (!ben) bens.set(key, { stops: [s], fee });
    else {
      ben.stops.push(s);
      if (fee != null) ben.fee = Math.max(ben.fee ?? 0, fee);
    }
  }
  const stopFee = new Map<
    number,
    { fee: number | null; sharedWith: number | null }
  >();
  for (const b of bens.values())
    b.stops.forEach((s, i) =>
      stopFee.set(
        s.id,
        i === 0
          ? { fee: b.fee, sharedWith: null }
          : { fee: null, sharedWith: b.stops[0].seq },
      ),
    );
  const fees = [...bens.values()].map((b) => b.fee);
  return {
    stopFee,
    /** Tổng phí đã có biểu phí; null = chuyến không vào chành nào */
    entryFee: fees.length
      ? fees.reduce<number>((a, f) => a + (f ?? 0), 0)
      : null,
    /** Số bến chưa có biểu phí cho loại xe → tổng đang thiếu */
    entryFeeMissing: fees.filter((f) => f == null).length,
  };
}

/** Người thao tác (request.user) — ghi audit log */
export type Actor = { id?: number; name?: string; email?: string } | undefined;

/** API trang Tracking → tab Chuyến (hợp đồng pos-hisweetie/lib/types/vehicleTracking.ts) */
@Injectable()
export class DeliveryTripsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planner: TripPlannerService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  async list(q: { branchId: number; date?: string; status?: string }) {
    const trips = await this.prisma.deliveryTrip.findMany({
      where: {
        branchId: q.branchId,
        plannedDepartAt: vnDayRange(q.date),
        ...(q.status ? { status: q.status } : {}),
      },
      include: {
        stops: true,
        events: { orderBy: { at: 'desc' }, take: 1 },
      },
      orderBy: { plannedDepartAt: 'asc' },
    });
    const refs = await this.refs(trips);
    return trips.map((t) => this.listItem(t, t.stops, t.events[0], refs));
  }

  async detail(id: number) {
    const trip = await this.prisma.deliveryTrip.findUnique({
      where: { id },
      include: {
        stops: { orderBy: { seq: 'asc' } },
        events: { orderBy: { at: 'asc' } },
        routeVersions: {
          orderBy: { version: 'asc' },
          select: {
            id: true,
            version: true,
            kind: true,
            triggerStopId: true,
            expectedStopId: true,
            stops: true,
            distanceM: true,
            durationS: true,
            createdAt: true,
          },
        },
      },
    });
    if (!trip) throw new NotFoundException('Không tìm thấy chuyến');
    // Thứ tự kế hoạch ban đầu (bản 0, lúc xuất kho) — khác seq hiện tại khi đã tối ưu lại theo thực tế
    const plannedSeq = new Map<number, number>();
    const planned = trip.routeVersions.find((v) => v.version === 0);
    for (const v of (planned?.stops as { stopId: number; seq: number }[]) ?? [])
      plannedSeq.set(v.stopId, v.seq);
    const refs = await this.refs([trip]);
    const invoiceIds = trip.stops.flatMap((s) => s.invoiceIds);
    const consignmentIds = trip.stops.flatMap((s) => s.consignmentIds);
    const customerSelect = { select: { id: true, code: true, name: true } };
    const [invoices, consignments, carriers, slipLinks] = await Promise.all([
      this.prisma.invoice.findMany({
        where: { id: { in: invoiceIds } },
        select: { id: true, code: true, customer: customerSelect },
      }),
      this.prisma.consignment.findMany({
        where: { id: { in: consignmentIds } },
        select: { id: true, code: true, customer: customerSelect },
      }),
      this.prisma.carrier.findMany({
        where: {
          id: {
            in: trip.stops
              .map((s) => s.carrierId)
              .filter((x): x is number => x != null),
          },
        },
        select: { id: true, code: true, name: true },
      }),
      // Báo đơn giao hàng (chưa huỷ) của các hoá đơn / ký gửi trong chuyến
      this.prisma.packingSlipInvoice.findMany({
        where: {
          OR: [
            { invoiceId: { in: invoiceIds } },
            { consignmentId: { in: consignmentIds } },
          ],
          packingSlip: { cancelledAt: null },
        },
        select: {
          invoiceId: true,
          consignmentId: true,
          packingSlip: {
            select: {
              id: true,
              code: true,
              createdAt: true,
              numberOfPackages: true,
              paymentMethod: true,
              cashAmount: true,
              note: true,
              creator: { select: { name: true } },
              _count: { select: { images: true } },
            },
          },
        },
      }),
    ]);
    const invoiceCode = new Map(invoices.map((i) => [i.id, i.code]));
    const { stopFee } = entryFees(
      refs.vehicle.get(trip.vehicleId)?.vehicleType,
      trip.stops,
      refs.carrier,
    );
    const consignmentCode = new Map(consignments.map((c) => [c.id, c.code]));
    const invoiceCustomer = new Map(invoices.map((i) => [i.id, i.customer]));
    const consignmentCustomer = new Map(
      consignments.map((c) => [c.id, c.customer]),
    );
    const carrierRef = new Map(carriers.map((c) => [c.id, c]));
    /** Khách của điểm theo hoá đơn / ký gửi (1 điểm có thể gộp nhiều khách cùng địa chỉ / cùng chành) */
    const stopCustomers = (s: DeliveryTripStop) => {
      const seen = new Map<
        number,
        { id: number; code: string; name: string }
      >();
      for (const c of [
        ...s.invoiceIds.map((i) => invoiceCustomer.get(i)),
        ...s.consignmentIds.map((i) => consignmentCustomer.get(i)),
      ]) {
        if (c && !seen.has(c.id))
          seen.set(c.id, { id: c.id, code: c.code ?? '', name: c.name });
      }
      return [...seen.values()];
    };
    const outside = await this.outsideStops(trip, stopCustomers);
    return {
      ...this.listItem(
        trip,
        trip.stops,
        trip.events[trip.events.length - 1],
        refs,
      ),
      routingProfile: trip.routingProfile,
      routeGeometry: trip.routeGeometry,
      savingM: trip.savingM,
      savingS: trip.savingS,
      stops: trip.stops.map((s) => ({
        id: s.id,
        seq: s.seq,
        plannedSeq: plannedSeq.get(s.id) ?? null,
        seqSource: s.seqSource,
        kind: s.kind,
        name: s.name,
        address: s.address,
        lat: s.lat,
        lng: s.lng,
        radiusM: s.radiusM,
        dwellMin: s.dwellMin,
        geocodeStatus: s.geocodeStatus,
        flag: s.flag,
        customerId: s.customerId,
        carrierId: s.carrierId,
        customers: stopCustomers(s),
        carrier: s.carrierId ? (carrierRef.get(s.carrierId) ?? null) : null,
        ...(outside.get(s.id) ?? {
          outOfArea: false,
          province: null,
          customerCarriers: [],
        }),
        invoices: s.invoiceIds.map((i) => ({
          id: i,
          code: invoiceCode.get(i) ?? `#${i}`,
        })),
        consignments: s.consignmentIds.map((i) => ({
          id: i,
          code: consignmentCode.get(i) ?? `#${i}`,
        })),
        packingSlips: stopPackingSlips(s, slipLinks, (l) =>
          l.invoiceId != null
            ? (invoiceCode.get(l.invoiceId) ?? `#${l.invoiceId}`)
            : (consignmentCode.get(l.consignmentId!) ?? `#${l.consignmentId}`),
        ),
        legDistanceM: s.legDistanceM,
        legDurationS: s.legDurationS,
        actualLegDistanceM:
          refs.legs.get(trip.id)?.get(s.id)?.distanceM ?? null,
        actualLegDurationS:
          refs.legs.get(trip.id)?.get(s.id)?.durationS ?? null,
        plannedArriveAt: iso(s.plannedArriveAt),
        plannedDepartAt: iso(s.plannedDepartAt),
        actualArriveAt: iso(s.actualArriveAt),
        actualDepartAt: iso(s.actualDepartAt),
        deliveredAt: iso(s.deliveredAt),
        status: s.status,
        entryFee: stopFee.get(s.id)?.fee ?? null,
        entryFeeSharedWith: stopFee.get(s.id)?.sharedWith ?? null,
      })),
      events: trip.events.map((e) => ({
        id: e.id,
        stopId: e.stopId,
        type: e.type,
        at: e.at.toISOString(),
        detail: (e.detail as Record<string, unknown> | null) ?? null,
      })),
      /** Lộ trình kế hoạch ban đầu (bản 0) + các lần tự tối ưu lại */
      routeVersions: trip.routeVersions.map((v) => ({
        ...v,
        createdAt: v.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Điểm cần gắn chành: điểm giao tận nơi ngoài khu vực của kho (TP.HCM cũ / Hà Nội cũ) hoặc điểm cờ
   * no_carrier → tỉnh (gợi ý tìm chành) + chành cùng chi nhánh khách đã gắn (gợi ý chọn nhanh).
   */
  private async outsideStops(
    trip: DeliveryTrip & { stops: DeliveryTripStop[] },
    stopCustomers: (s: DeliveryTripStop) => { id: number }[],
  ) {
    const out = new Map<
      number,
      {
        outOfArea: boolean;
        province: string | null;
        customerCarriers: {
          id: number;
          code: string;
          name: string;
          destinationArea: string;
          yard: string | null;
          pickupAddress: string | null;
          customerId: number;
          isDefault: boolean;
        }[];
      }
    >();
    const candidates = trip.stops.filter(
      (s) => s.kind === 'customer' || s.flag === 'no_carrier',
    );
    if (!candidates.length) return out;
    const [branch, addresses] = await Promise.all([
      this.prisma.branch.findUnique({
        where: { id: trip.branchId },
        select: { code: true, name: true },
      }),
      this.prisma.customerAddress.findMany({
        where: {
          id: {
            in: candidates
              .map((s) => s.customerAddressId)
              .filter((x): x is number => x != null),
          },
        },
        select: { id: true, cityName: true },
      }),
    ]);
    const region = branch ? branchRegion(branch) : null;
    const cityOf = new Map(addresses.map((a) => [a.id, a.cityName]));
    const needing = candidates
      .map((s) => {
        const province = s.customerAddressId
          ? (cityOf.get(s.customerAddressId) ?? null)
          : null;
        const outOfArea =
          s.kind === 'customer' &&
          !s.flag &&
          outsideRegionCore(region, {
            cityName: province,
            lat: s.lat,
            lng: s.lng,
          });
        return { s, province, outOfArea };
      })
      .filter((x) => x.outOfArea || x.s.flag === 'no_carrier');
    if (!needing.length) return out;
    const customerIds = [
      ...new Set(needing.flatMap((x) => stopCustomers(x.s).map((c) => c.id))),
    ];
    const links = await this.prisma.customerCarrier.findMany({
      where: {
        customerId: { in: customerIds },
        carrier: { branchId: trip.branchId },
      },
      select: {
        customerId: true,
        isDefault: true,
        carrier: { select: CARRIER_BRIEF_SELECT },
      },
      orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
    });
    for (const { s, province, outOfArea } of needing) {
      const ids = new Set(stopCustomers(s).map((c) => c.id));
      const seen = new Set<number>();
      out.set(s.id, {
        outOfArea,
        province,
        customerCarriers: links
          .filter((l) => ids.has(l.customerId) && !seen.has(l.carrier.id))
          .map((l) => {
            seen.add(l.carrier.id);
            return {
              id: l.carrier.id,
              code: l.carrier.code,
              name: l.carrier.name,
              destinationArea: l.carrier.destinationArea,
              yard: l.carrier.yard,
              pickupAddress: l.carrier.pickupAddress,
              customerId: l.customerId,
              isDefault: l.isDefault,
            };
          }),
      });
    }
    return out;
  }

  /**
   * Gắn chành cho điểm: gắn chành cho khách của điểm (chưa có chành nào → mặc định), chuyển hoá đơn / ký gửi
   * của điểm sang giao chành đó, rồi
   *  - chuyến chưa xuất kho: lập lại kế hoạch (dựng lại điểm dừng, tối ưu thứ tự, tuyến);
   *  - chuyến đang chạy (điểm chưa tới): đổi riêng điểm đó thành điểm chành (gộp vào điểm cùng chành chưa tới
   *    nếu có), giữ các điểm khác, tính lại tuyến + ETA theo thứ tự hiện có.
   */
  async assignStopCarrier(stopId: number, carrierId: number, actor: Actor) {
    const stop = await this.getStop(stopId);
    const trip = await this.getTrip(stop.tripId);
    this.assertEditable(trip);
    if (trip.status === 'running' && stop.status !== 'pending')
      throw new BadRequestException(
        'Chuyến đang chạy: chỉ đổi sang chành được điểm chưa tới',
      );
    if (!isRouteStop(stop) && stop.flag !== 'no_carrier')
      throw new BadRequestException('Chỉ gắn chành được cho điểm giao');
    if (!stop.invoiceIds.length && !stop.consignmentIds.length)
      throw new BadRequestException('Điểm này không có hoá đơn / ký gửi');
    const carrier = await this.prisma.carrier.findUnique({
      where: { id: carrierId },
      select: {
        id: true,
        code: true,
        name: true,
        branchId: true,
        pickupAddress: true,
        latitude: true,
        longitude: true,
      },
    });
    if (!carrier) throw new BadRequestException('Chành xe không tồn tại');
    if (carrier.branchId !== trip.branchId)
      throw new BadRequestException('Chành xe phải cùng chi nhánh với chuyến');

    const [invoices, consignments] = await Promise.all([
      this.prisma.invoice.findMany({
        where: { id: { in: stop.invoiceIds } },
        select: { id: true, code: true, customerId: true },
      }),
      this.prisma.consignment.findMany({
        where: { id: { in: stop.consignmentIds } },
        select: { id: true, code: true, customerId: true },
      }),
    ]);
    const customerIds = [
      ...new Set(
        [...invoices, ...consignments]
          .map((d) => d.customerId)
          .filter((x): x is number => x != null),
      ),
    ];
    if (!customerIds.length)
      throw new BadRequestException('Khách lẻ không giao chành được');

    await this.prisma.$transaction(async (tx) => {
      for (const customerId of customerIds) {
        const links = await tx.customerCarrier.findMany({
          where: { customerId },
          select: { carrierId: true, isDefault: true },
        });
        if (links.some((l) => l.carrierId === carrier.id)) continue;
        await tx.customerCarrier.create({
          data: {
            customerId,
            carrierId: carrier.id,
            isDefault: !links.some((l) => l.isDefault),
          },
        });
      }
      const choice = {
        deliveryMode: 'carrier',
        deliveryCarrierId: carrier.id,
      };
      // Chỉ chứng từ có khách (khách lẻ không giao chành)
      await tx.invoice.updateMany({
        where: { id: { in: stop.invoiceIds }, customerId: { not: null } },
        data: choice,
      });
      await tx.consignment.updateMany({
        where: { id: { in: stop.consignmentIds }, customerId: { not: null } },
        data: choice,
      });
    });
    if (trip.status === 'planned') await this.planner.replan(trip.id);
    else {
      await this.convertToCarrierStop(stop, carrier);
      await this.planner.reroute(trip.id);
    }
    await this.audit(
      'DELIVERY_TRIP_STOP_CARRIER',
      trip,
      actor,
      `Điểm "${stop.name}" chuyển sang giao chành ${carrier.code} · ${carrier.name}`,
      {
        stopId,
        carrierId: carrier.id,
        customerIds,
        invoices: invoices.map((i) => i.code),
        consignments: consignments.map((c) => c.code),
      },
    );
    return this.detail(trip.id);
  }

  /**
   * Chuyến đang chạy: điểm khách → điểm chành (như stop-builder dựng điểm chành). Đã có điểm cùng chành chưa
   * tới → gộp chứng từ vào điểm đó, xoá điểm cũ (1 lần dừng ở chành).
   */
  private async convertToCarrierStop(
    stop: DeliveryTripStop,
    carrier: {
      id: number;
      name: string;
      pickupAddress: string | null;
      latitude: number | null;
      longitude: number | null;
    },
  ) {
    const same = await this.prisma.deliveryTripStop.findFirst({
      where: {
        tripId: stop.tripId,
        id: { not: stop.id },
        kind: 'carrier',
        carrierId: carrier.id,
        status: 'pending',
        flag: null,
      },
    });
    if (same) {
      const invoiceIds = [...new Set([...same.invoiceIds, ...stop.invoiceIds])];
      const consignmentIds = [
        ...new Set([...same.consignmentIds, ...stop.consignmentIds]),
      ];
      await this.prisma.$transaction([
        this.prisma.deliveryTripStop.update({
          where: { id: same.id },
          data: {
            invoiceIds,
            consignmentIds,
            dwellMin: dwellFor(invoiceIds.length + consignmentIds.length),
          },
        }),
        this.prisma.deliveryTripStop.delete({ where: { id: stop.id } }),
      ]);
      return;
    }
    const hasCoords = carrier.latitude != null && carrier.longitude != null;
    await this.prisma.deliveryTripStop.update({
      where: { id: stop.id },
      data: {
        kind: 'carrier',
        carrierId: carrier.id,
        customerId: null,
        customerAddressId: null,
        name: carrier.name,
        address: carrier.pickupAddress,
        lat: hasCoords ? carrier.latitude : null,
        lng: hasCoords ? carrier.longitude : null,
        radiusM: CARRIER_RADIUS_M,
        dwellMin: dwellFor(stop.invoiceIds.length + stop.consignmentIds.length),
        geocodeStatus: hasCoords ? 'ok' : 'missing',
        flag: hasCoords ? null : 'no_coords',
      },
    });
  }

  async replan(id: number, actor: Actor) {
    const trip = await this.getTrip(id);
    if (trip.status !== 'planned')
      throw new BadRequestException(
        'Chỉ lập lại kế hoạch cho chuyến chưa chạy',
      );
    await this.planner.replan(id);
    await this.audit('DELIVERY_TRIP_REPLAN', trip, actor, 'Lập lại kế hoạch');
    return this.detail(id);
  }

  /**
   * Ép hoàn thành chuyến planned / running (GPS mất, xe đã về mà tracker không đóng được…): done, giờ về = lúc
   * bấm. Điểm dừng giữ nguyên. Ghi TRIP_DONE (reason forced) + audit log
   */
  async forceComplete(id: number, note: string | undefined, actor: Actor) {
    const trip = await this.getTrip(id);
    this.assertEditable(trip);
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      // Điều kiện status cũ: tracker có thể vừa đổi trạng thái chuyến cùng lúc
      const { count } = await tx.deliveryTrip.updateMany({
        where: { id, status: trip.status },
        data: { status: 'done', actualReturnAt: now },
      });
      if (!count) return false;
      await tx.deliveryTripEvent.createMany({
        data: [
          {
            tripId: id,
            stopId: null,
            type: 'TRIP_DONE',
            at: now,
            detail: {
              reason: 'forced',
              note: note || null,
              userId: actor?.id ?? null,
              userName: actor?.name || actor?.email || null,
              prevStatus: trip.status,
            },
            dedupeKey: dedupeKey(id, null, 'TRIP_DONE'),
          },
        ],
        skipDuplicates: true,
      });
      return true;
    });
    if (!updated)
      throw new BadRequestException(
        'Trạng thái chuyến vừa thay đổi, tải lại rồi thử lại',
      );
    this.planner.emit(id, trip.branchId);
    await this.audit(
      'DELIVERY_TRIP_FORCE_COMPLETE',
      trip,
      actor,
      'Ép hoàn thành',
      { prevStatus: trip.status, note: note || null },
    );
    return this.detail(id);
  }

  async reorder(id: number, stopIds: number[], actor: Actor) {
    const trip = await this.getTrip(id);
    this.assertEditable(trip);
    const stops = await this.prisma.deliveryTripStop.findMany({
      where: { tripId: id },
    });
    const route = stops.filter((s) => isRouteStop(s) && !s.flag);
    const ids = new Set(route.map((s) => s.id));
    if (
      stopIds.length !== ids.size ||
      new Set(stopIds).size !== stopIds.length ||
      stopIds.some((s) => !ids.has(s))
    )
      throw new BadRequestException(
        'Danh sách điểm phải gồm đủ các điểm giao trong tuyến, mỗi điểm 1 lần',
      );
    await this.prisma.$transaction([
      ...stopIds.map((stopId, i) =>
        this.prisma.deliveryTripStop.update({
          where: { id: stopId },
          data: { seq: i + 1 },
        }),
      ),
      // Thứ tự tay → không còn là nghiệm tối ưu, bỏ số tiết kiệm
      this.prisma.deliveryTrip.update({
        where: { id },
        data: { savingM: null, savingS: null },
      }),
    ]);
    await this.planner.reroute(id);
    await this.audit('DELIVERY_TRIP_REORDER', trip, actor, 'Đổi thứ tự điểm', {
      stopIds,
    });
    return this.detail(id);
  }

  async updateStopLocation(
    stopId: number,
    loc: { lat: number; lng: number },
    actor: Actor,
  ) {
    const stop = await this.getStop(stopId);
    const trip = await this.getTrip(stop.tripId);
    this.assertEditable(trip);
    if (!isRouteStop(stop))
      throw new BadRequestException('Toạ độ kho sửa ở Cài đặt → Chi nhánh');
    if (stop.flag === 'no_carrier')
      throw new BadRequestException(
        'Chành trên hoá đơn không còn — chọn lại giao hàng trên hoá đơn rồi lập lại kế hoạch',
      );
    const now = new Date();
    // Ghi ngược nguồn toạ độ để lần lập chuyến sau dùng lại
    if (stop.kind === 'carrier' && stop.carrierId)
      await this.prisma.carrier.update({
        where: { id: stop.carrierId },
        data: { latitude: loc.lat, longitude: loc.lng, geocodedAt: now },
      });
    else if (stop.customerAddressId)
      await this.prisma.customerAddress.update({
        where: { id: stop.customerAddressId },
        data: {
          latitude: loc.lat,
          longitude: loc.lng,
          geocodeProvider: 'manual',
          geocodePrecision: 'EXACT',
          geocodedAt: now,
        },
      });
    await this.prisma.deliveryTripStop.update({
      where: { id: stopId },
      data: {
        lat: loc.lat,
        lng: loc.lng,
        geocodeStatus: 'manual',
        ...(stop.flag === 'no_coords' ? { flag: null } : {}),
      },
    });
    await this.planner.reroute(trip.id);
    await this.audit(
      'DELIVERY_TRIP_STOP_LOCATION',
      trip,
      actor,
      `Sửa toạ độ điểm "${stop.name}"`,
      { stopId, from: { lat: stop.lat, lng: stop.lng }, to: loc },
    );
    return this.detail(trip.id);
  }

  async skipStop(stopId: number, skipped: boolean, actor: Actor) {
    const stop = await this.getStop(stopId);
    const trip = await this.getTrip(stop.tripId);
    this.assertEditable(trip);
    if (!isRouteStop(stop) || stop.flag)
      throw new BadRequestException('Chỉ bỏ qua được điểm giao trong tuyến');
    const from = skipped ? 'pending' : 'skipped';
    if (stop.status !== from)
      throw new BadRequestException(
        skipped
          ? 'Chỉ bỏ qua được điểm chưa tới'
          : 'Điểm này không ở trạng thái bỏ qua',
      );
    await this.prisma.deliveryTripStop.update({
      where: { id: stopId },
      data: { status: skipped ? 'skipped' : 'pending' },
    });
    await this.planner.reroute(trip.id);
    await this.audit(
      'DELIVERY_TRIP_STOP_SKIP',
      trip,
      actor,
      `${skipped ? 'Bỏ qua' : 'Khôi phục'} điểm "${stop.name}"`,
      { stopId, skipped },
    );
    return this.detail(trip.id);
  }

  /**
   * Khách có điểm dừng cờ no_carrier (chứng từ chọn giao chành nhưng chành không còn) trong chuyến 30 ngày gần
   * đây, hiện không gắn chành nào. Không còn giới hạn khách ngoài HCM/HN cũ.
   */
  async missingCarriers(branchId: number) {
    const since = new Date(Date.now() - MISSING_CARRIER_DAYS * DAY_MS);
    const stops = await this.prisma.deliveryTripStop.findMany({
      where: {
        flag: 'no_carrier',
        customerId: { not: null },
        trip: { branchId, plannedDepartAt: { gte: since } },
      },
      select: {
        customerId: true,
        address: true,
        trip: { select: { plannedDepartAt: true } },
      },
    });
    const latest = new Map<number, { address: string | null; at: Date }>();
    for (const s of stops) {
      const cur = latest.get(s.customerId!);
      if (!cur || s.trip.plannedDepartAt > cur.at)
        latest.set(s.customerId!, {
          address: s.address,
          at: s.trip.plannedDepartAt,
        });
    }
    if (!latest.size) return [];
    const customers = await this.prisma.customer.findMany({
      where: { id: { in: [...latest.keys()] }, carrierLinks: { none: {} } },
      select: { id: true, code: true, name: true },
    });
    return customers
      .map((c) => ({
        customerId: c.id,
        customerCode: c.code,
        customerName: c.name,
        address: latest.get(c.id)!.address,
        lastTripAt: latest.get(c.id)!.at.toISOString(),
      }))
      .sort((a, b) => b.lastTripAt.localeCompare(a.lastTripAt));
  }

  // ── nội bộ ───────────────────────────────────────────────────────

  /** Chi nhánh của chuyến / của chuyến chứa điểm dừng — controller kiểm tra quyền tại chi nhánh này */
  async tripBranch(id: number) {
    return (await this.getTrip(id)).branchId;
  }

  async stopBranch(stopId: number) {
    return (await this.getTrip((await this.getStop(stopId)).tripId)).branchId;
  }

  private async getTrip(id: number) {
    const trip = await this.prisma.deliveryTrip.findUnique({ where: { id } });
    if (!trip) throw new NotFoundException('Không tìm thấy chuyến');
    return trip;
  }

  private async getStop(id: number) {
    const stop = await this.prisma.deliveryTripStop.findUnique({
      where: { id },
    });
    if (!stop) throw new NotFoundException('Không tìm thấy điểm dừng');
    return stop;
  }

  private assertEditable(trip: DeliveryTrip) {
    if (trip.status !== 'planned' && trip.status !== 'running')
      throw new BadRequestException('Chuyến đã xong hoặc đã huỷ');
  }

  /** Phiếu loading, xe, tài xế của các chuyến (bảng chuyến không khai báo quan hệ) */
  private async refs(trips: (DeliveryTrip & { stops: DeliveryTripStop[] })[]) {
    const uniq = (v: (number | null)[]) => [
      ...new Set(v.filter((x): x is number => x != null)),
    ];
    const [loadings, vehicles, drivers, carriers] = await Promise.all([
      this.prisma.packingLoading.findMany({
        where: { id: { in: uniq(trips.map((t) => t.packingLoadingId)) } },
        select: {
          id: true,
          code: true,
          creator: { select: { name: true, avatar: true } },
        },
      }),
      this.prisma.vehicle.findMany({
        where: { id: { in: uniq(trips.map((t) => t.vehicleId)) } },
        select: {
          id: true,
          plate: true,
          vehicleType: true,
          gpsImei: true,
          mapColor: true,
        },
      }),
      this.prisma.user.findMany({
        where: { id: { in: uniq(trips.map((t) => t.driverId)) } },
        select: { id: true, name: true },
      }),
      this.prisma.carrier.findMany({
        where: {
          id: {
            in: uniq(trips.flatMap((t) => t.stops.map((s) => s.carrierId))),
          },
        },
        select: {
          id: true,
          feeXeMay: true,
          feeBanTai: true,
          feeTaiNho: true,
          feeTaiLon: true,
          yard: true,
          pickupAddress: true,
        },
      }),
    ]);
    const vehicle = new Map(vehicles.map((v) => [v.id, v]));
    return {
      loading: new Map(loadings.map((l) => [l.id, l])),
      vehicle,
      legs: await this.tripLegs(trips, vehicle),
      driver: new Map(drivers.map((d) => [d.id, d.name])),
      carrier: new Map<number, CarrierFees>(carriers.map((c) => [c.id, c])),
    };
  }

  /** Chặng thực tế (GPS) của các chuyến đã rời kho: 1 truy vấn ticks theo khoảng giờ từng chuyến */
  private async tripLegs(
    trips: (DeliveryTrip & { stops: DeliveryTripStop[] })[],
    vehicle: Map<number, { gpsImei: string | null }>,
  ) {
    const ranges = trips.flatMap((t) => {
      const imei = vehicle.get(t.vehicleId)?.gpsImei;
      const arrivals = t.stops
        .map((s) => s.actualArriveAt?.getTime())
        .filter((x): x is number => x != null);
      if (!imei || !t.actualDepartAt || !arrivals.length) return [];
      return [
        {
          trip: t,
          imei,
          gte: t.actualDepartAt,
          lte: new Date(Math.max(...arrivals)),
        },
      ];
    });
    const ticks = ranges.length
      ? await this.prisma.vehicleGpsTick.findMany({
          where: {
            OR: ranges.map((r) => ({
              imei: r.imei,
              gpsTime: { gte: r.gte, lte: r.lte },
            })),
          },
          orderBy: { gpsTime: 'asc' },
          select: { imei: true, lat: true, lng: true, gpsTime: true },
        })
      : [];
    return new Map(
      ranges.map((r) => [
        r.trip.id,
        actualLegs(
          r.trip.actualDepartAt,
          r.trip.stops,
          ticks.filter(
            (k) =>
              k.imei === r.imei && k.gpsTime >= r.gte && k.gpsTime <= r.lte,
          ),
        ),
      ]),
    );
  }

  private listItem(
    trip: DeliveryTrip,
    stops: DeliveryTripStop[],
    lastEvent: DeliveryTripEvent | undefined,
    refs: Awaited<ReturnType<DeliveryTripsService['refs']>>,
  ) {
    const vehicle = refs.vehicle.get(trip.vehicleId);
    const fees = entryFees(vehicle?.vehicleType, stops, refs.carrier);
    const loading = refs.loading.get(trip.packingLoadingId);
    return {
      id: trip.id,
      packingLoadingId: trip.packingLoadingId,
      packingLoadingCode: loading?.code ?? '',
      /** Người tạo phiếu loading (avatar thay icon xe ở thẻ đội xe) */
      loadingCreator: loading
        ? { name: loading.creator.name, avatar: loading.creator.avatar }
        : null,
      branchId: trip.branchId,
      vehicle: {
        id: trip.vehicleId,
        plate: vehicle?.plate ?? '',
        vehicleType: vehicle?.vehicleType ?? '',
        hasGps: !!vehicle?.gpsImei,
        color: vehicle?.mapColor ?? null,
      },
      driverName: trip.driverId
        ? (refs.driver.get(trip.driverId) ?? null)
        : null,
      status: trip.status,
      planStatus: trip.planStatus,
      planError: trip.planError,
      plannedDepartAt: trip.plannedDepartAt.toISOString(),
      actualDepartAt: iso(trip.actualDepartAt),
      actualReturnAt: iso(trip.actualReturnAt),
      plannedDistanceM: trip.plannedDistanceM,
      plannedDurationS: trip.plannedDurationS,
      ...tripSummary(trip, stops),
      entryFee: fees.entryFee,
      entryFeeMissing: fees.entryFeeMissing,
      steps: tripSteps(stops, refs.legs.get(trip.id)),
      lastEvent: lastEvent
        ? { type: lastEvent.type, at: lastEvent.at.toISOString() }
        : null,
    };
  }

  private async audit(
    actionCode: string,
    trip: DeliveryTrip,
    actor: Actor,
    action: string,
    snapshot: Record<string, unknown> = {},
  ) {
    if (!actor?.id) return;
    const code = (
      await this.prisma.packingLoading.findUnique({
        where: { id: trip.packingLoadingId },
        select: { code: true },
      })
    )?.code;
    await this.auditLogs.create({
      actionType: 'POST',
      actionCode,
      entityType: 'delivery_trips',
      entityId: String(trip.id),
      entityCode: code,
      category: 'vehicle_tracking',
      severity: 'info',
      snapshot: {
        tripId: trip.id,
        packingLoadingId: trip.packingLoadingId,
        ...snapshot,
      },
      message: `${action} chuyến giao hàng ${code ?? `#${trip.id}`}`,
      userId: actor.id,
      userName: actor.name || actor.email || 'System',
      branchId: trip.branchId,
    });
  }
}
