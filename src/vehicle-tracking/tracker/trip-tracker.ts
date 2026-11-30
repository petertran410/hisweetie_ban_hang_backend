import {
  ARRIVE_MIN_TICKS,
  DELAY_THRESHOLDS_MIN,
  DEPART_EXTRA_M,
  DWELL_GRACE_MIN,
  EARLY_MIN,
  GPS_OFFLINE_AFTER_MS,
  GPS_STOPPED_SPEED_KMH,
  OFF_ROUTE_M,
  OFF_ROUTE_MIN_TICKS,
  STALE_PLAN_HOURS,
} from '../vehicle-tracking.constants';
import { distanceToPolylineM, haversineM } from '../geo';
import type {
  GpsPosition,
  LatLng,
  StopKind,
  StopStatus,
  TripEventType,
  TripStatus,
} from '../vehicle-tracking.types';

/**
 * Theo dõi chuyến theo GPS (plan v3.1 §5) — hàm thuần, không I/O.
 * Service đọc chuyến từ DB → trackTick() mỗi lần poll → ghi thay đổi + event + gọi planner theo `effects`.
 * Chỉ xét điểm kế tiếp chưa xong; điểm `skipped`, có `flag` hoặc thiếu toạ độ bị bỏ qua.
 */

const MIN = 60_000;
/** DEPARTED_DEPOT chỉ tính khi đã tới giờ đi dự kiến − 60' */
export const DEPART_DEPOT_LEAD_MS = 60 * MIN;

export interface TrackStop {
  id: number;
  seq: number;
  kind: StopKind;
  lat: number | null;
  lng: number | null;
  radiusM: number;
  dwellMin: number;
  flag: string | null;
  status: StopStatus;
  plannedArriveAt: Date | null;
  plannedDepartAt: Date | null;
  actualArriveAt: Date | null;
  actualDepartAt: Date | null;
  deliveredAt: Date | null;
  invoiceIds: number[];
  consignmentIds: number[];
}

export interface TrackTrip {
  id: number;
  status: TripStatus;
  plannedDepartAt: Date;
  actualDepartAt: Date | null;
  actualReturnAt: Date | null;
  /** Theo seq tăng dần */
  stops: TrackStop[];
  /** Polyline kế hoạch đã decode (rỗng = không xét lệch tuyến) */
  route: LatLng[];
  /** dedupeKey của event đã ghi (đọc từ delivery_trip_events) */
  emittedKeys: string[];
}

export type TrackPosition = Pick<
  GpsPosition,
  'lat' | 'lng' | 'speed' | 'accStatus' | 'gpsTime' | 'heartTime'
>;

/** Trạng thái phụ giữa các tick (giữ trong bộ nhớ service — mất khi restart, chỉ làm đếm lại từ 0) */
export interface TrackMemory {
  /** Điểm đang đếm; đổi điểm → đếm lại */
  targetStopId: number | null;
  /** Số tick liên tiếp trong geofence + đứng yên */
  insideTicks: number;
  insideSince: Date | null;
  /** Số tick liên tiếp cách polyline > OFF_ROUTE_M */
  offRouteTicks: number;
}

export interface TrackEvent {
  type: TripEventType;
  stopId: number | null;
  at: Date;
  detail: Record<string, unknown>;
  dedupeKey: string;
}

export type TrackEffect =
  | { kind: 'shiftEta'; actualDepartAt: Date }
  | { kind: 'recomputeEta'; from: LatLng; at: Date };

export type StopPatch = Partial<
  Pick<
    TrackStop,
    'status' | 'actualArriveAt' | 'actualDepartAt' | 'deliveredAt'
  >
>;
export type TripPatch = Partial<
  Pick<TrackTrip, 'status' | 'actualDepartAt' | 'actualReturnAt'>
>;

export interface TrackResult {
  trip: TripPatch | null;
  /** prevStatus dùng làm điều kiện khi ghi DB (không đè thao tác tay đồng thời) */
  stops: { id: number; prevStatus: StopStatus; patch: StopPatch }[];
  events: TrackEvent[];
  effects: TrackEffect[];
  memory: TrackMemory;
}

