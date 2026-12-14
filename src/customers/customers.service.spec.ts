import { CustomersService } from './customers.service';
import { INVOICE_STATUS } from '../invoices/dto';

describe('CustomersService.getShippingFeeHistory', () => {
  const buildService = (findManyMock: jest.Mock) => {
    const prisma = {
      invoice: { findMany: findManyMock },
    };
    return new CustomersService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
  };

  it('trả đúng 5 hóa đơn shippingFee > 0 với source=field', async () => {
    const invoices = Array.from({ length: 5 }, (_, i) => ({
      code: `HD${i + 1}`,
      purchaseDate: new Date(`2026-09-0${5 - i}`),
      shippingFee: 10000 + i * 1000,
      details: [],
    }));
    const service = buildService(jest.fn().mockResolvedValue(invoices));

    const result = await service.getShippingFeeHistory(1);

    expect(result).toHaveLength(5);
    expect(result.every((r) => r.source === 'field')).toBe(true);
    expect(result[0].amount).toBe(10000);
  });

  it('fallback sang item SHIP khi shippingFee = 0 nhưng SHIP > 0', async () => {
    const service = buildService(
      jest.fn().mockResolvedValue([
        {
          code: 'HD-SHIP',
          purchaseDate: new Date('2026-09-05'),
          shippingFee: 0,
          details: [
            { totalPrice: 15000 },
            { totalPrice: 5000 },
          ],
        },
      ]),
    );

    const result = await service.getShippingFeeHistory(1);

    expect(result).toHaveLength(1);
    expect(result[0].source).toBe('item');
    expect(result[0].amount).toBe(20000);
  });

  it('loại hóa đơn shippingFee = 0 và không có SHIP', async () => {
    const service = buildService(
      jest.fn().mockResolvedValue([
        {
          code: 'HD-ZERO',
          purchaseDate: new Date('2026-09-05'),
          shippingFee: 0,
          details: [],
        },
        {
          code: 'HD-OK',
          purchaseDate: new Date('2026-09-04'),
          shippingFee: 8000,
          details: [],
        },
      ]),
    );

    const result = await service.getShippingFeeHistory(1);

    expect(result).toHaveLength(1);
    expect(result[0].code).toBe('HD-OK');
    expect(result[0].amount).toBe(8000);
  });

  it('chỉ trả tối đa 5 dù có nhiều hơn 5 hóa đơn hợp lệ', async () => {
    const invoices = Array.from({ length: 7 }, (_, i) => ({
      code: `HD${i + 1}`,
      purchaseDate: new Date(`2026-09-0${7 - i}`),
      shippingFee: 5000 + i * 1000,
      details: [],
    }));
    const service = buildService(jest.fn().mockResolvedValue(invoices));

    const result = await service.getShippingFeeHistory(1);

    expect(result).toHaveLength(5);
  });

  it('loại hóa đơn CANCELLED khỏi query', async () => {
    const findManyMock = jest.fn().mockResolvedValue([]);
    const service = buildService(findManyMock);

    await service.getShippingFeeHistory(42);

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          customerId: 42,
          status: { not: INVOICE_STATUS.CANCELLED },
        }),
      }),
    );
  });

  it('trả mảng rỗng khi không có hóa đơn', async () => {
    const service = buildService(jest.fn().mockResolvedValue([]));

    const result = await service.getShippingFeeHistory(99);

    expect(result).toEqual([]);
  });

  it('query lấy buffer 20 và sắp xếp purchaseDate desc', async () => {
    const findManyMock = jest.fn().mockResolvedValue([]);
    const service = buildService(findManyMock);

    await service.getShippingFeeHistory(1);

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: { purchaseDate: 'desc' },
        take: 20,
      }),
    );
  });
});

