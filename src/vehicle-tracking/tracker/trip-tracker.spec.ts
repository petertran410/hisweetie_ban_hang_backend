import {
  applyDelivered,
  applyTrackResult,
  closeForNextTrip,
  dedupeKey,
  lastDepotArrival,
  pickTrackedTrips,
  replay,
  trackTick,
  type ReplayTick,
  type TrackStop,
  type TrackTrip,
} from './trip-tracker';

// 08:00 giờ VN
const T0 = new Date('2026-11-30T01:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

const DEPOT = { lat: 10.8, lng: 106.7 };
const C1 = { lat: 10.83, lng: 106.7 };
const C2 = { lat: 10.83, lng: 106.74 };

const stop = (
  p: Partial<TrackStop> & Pick<TrackStop, 'id' | 'seq' | 'kind'>,
): TrackStop => ({
  lat: null,
  lng: null,
  radiusM: 200,
  dwellMin: 15,
  flag: null,
  status: 'pending',
  plannedArriveAt: null,
  plannedDepartAt: null,
  actualArriveAt: null,
  actualDepartAt: null,
  deliveredAt: null,
  invoiceIds: [],
  consignmentIds: [],
  ...p,
});

/** Kho → C1 → (C3 skipped) → C2 → Kho; C4 chưa gắn chành (flag) xếp sau depot_in */
function makeTrip(over: Partial<TrackTrip> = {}): TrackTrip {
  return {
    id: 7,
    status: 'planned',
    plannedDepartAt: T0,
    actualDepartAt: null,
    actualReturnAt: null,
    emittedKeys: [],
    route: [DEPOT, C1, C2, DEPOT],
    stops: [
      stop({
        id: 1,
        seq: 0,
        kind: 'depot_out',
        ...DEPOT,
        radiusM: 500,
        plannedDepartAt: at(0),
      }),
      stop({
        id: 2,
        seq: 1,
        kind: 'customer',
        ...C1,
        plannedArriveAt: at(30),
        plannedDepartAt: at(45),
        invoiceIds: [11, 12],
      }),
      stop({
        id: 3,
        seq: 2,
        kind: 'customer',
        lat: 10.85,
        lng: 106.7,
        status: 'skipped',
        plannedArriveAt: at(55),
      }),
      stop({
        id: 4,
        seq: 3,
        kind: 'carrier',
        ...C2,
        plannedArriveAt: at(70),
        plannedDepartAt: at(85),
        invoiceIds: [13],
      }),
      stop({
        id: 5,
        seq: 4,
        kind: 'depot_in',
        ...DEPOT,
        radiusM: 500,
        plannedArriveAt: at(100),
      }),
      stop({
        id: 6,
        seq: 5,
        kind: 'customer',
        flag: 'no_carrier',
        invoiceIds: [14],
      }),
    ],
    ...over,
  };
}

const tick = (
  min: number,
  lat: number,
  lng: number,
  speed = 30,
  accStatus: number | null = 1,
): ReplayTick => ({
  lat,
  lng,
  speed,
  accStatus,
  gpsTime: at(min),
  heartTime: at(min),
});

/** Chuyến đã rời kho (ETA đã dời theo giờ đi thật = T0) */
const runningTrip = (over: Partial<TrackTrip> = {}) => {
  const t = makeTrip({ status: 'running', actualDepartAt: T0, ...over });
  t.stops[0] = { ...t.stops[0], status: 'departed', actualDepartAt: T0 };
  return t;
};

describe('trip-tracker — kịch bản 1 chuyến (replay)', () => {
  const ticks: ReplayTick[] = [
    tick(5, DEPOT.lat, DEPOT.lng, 0), // còn trong kho
    tick(20, 10.81, 106.7), // ra khỏi kho → DEPARTED_DEPOT, ETA dời +20'
    tick(30, 10.82, 106.7),
    tick(35, 10.8301, 106.7, 2), // vào geofence C1, tick 1
    tick(36, 10.8301, 106.7, 0), // tick 2 → ARRIVED (lúc 35)
    tick(37, 10.8301, 106.7, 0, 0), // tắt máy tại điểm → không ACC_OFF
    tick(80, 10.8301, 106.7, 0), // ở 45' > 15 + 20 → DWELL_TOO_LONG
    tick(81, 10.8301, 106.7, 0),
    tick(85, 10.83, 106.705), // cách ~550 m > 200 + 300 → DEPARTED
    tick(90, 10.86, 106.72), // lệch tuyến ~3,3 km
    tick(91, 10.86, 106.72),
    tick(92, 10.86, 106.72), // tick 3 → OFF_ROUTE
    tick(93, 10.86, 106.72),
    tick(101, 10.86, 106.72), // C2 dự kiến 90 (đã dời) → trễ 11' → DELAY_10
    tick(102, 10.86, 106.72),
    tick(112, 10.86, 106.72), // trễ 22' → DELAY_20
    tick(115, 10.8301, 106.74, 0),
    tick(116, 10.8301, 106.74, 0), // ARRIVED C2
    tick(130, 10.836, 106.74), // DEPARTED C2 (~660 m)
    tick(140, 10.82, 106.72, 0, 0), // tắt máy dọc đường → ACC_OFF
    tick(141, 10.82, 106.72, 0, 0),
    tick(150, 10.8005, 106.7, 10), // về kho → TRIP_DONE
    tick(155, 10.8005, 106.7, 0),
  ];

  const { events, effects, trip } = replay(makeTrip(), ticks);

  it('event đúng thứ tự, không trùng', () => {
    expect(events.map((e) => `${e.type}@${e.stopId ?? '-'}`)).toEqual([
      'DEPARTED_DEPOT@1',
      'ARRIVED@2',
      'DWELL_TOO_LONG@2',
      'DEPARTED@2',
      'OFF_ROUTE@4',
      'DELAY_10@4',
      'DELAY_20@4',
      'ARRIVED@4',
      'DEPARTED@4',
      'ACC_OFF@5',
      'TRIP_DONE@-',
    ]);
    expect(new Set(events.map((e) => e.dedupeKey)).size).toBe(events.length);
    expect(events[0].dedupeKey).toBe('7:1:DEPARTED_DEPOT');
    expect(events[events.length - 1].dedupeKey).toBe('7:trip:TRIP_DONE');
  });

  it('rời kho → running, actualDepartAt, yêu cầu shiftEta; giữ ETA gốc trong detail', () => {
    expect(effects[0]).toEqual({ kind: 'shiftEta', actualDepartAt: at(20) });
    expect(trip.actualDepartAt).toEqual(at(20));
    const originalEta = events[0].detail.originalEta as {
      stopId: number;
      plannedArriveAt: Date;
    }[];
    expect(originalEta.find((e) => e.stopId === 2)?.plannedArriveAt).toEqual(
      at(30),
    );
  });

  it('DEPARTED và OFF_ROUTE yêu cầu recomputeEta từ vị trí hiện tại', () => {
    expect(effects.filter((e) => e.kind === 'recomputeEta')).toEqual([
      { kind: 'recomputeEta', from: { lat: 10.83, lng: 106.705 }, at: at(85) },
      { kind: 'recomputeEta', from: { lat: 10.86, lng: 106.72 }, at: at(92) },
      { kind: 'recomputeEta', from: { lat: 10.836, lng: 106.74 }, at: at(130) },
    ]);
  });

  it("ARRIVED lấy giờ tick đầu trong geofence; không EARLY khi sớm < 30'", () => {
    const c1 = trip.stops.find((s) => s.id === 2)!;
    expect(c1.actualArriveAt).toEqual(at(35));
    expect(c1.actualDepartAt).toEqual(at(85));
    expect(c1.status).toBe('departed');
    expect(events.some((e) => e.type === 'EARLY')).toBe(false);
  });

  it('kết thúc: done + actualReturnAt; điểm skipped / flag không bị đụng', () => {
    expect(trip.status).toBe('done');
    expect(trip.actualReturnAt).toEqual(at(150));
    const pick = (s?: TrackStop) =>
      s && [s.status, s.actualArriveAt, s.actualDepartAt, s.deliveredAt];
    expect(pick(trip.stops.find((s) => s.id === 3))).toEqual([
      'skipped',
      null,
      null,
      null,
    ]);
    expect(pick(trip.stops.find((s) => s.id === 6))).toEqual([
      'pending',
      null,
      null,
      null,
    ]);
    expect(events.some((e) => e.stopId === 3 || e.stopId === 6)).toBe(false);
  });

  it('chuyến xong → tick sau không làm gì', () => {
    const r = trackTick(trip, tick(200, 10.9, 106.9), at(200));
    expect(r.events).toEqual([]);
    expect(r.trip).toBeNull();
  });
});

describe('trip-tracker — quy tắc riêng', () => {
  it("chưa tới giờ đi − 60' thì ra khỏi kho không tính DEPARTED_DEPOT", () => {
    const r = trackTick(makeTrip(), tick(-90, 10.81, 106.7), at(-90));
    expect(r.events).toEqual([]);
    expect(r.trip).toBeNull();
  });

  it('STALE_PLAN: planned quá 12h chưa rời kho — chỉ 1 lần, không tự huỷ', () => {
    const trip = makeTrip();
    const r1 = trackTick(
      trip,
      tick(13 * 60, DEPOT.lat, DEPOT.lng, 0),
      at(13 * 60),
    );
    expect(r1.events.map((e) => e.type)).toEqual(['STALE_PLAN']);
    expect(r1.trip).toBeNull();
    const r2 = trackTick(applyTrackResult(trip, r1), null, at(13 * 60 + 1));
    expect(r2.events).toEqual([]);
  });

  it('DELAY_10 chỉ 1 lần; chuyến planned không báo trễ', () => {
    expect(trackTick(makeTrip(), null, at(45)).events).toEqual([]);

    let trip = runningTrip();
    const r1 = trackTick(trip, null, at(41));
    expect(r1.events.map((e) => e.type)).toEqual(['DELAY_10']);
    trip = applyTrackResult(trip, r1);
    expect(trackTick(trip, null, at(42)).events).toEqual([]);
    const r3 = trackTick(trip, null, at(51));
    expect(r3.events.map((e) => e.dedupeKey)).toEqual(['7:2:DELAY_20']);
  });

  it('DELAY: dedupe theo key đã có trong DB (sau restart)', () => {
    const trip = runningTrip({ emittedKeys: [dedupeKey(7, 2, 'DELAY_10')] });
    expect(trackTick(trip, null, at(45)).events).toEqual([]);
  });

  it('nhảy cóc qua nhiều ngưỡng → phát đủ các ngưỡng đã vượt', () => {
    const r = trackTick(runningTrip(), null, at(65));
    expect(r.events.map((e) => e.type)).toEqual([
      'DELAY_10',
      'DELAY_20',
      'DELAY_30',
    ]);
  });

  it("EARLY khi tới sớm ≥ 30'", () => {
    const trip = runningTrip();
    trip.stops[1] = { ...trip.stops[1], plannedArriveAt: at(60) };
    const { events } = replay(trip, [
      tick(25, 10.8301, 106.7, 0),
      tick(26, 10.8301, 106.7, 0),
    ]);
    expect(events.map((e) => e.type)).toEqual(['ARRIVED', 'EARLY']);
    expect(events[1].detail.earlyMin).toBe(35);
  });

  it('2 điểm sát nhau (180 m): sang đứng ở điểm sau → rời điểm trước, tới điểm sau; không DWELL nhầm điểm trước', () => {
    // C1b cách C1 ~180 m về phía Bắc (trong geofence 200 m của nhau)
    const C1b = { lat: 10.83162, lng: 106.7 };
    const trip = runningTrip();
    trip.stops[3] = {
      ...trip.stops[3],
      kind: 'customer',
      ...C1b,
      plannedArriveAt: at(50),
    };
    const { events } = replay(trip, [
      tick(28, C1.lat, C1.lng, 0),
      tick(29, C1.lat, C1.lng, 0), // tới C1
      tick(40, C1.lat, C1.lng, 0), // còn ở C1 (gần C1 hơn) → chưa rời
      tick(41, C1b.lat, C1b.lng, 5), // sang C1b → rời C1
      tick(42, C1b.lat, C1b.lng, 0),
      tick(43, C1b.lat, C1b.lng, 0), // tới C1b
      tick(100, C1b.lat, C1b.lng, 0), // ở C1b lâu → DWELL của C1b, không phải C1
    ]);
    const seq = events.map((e) => `${e.type}:${e.stopId}`);
    expect(seq).toEqual([
      'ARRIVED:2',
      'DEPARTED:2',
      'ARRIVED:4',
      'DWELL_TOO_LONG:4',
    ]);
    expect(events[1].at).toEqual(at(41));
  });

  it('ARRIVED cần đủ ARRIVE_MIN_TICKS tick liên tiếp đứng yên trong geofence', () => {
    const { events } = replay(runningTrip(), [
      tick(25, 10.8301, 106.7, 0),
      tick(26, 10.8301, 106.7, 20), // còn chạy → đếm lại
      tick(27, 10.8301, 106.7, 0),
    ]);
    expect(events).toEqual([]);
  });

  it('điểm skipped bị bỏ qua: đứng ở điểm skipped không ARRIVED', () => {
    const trip = runningTrip();
    trip.stops[1] = {
      ...trip.stops[1],
      status: 'departed',
      actualDepartAt: at(20),
    };
    const { events } = replay(trip, [
      tick(30, 10.85, 106.7, 0),
      tick(31, 10.85, 106.7, 0),
    ]);
    expect(events.some((e) => e.stopId === 3)).toBe(false);
  });

  it('ACC_OFF: tắt máy dọc đường (kể cả heartTime cũ) — không phải OFFLINE', () => {
    const p = { ...tick(25, 10.815, 106.7, 0, 0), heartTime: at(5) };
    const r = trackTick(runningTrip(), p, at(25));
    expect(r.events.map((e) => e.type)).toEqual(['ACC_OFF']);
  });

  it('ACC_OFF không phát khi tắt máy trong geofence điểm', () => {
    const r = trackTick(runningTrip(), tick(25, 10.8301, 106.7, 0, 0), at(25));
    expect(r.events).toEqual([]);
  });

  it("OFFLINE: máy nổ mà heartTime cũ > 15' → không xét geofence", () => {
    const p = { ...tick(5, 10.8301, 106.7, 0, 1), heartTime: at(5) };
    const r1 = trackTick(runningTrip(), p, at(25));
    expect(r1.events.map((e) => e.type)).toEqual(['OFFLINE']);
    const r2 = trackTick(
      applyTrackResult(runningTrip(), r1),
      p,
      at(26),
      r1.memory,
    );
    expect(r2.events).toEqual([]);
    expect(r2.stops).toEqual([]);
  });

  it('pickTrackedTrips: running ưu tiên; không có → planned mới nhất đã tới giờ', () => {
    const a = { id: 1, status: 'planned', plannedDepartAt: at(-24 * 60) };
    const b = { id: 2, status: 'planned', plannedDepartAt: at(0) };
    const c = { id: 3, status: 'planned', plannedDepartAt: at(300) };
    expect(pickTrackedTrips([a, b, c], at(10))).toEqual({
      full: [b],
      timeOnly: [a, c],
    });
    // Có running: chỉ thêm chuyến planned lập sau lúc chuyến running rời kho
    const r = {
      id: 4,
      status: 'running',
      plannedDepartAt: at(-60),
      actualDepartAt: at(-30),
    };
    expect(pickTrackedTrips([a, b, r], at(10))).toEqual({
      full: [r, b],
      timeOnly: [a],
    });
    const early = { id: 5, status: 'planned', plannedDepartAt: at(-40) };
    expect(pickTrackedTrips([early, r], at(10))).toEqual({
      full: [r],
      timeOnly: [early],
    });
  });

  it('xe còn chuyến running: chuyến mới chỉ rời kho sau khi đã thấy xe trong kho', () => {
    const opts = { afterRunningTrip: true };
    // Phiếu loading lập lúc xe còn đang giao chuyến trước (ngoài kho) → chưa rời kho
    const r1 = trackTick(
      makeTrip(),
      tick(5, 10.83, 106.7),
      at(5),
      undefined,
      opts,
    );
    expect(r1.trip).toBeNull();
    // Xe về kho → rồi ra khỏi kho → rời kho
    const r2 = trackTick(
      makeTrip(),
      tick(30, 10.8, 106.7, 0),
      at(30),
      r1.memory,
      opts,
    );
    expect(r2.trip).toBeNull();
    const r3 = trackTick(
      makeTrip(),
      tick(40, 10.81, 106.7),
      at(40),
      r2.memory,
      opts,
    );
    expect(r3.trip).toEqual({ status: 'running', actualDepartAt: at(40) });
  });

  it('lastDepotArrival: tick đầu của đợt ở trong kho cuối cùng; không vào kho → null', () => {
    const p = (min: number, lat: number) => ({
      lat,
      lng: 106.7,
      gpsTime: at(min),
    });
    const ticks = [
      p(0, 10.81), // ngoài kho (~1.1 km)
      p(5, 10.801), // vào kho
      p(6, 10.8),
      p(10, 10.82), // đi tiếp
      p(20, 10.802), // vào kho lần cuối
      p(25, 10.8),
    ];
    expect(lastDepotArrival(ticks, DEPOT, 500)).toEqual(at(20));
    expect(lastDepotArrival([p(0, 10.81), p(5, 10.9)], DEPOT, 500)).toBeNull();
  });

  it('closeForNextTrip: chuyến running → done + về kho lúc returnAt; điểm chưa tới giữ nguyên', () => {
    const r = closeForNextTrip(runningTrip(), at(90), 8);
    expect(r.trip).toEqual({ status: 'done', actualReturnAt: at(90) });
    expect(r.stops).toEqual([
      {
        id: 5,
        prevStatus: 'pending',
        patch: { status: 'arrived', actualArriveAt: at(90) },
      },
    ]);
    expect(r.events).toEqual([
      {
        type: 'TRIP_DONE',
        stopId: null,
        at: at(90),
        detail: { reason: 'next_trip', nextTripId: 8 },
        dedupeKey: '7:trip:TRIP_DONE',
      },
    ]);
    expect(closeForNextTrip(makeTrip(), at(90), 8).trip).toBeNull();
  });
});

describe('applyDelivered', () => {
  it('chuyến đã xong (báo đơn nhập trễ) → chỉ ghi giờ giao + DELIVERED, không đổi trạng thái điểm', () => {
    const trip = runningTrip({ status: 'done', actualReturnAt: at(90) });
    const r = applyDelivered(trip, [11, 12], [], at(120));
    expect(r.stops).toEqual([
      { id: 2, prevStatus: 'pending', patch: { deliveredAt: at(120) } },
    ]);
    expect(r.events.map((e) => [e.type, e.stopId, e.detail.full])).toEqual([
      ['DELIVERED', 2, true],
    ]);
    expect(r.effects).toEqual([]);
  });

  it('giao 1 phần → deliveredAt + DELIVERED; giao đủ → arrived, không lặp event', () => {
    let trip = runningTrip();
    const r1 = applyDelivered(trip, [11], [], at(40));
    expect(r1.events.map((e) => [e.type, e.stopId, e.detail.full])).toEqual([
      ['DELIVERED', 2, false],
    ]);
    expect(r1.stops).toEqual([
      { id: 2, prevStatus: 'pending', patch: { deliveredAt: at(40) } },
    ]);
    trip = applyTrackResult(trip, r1);

    const r2 = applyDelivered(trip, [12], [], at(42), new Set([11, 12]));
    expect(r2.events).toEqual([]);
    expect(r2.stops).toEqual([
      {
        id: 2,
        prevStatus: 'pending',
        patch: { status: 'arrived', actualArriveAt: at(42) },
      },
    ]);
  });

  it('điểm đã arrived: chỉ ghi deliveredAt, giữ actualArriveAt', () => {
    const trip = runningTrip();
    trip.stops[3] = {
      ...trip.stops[3],
      status: 'arrived',
      actualArriveAt: at(70),
    };
    const r = applyDelivered(trip, [13], [], at(75));
    expect(r.stops).toEqual([
      { id: 4, prevStatus: 'arrived', patch: { deliveredAt: at(75) } },
    ]);
    expect(r.events[0].dedupeKey).toBe('7:4:DELIVERED');
  });

  it('hoá đơn không thuộc chuyến / chuyến đã huỷ → không làm gì', () => {
    expect(applyDelivered(runningTrip(), [99], [], at(40)).events).toEqual([]);
    expect(
      applyDelivered(makeTrip({ status: 'cancelled' }), [11, 12], [], at(40))
        .stops,
    ).toEqual([]);
  });
});

describe('trip-tracker — đến sai thứ tự (tối ưu lại lộ trình)', () => {
  const C2_IN = { lat: C2.lat + 0.0005, lng: C2.lng }; // ~55 m từ C2, trong geofence 200 m

  it("đứng ≥ 3' ở điểm khác điểm dự kiến → ARRIVED điểm đó + reoptimize; điểm dự kiến vẫn chờ", () => {
    const early = replay(runningTrip(), [
      tick(10, C2_IN.lat, C2_IN.lng, 0),
      tick(11, C2_IN.lat, C2_IN.lng, 0),
      tick(12, C2_IN.lat, C2_IN.lng, 0), // mới 2'
    ]);
    expect(early.events).toEqual([]);
    expect(early.effects).toEqual([]);

    const r = replay(runningTrip(), [
      tick(10, C2_IN.lat, C2_IN.lng, 0),
      tick(11, C2_IN.lat, C2_IN.lng, 0),
      tick(13, C2_IN.lat, C2_IN.lng, 0), // 3'
    ]);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({
      type: 'ARRIVED',
      stopId: 4,
      at: at(10),
      detail: expect.objectContaining({ outOfOrder: true, expectedStopId: 2 }),
    });
    expect(r.effects).toEqual([
      { kind: 'reoptimize', stopId: 4, expectedStopId: 2, at: at(10) },
    ]);
    const s4 = r.trip.stops.find((s) => s.id === 4)!;
    const s2 = r.trip.stops.find((s) => s.id === 2)!;
    expect(s4).toMatchObject({ status: 'arrived', actualArriveAt: at(10) });
    // Không tự hoàn thành / bỏ qua điểm nào
    expect(s4.deliveredAt).toBeNull();
    expect(s2.status).toBe('pending');
    expect(r.trip.stops.find((s) => s.id === 3)!.status).toBe('skipped');
  });

  it('sau khi tới sai thứ tự: điểm đó thành điểm đang xử lý → rời điểm bắt được', () => {
    const r = replay(runningTrip(), [
      tick(10, C2_IN.lat, C2_IN.lng, 0),
      tick(11, C2_IN.lat, C2_IN.lng, 0),
      tick(13, C2_IN.lat, C2_IN.lng, 0),
      tick(30, C2.lat, C2.lng - 0.01), // ~1,1 km khỏi C2
    ]);
    expect(r.events.map((e) => [e.type, e.stopId])).toEqual([
      ['ARRIVED', 4],
      ['DEPARTED', 4],
    ]);
    expect(r.trip.stops.find((s) => s.id === 2)!.status).toBe('pending');
  });

  it('chỉ đi ngang (không đứng yên) điểm khác → không ghi nhận, không tối ưu lại', () => {
    const r = replay(runningTrip(), [
      tick(10, C2_IN.lat, C2_IN.lng, 30),
      tick(12, C2_IN.lat, C2_IN.lng, 25),
      tick(14, C2_IN.lat, C2_IN.lng, 30),
      tick(16, C2_IN.lat, C2_IN.lng, 30),
    ]);
    expect(r.events).toEqual([]);
    expect(r.effects).toEqual([]);
  });

  it('tắt máy khi đang ở điểm khác → không ACC_OFF cho điểm dự kiến', () => {
    const r = replay(runningTrip(), [tick(10, C2_IN.lat, C2_IN.lng, 0, 0)]);
    expect(r.events.some((e) => e.type === 'ACC_OFF')).toBe(false);
  });

  it('tới đúng điểm dự kiến → không tối ưu lại', () => {
    const r = replay(runningTrip(), [
      tick(35, 10.8301, 106.7, 0),
      tick(36, 10.8301, 106.7, 0),
    ]);
    expect(r.events.map((e) => [e.type, e.stopId])).toEqual([['ARRIVED', 2]]);
    expect(r.effects).toEqual([]);
  });

  it('mỗi điểm chỉ tối ưu lại 1 lần (dedupe theo ARRIVED đã ghi)', () => {
    const trip = runningTrip({ emittedKeys: [dedupeKey(7, 4, 'ARRIVED')] });
    trip.stops[3] = {
      ...trip.stops[3],
      status: 'arrived',
      actualArriveAt: at(10),
    };
    const r = replay(trip, [tick(20, C2_IN.lat, C2_IN.lng, 0)]);
    expect(r.effects).toEqual([]);
  });

  it('báo đơn giao đủ ở điểm không phải điểm dự kiến (chuyến đang chạy) → reoptimize', () => {
    const r = applyDelivered(runningTrip(), [13], [], at(40));
    expect(r.stops).toEqual([
      expect.objectContaining({
        id: 4,
        patch: expect.objectContaining({ status: 'arrived' }),
      }),
    ]);
    expect(r.effects).toEqual([
      { kind: 'reoptimize', stopId: 4, expectedStopId: 2, at: at(40) },
    ]);
    // Điểm dự kiến / chuyến chưa chạy → không
    expect(applyDelivered(runningTrip(), [11, 12], [], at(40)).effects).toEqual(
      [],
    );
    expect(applyDelivered(makeTrip(), [13], [], at(40)).effects).toEqual([]);
  });
});

describe('trip-tracker — điểm giao nằm trong geofence kho', () => {
  // Toạ độ thật chuyến 41 (2/12): khách cách kho 223 m, geofence kho 500 m — xe giao rồi về mà không ra khỏi 500 m
  const KHO = { lat: 10.77125346830817, lng: 106.6226569819384 };
  const KHACH = { lat: 10.769607, lng: 106.623828 };
  const nearTrip = (): TrackTrip => ({
    id: 41,
    status: 'planned',
    plannedDepartAt: T0,
    actualDepartAt: null,
    actualReturnAt: null,
    emittedKeys: [],
    route: [KHO, KHACH, KHO],
    stops: [
      stop({ id: 1, seq: 0, kind: 'depot_out', ...KHO, radiusM: 500 }),
      stop({ id: 2, seq: 1, kind: 'customer', ...KHACH, radiusM: 200 }),
      stop({ id: 3, seq: 2, kind: 'depot_in', ...KHO, radiusM: 500 }),
    ],
  });

  it('vào geofence điểm khách (gần điểm hơn kho) → rời kho; giao xong về kho → xong chuyến', () => {
    const { events, trip } = replay(nearTrip(), [
      tick(0, 10.77104, 106.62261, 0), // đỗ ở kho (~26 m)
      tick(8, 10.76946, 106.62375, 9), // vào điểm khách (~19 m), cách kho ~214 m
      tick(9, 10.76946, 106.62375, 0),
      tick(10, 10.76946, 106.62375, 0),
      tick(40, 10.7714, 106.62283, 7), // về kho (~29 m)
      tick(41, 10.7714, 106.62283, 0),
    ]);
    expect(events.map((e) => `${e.type}@${e.stopId ?? '-'}`)).toEqual([
      'DEPARTED_DEPOT@1',
      'ARRIVED@2',
      'DEPARTED@2',
      'TRIP_DONE@-',
    ]);
    expect(events[0].detail).toMatchObject({ reason: 'at_stop', stopId: 2 });
    expect(trip.status).toBe('done');
    expect(trip.actualDepartAt).toEqual(at(8));
    expect(trip.actualReturnAt).toEqual(at(41));
  });

  it('đỗ ở kho nhưng vẫn lọt geofence điểm khách (gần kho hơn) → chưa rời kho', () => {
    // ~196 m tới khách (< 200) nhưng chỉ ~30 m tới kho
    const r = trackTick(nearTrip(), tick(0, 10.77098, 106.62269, 0), at(0));
    expect(r.trip).toBeNull();
    expect(r.events).toEqual([]);
  });
});

describe('trip-tracker — đứng lâu gần điểm (ngoài geofence)', () => {
  // ~310 m phía Nam C1 (ngoài geofence 200 m)
  const NEAR_C1 = { lat: C1.lat - 0.0028, lng: C1.lng };
  // ~300 m phía Nam C2
  const NEAR_C2 = { lat: C2.lat - 0.0027, lng: C2.lng };

  it("đứng ≥ 5' trong 400 m quanh điểm kế tiếp → ARRIVED (giờ bắt đầu đứng); 4' thì chưa", () => {
    const early = replay(runningTrip(), [
      tick(30, NEAR_C1.lat, NEAR_C1.lng, 0),
      tick(34, NEAR_C1.lat, NEAR_C1.lng, 0),
    ]);
    expect(early.events).toEqual([]);

    const r = replay(runningTrip(), [
      tick(30, NEAR_C1.lat, NEAR_C1.lng, 0),
      tick(35, NEAR_C1.lat, NEAR_C1.lng, 0),
    ]);
    expect(r.events).toEqual([
      expect.objectContaining({
        type: 'ARRIVED',
        stopId: 2,
        at: at(30),
        detail: expect.objectContaining({ longStop: true }),
      }),
    ]);
    expect(r.effects).toEqual([]);
    expect(r.trip.stops.find((s) => s.id === 2)).toMatchObject({
      status: 'arrived',
      actualArriveAt: at(30),
    });
  });

  it('xe nhích (≥ 5 km/h) giữa chừng → đếm lại từ lúc đứng lại', () => {
    const r = replay(runningTrip(), [
      tick(30, NEAR_C1.lat, NEAR_C1.lng, 0),
      tick(32, NEAR_C1.lat, NEAR_C1.lng, 8),
      tick(33, NEAR_C1.lat, NEAR_C1.lng, 0),
      tick(36, NEAR_C1.lat, NEAR_C1.lng, 0), // mới 3' từ 33
    ]);
    expect(r.events).toEqual([]);
  });

  it('thiết bị ngừng gửi toạ độ khi đỗ nhưng còn tín hiệu sống → vẫn tính thời gian đứng', () => {
    const parked = (min: number) => ({
      ...tick(30, NEAR_C1.lat, NEAR_C1.lng, 0),
      heartTime: at(min),
      now: at(min),
    });
    const r = replay(runningTrip(), [parked(30), parked(33), parked(36)]);
    expect(r.events.map((e) => [e.type, e.stopId, e.at])).toEqual([
      ['ARRIVED', 2, at(30)],
    ]);
  });

  it("đứng ≥ 5' gần điểm khác (không phải điểm kế tiếp) → ARRIVED sai thứ tự + reoptimize", () => {
    const r = replay(runningTrip(), [
      tick(10, NEAR_C2.lat, NEAR_C2.lng, 0),
      tick(16, NEAR_C2.lat, NEAR_C2.lng, 0),
    ]);
    expect(r.events).toEqual([
      expect.objectContaining({
        type: 'ARRIVED',
        stopId: 4,
        at: at(10),
        detail: expect.objectContaining({
          longStop: true,
          outOfOrder: true,
          expectedStopId: 2,
        }),
      }),
    ]);
    expect(r.effects).toEqual([
      { kind: 'reoptimize', stopId: 4, expectedStopId: 2, at: at(10) },
    ]);
  });

  it('đứng lâu mà điểm gần nhất là điểm đã giao / kho → không ghi điểm khác', () => {
    // C2 cách C1 ~300 m; xe đứng sát C1 (đã giao) → C2 trong 400 m nhưng C1 gần hơn
    const trip = runningTrip();
    trip.stops[1] = {
      ...trip.stops[1],
      status: 'departed',
      actualArriveAt: at(30),
      actualDepartAt: at(45),
    };
    trip.stops[3] = { ...trip.stops[3], lat: C1.lat + 0.0027, lng: C1.lng };
    const r = replay(trip, [
      tick(50, C1.lat + 0.0001, C1.lng, 0),
      tick(58, C1.lat + 0.0001, C1.lng, 0),
    ]);
    expect(r.events).toEqual([]);
    // Đứng trong kho (kho gần nhất) → không ghi điểm khách cách 350 m
    const nearDepot = runningTrip();
    nearDepot.stops[1] = {
      ...nearDepot.stops[1],
      lat: DEPOT.lat + 0.0032,
      lng: DEPOT.lng,
    };
    const d = replay(nearDepot, [
      tick(50, DEPOT.lat + 0.0001, DEPOT.lng, 0),
      tick(58, DEPOT.lat + 0.0001, DEPOT.lng, 0),
    ]);
    expect(d.events.filter((e) => e.type === 'ARRIVED')).toEqual([]);
  });
});

describe('trip-tracker — lệch chặng → tối ưu lại từ vị trí xe', () => {
  // Chặng kho → C1 đi thẳng lên phía Bắc; xe chạy sang phía Đông ~2,2 km
  const EAST = { lat: 10.81, lng: 106.72 };

  it("chạy lệch > 300 m liên tục ≥ 2' → reoptimizeFrom; lệch tiếp thì tối đa 1 lần / 5'", () => {
    const r = replay(runningTrip(), [
      tick(10, EAST.lat, EAST.lng),
      tick(11, EAST.lat, EAST.lng + 0.001), // mới 1'
      tick(12, EAST.lat, EAST.lng + 0.002), // 2' → tính lại
      tick(13, EAST.lat, EAST.lng + 0.003),
      tick(14, EAST.lat, EAST.lng + 0.004),
      tick(15, EAST.lat, EAST.lng + 0.005), // còn trong 5' chờ
      tick(17, EAST.lat, EAST.lng + 0.006), // đủ 5' từ lần trước, lệch liên tục từ 13 → tính lại lần 2
    ]);
    const re = r.effects.filter((e) => e.kind === 'reoptimizeFrom');
    expect(re).toEqual([
      {
        kind: 'reoptimizeFrom',
        from: { lat: EAST.lat, lng: EAST.lng + 0.002 },
        expectedStopId: 2,
        offLegM: expect.any(Number),
        at: at(12),
      },
      expect.objectContaining({ expectedStopId: 2, at: at(17) }),
    ]);
  });

  it('chặng về kho (đã giao hết) đi đường khác → cũng tính lại từ vị trí xe', () => {
    const trip = runningTrip();
    trip.stops[1] = {
      ...trip.stops[1],
      status: 'departed',
      actualArriveAt: at(30),
      actualDepartAt: at(45),
    };
    trip.stops[3] = {
      ...trip.stops[3],
      status: 'departed',
      actualArriveAt: at(70),
      actualDepartAt: at(85),
    };
    // Chặng C2 → kho đi chéo xuống Tây Nam; xe chạy thẳng xuống Nam theo kinh độ C2 (~2 km lệch)
    const r = replay(trip, [
      tick(90, 10.81, 106.74),
      tick(91, 10.809, 106.74),
      tick(92, 10.808, 106.74),
    ]);
    expect(r.effects.filter((e) => e.kind === 'reoptimizeFrom')).toEqual([
      expect.objectContaining({ expectedStopId: 5, at: at(92) }),
    ]);
  });

  it('đứng yên ngoài chặng (đổ xăng, ăn trưa) không tính; quay lại chặng → đếm lại', () => {
    const standing = replay(runningTrip(), [
      tick(10, EAST.lat, EAST.lng, 0),
      tick(12, EAST.lat, EAST.lng, 0),
      tick(14, EAST.lat, EAST.lng, 0),
      tick(16, EAST.lat, EAST.lng, 0),
    ]);
    expect(standing.effects.filter((e) => e.kind === 'reoptimizeFrom')).toEqual(
      [],
    );
    const back = replay(runningTrip(), [
      tick(10, EAST.lat, EAST.lng),
      tick(11, EAST.lat, EAST.lng),
      tick(12, 10.81, 106.7001), // trên chặng
      tick(13, EAST.lat, EAST.lng),
      tick(14, EAST.lat, EAST.lng),
    ]);
    expect(back.effects.filter((e) => e.kind === 'reoptimizeFrom')).toEqual([]);
  });

  it('không có polyline / polyline không khớp thứ tự → không xét lệch chặng', () => {
    const r = replay(runningTrip({ route: [] }), [
      tick(10, EAST.lat, EAST.lng),
      tick(11, EAST.lat, EAST.lng),
      tick(12, EAST.lat, EAST.lng),
      tick(14, EAST.lat, EAST.lng),
    ]);
    expect(r.effects.filter((e) => e.kind === 'reoptimizeFrom')).toEqual([]);
  });
});

describe('trip-tracker — chuyến 140 (08/12): xe ghé Mr Quân trước, đỗ cách ~310 m', () => {
  const vn = (hms: string) => new Date(`2026-12-08T${hms}+07:00`);
  const KHO = { lat: 10.77125346830817, lng: 106.6226569819384 };
  const trip: TrackTrip = {
    id: 140,
    status: 'running',
    plannedDepartAt: vn('09:37:17'),
    actualDepartAt: vn('10:00:26'),
    actualReturnAt: null,
    emittedKeys: [],
    route: [],
    stops: [
      stop({
        id: 821,
        seq: 0,
        kind: 'depot_out',
        ...KHO,
        radiusM: 500,
        status: 'departed',
        actualDepartAt: vn('10:00:26'),
      }),
      stop({
        id: 822,
        seq: 1,
        kind: 'customer',
        lat: 10.800873,
        lng: 106.64749,
        plannedArriveAt: vn('10:14:06'),
      }), // Teayoo (dự kiến kế tiếp)
      stop({
        id: 823,
        seq: 2,
        kind: 'customer',
        lat: 10.79097,
        lng: 106.67327,
        plannedArriveAt: vn('10:36:54'),
      }), // Chuỗi Lá Trà Non
      stop({
        id: 824,
        seq: 3,
        kind: 'customer',
        lat: 10.785239,
        lng: 106.666285,
        plannedArriveAt: vn('10:58:00'),
      }), // Mr Quân
      stop({ id: 825, seq: 4, kind: 'depot_in', ...KHO, radiusM: 500 }),
    ],
  };
  const g = (
    hms: string,
    lat: number,
    lng: number,
    speed: number,
  ): ReplayTick => ({
    lat,
    lng,
    speed,
    accStatus: null,
    gpsTime: vn(hms),
    heartTime: vn(hms),
  });
  // GPS thật (vehicle_gps_ticks) 10:26 → 10:41
  const ticks = [
    g('10:26:46', 10.782834, 106.665074, 9),
    g('10:27:16', 10.782625, 106.665271, 8),
    g('10:27:29', 10.782567, 106.665433, 0),
    g('10:29:06', 10.782592, 106.665341, 8),
    g('10:29:16', 10.782607, 106.66533, 0),
    g('10:39:10', 10.782754, 106.665164, 0),
    g('10:39:47', 10.782889, 106.66512, 7),
    g('10:40:59', 10.785308, 106.666248, 0),
    g('10:41:44', 10.785514, 106.666305, 13),
  ];

  it("trước: không ghi nhận; nay: tới Mr Quân lúc 10:29:16 (đứng ~10' cách ~300 m) + tối ưu lại", () => {
    const r = replay(trip, ticks);
    expect(r.events.filter((e) => e.type === 'ARRIVED')).toEqual([
      expect.objectContaining({
        stopId: 824,
        at: vn('10:29:16'),
        detail: expect.objectContaining({
          longStop: true,
          outOfOrder: true,
          expectedStopId: 822,
        }),
      }),
    ]);
    expect(r.effects).toContainEqual({
      kind: 'reoptimize',
      stopId: 824,
      expectedStopId: 822,
      at: vn('10:29:16'),
    });
  });
});