export const emptyMemory = (): TrackMemory => ({
  targetStopId: null,
  insideTicks: 0,
  insideSince: null,
  offRouteTicks: 0,
});

export const dedupeKey = (
  tripId: number,
  stopId: number | null,
  type: TripEventType,
) => `${tripId}:${stopId ?? 'trip'}:${type}`;

const hasCoords = (s: TrackStop): s is TrackStop & LatLng =>
  s.lat != null && s.lng != null;

/** Điểm kế tiếp chưa xong (pending/arrived), bỏ depot_out, skipped, flag, thiếu toạ độ */
export function nextTarget(trip: TrackTrip): TrackStop | null {
  return (
    trip.stops.find(
      (s) =>
        s.kind !== 'depot_out' &&
        !s.flag &&
        hasCoords(s) &&
        (s.status === 'pending' || s.status === 'arrived'),
    ) ?? null
  );
}

/** Điểm trên tuyến ngay sau `target` (cùng điều kiện như nextTarget, chưa tới) */
export function stopAfter(
  trip: TrackTrip,
  target: TrackStop,
): TrackStop | null {
  const i = trip.stops.indexOf(target);
  return (
    trip.stops
      .slice(i + 1)
      .find(
        (s) =>
          s.kind !== 'depot_out' &&
          !s.flag &&
          hasCoords(s) &&
          s.status === 'pending',
      ) ?? null
  );
}

/** Vị trí còn mới: heartTime (thiếu thì gpsTime) không cũ hơn GPS_OFFLINE_AFTER_MS */
export function isFresh(pos: TrackPosition, now: Date): boolean {
  const last = pos.heartTime ?? pos.gpsTime;
  return now.getTime() - last.getTime() <= GPS_OFFLINE_AFTER_MS;
}

const minutesBetween = (a: Date, b: Date) =>
  Math.round((b.getTime() - a.getTime()) / MIN);

/**
 * Xử lý 1 tick cho 1 chuyến. `pos = null` → chỉ xét điều kiện theo giờ (STALE_PLAN, DELAY, DWELL).
 */
