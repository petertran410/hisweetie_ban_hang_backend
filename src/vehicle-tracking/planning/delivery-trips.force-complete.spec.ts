import { BadRequestException } from '@nestjs/common';
import { DeliveryTripsService } from './delivery-trips.service';

const trip = { id: 9, branchId: 1, status: 'running', packingLoadingId: 3 };

function setup(opts: { trip?: Partial<typeof trip>; updated?: number } = {}) {
  const prisma = {
    deliveryTrip: {
      findUnique: jest.fn().mockResolvedValue({ ...trip, ...opts.trip }),
      updateMany: jest.fn().mockResolvedValue({ count: opts.updated ?? 1 }),
    },
    deliveryTripEvent: { createMany: jest.fn().mockResolvedValue({}) },
    packingLoading: {
      findUnique: jest.fn().mockResolvedValue({ code: 'DLD003056' }),
    },
    $transaction: jest.fn((arg: unknown) =>
      typeof arg === 'function' ? arg(prisma) : Promise.resolve(arg),
    ),
  };
  const planner = { emit: jest.fn() };
  const auditLogs = { create: jest.fn() };
  const svc = new DeliveryTripsService(
    prisma as any,
    planner as any,
    auditLogs as any,
  );
  jest.spyOn(svc, 'detail').mockResolvedValue({ id: 9 } as any);
  return { svc, prisma, planner, auditLogs };
}

const actor = { id: 2, name: 'Trưởng kho', email: null } as any;

describe('DeliveryTripsService.forceComplete', () => {
  it('chuyến đang chạy → done + giờ về, ghi TRIP_DONE (forced), audit, báo socket', async () => {
    const { svc, prisma, planner, auditLogs } = setup();
    await svc.forceComplete(9, 'Xe đã về, GPS mất tín hiệu', actor);

    const upd = prisma.deliveryTrip.updateMany.mock.calls[0][0];
    expect(upd.where).toEqual({ id: 9, status: 'running' });
    expect(upd.data.status).toBe('done');
    expect(upd.data.actualReturnAt).toBeInstanceOf(Date);

    const ev = prisma.deliveryTripEvent.createMany.mock.calls[0][0];
    expect(ev.skipDuplicates).toBe(true);
    expect(ev.data[0]).toMatchObject({
      tripId: 9,
      stopId: null,
      type: 'TRIP_DONE',
      dedupeKey: '9:trip:TRIP_DONE',
      detail: {
        reason: 'forced',
        note: 'Xe đã về, GPS mất tín hiệu',
        userId: 2,
        userName: 'Trưởng kho',
        prevStatus: 'running',
      },
    });
    expect(planner.emit).toHaveBeenCalledWith(9, 1);
    expect(auditLogs.create).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'DELIVERY_TRIP_FORCE_COMPLETE' }),
    );
  });

  it('chuyến chưa chạy cũng ép được (không có giờ rời kho)', async () => {
    const { svc, prisma } = setup({ trip: { status: 'planned' } });
    await svc.forceComplete(9, undefined, actor);
    expect(prisma.deliveryTrip.updateMany.mock.calls[0][0].where).toEqual({
      id: 9,
      status: 'planned',
    });
  });

  it('chuyến đã xong / đã huỷ → lỗi, không ghi gì', async () => {
    const { svc, prisma } = setup({ trip: { status: 'done' } });
    await expect(svc.forceComplete(9, undefined, actor)).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.deliveryTrip.updateMany).not.toHaveBeenCalled();
  });

  it('trạng thái chuyến vừa đổi (tracker đóng cùng lúc) → lỗi, không ghi event', async () => {
    const { svc, prisma } = setup({ updated: 0 });
    await expect(svc.forceComplete(9, undefined, actor)).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.deliveryTripEvent.createMany).not.toHaveBeenCalled();
  });
});
