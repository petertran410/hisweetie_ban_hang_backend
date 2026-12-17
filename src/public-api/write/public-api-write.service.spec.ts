import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PublicApiClientContext } from '../core/public-api-context';
import { INVOICE_STATUS } from '../../invoices/dto/invoice-status.constants';
import {
  PublicApiReferenceService,
  lineTotal,
  normalizeVnPhone,
} from './public-api-references.service';
import { PublicApiWriteService } from './public-api-write.service';

const client = (overrides: Partial<PublicApiClientContext> = {}): PublicApiClientContext => ({
  id: 'c1',
  clientId: 'hpa_x',
  name: 'Website',
  scopes: new Set(),
  allowedBranchIds: [],
  actingUserId: 7,
  rateLimitPerHour: 5000,
  ...overrides,
});

const p2002 = () =>
  new Prisma.PrismaClientKnownRequestError('dup', {
    code: 'P2002',
    clientVersion: 'test',
    meta: { target: ['code'] },
  });

describe('normalizeVnPhone / lineTotal', () => {
  it.each([
    ['0912 345 678', '0912345678'],
    ['+84 912-345-678', '0912345678'],
    ['84912345678', '0912345678'],
    ['(091) 234.5678', '0912345678'],
  ])('%s → %s', (raw, expected) => {
    expect(normalizeVnPhone(raw)).toBe(expected);
  });

  it('thành tiền đúng công thức POS', () => {
    expect(lineTotal({ price: 100000, quantity: 3, discount: 5000, discountRatio: 0 })).toBe(285000);
    expect(lineTotal({ price: 100000, quantity: 2, discount: 0, discountRatio: 10 })).toBe(180000);
  });
});

