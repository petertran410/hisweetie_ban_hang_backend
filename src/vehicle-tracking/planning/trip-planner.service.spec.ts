import { DELIVERY_TRIP_CHANGED_EVENT } from '../vehicle-tracking.types';
import { TripPlannerService } from './trip-planner.service';

const DEPART = new Date('2026-11-30T03:00:00Z'); // 10:00 giờ VN

const customer = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Khách ${id}`,
  addresses: [
    {
      id: id * 100,
      address: `${id} Lê Lợi`,
      isDefault: true,
      wardName: 'Phường Bến Thành',
      districtName: 'Quận 1',
      cityName: 'Thành phố Hồ Chí Minh',
      newWardName: null,
      newCityName: null,
      latitude: 10.77 + id / 1000,
      longitude: 106.7,
      geocodePrecision: 'EXACT',
      geocodeProvider: 'trackasia',
    },
  ],
  ...extra,
});

function setup() {
  const trip = {
    id: 5,
    packingLoadingId: 9,
    branchId: 1,
    status: 'planned',
    plannedDepartAt: DEPART,
    actualDepartAt: null,
    routingProfile: 'truck',
    etaUpdatedAt: null as Date | null,
  };
  const rows = [
    {
      invoice: { id: 1, status: 6, delivery: null, customer: customer(1) },
      consignment: null,
    },
    // chọn giao chành nhưng chành không còn
    {
      invoice: {
        id: 2,
        status: 6,
        deliveryMode: 'carrier',
        deliveryCarrier: null,
        delivery: { oldCityName: 'Tỉnh Nghệ An', address: 'x' },
        customer: customer(2),
      },
      consignment: null,
    },
    // đã giao → bỏ
    {
      invoice: { id: 3, status: 7, delivery: null, customer: customer(3) },
      consignment: null,
    },
    // chưa có toạ độ → geocode + ghi ngược
    {
      invoice: null,
      consignment: {
        id: 4,
        status: 4,
        delivery: null,
        customer: customer(4, {
          addresses: [
            {
              ...customer(4).addresses[0],
              latitude: null,
              longitude: null,
              geocodePrecision: null,
              geocodeProvider: null,
            },
          ],
        }),
      },
    },
  ];
  const prisma: any = {
    deliveryTrip: {
      findUnique: jest.fn(async () => trip),
      update: jest.fn(async () => trip),
    },
    branch: {
      findUnique: jest.fn(async () => ({
        id: 1,
        name: 'Kho Sài Gòn',
        code: 'KHO_SG',
        address: 'Kho',
        latitude: 10.7712,
        longitude: 106.6228,
      })),
    },
    packingLoadingInvoice: { findMany: jest.fn(async () => rows) },
    customerAddress: { update: jest.fn(async () => ({})) },
    vehicleTrackingRuntime: { findUnique: jest.fn(async () => null) },
    deliveryTripStop: {
      deleteMany: jest.fn(async () => ({})),
      createMany: jest.fn(async () => ({})),
      update: jest.fn(async () => ({})),
      findMany: jest.fn(async () => []),
    },
    deliveryTripEvent: {
      findUnique: jest.fn(async () => null),
      createMany: jest.fn(async () => ({})),
    },
    deliveryTripRouteVersion: {
      count: jest.fn(async () => 0),
      createMany: jest.fn(async () => ({})),
      findFirst: jest.fn(async () => ({ version: 0 })),
      create: jest.fn(async () => ({})),
    },
    packingLoading: { findUnique: jest.fn(async () => ({ code: 'LD0001' })) },
    vehicle: { findUnique: jest.fn(async () => ({ plate: '51C-123.45' })) },
    $transaction: jest.fn(async (ops: unknown[]) => Promise.all(ops)),
  };
  const routing: any = {
    matrix: jest.fn(async (_p: string, points: unknown[]) => ({
      durations: points.map((_a, i) =>
        points.map((_b, j) => (i === j ? 0 : 600 + 60 * Math.abs(i - j))),
      ),
      distances: points.map((_a, i) =>
        points.map((_b, j) => (i === j ? 0 : 3000 + 100 * (i + j))),
      ),
    })),
    directions: jest.fn(async (_p: string, points: unknown[]) => ({
      polyline: 'poly',
      legs: points.slice(1).map(() => ({ distanceM: 3000, durationS: 600 })),
    })),
    vrpOrder: jest.fn(async (_p: string, _m: unknown, serviceS: number[]) =>
      serviceS.map((_x, i) => serviceS.length - i),
    ),
  };
  const geocoder: any = {
    geocode: jest.fn(async () => ({
      lat: 10.8,
      lng: 106.71,
      precision: 'WARD',
    })),
  };
  const realtime: any = { emitVehicleTracking: jest.fn() };
  const svc = new TripPlannerService(prisma, routing, geocoder, realtime);
  jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
  jest.spyOn((svc as any).logger, 'error').mockImplementation(() => undefined);
  return { svc, prisma, routing, geocoder, realtime, trip };
}

describe('TripPlannerService', () => {
  it('lập kế hoạch: kho đầu/cuối, điểm cờ sau kho về, bỏ hoá đơn đã giao, geocode ghi ngược', async () => {
    const { svc, prisma, routing, geocoder, realtime } = setup();
    await svc.replan(5);

    expect(geocoder.geocode).toHaveBeenCalledTimes(1);
    expect(prisma.customerAddress.update).toHaveBeenCalledWith({
      where: { id: 400 },
      data: expect.objectContaining({
        latitude: 10.8,
        longitude: 106.71,
        geocodePrecision: 'WARD',
        geocodeProvider: 'trackasia',
      }),
    });
    expect(routing.matrix).toHaveBeenCalledWith('truck', expect.any(Array));
    expect(routing.matrix.mock.calls[0][1]).toHaveLength(3); // kho + 2 điểm
    const path = routing.directions.mock.calls[0][1];
    expect(path).toHaveLength(4);
    expect(path[0]).toEqual(path[3]); // về đúng kho

    const data = prisma.deliveryTripStop.createMany.mock.calls[0][0].data;
    expect(data.map((r: any) => [r.seq, r.kind, r.flag ?? null])).toEqual([
      [0, 'depot_out', null],
      [1, 'customer', null],
      [2, 'customer', null],
      [3, 'depot_in', null],
      [4, 'carrier', 'no_carrier'],
    ]);
    expect(data.flatMap((r: any) => r.invoiceIds ?? [])).not.toContain(3);
    const approx = data.find((r: any) => r.consignmentIds?.includes(4));
    expect(approx.geocodeStatus).toBe('approx');
    // ETA: rời kho 10:00, chặng 600s, dừng trả hàng 15' (DEFAULT_DWELL_MIN, 1 đơn)
    expect(data[0].plannedDepartAt).toEqual(DEPART);
    expect(data[1].plannedArriveAt).toEqual(
      new Date(DEPART.getTime() + 600_000),
    );
    expect(data[1].plannedDepartAt).toEqual(
      new Date(DEPART.getTime() + 1_500_000),
    );

    const tripUpdate = prisma.deliveryTrip.update.mock.calls.at(-1)[0].data;
    expect(tripUpdate).toMatchObject({
      planStatus: 'partial',
      planError: '1 điểm chành không còn',
      routeGeometry: 'poly',
      plannedDistanceM: 9000,
    });
    expect(realtime.emitVehicleTracking).toHaveBeenCalledWith(
      1,
      DELIVERY_TRIP_CHANGED_EVENT,
      {
        tripId: 5,
        branchId: 1,
      },
    );
  });

  it('điểm giao theo lựa chọn trên chứng từ: hoá đơn / ký gửi giao chành hoặc trực tiếp; chưa chọn → tận nơi', async () => {
    const { svc, prisma, geocoder } = setup();
    const carrier = (id: number, branchId: number) => ({
      id,
      name: `Chành ${id}`,
      pickupAddress: `Bến ${id}`,
      latitude: 21 + id / 100,
      longitude: 105.8,
      branchId,
    });
    prisma.packingLoadingInvoice.findMany.mockResolvedValue([
      // Khách HCM nhưng hoá đơn chọn giao chành → điểm chành
      {
        invoice: {
          id: 1,
          status: 6,
          deliveryMode: 'carrier',
          deliveryCarrier: carrier(7, 1),
          delivery: null,
          customer: customer(1),
        },
        consignment: null,
      },
      // Khách có chành nhưng hoá đơn chọn giao trực tiếp → điểm khách
      {
        invoice: {
          id: 2,
          status: 6,
          deliveryMode: 'direct',
          deliveryCarrier: null,
          delivery: null,
          customer: customer(2),
        },
        consignment: null,
      },
      // Ký gửi chọn giao chành → điểm chành; ký gửi cũ (chưa chọn) → tận nơi
      {
        invoice: null,
        consignment: {
          id: 3,
          status: 4,
          deliveryMode: 'carrier',
          deliveryCarrier: carrier(10, 1),
          delivery: null,
          customer: customer(3),
        },
      },
      {
        invoice: null,
        consignment: {
          id: 4,
          status: 4,
          deliveryMode: null,
          deliveryCarrier: null,
          delivery: null,
          customer: customer(4),
        },
      },
    ]);
    await svc.replan(5);
    expect(geocoder.geocode).not.toHaveBeenCalled();
    const data = prisma.deliveryTripStop.createMany.mock.calls[0][0].data;
    const route = data.filter(
      (r: any) => r.kind !== 'depot_out' && r.kind !== 'depot_in',
    );
    expect(
      route
        .map((r: any) => [
          r.kind,
          r.carrierId,
          r.customerId,
          [...r.invoiceIds, ...r.consignmentIds],
        ])
        .sort((a: any, b: any) => a[3][0] - b[3][0]),
    ).toEqual([
      ['carrier', 7, null, [1]],
      ['customer', null, 2, [2]],
      ['carrier', 10, null, [3]],
      ['customer', null, 4, [4]],
    ]);
  });

  it('VRP TrackAsia: gửi ma trận (kho + điểm) + thời gian dừng; VRP lỗi → vẫn lập bằng bộ giải nội bộ', async () => {
    const { svc, prisma, routing } = setup();
    await svc.replan(5);
    expect(routing.vrpOrder).toHaveBeenCalledTimes(1);
    const [profile, m, service] = routing.vrpOrder.mock.calls[0];
    expect(profile).toBe('truck');
    expect(m.durations).toHaveLength(3);
    expect(m.durations[0][0]).toBe(0);
    expect(m.distances[1][2]).toBe(3300);
    expect(service).toEqual([900, 900]);
    expect(prisma.deliveryTrip.update.mock.calls.at(-1)[0].data).toMatchObject({
      planStatus: 'partial',
    });

    const b = setup();
    b.routing.vrpOrder.mockRejectedValue(new Error('VRP down'));
    await b.svc.replan(5);
    expect(b.routing.directions).toHaveBeenCalledTimes(1);
    expect(
      b.prisma.deliveryTrip.update.mock.calls.at(-1)[0].data,
    ).toMatchObject({ routeGeometry: 'poly' });
  });

  it('kho chưa có toạ độ → failed "Chưa nhập toạ độ kho", không gọi routing', async () => {
    const { svc, prisma, routing } = setup();
    prisma.branch.findUnique.mockResolvedValue({
      id: 1,
      name: 'Kho',
      code: null,
      address: null,
      latitude: null,
      longitude: null,
    });
    await svc.replan(5);
    expect(routing.matrix).not.toHaveBeenCalled();
    expect(prisma.deliveryTrip.update.mock.calls.at(-1)[0].data).toMatchObject({
      planStatus: 'failed',
      planError: 'Chưa nhập toạ độ kho',
    });
  });

  it('TrackAsia lỗi → failed, vẫn ghi điểm dừng theo thứ tự gốc', async () => {
    const { svc, prisma, routing } = setup();
    routing.matrix.mockRejectedValue(
      new Error('TrackAsia Distance Matrix lỗi: HTTP 503'),
    );
    await svc.replan(5);
    const data = prisma.deliveryTripStop.createMany.mock.calls[0][0].data;
    expect(data.map((r: any) => r.seqSource)).toEqual([0, 1, 3, 4, 2]);
    expect(prisma.deliveryTrip.update.mock.calls.at(-1)[0].data).toMatchObject({
      planStatus: 'failed',
      planError: 'TrackAsia Distance Matrix lỗi: HTTP 503',
    });
  });

  it('hook phiếu loading không ném lỗi ra luồng gọi', () => {
    const { svc, prisma } = setup();
    prisma.packingLoading = {
      findUnique: jest.fn().mockRejectedValue(new Error('db')),
    };
    expect(() => svc.onLoadingCreated(9)).not.toThrow();
  });

  it('shiftEta: dời ETA theo giờ đi thật, giữ thứ tự, cập nhật etaUpdatedAt', async () => {
    const { svc, prisma } = setup();
    prisma.deliveryTripStop.findMany.mockResolvedValue([
      {
        id: 1,
        seq: 0,
        kind: 'depot_out',
        lat: 10.5,
        lng: 107.2,
        dwellMin: 0,
        legDurationS: null,
      },
      {
        id: 2,
        seq: 1,
        kind: 'customer',
        lat: 10.5,
        lng: 107.2,
        dwellMin: 15,
        legDurationS: 600,
      },
      {
        id: 3,
        seq: 2,
        kind: 'depot_in',
        lat: 10.5,
        lng: 107.2,
        dwellMin: 0,
        legDurationS: 600,
      },
    ]);
    const actual = new Date(DEPART.getTime() + 4 * 3_600_000); // 14:00 VN, ngoài cao điểm
    await svc.shiftEta(5, actual);
    const calls = prisma.deliveryTripStop.update.mock.calls.map(
      (c: any) => c[0],
    );
    expect(calls[0]).toEqual({
      where: { id: 1 },
      data: { plannedDepartAt: actual },
    });
    expect(calls[1].data.plannedArriveAt).toEqual(
      new Date(actual.getTime() + 600_000),
    );
    expect(calls[2].data.plannedArriveAt).toEqual(
      new Date(actual.getTime() + 2_100_000),
    );
    expect(prisma.deliveryTrip.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: { etaUpdatedAt: expect.any(Date) },
    });
    // Lộ trình kế hoạch ban đầu (bản 0) lưu lúc xuất kho
    expect(prisma.deliveryTripRouteVersion.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ tripId: 5, version: 0, kind: 'planned' }),
      ],
      skipDuplicates: true,
    });
  });

  it('recomputeEta: Matrix 1×k từ vị trí hiện tại; trong 2 phút từ lần trước → bỏ qua', async () => {
    const { svc, prisma, routing, trip } = setup();
    trip.status = 'running';
    prisma.deliveryTripStop.findMany.mockResolvedValue([
      {
        id: 2,
        seq: 1,
        kind: 'customer',
        status: 'departed',
        lat: 10.5,
        lng: 107.2,
        dwellMin: 15,
        legDurationS: 600,
      },
      {
        id: 3,
        seq: 2,
        kind: 'customer',
        status: 'pending',
        lat: 10.5,
        lng: 107.2,
        dwellMin: 10,
        legDurationS: 600,
      },
      {
        id: 4,
        seq: 3,
        kind: 'depot_in',
        status: 'pending',
        lat: 10.5,
        lng: 107.2,
        dwellMin: 0,
        legDurationS: 900,
      },
    ]);
    routing.matrix.mockResolvedValue({
      durations: [[300, 1000]],
      distances: [[1, 1]],
    });
    const now = new Date('2026-11-30T07:00:00Z'); // 14:00 VN
    await svc.recomputeEta(5, { lat: 10.5, lng: 107.2 }, now);
    expect(routing.matrix).toHaveBeenCalledWith('truck', expect.any(Array), {
      sources: [0],
      destinations: [1, 2],
    });
    const calls = prisma.deliveryTripStop.update.mock.calls.map(
      (c: any) => c[0],
    );
    expect(calls[0].data.plannedArriveAt).toEqual(
      new Date(now.getTime() + 300_000),
    );
    expect(calls[1].data.plannedArriveAt).toEqual(
      new Date(now.getTime() + 300_000 + 600_000 + 900_000),
    );

    routing.matrix.mockClear();
    trip.etaUpdatedAt = now;
    await svc.recomputeEta(
      5,
      { lat: 10.5, lng: 107.2 },
      new Date(now.getTime() + 60_000),
    );
    expect(routing.matrix).not.toHaveBeenCalled();
  });

  describe('reoptimize: xe đến sai thứ tự', () => {
    const AT = new Date('2030-01-01T07:00:00Z'); // 14:00 VN, ngoài cao điểm
    const P = {
      A: { lat: 10.78, lng: 106.7 },
      B: { lat: 10.79, lng: 106.7 },
      C: { lat: 10.8, lng: 106.7 },
      D: { lat: 10.81, lng: 106.7 },
    };
    const row = (
      id: number,
      seq: number,
      kind: string,
      name: string,
      extra: Record<string, unknown> = {},
    ) => ({
      id,
      seq,
      kind,
      name,
      lat: 10.7712,
      lng: 106.6228,
      dwellMin: 10,
      flag: null,
      status: 'pending',
      plannedArriveAt: null,
      plannedDepartAt: null,
      actualArriveAt: null,
      actualDepartAt: null,
      deliveredAt: null,
      legDistanceM: 1000,
      legDurationS: 300,
      ...extra,
    });

    /** Kho → A → B → C → (D bỏ qua) → Kho; xe tới C trước; điểm cờ sau kho về */
    function running() {
      const ctx = setup();
      const stops = [
        row(1, 0, 'depot_out', 'Kho', { status: 'departed' }),
        row(2, 1, 'customer', 'A', P.A),
        row(3, 2, 'customer', 'B', P.B),
        row(4, 3, 'customer', 'C', {
          ...P.C,
          status: 'arrived',
          actualArriveAt: AT,
        }),
        row(5, 4, 'customer', 'D', { ...P.D, status: 'skipped' }),
        row(6, 5, 'depot_in', 'Kho'),
        row(7, 6, 'customer', 'E', { flag: 'no_coords', lat: null, lng: null }),
      ];
      ctx.prisma.deliveryTrip.findUnique.mockResolvedValue({
        ...ctx.trip,
        status: 'running',
        actualDepartAt: new Date(AT.getTime() - 3_600_000),
        vehicleId: 3,
        routeGeometry: 'old-poly',
        plannedDistanceM: 20000,
        plannedDurationS: 7200,
        stops,
      });
      // Nút: 0 = C (vừa đến), 1 = A, 2 = B, 3 = kho — C → B → A → kho ngắn hơn C → A → B → kho
      const D = [
        [0, 1000, 300, 1000],
        [1000, 0, 300, 300],
        [300, 300, 0, 1000],
        [1000, 300, 1000, 0],
      ];
      ctx.routing.matrix.mockResolvedValue({ durations: D, distances: D });
      return { ...ctx, stops };
    }
    const seqs = (prisma: any) =>
      Object.fromEntries(
        prisma.deliveryTripStop.update.mock.calls.map((c: any) => [
          c[0].where.id,
          c[0].data,
        ]),
      );

    it('giữ điểm đã thực hiện theo thực tế, tối ưu các điểm còn lại, giữ kho về cuối; lưu bản kế hoạch + bản tối ưu + cảnh báo', async () => {
      const { svc, prisma, routing } = running();
      await svc.reoptimize(5, 4, 2, AT);

      // Tuyến mở: điểm vừa đến → điểm chưa thực hiện → kho về
      const points = routing.matrix.mock.calls[0][1];
      expect(points[0]).toEqual(P.C);
      expect(points.slice(1, 3)).toEqual([P.A, P.B]);
      const path = routing.directions.mock.calls[0][1];
      expect(path.slice(1, -1)).toEqual([P.C, P.B, P.A]);
      expect(path[0]).toEqual(path[path.length - 1]);

      const data = seqs(prisma);
      // Điểm đã thực hiện / bỏ qua: chỉ đổi thứ tự, không đụng giờ thực tế / dữ liệu lịch sử
      expect(data[4]).toEqual({ seq: 1 });
      expect(data[5]).toEqual({ seq: 4 });
      expect(data[3].seq).toBe(2);
      expect(data[2].seq).toBe(3);
      expect(data[6].seq).toBe(5);
      expect(data[7]).toEqual({ seq: 6 });
      // ETA từ lúc rời C (tới + 10' dừng), chặng Directions 600s, dừng 10' mỗi điểm
      const leave = AT.getTime() + 600_000;
      expect(data[3].plannedArriveAt).toEqual(new Date(leave + 600_000));
      expect(data[2].plannedArriveAt).toEqual(
        new Date(leave + 600_000 + 600_000 + 600_000),
      );
      expect(data[6].plannedArriveAt).toEqual(
        new Date(leave + 3 * 600_000 + 2 * 600_000),
      );

      expect(prisma.deliveryTrip.update).toHaveBeenCalledWith({
        where: { id: 5 },
        data: expect.objectContaining({
          routeGeometry: 'poly',
          plannedDistanceM: 12000,
        }),
      });
      // Bản 0 = lộ trình trước khi đổi (chưa có lịch sử), bản 1 = tối ưu
      const planned =
        prisma.deliveryTripRouteVersion.createMany.mock.calls[0][0].data[0];
      expect(planned).toMatchObject({
        version: 0,
        kind: 'planned',
        routeGeometry: 'old-poly',
      });
      expect(planned.stops.map((s: any) => s.name)).toEqual([
        'A',
        'B',
        'C',
        'D',
      ]);
      const v1 = prisma.deliveryTripRouteVersion.create.mock.calls[0][0].data;
      expect(v1).toMatchObject({
        tripId: 5,
        version: 1,
        kind: 'optimized',
        triggerStopId: 4,
        expectedStopId: 2,
      });
      expect(v1.stops.map((s: any) => s.name)).toEqual(['C', 'B', 'A', 'D']);

      const event =
        prisma.deliveryTripEvent.createMany.mock.calls[0][0].data[0];
      expect(event).toMatchObject({
        tripId: 5,
        stopId: 4,
        type: 'ROUTE_REORDERED',
        at: AT,
        dedupeKey: '5:4:ROUTE_REORDERED',
      });
      expect(event.detail).toMatchObject({
        message:
          'Xe thực hiện điểm không đúng thứ tự dự kiến. Hệ thống đã tự động cập nhật và tối ưu lại lộ trình theo thực tế.',
        tripCode: 'LD0001',
        plate: '51C-123.45',
        expectedStopName: 'A',
        actualStopName: 'C',
        optimized: true,
      });
      expect(event.detail.before.map((s: any) => s.name)).toEqual([
        'A',
        'B',
        'C',
        'D',
      ]);
      expect(event.detail.after.map((s: any) => s.name)).toEqual([
        'C',
        'B',
        'A',
        'D',
      ]);
    });

    it('đã xử lý điểm này (có sự kiện) / chuyến không chạy → không làm gì', async () => {
      const a = running();
      a.prisma.deliveryTripEvent.findUnique.mockResolvedValue({ id: 1 });
      await a.svc.reoptimize(5, 4, 2, AT);
      expect(a.routing.matrix).not.toHaveBeenCalled();
      expect(a.prisma.$transaction).not.toHaveBeenCalled();

      const b = running();
      b.prisma.deliveryTrip.findUnique.mockResolvedValue({
        ...b.trip,
        status: 'done',
        stops: b.stops,
      });
      await b.svc.reoptimize(5, 4, 2, AT);
      expect(b.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('đã có lịch sử → không ghi đè bản kế hoạch, đánh số bản tiếp theo', async () => {
      const { svc, prisma } = running();
      prisma.deliveryTripRouteVersion.count.mockResolvedValue(2);
      prisma.deliveryTripRouteVersion.findFirst.mockResolvedValue({
        version: 1,
      });
      await svc.reoptimize(5, 4, 2, AT);
      expect(prisma.deliveryTripRouteVersion.createMany).not.toHaveBeenCalled();
      expect(
        prisma.deliveryTripRouteVersion.create.mock.calls[0][0].data.version,
      ).toBe(2);
    });

    /** Xe chạy lệch chặng tới A, đang ở gần C: chưa tới điểm nào (C còn chờ) */
    function offLeg(matrix?: number[][]) {
      const ctx = running();
      ctx.stops[3] = {
        ...ctx.stops[3],
        status: 'pending',
        actualArriveAt: null,
      };
      // Nút: 0 = vị trí xe, 1 = A, 2 = B, 3 = C, 4 = kho — xe → C → B → A → kho ngắn nhất
      const D = matrix ?? [
        [0, 1000, 600, 100, 1000],
        [1000, 0, 300, 600, 300],
        [600, 300, 0, 300, 600],
        [100, 600, 300, 0, 1000],
        [1000, 300, 600, 1000, 0],
      ];
      ctx.routing.matrix.mockResolvedValue({ durations: D, distances: D });
      return ctx;
    }
    const HERE = { lat: 10.8005, lng: 106.701 };

    it('lệch chặng: tối ưu lại các điểm còn lại từ vị trí xe; không đánh dấu điểm nào đã tới', async () => {
      const { svc, prisma, routing } = offLeg();
      await svc.reoptimizeFrom(5, HERE, 2, 1500, AT);

      expect(routing.matrix.mock.calls[0][1][0]).toEqual(HERE);
      // Tuyến: kho → vị trí xe → C → B → A → kho
      const path = routing.directions.mock.calls[0][1];
      expect(path.slice(1, -1)).toEqual([HERE, P.C, P.B, P.A]);
      const data = seqs(prisma);
      expect([data[4].seq, data[3].seq, data[2].seq]).toEqual([1, 2, 3]);
      // ETA tính từ lúc tối ưu (xe đang chạy, không cộng thời gian dừng); chặng Directions 600s
      expect(data[4].plannedArriveAt).toEqual(new Date(AT.getTime() + 600_000));
      // Không ghi giờ tới / trạng thái thực tế
      expect(data[4].status).toBeUndefined();
      expect(data[4].actualArriveAt).toBeUndefined();

      const v = prisma.deliveryTripRouteVersion.create.mock.calls[0][0].data;
      expect(v).toMatchObject({
        kind: 'optimized',
        triggerStopId: null,
        expectedStopId: 2,
      });
      expect(v.stops.map((s: any) => s.name)).toEqual(['C', 'B', 'A', 'D']);
      const event =
        prisma.deliveryTripEvent.createMany.mock.calls[0][0].data[0];
      expect(event).toMatchObject({
        stopId: 2,
        type: 'ROUTE_REORDERED',
        dedupeKey: '5:2:ROUTE_REORDERED_OFF_LEG',
      });
      expect(event.detail).toMatchObject({
        reason: 'off_leg',
        offLegM: 1500,
        from: HERE,
        expectedStopName: 'A',
        actualStopName: null,
      });
    });

    // xe → A → B → C → kho ngắn nhất (đúng thứ tự cũ)
    const SAME = [
      [0, 100, 600, 1000, 1000],
      [100, 0, 300, 600, 1000],
      [600, 300, 0, 300, 600],
      [1000, 600, 300, 0, 300],
      [1000, 1000, 600, 300, 0],
    ];

    it('lệch chặng mà thứ tự không đổi → tìm đường lại từ vị trí xe + ETA; giữ seq, không ghi phiên bản / sự kiện', async () => {
      const { svc, prisma, routing } = offLeg(SAME);
      await svc.reoptimizeFrom(5, HERE, 2, 450, AT);
      // Đường mới đi qua vị trí xe → đường dự kiến luôn là đường đi được
      const path = routing.directions.mock.calls[0][1];
      expect(path.slice(1, -1)).toEqual([HERE, P.A, P.B, P.C]);
      const data = seqs(prisma);
      expect(data[2]).toMatchObject({
        legDurationS: 600,
        plannedArriveAt: new Date(AT.getTime() + 600_000),
      });
      expect(data[2].seq).toBeUndefined();
      expect(data[6].seq).toBeUndefined();
      expect(data[6].plannedArriveAt).toBeInstanceOf(Date);
      expect(prisma.deliveryTrip.update).toHaveBeenCalledWith({
        where: { id: 5 },
        data: expect.objectContaining({ routeGeometry: 'poly' }),
      });
      expect(prisma.deliveryTripRouteVersion.create).not.toHaveBeenCalled();
      expect(prisma.deliveryTripRouteVersion.createMany).not.toHaveBeenCalled();
      expect(prisma.deliveryTripEvent.createMany).not.toHaveBeenCalled();
    });

    it('lệch chặng, thứ tự không đổi mà không tìm được đường → giữ đường cũ, chỉ tính lại ETA', async () => {
      const { svc, prisma, routing, stops } = offLeg(SAME);
      routing.directions.mockRejectedValue(new Error('timeout'));
      prisma.deliveryTripStop.findMany.mockResolvedValue(
        stops.filter((s: any) => !s.flag && s.status !== 'skipped'),
      );
      await svc.reoptimizeFrom(5, HERE, 2, 450, AT);
      expect(routing.matrix).toHaveBeenCalledTimes(2);
      expect(routing.matrix.mock.calls[1][1][0]).toEqual(HERE);
      expect(
        prisma.deliveryTrip.update.mock.calls.some(
          (c: any) => 'routeGeometry' in c[0].data,
        ),
      ).toBe(false);
    });

    it('chặng về kho đi đường khác → tìm đường lại xe → kho, ETA về kho', async () => {
      const { svc, prisma, routing, stops } = offLeg();
      for (const i of [1, 2, 3])
        (stops as any[])[i] = {
          ...stops[i],
          status: 'departed',
          actualArriveAt: new Date(AT.getTime() - (4 - i) * 1_800_000),
        };
      await svc.reoptimizeFrom(5, HERE, 6, 900, AT);
      const path = routing.directions.mock.calls[0][1];
      expect(path.slice(1, -1)).toEqual([P.A, P.B, P.C, HERE]);
      const data = seqs(prisma);
      expect(data[6]).toMatchObject({
        legDurationS: 600,
        plannedArriveAt: new Date(AT.getTime() + 600_000),
      });
      expect(prisma.deliveryTripEvent.createMany).not.toHaveBeenCalled();
    });

    it('Matrix lỗi → vẫn đổi thứ tự theo thực tế (phần còn lại giữ thứ tự cũ), ghi lỗi, vẫn cảnh báo', async () => {
      const { svc, prisma, routing } = running();
      routing.matrix.mockRejectedValue(new Error('timeout'));
      await svc.reoptimize(5, 4, 2, AT);
      const data = seqs(prisma);
      expect([data[4].seq, data[2].seq, data[3].seq]).toEqual([1, 2, 3]);
      expect(
        prisma.deliveryTrip.update.mock.calls.at(-1)[0].data.planError,
      ).toContain('chưa tối ưu được thứ tự');
      expect(
        prisma.deliveryTripEvent.createMany.mock.calls[0][0].data[0].detail
          .optimized,
      ).toBe(false);
    });
  });
});