describe('CustomersService.update → thông báo Lark đổi mã số thuế', () => {
  const buildService = (before: any, after: any) => {
    const notify = {
      notifyTaxCodeChangedAsync: jest.fn(),
      createNewCustomerTaskAsync: jest.fn(),
    };
    const tx = { customer: { update: jest.fn().mockResolvedValue(after) } };
    const prisma = {
      customer: { findUnique: jest.fn().mockResolvedValue(before) },
      customerGroupDetail: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn().mockResolvedValue({ name: 'Bình' }) },
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    const service = new CustomersService(
      prisma as any,
      { create: jest.fn() } as any,
      { syncSingleAsync: jest.fn() } as any,
      {} as any,
      notify as any,
    );
    return { service, notify };
  };

  const base = { id: 7, code: 'KH7', name: 'A', isActive: true };

  it('gửi khi mã số thuế đổi', async () => {
    const { service, notify } = buildService(
      { ...base, taxCode: '0101' },
      { ...base, taxCode: '0202' },
    );

    await service.update(7, { taxCode: '0202' } as any, 3);

    expect(notify.notifyTaxCodeChangedAsync).toHaveBeenCalledWith({
      customerId: 7,
      oldTaxCode: '0101',
      newTaxCode: '0202',
      actorUserId: 3,
    });
  });

  it('gửi khi thêm mã số thuế lần đầu', async () => {
    const { service, notify } = buildService(
      { ...base, taxCode: null },
      { ...base, taxCode: '0303' },
    );

    await service.update(7, { taxCode: '0303' } as any);

    expect(notify.notifyTaxCodeChangedAsync).toHaveBeenCalledTimes(1);
  });

  it('không gửi khi chỉ sửa trường khác hoặc MST chỉ khác khoảng trắng / null ↔ rỗng', async () => {
    const cases = [
      [{ taxCode: '0101' }, { taxCode: '0101', name: 'B' }],
      [{ taxCode: '0101' }, { taxCode: ' 0101 ' }],
      [{ taxCode: null }, { taxCode: '' }],
    ];
    for (const [before, after] of cases) {
      const { service, notify } = buildService(
        { ...base, ...before },
        { ...base, ...after },
      );
      await service.update(7, { name: 'B' } as any);
      expect(notify.notifyTaxCodeChangedAsync).not.toHaveBeenCalled();
    }
  });
});

describe('CustomersService.update → gán Sale PIC cho khách cũ', () => {
  it('khách chưa có policy: tạo policy "Chưa thiết lập", không tự áp "Không công nợ"', async () => {
    const before = { id: 7, code: 'KH7', name: 'A', isActive: true };
    const upsert = jest.fn().mockResolvedValue({});
    const tx = {
      customer: { update: jest.fn().mockResolvedValue(before) },
      user: { findFirst: jest.fn().mockResolvedValue({ id: 5 }) },
      customerDebtPolicy: { upsert },
    };
    const prisma = {
      customer: { findUnique: jest.fn().mockResolvedValue(before) },
      customerGroupDetail: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn().mockResolvedValue({ name: 'Bình' }) },
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    const service = new CustomersService(
      prisma as any,
      { create: jest.fn() } as any,
      { syncSingleAsync: jest.fn() } as any,
      {} as any,
      { notifyTaxCodeChangedAsync: jest.fn() } as any,
    );

    await service.update(7, { salePicId: 5 } as any, 3);

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          salePicId: 5,
          debtForm: null,
          requireFullPaymentForInvoice: false,
        }),
        update: { salePicId: 5, updatedBy: 3 },
      }),
    );
  });
});