describe('PublicApiReferenceService', () => {
  const build = (rows: any[] = [], extra: any = {}) => {
    const prisma: any = {
      $queryRaw: jest.fn().mockResolvedValue(rows),
      product: { findMany: jest.fn() },
      branch: { findFirst: jest.fn(), findUnique: jest.fn() },
      customer: { findUnique: jest.fn(), findFirst: jest.fn() },
      bankAccount: { count: jest.fn() },
      ...extra,
    };
    const read: any = { resolvePriceMap: jest.fn().mockResolvedValue(new Map()) };
    const customers: any = { create: jest.fn().mockResolvedValue({ id: 99 }) };
    return { prisma, read, customers, refs: new PublicApiReferenceService(prisma, read, customers) };
  };
  const ctx = { branchId: 1, client: client() };

  it('1 khách đang hoạt động trùng SĐT → dùng khách đó, không tạo', async () => {
    const { refs, customers } = build([{ id: 5, code: 'KH000005', isActive: true }]);
    await expect(refs.findOrCreateByPhone({ name: 'A', phone: '+84912345678' }, ctx)).resolves.toBe(5);
    expect(customers.create).not.toHaveBeenCalled();
  });

  it('tài khoản chính + phụ cùng SĐT → chọn tài khoản chính', async () => {
    const { refs } = build([
      { id: 5, code: 'KH005032', isActive: true },
      { id: 6, code: 'KH005032.1', isActive: true },
    ]);
    await expect(refs.findOrCreateByPhone({ name: 'A', phone: '0912345678' }, ctx)).resolves.toBe(5);
  });

  it('2 khách chính trùng SĐT → customer_ambiguous kèm mã', async () => {
    const { refs } = build([
      { id: 5, code: 'KH000005', isActive: true },
      { id: 8, code: 'KH000008', isActive: true },
    ]);
    await expect(refs.findOrCreateByPhone({ name: 'A', phone: '0912345678' }, ctx)).rejects.toMatchObject({
      status: 422,
      code: 'customer_ambiguous',
      details: { codes: ['KH000005', 'KH000008'] },
    });
  });

  it('chỉ có khách đã ngừng → customer_inactive (POS không cho tạo trùng SĐT)', async () => {
    const { refs, customers } = build([{ id: 5, code: 'KH000005', isActive: false }]);
    await expect(refs.findOrCreateByPhone({ name: 'A', phone: '0912345678' }, ctx)).rejects.toMatchObject({
      code: 'customer_inactive',
    });
    expect(customers.create).not.toHaveBeenCalled();
  });

  it('không có → tạo khách với SĐT đã chuẩn hóa, chi nhánh của phiếu', async () => {
    const { refs, customers } = build([]);
    await expect(refs.findOrCreateByPhone({ name: ' Lan ', phone: '+84 912 345 678' }, ctx)).resolves.toBe(99);
    expect(customers.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Lan', contactNumber: '0912345678', branchId: 1, addresses: [] }),
      7,
    );
  });

  it('tạo song song cùng SĐT: bên kia tạo trước (409) → dùng lại khách vừa tạo', async () => {
    const { refs, prisma, customers } = build([]);
    customers.create.mockRejectedValueOnce(new ConflictException('trùng'));
    prisma.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 42, code: 'KH000042', isActive: true }]);
    await expect(refs.findOrCreateByPhone({ name: 'A', phone: '0912345678' }, ctx)).resolves.toBe(42);
  });

  it('trùng mã KH tự sinh → thử lại tối đa 3 lần', async () => {
    const { refs, customers } = build([]);
    customers.create.mockRejectedValueOnce(p2002()).mockRejectedValueOnce(p2002());
    await expect(refs.createCustomerWithRetry({ name: 'A' }, 7)).resolves.toEqual({ id: 99 });
    expect(customers.create).toHaveBeenCalledTimes(3);
  });

  it('dòng hàng: tra theo mã, giá trống → bảng giá, không có → giá gốc', async () => {
    const { refs, prisma, read } = build();
    prisma.product.findMany.mockResolvedValue([
      { id: 1, code: 'SP001', name: 'Bánh', basePrice: new Prisma.Decimal(50000), isActive: true },
      { id: 2, code: 'SP002', name: 'Kẹo', basePrice: new Prisma.Decimal(20000), isActive: true },
    ]);
    read.resolvePriceMap.mockResolvedValue(
      new Map([[1, { price: 45000, priceBookId: 3, priceBookName: 'Sỉ' }]]),
    );
    const lines = await refs.resolveLines(
      [
        { productCode: 'SP001', quantity: 2 },
        { productId: 2, quantity: 1, discount: 1000 },
        { productId: 2, quantity: 1, price: 30000 },
      ],
      { branchId: 1, customerId: 9, client: client() },
    );
    expect(lines.map((line) => [line.productCode, line.price, line.totalPrice])).toEqual([
      ['SP001', 45000, 90000],
      ['SP002', 20000, 19000],
      ['SP002', 30000, 30000],
    ]);
    expect(read.resolvePriceMap).toHaveBeenCalledWith([1, 2], expect.objectContaining({ branchId: 1, customerId: 9, userId: 7 }));
  });

  it('sản phẩm không có / ngừng kinh doanh → 422 kèm danh sách', async () => {
    const { refs, prisma } = build();
    prisma.product.findMany.mockResolvedValue([
      { id: 1, code: 'SP001', name: 'x', basePrice: 1, isActive: false },
    ]);
    await expect(
      refs.resolveLines([{ productId: 1, quantity: 1 }, { productCode: 'ZZZ', quantity: 1 }], {
        branchId: 1,
        client: client(),
      }),
    ).rejects.toMatchObject({ code: 'product_not_found', details: { products: ['ZZZ'] } });
  });

  it('chi nhánh ngoài phạm vi client → 403 branch_forbidden', async () => {
    const { refs } = build();
    await expect(
      refs.resolveBranch({ branchId: 3 }, client({ allowedBranchIds: [1, 2] })),
    ).rejects.toMatchObject({ status: 403, code: 'branch_forbidden' });
  });

  it('client chỉ 1 chi nhánh → bỏ trống branch dùng chi nhánh đó', async () => {
    const { refs } = build();
    await expect(refs.resolveBranch({}, client({ allowedBranchIds: [4] }))).resolves.toBe(4);
  });

  it('chuyển khoản thiếu accountId → 400', async () => {
    const { refs } = build();
    await expect(refs.assertPaymentAccounts([{ method: 'transfer' }])).rejects.toMatchObject({ status: 400 });
  });
});