export function trackTick(
  trip: TrackTrip,
  pos: TrackPosition | null,
  now: Date,
  memory: TrackMemory = emptyMemory(),
): TrackResult {
  const mem: TrackMemory = { ...memory };
  const result: TrackResult = {
    trip: null,
    stops: [],
    events: [],
    effects: [],
    memory: mem,
  };
  if (trip.status !== 'planned' && trip.status !== 'running') return result;

  const emitted = new Set(trip.emittedKeys);
  const emit = (
    type: TripEventType,
    stopId: number | null,
    at: Date,
    detail: Record<string, unknown> = {},
  ) => {
    const key = dedupeKey(trip.id, stopId, type);
    if (emitted.has(key)) return false;
    emitted.add(key);
    result.events.push({ type, stopId, at, detail, dedupeKey: key });
    return true;
  };
  const patchStop = (stop: TrackStop, patch: StopPatch) => {
    result.stops.push({ id: stop.id, prevStatus: stop.status, patch });
  };

  // Giờ của tick: giờ GPS, không vượt now (đồng hồ thiết bị lệch)
  const at = pos && pos.gpsTime.getTime() <= now.getTime() ? pos.gpsTime : now;
  const fresh = !!pos && isFresh(pos, now);
  const depotOut = trip.stops.find((s) => s.kind === 'depot_out') ?? null;

  // ── Chuyến chưa chạy ────────────────────────────────────────────
  if (trip.status === 'planned') {
    if (
      now.getTime() - trip.plannedDepartAt.getTime() >
      STALE_PLAN_HOURS * 60 * MIN
    ) {
      emit('STALE_PLAN', null, now, { plannedDepartAt: trip.plannedDepartAt });
    }
    if (
      !pos ||
      !fresh ||
      !depotOut ||
      !hasCoords(depotOut) ||
      at.getTime() < trip.plannedDepartAt.getTime() - DEPART_DEPOT_LEAD_MS
    ) {
      return result;
    }
    const d = haversineM(pos, depotOut);
    if (d <= depotOut.radiusM) return result;
    // Ra khỏi geofence kho lần đầu → running, dời ETA (giữ ETA gốc trong detail)
    result.trip = { status: 'running', actualDepartAt: at };
    patchStop(depotOut, { status: 'departed', actualDepartAt: at });
    emit('DEPARTED_DEPOT', depotOut.id, at, {
      distanceM: Math.round(d),
      plannedDepartAt: trip.plannedDepartAt,
      originalEta: trip.stops.map((s) => ({
        stopId: s.id,
        plannedArriveAt: s.plannedArriveAt,
        plannedDepartAt: s.plannedDepartAt,
      })),
    });
    result.effects.push({ kind: 'shiftEta', actualDepartAt: at });
    Object.assign(mem, emptyMemory());
    return result;
  }

  // ── Chuyến đang chạy ────────────────────────────────────────────
  const target = nextTarget(trip);
  if (!target) return result;
  if (mem.targetStopId !== target.id) {
    Object.assign(mem, emptyMemory(), { targetStopId: target.id });
  }
  let targetStatus = target.status;
  let insideTarget = false;

  if (pos && fresh) {
    const d = haversineM(pos, target as LatLng);
    insideTarget = d <= target.radiusM;

    if (target.kind === 'depot_in') {
      if (insideTarget) {
        // Vào geofence kho sau khi đã rời điểm cuối → xong chuyến
        result.trip = { status: 'done', actualReturnAt: at };
        patchStop(target, { status: 'arrived', actualArriveAt: at });
        emit('TRIP_DONE', null, at, { distanceM: Math.round(d) });
        Object.assign(mem, emptyMemory());
        return result;
      }
    } else if (target.status === 'pending') {
      if (insideTarget && pos.speed < GPS_STOPPED_SPEED_KMH) {
        mem.insideTicks += 1;
        mem.insideSince ??= at;
      } else {
        mem.insideTicks = 0;
        mem.insideSince = null;
      }
      if (mem.insideTicks >= ARRIVE_MIN_TICKS) {
        const arriveAt = mem.insideSince ?? at;
        patchStop(target, { status: 'arrived', actualArriveAt: arriveAt });
        targetStatus = 'arrived';
        emit('ARRIVED', target.id, arriveAt, {
          distanceM: Math.round(d),
          plannedArriveAt: target.plannedArriveAt,
        });
        if (
          target.plannedArriveAt &&
          target.plannedArriveAt.getTime() - arriveAt.getTime() >=
            EARLY_MIN * MIN
        ) {
          emit('EARLY', target.id, arriveAt, {
            earlyMin: minutesBetween(arriveAt, target.plannedArriveAt),
          });
        }
        mem.insideTicks = 0;
        mem.insideSince = null;
      }
    } else {
      // arrived → rời khi ra khỏi geofence + DEPART_EXTRA_M, hoặc đã vào geofence điểm kế tiếp và gần điểm đó
      // hơn (2 điểm sát nhau: xe không bao giờ ra xa đủ DEPART_EXTRA_M trước khi tới điểm sau)
      const after = stopAfter(trip, target);
      const dAfter = after ? haversineM(pos, after as LatLng) : Infinity;
      const handoff = !!after && dAfter <= after.radiusM && dAfter < d;
      if (d > target.radiusM + DEPART_EXTRA_M || handoff) {
        patchStop(target, { status: 'departed', actualDepartAt: at });
        targetStatus = 'departed';
        emit('DEPARTED', target.id, at, {
          distanceM: Math.round(d),
          ...(handoff ? { reason: 'next_stop' } : {}),
        });
        result.effects.push({
          kind: 'recomputeEta',
          from: { lat: pos.lat, lng: pos.lng },
          at,
        });
        Object.assign(mem, emptyMemory());
      }
    }

    // Lệch tuyến: chỉ khi đang trên đường tới điểm (chưa tới, ngoài geofence)
    if (targetStatus === 'pending' && !insideTarget && trip.route.length >= 2) {
      const off = distanceToPolylineM(pos, trip.route);
      mem.offRouteTicks = off > OFF_ROUTE_M ? mem.offRouteTicks + 1 : 0;
      if (
        mem.offRouteTicks >= OFF_ROUTE_MIN_TICKS &&
        emit('OFF_ROUTE', target.id, at, { distanceM: Math.round(off) })
      ) {
        result.effects.push({
          kind: 'recomputeEta',
          from: { lat: pos.lat, lng: pos.lng },
          at,
        });
      }
    }
  }

  // Theo giờ: trễ / ở lâu (chỉ điểm khách / chành)
  if (target.kind === 'customer' || target.kind === 'carrier') {
    if (targetStatus === 'pending' && target.plannedArriveAt) {
      const lateMin = (now.getTime() - target.plannedArriveAt.getTime()) / MIN;
      for (const threshold of DELAY_THRESHOLDS_MIN) {
        if (lateMin > threshold) {
          emit(`DELAY_${threshold}` as TripEventType, target.id, now, {
            lateMin: Math.floor(lateMin),
            plannedArriveAt: target.plannedArriveAt,
          });
        }
      }
    }
    const arrivedAt =
      result.stops.find((s) => s.id === target.id)?.patch.actualArriveAt ??
      target.actualArriveAt;
    if (
      targetStatus === 'arrived' &&
      arrivedAt &&
      now.getTime() - arrivedAt.getTime() >
        (target.dwellMin + DWELL_GRACE_MIN) * MIN
    ) {
      emit('DWELL_TOO_LONG', target.id, now, {
        dwellMin: minutesBetween(arrivedAt, now),
        plannedDwellMin: target.dwellMin,
      });
    }
  }

  // Tắt máy dọc đường (không tính lúc đang ở điểm) ≠ mất tín hiệu khi máy nổ
  if (pos) {
    if (pos.accStatus === 0) {
      if (targetStatus === 'pending' && !insideTarget) {
        emit('ACC_OFF', target.id, at, { lat: pos.lat, lng: pos.lng });
      }
    } else if (!fresh) {
      emit('OFFLINE', target.id, now, {
        lastSeenAt: pos.heartTime ?? pos.gpsTime,
      });
    }
  }

  return result;
}

