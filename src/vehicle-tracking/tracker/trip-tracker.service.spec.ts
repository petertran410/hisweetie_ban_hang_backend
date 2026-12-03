import type { PrismaService } from '../../prisma/prisma.service';
import type { RealtimeService } from '../../realtime/realtime.service';
import type { TripPlannerService } from '../planning/trip-planner.service';
import { DELIVERY_TRIP_CHANGED_EVENT } from '../vehicle-tracking.types';
import { TripTrackerService } from './trip-tracker.service';

const T0 = new Date('2026-11-30T01:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

const stopRow = (p: Record<string, unknown>) => ({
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

const tripRow = () => ({
  id: 7,
  branchId: 3,
  vehicleId: 9,
  status: 'planned',
  plannedDepartAt: T0,
  actualDepartAt: null,
  actualReturnAt: null,
  routeGeometry: null,
  events: [],
  stops: [
    stopRow({
      id: 1,
      seq: 0,
      kind: 'depot_out',
      lat: 10.8,
      lng: 106.7,
      radiusM: 500,
    }),
    stopRow({
      id: 2,
      seq: 1,
      kind: 'customer',
      lat: 10.83,
      lng: 106.7,
      invoiceIds: [11, 12],
    }),
    stopRow({
      id: 3,
      seq: 2,
      kind: 'depot_in',
      lat: 10.8,
      lng: 106.7,
      radiusM: 500,
    }),
  ],
});

type Op = {
  where?: unknown;
  data?: Record<string, unknown>[];
  skipDuplicates?: boolean;
};

function setup() {
  const prisma = {
    deliveryTrip: {
      findMany: jest.fn<Promise<unknown[]>, [{ where: unknown }]>(),
      updateMany: jest.fn((a: unknown) => a),
    },
    deliveryTripStop: { updateMany: jest.fn((a: unknown) => a) },
    deliveryTripEvent: { createMany: jest.fn((a: unknown) => a) },
    packingSlipInvoice: { findMany: jest.fn().mockResolvedValue([]) },
    invoice: { findMany: jest.fn().mockResolvedValue([]) },
    branch: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn<Promise<unknown[]>, [Op[]]>().mockResolvedValue([]),
  };
  const planner = {
    shiftEta: jest.fn().mockResolvedValue(undefined),
    recomputeEta: jest.fn().mockResolvedValue(undefined),
  };
  const realtime = { emitVehicleTracking: jest.fn() };
  const service = new TripTrackerService(
    prisma as unknown as PrismaService,
    planner as unknown as TripPlannerService,
    realtime as unknown as RealtimeService,
  );
  return { prisma, planner, realtime, service };
}

describe('TripTrackerService', () => {
  it('onPositions: xe rời kho → ghi stop/trip/event, gọi shiftEta, emit socket', async () => {
    const { prisma, planner, realtime, service } = setup();
    prisma.deliveryTrip.findMany.mockResolvedValue([tripRow()]);
    await service.onPositions(
      [
        {
          imei: 'x',
          vehicleId: 9,
          lat: 10.81,
          lng: 106.7,
          speed: 30,
          course: 0,
          accStatus: 1,
          gpsTime: at(20),
          heartTime: at(20),
        },
      ],
      at(20),
    );
    expect(prisma.deliveryTrip.findMany).toHaveBeenCalledTimes(1);
    const ops = prisma.$transaction.mock.calls[0][0];
    expect(ops).toEqual([
      {
        where: { id: 1, status: 'pending' },
        data: { status: 'departed', actualDepartAt: at(20) },
      },
      {
        where: { id: 7, status: 'planned' },
        data: { status: 'running', actualDepartAt: at(20) },
      },
      expect.objectContaining({ skipDuplicates: true }),
    ]);
    expect(ops[2].data?.[0]).toMatchObject({
      tripId: 7,
      stopId: 1,
      type: 'DEPARTED_DEPOT',
      dedupeKey: '7:1:DEPARTED_DEPOT',
    });
    await new Promise((r) => setImmediate(r));
    expect(planner.shiftEta).toHaveBeenCalledWith(7, at(20));
    expect(realtime.emitVehicleTracking).toHaveBeenCalledWith(
      3,
      DELIVERY_TRIP_CHANGED_EVENT,
      {
        tripId: 7,
        branchId: 3,
      },
    );
  });

  it('onPositions: điểm kho chưa có toạ độ (lập kế hoạch lúc kho chưa nhập) → dùng toạ độ chi nhánh hiện tại', async () => {
    const { prisma, service } = setup();
    const row = tripRow();
    // stops: [depot_out, customer, depot_in]
    row.stops = row.stops.map((s, i) =>
      i === 1 ? s : { ...s, lat: null, lng: null },
    );
    prisma.deliveryTrip.findMany.mockResolvedValue([row]);
    prisma.branch.findMany.mockResolvedValue([
      { id: 3, latitude: 10.8, longitude: 106.7 },
    ]);
    await service.onPositions(
      [
        {
          imei: 'x',
          vehicleId: 9,
          lat: 10.81,
          lng: 106.7,
          speed: 30,
          course: 0,
          accStatus: 1,
          gpsTime: at(20),
          heartTime: at(20),
        },
      ],
      at(20),
    );
    expect(prisma.branch.findMany).toHaveBeenCalledWith({
      where: { id: { in: [3] } },
      select: { id: true, latitude: true, longitude: true },
    });
    const ops = prisma.$transaction.mock.calls[0][0];
    expect(ops[1]).toEqual({
      where: { id: 7, status: 'planned' },
      data: { status: 'running', actualDepartAt: at(20) },
    });
  });

  it('onPositions: lỗi DB không ném ra ngoài', async () => {
    const { prisma, service } = setup();
    prisma.deliveryTrip.findMany.mockRejectedValue(new Error('db down'));
    await expect(
      service.onPositions(
        [
          {
            imei: 'x',
            vehicleId: 9,
            lat: 0,
            lng: 0,
            speed: 0,
            course: 0,
            accStatus: 1,
            gpsTime: T0,
            heartTime: T0,
          },
        ],
        T0,
      ),
    ).resolves.toBeUndefined();
  });

  it('onDelivered: đủ hoá đơn của điểm (tính cả báo đơn trước đó) → arrived + DELIVERED', async () => {
    const { prisma, service } = setup();
    const row = { ...tripRow(), status: 'running' };
    prisma.deliveryTrip.findMany.mockResolvedValue([row]);
    prisma.packingSlipInvoice.findMany.mockResolvedValue([
      {
        invoiceId: 11,
        consignmentId: null,
        packingSlip: { createdAt: at(30) },
      },
      {
        invoiceId: 12,
        consignmentId: null,
        packingSlip: { createdAt: at(40) },
      },
    ]);
    await service.onDelivered([12], [], at(40));
    expect(prisma.deliveryTrip.findMany.mock.calls[0][0].where).toEqual({
      status: { in: ['planned', 'running'] },
      stops: { some: { OR: [{ invoiceIds: { hasSome: [12] } }] } },
    });
    const ops = prisma.$transaction.mock.calls[0][0];
    expect(ops[0]).toEqual({
      where: { id: 2, status: 'pending' },
      data: { deliveredAt: at(40), status: 'arrived', actualArriveAt: at(40) },
    });
    expect(ops[1].data?.[0]).toMatchObject({ type: 'DELIVERED', stopId: 2 });
  });

  it('onDelivered: hoá đơn còn lại của điểm đã huỷ → vẫn tính giao đủ', async () => {
    const { prisma, service } = setup();
    const row = { ...tripRow(), status: 'running' };
    prisma.deliveryTrip.findMany.mockResolvedValue([row]);
    prisma.invoice.findMany.mockResolvedValue([{ id: 11 }]);
    await service.onDelivered([12], [], at(40));
    expect(prisma.invoice.findMany.mock.calls[0][0].where).toEqual({
      id: { in: [11, 12] },
      status: 2,
    });
    const ops = prisma.$transaction.mock.calls[0][0];
    expect(ops[0]).toEqual({
      where: { id: 2, status: 'pending' },
      data: { deliveredAt: at(40), status: 'arrived', actualArriveAt: at(40) },
    });
    expect(ops[1].data?.[0]).toMatchObject({
      type: 'DELIVERED',
      stopId: 2,
      detail: { invoiceIds: [12], full: true },
    });
  });

  it('onDelivered: hoá đơn còn lại chưa giao, chưa huỷ → chỉ ghi giờ giao, chưa tới', async () => {
    const { prisma, service } = setup();
    const row = { ...tripRow(), status: 'running' };
    prisma.deliveryTrip.findMany.mockResolvedValue([row]);
    await service.onDelivered([12], [], at(40));
    const ops = prisma.$transaction.mock.calls[0][0];
    expect(ops[0]).toEqual({
      where: { id: 2, status: 'pending' },
      data: { deliveredAt: at(40) },
    });
  });

  it('onDelivered: rỗng → không truy vấn', async () => {
    const { prisma, service } = setup();
    await service.onDelivered([], [], T0);
    expect(prisma.deliveryTrip.findMany).not.toHaveBeenCalled();
  });
});