describe('PublicApiWriteService', () => {
  const build = () => {
    const prisma: any = {
      invoice: { findUnique: jest.fn() },
      order: { findUnique: jest.fn() },
      invoiceDelivery: { findUnique: jest.fn(), update: jest.fn() },
      $transaction: jest.fn(),
    };
    const read: any = { presentById: jest.fn().mockResolvedValue({ id: 1 }) };
    const refs: any = {
      resolveBranch: jest.fn().mockResolvedValue(1),
      resolveCustomer: jest.fn().mockResolvedValue(9),
      resolveLines: jest.fn().mockResolvedValue([
        { productId: 1, productCode: 'SP001', productName: 'x', quantity: 1, price: 10, discount: 0, discountRatio: 0, totalPrice: 10 },
      ]),
      assertPaymentAccounts: jest.fn(),
    };
    const invoices: any = { create: jest.fn(), update: jest.fn() };
    const orders: any = { create: jest.fn().mockResolvedValue({ order: { id: 5 }, warnings: ['x'] }) };
    const invoicePayments: any = { create: jest.fn() };
    const service = new PublicApiWriteService(
      prisma, read, refs, {} as any, {} as any, {} as any, orders, invoices, invoicePayments, {} as any,
    );
    return { service, prisma, invoices, orders, invoicePayments };
  };

  it('tạo HĐ luôn bỏ KM POS, tổng tiền thu = Σ payments', async () => {
    const { service, invoices } = build();
    invoices.create.mockResolvedValue({ id: 11 });
    await service.createInvoice(
      {
        branchId: 1,
        items: [{ productId: 1, quantity: 1 }],
        payments: [{ method: 'cash', amount: 4 }, { method: 'transfer', amount: 6, accountId: 2 }],
      } as any,
      client(),
    );
    expect(invoices.create).toHaveBeenCalledWith(
      expect.objectContaining({ skipPromotions: true, paidAmount: 10, customerId: 9, branchId: 1 }),
      7,
    );
  });

  it('trùng mã HĐ (P2002) → thử lại, lần 3 vẫn trùng thì trả lỗi', async () => {
    const { service, invoices } = build();
    invoices.create.mockRejectedValueOnce(p2002()).mockResolvedValueOnce({ id: 12 });
    await service.createInvoice({ branchId: 1, items: [{ productId: 1, quantity: 1 }] } as any, client());
    expect(invoices.create).toHaveBeenCalledTimes(2);

    invoices.create.mockReset().mockRejectedValue(p2002());
    await expect(
      service.createInvoice({ branchId: 1, items: [{ productId: 1, quantity: 1 }] } as any, client()),
    ).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(invoices.create).toHaveBeenCalledTimes(3);
  });

  it('tạo đơn trả kèm cảnh báo tồn kho của POS', async () => {
    const { service, orders } = build();
    const result = await service.createOrder({ branchId: 1, customerId: 9, items: [{ productId: 1, quantity: 1 }] } as any, client());
    expect(orders.create).toHaveBeenCalledWith(expect.objectContaining({ skipPromotions: true, orderStatus: 'pending' }), 7);
    expect((result as any).warnings).toEqual(['x']);
  });

  it('thu tiền HĐ: hủy → invoice_cancelled; vượt nợ → overpayment; HĐ ngoài chi nhánh → 404', async () => {
    const { service, prisma, invoicePayments } = build();
    prisma.invoice.findUnique.mockResolvedValueOnce({ id: 1, branchId: 1, status: INVOICE_STATUS.CANCELLED, grandTotal: 100, paidAmount: 0 });
    await expect(service.createInvoicePayment(1, { method: 'cash', amount: 10 } as any, client())).rejects.toMatchObject({ code: 'invoice_cancelled' });

    prisma.invoice.findUnique.mockResolvedValueOnce({ id: 1, branchId: 1, status: 3, grandTotal: 100, paidAmount: 60 });
    await expect(service.createInvoicePayment(1, { method: 'cash', amount: 50 } as any, client())).rejects.toMatchObject({ code: 'overpayment', details: { remaining: 40 } });

    prisma.invoice.findUnique.mockResolvedValueOnce({ id: 1, branchId: 2, status: 3, grandTotal: 100, paidAmount: 0 });
    await expect(service.createInvoicePayment(1, { method: 'cash', amount: 5 } as any, client({ allowedBranchIds: [1] }))).rejects.toMatchObject({ status: 404 });
    expect(invoicePayments.create).not.toHaveBeenCalled();
  });

  it('giao hàng: trạng thái đi qua InvoicesService với mã số POS', async () => {
    const { service, prisma, invoices } = build();
    prisma.invoice.findUnique.mockResolvedValue({ id: 1, branchId: 1, status: 3 });
    await service.updateInvoiceDelivery(1, { status: 'delivered' }, client());
    expect(invoices.update).toHaveBeenCalledWith(1, { status: INVOICE_STATUS.DELIVERED }, 7);
  });

  it('giao hàng: HĐ không có dòng giao hàng mà gửi mã vận đơn → no_delivery', async () => {
    const { service, prisma } = build();
    prisma.invoice.findUnique.mockResolvedValue({ id: 1, branchId: 1, status: 3 });
    prisma.$transaction.mockImplementation((work: any) => work(prisma));
    prisma.invoiceDelivery.findUnique.mockResolvedValue(null);
    await expect(service.updateInvoiceDelivery(1, { trackingCode: 'GHN123' }, client())).rejects.toMatchObject({ code: 'no_delivery' });
  });
});