describe('CustomersService.findAll → sắp theo ngày giao dịch gần nhất', () => {
  // 3 khách có hóa đơn (1, 2, 3), 4 khách chưa mua lần nào (11..14).
  const withInvoice = [1, 2, 3];
  const noInvoice = [11, 12, 13, 14];
  const lastDate = (id: number) => new Date(2026, 10, id);

  const build = () => {
    const groupBy = jest.fn((args: any) => {
      const ids: number[] = args.orderBy
        ? (args.orderBy[0]._max.purchaseDate === 'desc'
            ? [...withInvoice].reverse()
            : withInvoice
          ).slice(args.skip, args.skip + args.take)
        : args.where.customerId.in.filter((id: number) =>
            withInvoice.includes(id),
          );
      return Promise.resolve(
        ids.map((id) => ({
          customerId: id,
          _max: { purchaseDate: lastDate(id) },
        })),
      );
    });
    const findMany = jest.fn((args: any) =>
      Promise.resolve(
        args.where.id
          ? // DB không giữ thứ tự của danh sách id.
            [...args.where.id.in]
              .sort((a: number, b: number) => a - b)
              .map((id: number) => ({ id, totalDebt: 0 }))
          : noInvoice
              .slice(args.skip, args.skip + args.take)
              .map((id) => ({ id })),
      ),
    );
    const count = jest.fn((args: any) =>
      Promise.resolve(args.where.AND ? withInvoice.length : 7),
    );
    const service = new CustomersService(
      {
        invoice: { groupBy },
        customer: { findMany, count },
        $queryRaw: jest.fn().mockResolvedValue([]),
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const page = async (orderDirection: 'asc' | 'desc', skip: number) => {
      const result = await service.findAll({
        orderBy: 'lastTransactionDate',
        orderDirection,
        pageSize: 2,
        currentItem: skip,
      } as any);
      return { ids: result.data.map((c) => c.id), result };
    };
    return { page, groupBy };
  };

  it.each([
    ['desc', [3, 2, 1, 11, 12, 13, 14]],
    ['asc', [1, 2, 3, 11, 12, 13, 14]],
  ] as const)(
    '%s: lật hết trang thì mỗi khách đúng một lần, khách chưa mua luôn ở cuối',
    async (direction, expected) => {
      const { page } = build();
      const seen: number[] = [];
      for (let skip = 0; skip < 7; skip += 2) {
        const { ids, result } = await page(direction, skip);
        expect(result.total).toBe(7);
        seen.push(...ids);
      }
      expect(seen).toEqual(expected);
    },
  );

  it('trả ngày giao dịch, khách chưa mua là null', async () => {
    const { page } = build();
    const { result } = await page('desc', 2);
    expect(result.data.map((c) => c.lastTransactionDate)).toEqual([
      lastDate(1),
      null,
    ]);
  });

  it('bỏ hóa đơn hủy và hóa đơn khách vãng lai khỏi phép gom nhóm', async () => {
    const { page, groupBy } = build();
    await page('desc', 0);
    const sortCall = groupBy.mock.calls.find(([args]) => args.orderBy)![0];
    expect(sortCall.where).toMatchObject({
      customerId: { not: null },
      status: { not: INVOICE_STATUS.CANCELLED },
    });
  });
});

describe('CustomersService.create → nhân bản khách', () => {
  const buildService = (existing: { name?: any; code?: any }) => {
    const prisma = {
      customer: {
        findFirst: jest.fn((args: any) => {
          if (args.where.name) return Promise.resolve(existing.name ?? null);
          if (args.where.code) return Promise.resolve(existing.code ?? null);
          return Promise.resolve(null); // kiểm tra trùng SĐT
        }),
        count: jest.fn().mockResolvedValue(10),
      },
      $transaction: jest.fn(() =>
        Promise.reject(new Error('STOP_AFTER_CHECKS')),
      ),
    };
    const service = new CustomersService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return { service, prisma };
  };
  const dto = (over: any = {}) =>
    ({
      name: ' Khách B ',
      addresses: [{ isDefault: true, newCityCode: '79' }],
      ...over,
    }) as any;

  it('tên trùng (không phân biệt hoa thường) → 409', async () => {
    const { service, prisma } = buildService({
      name: { code: 'KH1', name: 'khách b' },
    });
    await expect(service.create(dto({ duplicateFromId: 1 }))).rejects.toThrow(
      'Tên khách hàng "Khách B" đã có (KH1)',
    );
    expect(prisma.customer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { name: { equals: 'Khách B', mode: 'insensitive' } },
      }),
    );
  });

  it('mã trùng → 409', async () => {
    const { service } = buildService({ code: { name: 'Khách A' } });
    await expect(
      service.create(dto({ duplicateFromId: 1, code: 'KH1' })),
    ).rejects.toThrow('Mã khách hàng "KH1" đã dùng cho "Khách A"');
  });

  it('tên, mã chưa có → qua kiểm tra, đi tiếp tới bước tạo', async () => {
    const { service, prisma } = buildService({});
    await expect(
      service.create(dto({ duplicateFromId: 1, code: 'KH2' })),
    ).rejects.toThrow('STOP_AFTER_CHECKS');
    expect(prisma.$transaction).toHaveBeenCalled();
  });

  it('tạo khách thường (không nhân bản) không kiểm tra trùng tên', async () => {
    const { service, prisma } = buildService({
      name: { code: 'KH1', name: 'Khách B' },
    });
    await expect(service.create(dto())).rejects.toThrow('STOP_AFTER_CHECKS');
    expect(prisma.customer.findFirst).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ name: expect.anything() }),
      }),
    );
  });
});
