import { CustomersService } from './customers.service';

/** Phần module Tracking: chành của khách + xoá toạ độ khi đổi địa chỉ */
describe('CustomersService.update — chành xe & toạ độ địa chỉ', () => {
  const existingAddress = {
    id: 11,
    address: '12 Lê Lợi',
    wardCode: '26734',
    wardName: 'Phường Bến Thành',
    newWardCode: null,
    newWardName: null,
  };
  /** found = số chành tìm thấy trong DB (mặc định: đủ) */
  const build = (found?: number) => {
    const tx = {
      customer: { update: jest.fn().mockResolvedValue({ id: 7, code: 'KH7' }) },
      carrier: {
        count: jest.fn(
          (q: { where: { id: { in: number[] } } }) =>
            found ?? q.where.id.in.length,
        ),
      },
      customerCarrier: { deleteMany: jest.fn(), createMany: jest.fn() },
      customerAddress: {
        findMany: jest.fn().mockResolvedValue([existingAddress]),
        deleteMany: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      },
    };
    const prisma = {
      customer: { findUnique: jest.fn().mockResolvedValue({ id: 7 }) },
      customerGroupDetail: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    const service = new CustomersService(
      prisma as any,
      { create: jest.fn() } as any,
      { syncSingleAsync: jest.fn() } as any,
      {} as any,
      { notifyTaxCodeChangedAsync: jest.fn() } as any,
    );
    jest
      .spyOn(service as any, 'checkPhoneDuplicate')
      .mockResolvedValue(undefined);
    return { service, tx };
  };

  it('gắn nhiều chành: thay toàn bộ danh sách, đúng 1 chành mặc định (★)', async () => {
    const { service, tx } = build();
    await service.update(7, {
      carriers: [
        { carrierId: 3 },
        { carrierId: 5, isDefault: true },
        { carrierId: 3 },
      ],
    });
    expect(tx.carrier.count).toHaveBeenCalledWith({
      where: { id: { in: [3, 5] } },
    });
    expect(tx.customerCarrier.deleteMany).toHaveBeenCalledWith({
      where: { customerId: 7 },
    });
    expect(tx.customerCarrier.createMany).toHaveBeenCalledWith({
      data: [
        { customerId: 7, carrierId: 3, isDefault: false },
        { customerId: 7, carrierId: 5, isDefault: true },
      ],
    });
    expect(tx.customer.update.mock.calls[0][0].data).not.toHaveProperty(
      'carriers',
    );
  });

  it('chành không tồn tại → báo lỗi; [] = bỏ hết; không gửi = không đổi', async () => {
    const bad = build(1);
    await expect(
      bad.service.update(7, {
        carriers: [{ carrierId: 3 }, { carrierId: 99 }],
      }),
    ).rejects.toThrow('Chành xe không tồn tại');
    expect(bad.tx.customerCarrier.deleteMany).not.toHaveBeenCalled();

    const clear = build();
    await clear.service.update(7, { carriers: [] });
    expect(clear.tx.customerCarrier.deleteMany).toHaveBeenCalled();
    expect(clear.tx.customerCarrier.createMany).not.toHaveBeenCalled();

    const keep = build();
    await keep.service.update(7, { name: 'A' });
    expect(keep.tx.customerCarrier.deleteMany).not.toHaveBeenCalled();
  });

  it('đổi số nhà / phường → xoá toạ độ + geocode của địa chỉ đó; không đổi → giữ', async () => {
    const { service, tx } = build();
    await service.update(7, {
      addresses: [{ id: 11, address: '99 Hai Bà Trưng', cityCode: '79' }],
    });
    expect(tx.customerAddress.update.mock.calls[0][0].data).toMatchObject({
      address: '99 Hai Bà Trưng',
      latitude: null,
      longitude: null,
      geocodePrecision: null,
      geocodeProvider: null,
      geocodedAt: null,
    });

    tx.customerAddress.update.mockClear();
    await service.update(7, {
      addresses: [
        {
          id: 11,
          address: ' 12 Lê Lợi ',
          wardName: 'Phường Bến Thành',
          label: 'Kho',
          cityCode: '79',
        },
      ],
    });
    expect(tx.customerAddress.update.mock.calls[0][0].data).not.toHaveProperty(
      'latitude',
    );
  });
});