/**
 * Báo đơn giao hàng (PackingSlip) cho hoá đơn / ký gửi → `deliveredAt` + DELIVERED.
 * `deliveredInvoiceIds/ConsignmentIds` = mọi id đã có báo đơn (gồm cả lần này) — đủ hết của điểm và điểm
 * còn `pending` thì coi như đã tới (`arrived`, actualArriveAt nếu null).
 */
export function applyDelivered(
  trip: TrackTrip,
  invoiceIds: number[],
  consignmentIds: number[],
  at: Date,
  deliveredInvoiceIds: Set<number> = new Set(invoiceIds),
  deliveredConsignmentIds: Set<number> = new Set(consignmentIds),
): TrackResult {
  const result: TrackResult = {
    trip: null,
    stops: [],
    events: [],
    effects: [],
    memory: emptyMemory(),
  };
  if (trip.status !== 'planned' && trip.status !== 'running') return result;
  const emitted = new Set(trip.emittedKeys);
  const inv = new Set(invoiceIds);
  const con = new Set(consignmentIds);

  for (const stop of trip.stops) {
    if (stop.kind !== 'customer' && stop.kind !== 'carrier') continue;
    const hitInvoices = stop.invoiceIds.filter((id) => inv.has(id));
    const hitConsignments = stop.consignmentIds.filter((id) => con.has(id));
    if (!hitInvoices.length && !hitConsignments.length) continue;

    const full =
      stop.invoiceIds.every((id) => deliveredInvoiceIds.has(id)) &&
      stop.consignmentIds.every((id) => deliveredConsignmentIds.has(id));
    const patch: StopPatch = {};
    if (!stop.deliveredAt) patch.deliveredAt = at;
    if (full && stop.status === 'pending') {
      patch.status = 'arrived';
      if (!stop.actualArriveAt) patch.actualArriveAt = at;
    }
    if (Object.keys(patch).length) {
      result.stops.push({ id: stop.id, prevStatus: stop.status, patch });
    }
    const key = dedupeKey(trip.id, stop.id, 'DELIVERED');
    if (!emitted.has(key)) {
      emitted.add(key);
      result.events.push({
        type: 'DELIVERED',
        stopId: stop.id,
        at,
        detail: {
          invoiceIds: hitInvoices,
          consignmentIds: hitConsignments,
          full,
        },
        dedupeKey: key,
      });
    }
  }
  return result;
}

