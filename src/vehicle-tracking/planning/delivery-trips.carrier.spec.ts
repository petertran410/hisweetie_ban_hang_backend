import { DeliveryTripsService } from './delivery-trips.service';

const stop = {
  id: 5,
  tripId: 9,
  kind: 'customer',
  flag: null,
  name: 'Mr Minh Trung - Biên Hòa',
  status: 'pending',
  invoiceIds: [101, 102],
  consignmentIds: [],
};
const trip = { id: 9, branchId: 1, status: 'planned', packingLoadingId: 3 };

function setup(
  opts: {
    trip?: Partial<typeof trip>;
    stop?: Partial<typeof stop>;
    sameCarrierStop?: object | null;
    carrierBranchId?: number;
    links?: { carrierId: number; isDefault: boolean }[];
  } = {},
) {
  const prisma = {
    deliveryTripStop: {
      findUnique: jest.fn().mockResolvedValue({ ...stop, ...opts.stop }),
      findFirst: jest.fn().mockResolvedValue(opts.sameCarrierStop ?? null),
      update: jest.fn((a: unknown) => a),
      delete: jest.fn((a: unknown) => a),
    },
    deliveryTrip: {
      findUnique: jest.fn().mockResolvedValue({ ...trip, ...opts.trip }),
    },
    carrier: {
      findUnique: jest.fn().mockResolvedValue({
        id: 7,
        code: 'CXSG0007',
        name: 'Chành Biên Hòa',
        branchId: opts.carrierBranchId ?? 1,
        pickupAddress: '12 Phạm Văn Thuận, Biên Hòa',
        latitude: 10.95,
        longitude: 106.82,
      }),
    },
    invoice: {
      findMany: jest.fn().mockResolvedValue([
        { id: 101, code: 'HD1', customerId: 50 },
        { id: 102, code: 'HD2', customerId: 50 },
      ]),
      updateMany: jest.fn(),
    },
    consignment: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
    customerCarrier: {
      findMany: jest.fn().mockResolvedValue(opts.links ?? []),
      create: jest.fn(),
    },
    packingLoading: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((arg: unknown) =>
      typeof arg === 'function' ? arg(prisma) : Promise.resolve(arg),
    ),
  };
  const planner = {
    replan: jest.fn().mockResolvedValue(undefined),
    reroute: jest.fn().mockResolvedValue(null),
  };
  const auditLogs = { create: jest.fn() };
  const svc = new DeliveryTripsService(
    prisma as any,
    planner as any,
    auditLogs as any,
  );
  jest.spyOn(svc, 'detail').mockResolvedValue({ id: 9 } as any);
  return { svc, prisma, planner };
}

describe('DeliveryTripsService.assignStopCarrier', () => {
  it('khách chưa có chành → gắn làm mặc định, chuyển hoá đơn sang giao chành, lập lại kế hoạch', async () => {
    const t = setup();
    await t.svc.assignStopCarrier(5, 7, { id: 1 } as any);
    expect(t.prisma.customerCarrier.create).toHaveBeenCalledWith({
      data: { customerId: 50, carrierId: 7, isDefault: true },
    });
    expect(t.prisma.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [101, 102] }, customerId: { not: null } },
      data: { deliveryMode: 'carrier', deliveryCarrierId: 7 },
    });
    expect(t.planner.replan).toHaveBeenCalledWith(9);
  });

  it('khách đã có chành mặc định khác → thêm chành, không đổi mặc định; đã gắn chành này → không thêm', async () => {
    const t = setup({ links: [{ carrierId: 3, isDefault: true }] });
    await t.svc.assignStopCarrier(5, 7, { id: 1 } as any);
    expect(t.prisma.customerCarrier.create).toHaveBeenCalledWith({
      data: { customerId: 50, carrierId: 7, isDefault: false },
    });

    const t2 = setup({ links: [{ carrierId: 7, isDefault: true }] });
    await t2.svc.assignStopCarrier(5, 7, { id: 1 } as any);
    expect(t2.prisma.customerCarrier.create).not.toHaveBeenCalled();
    expect(t2.prisma.invoice.updateMany).toHaveBeenCalled();
  });

  it('chuyến đang chạy, điểm chưa tới → đổi riêng điểm thành điểm chành, tính lại tuyến (không lập lại kế hoạch)', async () => {
    const t = setup({ trip: { status: 'running' } });
    await t.svc.assignStopCarrier(5, 7, { id: 1 } as any);
    expect(t.prisma.invoice.updateMany).toHaveBeenCalled();
    expect(t.prisma.deliveryTripStop.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: expect.objectContaining({
        kind: 'carrier',
        carrierId: 7,
        customerId: null,
        name: 'Chành Biên Hòa',
        lat: 10.95,
        lng: 106.82,
        flag: null,
      }),
    });
    expect(t.planner.reroute).toHaveBeenCalledWith(9);
    expect(t.planner.replan).not.toHaveBeenCalled();
  });

  it('chuyến đang chạy, đã có điểm cùng chành chưa tới → gộp chứng từ vào điểm đó, xoá điểm cũ', async () => {
    const t = setup({
      trip: { status: 'running' },
      sameCarrierStop: { id: 8, invoiceIds: [200], consignmentIds: [] },
    });
    await t.svc.assignStopCarrier(5, 7, { id: 1 } as any);
    expect(t.prisma.deliveryTripStop.update).toHaveBeenCalledWith({
      where: { id: 8 },
      // 3 đơn → 15' + 2 × 10'
      data: { invoiceIds: [200, 101, 102], consignmentIds: [], dwellMin: 35 },
    });
    expect(t.prisma.deliveryTripStop.delete).toHaveBeenCalledWith({
      where: { id: 5 },
    });
    expect(t.planner.reroute).toHaveBeenCalledWith(9);
  });

  it('điểm đã tới / chuyến đã xong / chành khác chi nhánh → báo lỗi, không ghi gì', async () => {
    const arrived = setup({
      trip: { status: 'running' },
      stop: { status: 'arrived' },
    });
    await expect(
      arrived.svc.assignStopCarrier(5, 7, { id: 1 } as any),
    ).rejects.toThrow('chưa tới');
    const done = setup({ trip: { status: 'done' } });
    await expect(
      done.svc.assignStopCarrier(5, 7, { id: 1 } as any),
    ).rejects.toThrow('đã xong');
    const other = setup({ carrierBranchId: 6 });
    await expect(
      other.svc.assignStopCarrier(5, 7, { id: 1 } as any),
    ).rejects.toThrow('cùng chi nhánh');
    for (const t of [arrived, done, other]) {
      expect(t.prisma.$transaction).not.toHaveBeenCalled();
      expect(t.planner.replan).not.toHaveBeenCalled();
      expect(t.planner.reroute).not.toHaveBeenCalled();
    }
  });
});
