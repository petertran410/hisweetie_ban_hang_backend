import {
  ARRIVE_MIN_TICKS,
  DELAY_THRESHOLDS_MIN,
  DEPART_EXTRA_M,
  DWELL_GRACE_MIN,
  EARLY_MIN,
  GPS_OFFLINE_AFTER_MS,
  GPS_STOPPED_SPEED_KMH,
  LONG_STOP_MIN_MS,
  LONG_STOP_RADIUS_M,
  OFF_LEG_COOLDOWN_MS,
  OFF_LEG_M,
  OFF_LEG_MIN_MS,
  OFF_ROUTE_M,
  OFF_ROUTE_MIN_TICKS,
  OUT_OF_ORDER_MIN_STAY_MS,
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
 * Xét điểm kế tiếp chưa xong; điểm `skipped`, có `flag` hoặc thiếu toạ độ bị bỏ qua. Xe đứng lâu ở một điểm
 * khác (đến sai thứ tự) → ghi nhận đã tới điểm đó + effect `reoptimize` (planner tối ưu lại các điểm còn lại).
 * Xe đứng ≥ 5 phút gần một điểm chưa tới (≤ 400 m, ngoài geofence) → cũng tính là đã tới. Xe chạy lệch hẳn chặng
 * đang đi (kể cả chặng về kho) → effect `reoptimizeFrom` (tính lại thứ tự / đường đi các điểm còn lại từ vị trí xe).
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
  /** Điểm khác điểm kế tiếp mà xe đang đứng trong geofence (đến sai thứ tự); đổi điểm → đếm lại */
  jumpStopId: number | null;
  jumpTicks: number;
  jumpSince: Date | null;
  /** Chuyến planned: đã thấy xe trong geofence kho (chuyến mới khi xe còn chuyến running — xem trackTick) */
  seenInDepot: boolean;
  /** Đứng yên liên tục từ lúc này (giờ GPS của tick đứng yên đầu tiên); xe chạy → null */
  standSince: Date | null;
  /** Số tick liên tiếp xe đang chạy mà cách đường chặng đang đi > OFF_LEG_M (tick đứng yên không tính) */
  offLegTicks: number;
  offLegSince: Date | null;
  /** Lần gần nhất yêu cầu tính lại vì lệch chặng cho điểm kế tiếp hiện tại (đổi điểm → reset) */
  offLegFiredAt: Date | null;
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
  | { kind: 'recomputeEta'; from: LatLng; at: Date }
  /** Xe đến `stopId` trong khi điểm dự kiến kế tiếp là `expectedStopId` → tối ưu lại các điểm chưa thực hiện */
  | {
      kind: 'reoptimize';
      stopId: number;
      expectedStopId: number | null;
      at: Date;
    }
  /** Xe chạy lệch hẳn chặng tới `expectedStopId` → tối ưu lại thứ tự các điểm chưa thực hiện từ vị trí `from` */
  | {
      kind: 'reoptimizeFrom';
      from: LatLng;
      expectedStopId: number;
      offLegM: number;
      at: Date;
    };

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
  jumpStopId: null,
  jumpTicks: 0,
  jumpSince: null,
  seenInDepot: false,
  standSince: null,
  offLegTicks: 0,
  offLegSince: null,
  offLegFiredAt: null,
});

export const dedupeKey = (
  tripId: number,
  stopId: number | null,
  type: TripEventType,
) => `${tripId}:${stopId ?? 'trip'}:${type}`;

const hasCoords = (s: TrackStop): s is TrackStop & LatLng =>
  s.lat != null && s.lng != null;

const onRoute = (s: TrackStop) =>
  s.kind !== 'depot_out' && !s.flag && hasCoords(s);

/**
 * Điểm xe đang xử lý: điểm đã tới mà chưa rời (xe đang ở đó, kể cả tới sai thứ tự), không có thì điểm chưa tới
 * đầu tiên theo seq. Bỏ depot_out, skipped, flag, thiếu toạ độ.
 */
export function nextTarget(trip: TrackTrip): TrackStop | null {
  const route = trip.stops.filter(onRoute);
  return (
    route.find((s) => s.status === 'arrived') ??
    route.find((s) => s.status === 'pending') ??
    null
  );
}