/** Áp kết quả vào chuyến (bất biến) — dùng cho replay / test */
export function applyTrackResult(trip: TrackTrip, r: TrackResult): TrackTrip {
  const patches = new Map<number, StopPatch>();
  for (const s of r.stops) {
    patches.set(s.id, { ...patches.get(s.id), ...s.patch });
  }
  return {
    ...trip,
    ...(r.trip ?? {}),
    stops: trip.stops.map((s) =>
      patches.has(s.id) ? { ...s, ...patches.get(s.id) } : s,
    ),
    emittedKeys: [...trip.emittedKeys, ...r.events.map((e) => e.dedupeKey)],
  };
}

/** Dời giờ kế hoạch các điểm chưa xong theo giờ đi thật (xấp xỉ shiftEta, không tính lại hệ số giờ) — cho replay */
export function shiftPlannedTimes(
  trip: TrackTrip,
  actualDepartAt: Date,
): TrackTrip {
  const depot = trip.stops.find((s) => s.kind === 'depot_out');
  const base = depot?.plannedDepartAt ?? trip.plannedDepartAt;
  const delta = actualDepartAt.getTime() - base.getTime();
  const shift = (d: Date | null) => (d ? new Date(d.getTime() + delta) : d);
  return {
    ...trip,
    stops: trip.stops.map((s) =>
      s.kind === 'depot_out'
        ? { ...s, plannedDepartAt: actualDepartAt }
        : {
            ...s,
            plannedArriveAt: shift(s.plannedArriveAt),
            plannedDepartAt: shift(s.plannedDepartAt),
          },
    ),
  };
}

export type ReplayTick = TrackPosition & { now?: Date };

/**
 * Chạy tuần tự các tick (vd `vehicle_gps_ticks` của 1 xe trong ngày) → event theo thứ tự.
 * `now` mặc định = gpsTime. shiftEta áp xấp xỉ bằng shiftPlannedTimes; recomputeEta bỏ qua (cần TrackAsia).
 */
export function replay(
  trip: TrackTrip,
  ticks: ReplayTick[],
  applyEffect: (t: TrackTrip, e: TrackEffect) => TrackTrip = (t, e) =>
    e.kind === 'shiftEta' ? shiftPlannedTimes(t, e.actualDepartAt) : t,
): { events: TrackEvent[]; effects: TrackEffect[]; trip: TrackTrip } {
  let current = trip;
  let memory = emptyMemory();
  const events: TrackEvent[] = [];
  const effects: TrackEffect[] = [];
  for (const tick of ticks) {
    const now = tick.now ?? tick.gpsTime;
    const r = trackTick(current, tick, now, memory);
    memory = r.memory;
    current = applyTrackResult(current, r);
    for (const e of r.effects) current = applyEffect(current, e);
    events.push(...r.events);
    effects.push(...r.effects);
  }
  return { events, effects, trip: current };
}

/**
 * Chọn chuyến theo dõi đầy đủ cho 1 xe: mọi chuyến running; không có running → chuyến planned mới nhất đã tới
 * giờ đi − 60' (chuyến planned cũ bị bỏ quên không chặn chuyến mới). Chuyến còn lại chỉ xét theo giờ.
 */
export function pickTrackedTrips<
  T extends { id: number; status: string; plannedDepartAt: Date },
>(trips: T[], now: Date): { full: T[]; timeOnly: T[] } {
  const running = trips.filter((t) => t.status === 'running');
  if (running.length) {
    return {
      full: running,
      timeOnly: trips.filter((t) => !running.includes(t)),
    };
  }
  const due = trips
    .filter(
      (t) =>
        t.status === 'planned' &&
        t.plannedDepartAt.getTime() - DEPART_DEPOT_LEAD_MS <= now.getTime(),
    )
    .sort((a, b) => b.plannedDepartAt.getTime() - a.plannedDepartAt.getTime());
  const full = due.slice(0, 1);
  return { full, timeOnly: trips.filter((t) => !full.includes(t)) };
}