/** Điểm khách / chành dự kiến kế tiếp theo lộ trình hiện hành: điểm chưa tới đầu tiên theo seq */
export function expectedStop(trip: TrackTrip): TrackStop | null {
  return (
    trip.stops.find(
      (s) =>
        onRoute(s) &&
        (s.kind === 'customer' || s.kind === 'carrier') &&
        s.status === 'pending',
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

/** Điểm khách / chành chưa tới (khác `target`) gần nhất mà xe đang ở trong geofence */
function nearestOtherPending(
  trip: TrackTrip,
  target: TrackStop,
  pos: LatLng,
): { stop: TrackStop; distanceM: number } | null {
  let best: { stop: TrackStop; distanceM: number } | null = null;
  for (const s of trip.stops) {
    if (
      s === target ||
      s.status !== 'pending' ||
      (s.kind !== 'customer' && s.kind !== 'carrier') ||
      !onRoute(s)
    )
      continue;
    const d = haversineM(pos, s as LatLng);
    if (d <= s.radiusM && (!best || d < best.distanceM))
      best = { stop: s, distanceM: d };
  }
  return best;
}

/** Điểm gần `pos` nhất trong mọi điểm có toạ độ, không bị đánh dấu (kể cả kho, điểm đã giao) */
function nearestAnyStop(
  trip: TrackTrip,
  pos: LatLng,
): { stop: TrackStop; distanceM: number } | null {
  let best: { stop: TrackStop; distanceM: number } | null = null;
  for (const s of trip.stops) {
    if (s.flag || !hasCoords(s) || s.status === 'skipped') continue;
    const d = haversineM(pos, s);
    if (!best || d < best.distanceM) best = { stop: s, distanceM: d };
  }
  return best;
}

/** Chỉ số điểm polyline gần `p` nhất, xét từ `start` */
function nearestIndex(line: LatLng[], p: LatLng, start = 0) {
  let best = -1;
  let bestD = Infinity;
  for (let i = start; i < line.length; i++) {
    const d = haversineM(p, line[i]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return { index: best, distanceM: bestD };
}

/** Polyline kế hoạch phải đi qua sát điểm (waypoint Directions); xa hơn = polyline không khớp thứ tự hiện hành */
const LEG_SNAP_M = 300;

/**
 * Đoạn polyline kế hoạch của chặng đang đi: từ điểm vừa rời (giờ rời muộn nhất; chưa rời điểm nào thì kho) tới
 * `target`. Polyline không khớp (chưa có, thứ tự cũ) → [] (không xét lệch chặng).
 */
export function legPath(trip: TrackTrip, target: TrackStop): LatLng[] {
  if (trip.route.length < 2 || !hasCoords(target)) return [];
  const left = trip.stops
    .filter((s) => s.actualDepartAt && !s.flag && hasCoords(s))
    .sort(
      (a, b) => b.actualDepartAt!.getTime() - a.actualDepartAt!.getTime(),
    )[0];
  const from =
    left ?? trip.stops.find((s) => s.kind === 'depot_out' && hasCoords(s));
  if (!from || !hasCoords(from)) return [];
  const i = nearestIndex(trip.route, from);
  if (i.index < 0 || i.distanceM > LEG_SNAP_M) return [];
  const j = nearestIndex(trip.route, target, i.index + 1);
  if (j.index <= i.index || j.distanceM > LEG_SNAP_M) return [];
  return trip.route.slice(i.index, j.index + 1);
}

const minutesBetween = (a: Date, b: Date) =>
  Math.round((b.getTime() - a.getTime()) / MIN);

/**
 * Xử lý 1 tick cho 1 chuyến. `pos = null` → chỉ xét điều kiện theo giờ (STALE_PLAN, DELAY, DWELL).
 * `afterRunningTrip`: xe còn chuyến running khác — chuyến planned chỉ rời kho sau khi đã thấy xe trong kho (phiếu
 * loading lập lúc xe còn đang giao chuyến trước không làm chuyến mới "rời kho" ngay, đóng nhầm chuyến trước).
 */
export function trackTick(
  trip: TrackTrip,
  pos: TrackPosition | null,
  now: Date,
  memory: TrackMemory = emptyMemory(),
  opts: { afterRunningTrip?: boolean } = {},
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
    if (d <= depotOut.radiusM) mem.seenInDepot = true;
    if (opts.afterRunningTrip && !mem.seenInDepot) return result;
    // Điểm giao nằm trong geofence kho (khách sát kho): xe giao xong quay về mà không ra khỏi geofence kho →
    // coi như rời kho khi đã vào geofence điểm đó và gần điểm đó hơn kho
    const atStop =
      d <= depotOut.radiusM ? nearestOtherPending(trip, depotOut, pos) : null;
    if (d <= depotOut.radiusM && !(atStop && atStop.distanceM < d)) {
      return result;
    }
    // Ra khỏi geofence kho lần đầu → running, dời ETA (giữ ETA gốc trong detail)
    result.trip = { status: 'running', actualDepartAt: at };
    patchStop(depotOut, { status: 'departed', actualDepartAt: at });
    emit('DEPARTED_DEPOT', depotOut.id, at, {
      distanceM: Math.round(d),
      ...(atStop ? { reason: 'at_stop', stopId: atStop.stop.id } : {}),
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
  /** Đang trong geofence của điểm khác chưa tới (có thể đang giao sai thứ tự) */
  let atOtherStop = false;

  if (pos && fresh) {
    const d = haversineM(pos, target as LatLng);
    insideTarget = d <= target.radiusM;
    // Xe đỗ: thiết bị thường ngừng gửi toạ độ mới nhưng vẫn gửi tín hiệu sống → coi như còn đứng tới lúc đó
    const seenAt = new Date(
      Math.max(
        at.getTime(),
        Math.min((pos.heartTime ?? at).getTime(), now.getTime()),
      ),
    );
    if (pos.speed < GPS_STOPPED_SPEED_KMH) mem.standSince ??= at;
    else mem.standSince = null;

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

    // Đến sai thứ tự: đang trên đường tới điểm kế tiếp nhưng đứng yên trong geofence của điểm khác chưa tới
    if (targetStatus === 'pending' && !insideTarget) {
      const other = nearestOtherPending(trip, target, pos);
      atOtherStop = !!other;
      if (other && pos.speed < GPS_STOPPED_SPEED_KMH) {
        if (mem.jumpStopId !== other.stop.id) {
          mem.jumpStopId = other.stop.id;
          mem.jumpTicks = 0;
          mem.jumpSince = null;
        }
        mem.jumpTicks += 1;
        mem.jumpSince ??= at;
        if (
          mem.jumpTicks >= ARRIVE_MIN_TICKS &&
          seenAt.getTime() - mem.jumpSince.getTime() >= OUT_OF_ORDER_MIN_STAY_MS
        ) {
          const arriveAt = mem.jumpSince;
          patchStop(other.stop, {
            status: 'arrived',
            actualArriveAt: arriveAt,
          });
          emit('ARRIVED', other.stop.id, arriveAt, {
            distanceM: Math.round(other.distanceM),
            plannedArriveAt: other.stop.plannedArriveAt,
            outOfOrder: true,
            expectedStopId: target.id,
          });
          result.effects.push({
            kind: 'reoptimize',
            stopId: other.stop.id,
            expectedStopId: target.id,
            at: arriveAt,
          });
          // Điểm vừa tới thành điểm đang xử lý (nextTarget ưu tiên điểm arrived) → bỏ đếm của điểm cũ
          Object.assign(mem, emptyMemory(), { targetStopId: other.stop.id });
          return result;
        }
      } else if (!other) {
        mem.jumpStopId = null;
        mem.jumpTicks = 0;
        mem.jumpSince = null;
      }
    }

    // Đứng lâu gần một điểm chưa tới nhưng ngoài geofence (toạ độ khách lệch / xe đỗ xa cửa): điểm gần nhất (xét
    // mọi điểm, kể cả kho / điểm đã giao) là điểm khách / chành chưa tới trong LONG_STOP_RADIUS_M → đã tới điểm đó
    const onWay =
      targetStatus === 'pending' &&
      (target.kind === 'customer' || target.kind === 'carrier');
    if (
      onWay &&
      mem.standSince &&
      seenAt.getTime() - mem.standSince.getTime() >= LONG_STOP_MIN_MS
    ) {
      const near = nearestAnyStop(trip, pos);
      if (
        near &&
        near.distanceM <= LONG_STOP_RADIUS_M &&
        near.stop.status === 'pending' &&
        (near.stop.kind === 'customer' || near.stop.kind === 'carrier')
      ) {
        const arriveAt = mem.standSince;
        const stop = near.stop;
        patchStop(stop, { status: 'arrived', actualArriveAt: arriveAt });
        const outOfOrder = stop !== target;
        emit('ARRIVED', stop.id, arriveAt, {
          distanceM: Math.round(near.distanceM),
          plannedArriveAt: stop.plannedArriveAt,
          longStop: true,
          ...(outOfOrder
            ? { outOfOrder: true, expectedStopId: target.id }
            : {}),
        });
        if (outOfOrder) {
          result.effects.push({
            kind: 'reoptimize',
            stopId: stop.id,
            expectedStopId: target.id,
            at: arriveAt,
          });
          Object.assign(mem, emptyMemory(), { targetStopId: stop.id });
          return result;
        }
        targetStatus = 'arrived';
        mem.insideTicks = 0;
        mem.insideSince = null;
      }
    }

    // Lệch chặng: đang chạy trên đường tới điểm kế tiếp / về kho mà cách đường của chặng đó > OFF_LEG_M liên tục
    // OFF_LEG_MIN_MS (tick đứng yên không tính) → tính lại từ vị trí xe (thứ tự nếu cần + đường đi)
    if (
      (onWay || target.kind === 'depot_in') &&
      targetStatus === 'pending' &&
      !insideTarget &&
      !atOtherStop &&
      pos.speed >= GPS_STOPPED_SPEED_KMH
    ) {
      const leg = legPath(trip, target);
      if (leg.length >= 2) {
        const off = distanceToPolylineM(pos, leg);
        if (off > OFF_LEG_M) {
          mem.offLegTicks += 1;
          mem.offLegSince ??= at;
        } else {
          mem.offLegTicks = 0;
          mem.offLegSince = null;
        }
        if (
          mem.offLegSince &&
          mem.offLegTicks >= OFF_ROUTE_MIN_TICKS &&
          at.getTime() - mem.offLegSince.getTime() >= OFF_LEG_MIN_MS &&
          (!mem.offLegFiredAt ||
            at.getTime() - mem.offLegFiredAt.getTime() >= OFF_LEG_COOLDOWN_MS)
        ) {
          mem.offLegFiredAt = at;
          mem.offLegTicks = 0;
          mem.offLegSince = null;
          result.effects.push({
            kind: 'reoptimizeFrom',
            from: { lat: pos.lat, lng: pos.lng },
            expectedStopId: target.id,
            offLegM: Math.round(off),
            at,
          });
        }
      }
    }

    // Lệch tuyến: chỉ khi đang trên đường tới điểm (chưa tới, ngoài geofence; đang ở điểm khác không tính)
    if (
      targetStatus === 'pending' &&
      !insideTarget &&
      !atOtherStop &&
      trip.route.length >= 2
    ) {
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
      if (targetStatus === 'pending' && !insideTarget && !atOtherStop) {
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
 * còn `pending` thì coi như đã tới (`arrived`, actualArriveAt nếu null). Chuyến đã xong: chỉ ghi `deliveredAt`.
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
  if (
    trip.status !== 'planned' &&
    trip.status !== 'running' &&
    trip.status !== 'done'
  )
    return result;
  const emitted = new Set(trip.emittedKeys);
  const inv = new Set(invoiceIds);
  const con = new Set(consignmentIds);
  const expected = expectedStop(trip);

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
    // Chuyến đã xong (báo đơn nhập trễ): chỉ ghi giờ giao, không đổi trạng thái điểm
    if (full && stop.status === 'pending' && trip.status !== 'done') {
      patch.status = 'arrived';
      if (!stop.actualArriveAt) patch.actualArriveAt = at;
      // Xác nhận giao ở điểm khác điểm dự kiến kế tiếp khi xe đang chạy → tối ưu lại phần còn lại
      if (
        trip.status === 'running' &&
        expected &&
        expected.id !== stop.id &&
        !stop.flag &&
        hasCoords(stop)
      )
        result.effects.push({
          kind: 'reoptimize',
          stopId: stop.id,
          expectedStopId: expected.id,
          at: patch.actualArriveAt ?? stop.actualArriveAt ?? at,
        });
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
 * Chọn chuyến theo dõi đầy đủ cho 1 xe: mọi chuyến running + chuyến planned mới nhất đã tới giờ đi − 60' (chuyến
 * planned cũ bị bỏ quên không chặn chuyến mới). Có chuyến running thì chỉ lấy chuyến planned lập sau lúc chuyến
 * running cuối rời kho — chuyến cũ kẹt (mất GPS lúc giao, báo đơn nhập trễ) không chặn chuyến mới; chuyến mới rời
 * kho thì service đóng chuyến cũ (closeForNextTrip). Chuyến còn lại chỉ xét theo giờ.
 */
export function pickTrackedTrips<
  T extends {
    id: number;
    status: string;
    plannedDepartAt: Date;
    actualDepartAt?: Date | null;
  },
>(trips: T[], now: Date): { full: T[]; timeOnly: T[] } {
  const running = trips.filter((t) => t.status === 'running');
  const runningSince = Math.max(
    -Infinity,
    ...running.map((t) => (t.actualDepartAt ?? t.plannedDepartAt).getTime()),
  );
  const due = trips
    .filter(
      (t) =>
        t.status === 'planned' &&
        t.plannedDepartAt.getTime() - DEPART_DEPOT_LEAD_MS <= now.getTime() &&
        t.plannedDepartAt.getTime() > runningSince,
    )
    .sort((a, b) => b.plannedDepartAt.getTime() - a.plannedDepartAt.getTime());
  const full = [...running, ...due.slice(0, 1)];
  return { full, timeOnly: trips.filter((t) => !full.includes(t)) };
}

/**
 * Giờ xe vào geofence kho lần cuối (tick đầu của đợt ở trong kho cuối cùng) trong chuỗi tick theo thời gian
 * tăng dần; không có tick nào trong kho → null
 */
export function lastDepotArrival(
  ticks: (LatLng & { gpsTime: Date })[],
  depot: LatLng,
  radiusM: number,
): Date | null {
  let enteredAt: Date | null = null;
  let inside = false;
  for (const t of ticks) {
    const now = haversineM(t, depot) <= radiusM;
    if (now && !inside) enteredAt = t.gpsTime;
    inside = now;
  }
  return enteredAt;
}

/**
 * Chuyến mới của cùng xe rời kho khi chuyến này còn running → chuyến này đã kết thúc: done, về kho lúc
 * `returnAt`. Điểm chưa tới giữ nguyên (báo đơn nhập sau vẫn ghi deliveredAt — applyDelivered)
 */
export function closeForNextTrip(
  trip: TrackTrip,
  returnAt: Date,
  nextTripId: number,
): TrackResult {
  const result: TrackResult = {
    trip: null,
    stops: [],
    events: [],
    effects: [],
    memory: emptyMemory(),
  };
  if (trip.status !== 'running') return result;
  result.trip = { status: 'done', actualReturnAt: returnAt };
  const depotIn = trip.stops.find((s) => s.kind === 'depot_in');
  if (depotIn && depotIn.status === 'pending') {
    result.stops.push({
      id: depotIn.id,
      prevStatus: depotIn.status,
      patch: { status: 'arrived', actualArriveAt: returnAt },
    });
  }
  const key = dedupeKey(trip.id, null, 'TRIP_DONE');
  if (!trip.emittedKeys.includes(key)) {
    result.events.push({
      type: 'TRIP_DONE',
      stopId: null,
      at: returnAt,
      detail: { reason: 'next_trip', nextTripId },
      dedupeKey: key,
    });
  }
  return result;
}
