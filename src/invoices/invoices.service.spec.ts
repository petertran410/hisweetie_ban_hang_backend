import { InvoicesService } from './invoices.service';
import { INVOICE_STATUS } from './dto';
import { ORDER_STATUS } from '../orders/dto/order-status.constants';
import { createDocumentQrPayload } from '../common/document-qr.util';

describe('InvoicesService findAll', () => {
  it.each(['createdAt', 'remainingAmount'])(
    'trả loại công nợ khi sắp xếp theo %s',
    async (orderBy) => {
      const invoice = {
        id: 1,
        customer: { id: 2, debtPolicy: { debtRuleType: 'TERM_DAYS' } },
        grandTotal: 100_000,
        paidAmount: 0,
      };
      const prisma = {
        invoice: {
          findMany: jest.fn().mockResolvedValue([invoice]),
          count: jest.fn().mockResolvedValue(1),
        },
        $queryRawUnsafe: jest.fn().mockResolvedValue([{ id: 1 }]),
      };
      const service = new InvoicesService(
        prisma as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
      jest
        .spyOn(service as any, 'getInvoiceReturnSummaries')
        .mockResolvedValue(new Map());
      jest
        .spyOn(service as any, 'attachPriceBookWarnings')
        .mockImplementation(async (rows: any[]) => rows);

      const result = await service.findAll({ orderBy } as any);

      expect(prisma.invoice.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            customer: expect.objectContaining({
              select: expect.objectContaining({
                debtPolicy: {
                  select: {
                    debtRuleType: true,
                    requireFullPaymentForInvoice: true,
                  },
                },
              }),
            }),
          }),
        }),
      );
      expect(result.data[0].customer?.debtPolicy?.debtRuleType).toBe(
        'TERM_DAYS',
      );
    },
  );
});

describe('InvoicesService cold cargo filter', () => {
  const createService = () =>
    new InvoicesService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

  it('adds a product cargoType=COLD relation filter when enabled', async () => {
    const findMany = jest.fn().mockResolvedValue([{ id: 5 }]);
    const service = new InvoicesService(
      { invoice: { findMany } } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    const where = await (service as any).buildInvoiceListWhere({
      hasColdItems: true,
    });

    // Nhóm "Cảnh báo hóa đơn" (OR) quy về danh sách id
    expect(findMany.mock.calls[0][0].where.AND).toEqual([
      { OR: [{ details: { some: { product: { cargoType: 'COLD' } } } }] },
    ]);
    expect(where.id).toEqual({ in: [5] });
  });

  it('does not add a cold relation filter by default', async () => {
    const service = createService();

    const where = await (service as any).buildInvoiceListWhere({});

    expect(where.details).toBeUndefined();
  });
});

describe('InvoicesService delivery reporting', () => {
  const createInvoice = (
    deliveredAt: Date | null,
    status: number = INVOICE_STATUS.PROCESSING,
  ) => ({
    id: 1,
    code: 'HDTEST001',
    status,
    statusValue: 'Đang xử lý',
    deliveredAt,
    createdBy: 7,
    customerId: null,
    branchId: 1,
    orderId: null,
    details: [],
    customer: null,
    payments: [],
    delivery: null,
    branch: null,
    soldBy: null,
    purchaseDate: new Date('2026-08-27T09:00:00.000Z'),
    grandTotal: 100_000,
    totalAmount: 100_000,
    discount: 0,
    discountRatio: 0,
    shippingFee: 0,
    paidAmount: 0,
    debtAmount: 100_000,
    description: null,
    usingCod: false,
    priceBookName: null,
  });

  const createService = (
    currentInvoice: ReturnType<typeof createInvoice>,
    firstPackingSlipAt: Date | null = null,
  ) => {
    const tx = {
      invoice: {
        findUnique: jest.fn().mockResolvedValue(currentInvoice),
        update: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            ...currentInvoice,
            ...data,
            creator: { id: currentInvoice.createdBy, name: 'Người tạo' },
            priceBook: null,
          }),
        ),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: 'Người báo đơn' }),
      },
      packingSlipInvoice: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            firstPackingSlipAt
              ? { packingSlip: { createdAt: firstPackingSlipAt } }
              : null,
          ),
      },
      invoicePromotionLog: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      returnOrder: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      inventory: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const prisma = {
      invoice: { findUnique: jest.fn().mockResolvedValue(currentInvoice) },
      user: tx.user,
      $transaction: jest.fn((callback) => callback(tx)),
    };
    (tx as any).$queryRaw = jest.fn().mockResolvedValue([{ id: 1 }]);
    const auditLogs = { create: jest.fn().mockResolvedValue(undefined) };
    const service = new InvoicesService(
      prisma as any,
      {} as any,
      {} as any,
      auditLogs as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    jest.spyOn(service, 'findOne').mockResolvedValue(currentInvoice as any);

    return { service, tx };
  };

  afterEach(() => {
    jest.useRealTimers();
  });

  it('ghi mốc báo đơn khi chuyển trực tiếp sang Giao thành công', async () => {
    const reportedAt = new Date('2026-08-27T09:30:00.000Z');
    jest.useFakeTimers().setSystemTime(reportedAt);
    const { service, tx } = createService(createInvoice(null));

    await service.update(1, { status: INVOICE_STATUS.DELIVERED } as any, 9);

    expect(tx.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: expect.objectContaining({
          status: INVOICE_STATUS.DELIVERED,
          deliveredAt: reportedAt,
        }),
      }),
    );
  });

  it('giữ nguyên mốc giao sớm nhất khi hóa đơn đã có deliveredAt', async () => {
    const firstDeliveredAt = new Date('2026-08-26T09:30:00.000Z');
    const { service, tx } = createService(createInvoice(firstDeliveredAt));

    await service.update(1, { status: INVOICE_STATUS.DELIVERED } as any, 9);

    const updateInput = tx.invoice.update.mock.calls[0][0];
    expect(updateInput.data.deliveredAt).toBeUndefined();
  });

  it('ưu tiên mốc phiếu giao sớm nhất khi dữ liệu cũ chưa có deliveredAt', async () => {
    const firstPackingSlipAt = new Date('2026-08-26T08:00:00.000Z');
    const { service, tx } = createService(
      createInvoice(null),
      firstPackingSlipAt,
    );

    await service.update(1, { status: INVOICE_STATUS.DELIVERED } as any, 9);

    const updateInput = tx.invoice.update.mock.calls[0][0];
    expect(updateInput.data.deliveredAt).toEqual(firstPackingSlipAt);
  });

  it('không xem thao tác Hoàn thành là một lần báo đơn', async () => {
    const { service, tx } = createService(createInvoice(null));

    await service.update(1, { status: INVOICE_STATUS.COMPLETED } as any, 9);

    const updateInput = tx.invoice.update.mock.calls[0][0];
    expect(updateInput.data.deliveredAt).toBeUndefined();
    expect(tx.packingSlipInvoice.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    INVOICE_STATUS.PROCESSING,
    INVOICE_STATUS.PACKED,
    INVOICE_STATUS.LOADING,
    INVOICE_STATUS.DELIVERED,
    INVOICE_STATUS.FAILED_DELIVERY,
    INVOICE_STATUS.RETURNED,
    INVOICE_STATUS.COMPLETED,
  ])(
    'cho phép hủy hóa đơn ở trạng thái %s khi đã qua endpoint hủy',
    async (status) => {
      const { service, tx } = createService(createInvoice(null, status));

      await service.update(1, { status: INVOICE_STATUS.CANCELLED } as any, 9, {
        cancellationAuthorized: true,
      });

      expect(tx.invoice.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: INVOICE_STATUS.CANCELLED,
            debtAmount: 0,
          }),
        }),
      );
    },
  );

  it('từ chối hủy khi đi qua endpoint cập nhật thông thường', async () => {
    const { service, tx } = createService(createInvoice(null));

    await expect(
      service.update(1, { status: INVOICE_STATUS.CANCELLED } as any, 9),
    ).rejects.toThrow('Vui lòng sử dụng chức năng Hủy hóa đơn');
    expect(tx.invoice.update).not.toHaveBeenCalled();
  });

  it('tính lại tổng và công nợ khi cập nhật phí giao hàng', async () => {
    const { service, tx } = createService(createInvoice(null));

    await service.update(1, { shippingFee: 15_000 } as any, 9);

    expect(tx.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          shippingFee: 15_000,
          grandTotal: 115_000,
          debtAmount: 115_000,
        }),
      }),
    );
  });

  it('giữ nguyên phí giao hàng khi patch không gửi field', async () => {
    const invoice = { ...createInvoice(null), shippingFee: 15_000 };
    const { service, tx } = createService(invoice);

    await service.update(1, { description: 'Ghi chú mới' } as any, 9);

    const updateInput = tx.invoice.update.mock.calls[0][0];
    expect(updateInput.data.shippingFee).toBeUndefined();
    expect(updateInput.data.grandTotal).toBeUndefined();
  });

  describe('sửa hóa đơn đã Giao thành công / Hoàn thành', () => {
    const FINALIZED_ERROR =
      'Bạn không có quyền sửa hóa đơn đã giao thành công / hoàn thành';

    it.each([INVOICE_STATUS.DELIVERED, INVOICE_STATUS.COMPLETED])(
      'chặn sửa nội dung khi thiếu quyền update_finalized (trạng thái %s)',
      async (status) => {
        const { service, tx } = createService(createInvoice(null, status));

        await expect(
          service.update(1, { shippingFee: 15_000 } as any, 9),
        ).rejects.toThrow(FINALIZED_ERROR);
        await expect(
          service.update(1, { items: [] } as any, 9),
        ).rejects.toThrow(FINALIZED_ERROR);
        expect(tx.invoice.update).not.toHaveBeenCalled();
      },
    );

    it.each([
      [INVOICE_STATUS.DELIVERED, { status: INVOICE_STATUS.COMPLETED }],
      [INVOICE_STATUS.DELIVERED, { description: 'Ghi chú mới' }],
      [INVOICE_STATUS.COMPLETED, { status: INVOICE_STATUS.DELIVERED }],
      [INVOICE_STATUS.COMPLETED, { description: 'Ghi chú mới' }],
    ])(
      'vẫn cho đổi trạng thái / ghi chú khi thiếu quyền (trạng thái %s)',
      async (status, dto) => {
        const { service, tx } = createService(createInvoice(null, status));

        await service.update(1, dto as any, 9);

        expect(tx.invoice.update).toHaveBeenCalled();
      },
    );

    it('cho sửa nội dung khi có quyền update_finalized', async () => {
      const { service, tx } = createService(
        createInvoice(null, INVOICE_STATUS.DELIVERED),
      );

      await service.update(1, { shippingFee: 15_000 } as any, 9, {
        finalizedEditAuthorized: true,
      });

      expect(tx.invoice.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ shippingFee: 15_000 }),
        }),
      );
    });

    it('không áp dụng cho hóa đơn chưa giao', async () => {
      const { service, tx } = createService(
        createInvoice(null, INVOICE_STATUS.PROCESSING),
      );

      await service.update(1, { shippingFee: 15_000 } as any, 9);

      expect(tx.invoice.update).toHaveBeenCalled();
    });
  });

  it('khóa invoice trước khi đọc trong update transaction', async () => {
    const { service, tx } = createService(createInvoice(null));
    const calls: string[] = [];
    (tx as any).$queryRaw.mockImplementation(() => {
      calls.push('lock');
      return Promise.resolve([{ id: 1 }]);
    });
    tx.invoice.findUnique.mockImplementation(() => {
      calls.push('read');
      return Promise.resolve(createInvoice(null));
    });

    await service.update(1, { description: 'Ghi chú mới' } as any, 9);

    expect(calls.slice(0, 2)).toEqual(['lock', 'read']);
  });
});

describe('InvoicesService customer invoice debt guard', () => {
  const createService = () =>
    new InvoicesService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

  const policy = (requireFullPaymentForInvoice: boolean) => ({
    debtForm: 'TRUST',
    hasCreditLimit: false,
    hasTermDays: false,
    isActive: true,
    requireFullPaymentForInvoice,
  });

  it('chặn thanh toán thiếu khi chính sách yêu cầu trả đủ', () => {
    const service = createService() as any;

    expect(() =>
      service.assertCustomerInvoiceCanBeCreated({
        policy: policy(true),
        paidAmount: 98,
        grandTotal: 100,
        mode: 'invoice',
      }),
    ).toThrow('Khách hàng không được phép phát sinh công nợ');
  });

  it('chặn thanh toán thiếu khi chính sách yêu cầu trả đủ và phương thức là chuyển khoản', () => {
    const service = createService() as any;

    expect(() =>
      service.assertCustomerInvoiceCanBeCreated({
        policy: policy(true),
        paidAmount: 50,
        grandTotal: 100,
        mode: 'order',
        paymentMethod: 'transfer',
      }),
    ).toThrow('Khách hàng không được phép phát sinh công nợ');
  });

  it('cho phép tạo hóa đơn khi chính sách yêu cầu trả đủ nhưng phương thức là tiền mặt', () => {
    const service = createService() as any;

    expect(() =>
      service.assertCustomerInvoiceCanBeCreated({
        policy: policy(true),
        paidAmount: 0,
        grandTotal: 100,
        mode: 'invoice',
        paymentMethod: 'cash',
      }),
    ).not.toThrow();

    expect(() =>
      service.assertCustomerInvoiceCanBeCreated({
        policy: policy(true),
        paidAmount: 0,
        grandTotal: 100,
        mode: 'order',
        paymentMethod: 'cash',
      }),
    ).not.toThrow();
  });

  it('cho phép thanh toán thiếu khi cờ cũ đang tắt', () => {
    const service = createService() as any;

    expect(() =>
      service.assertCustomerInvoiceCanBeCreated({
        policy: policy(false),
        paidAmount: 0,
        grandTotal: 100,
        mode: 'invoice',
      }),
    ).not.toThrow();
  });

  it('cho phép đúng đủ tiền khi chính sách yêu cầu trả đủ', () => {
    const service = createService() as any;

    expect(() =>
      service.assertCustomerInvoiceCanBeCreated({
        policy: policy(true),
        paidAmount: 100,
        grandTotal: 100,
        mode: 'order',
        paymentMethod: 'transfer',
      }),
    ).not.toThrow();
  });

  describe('createFromOrder', () => {
    const createFromOrderService = (
      orderPaymentType: string,
      overrides: {
        grandTotal?: number;
        payments?: Array<{ amount: number; status: number; code: string }>;
        totalDebt?: number;
      } = {},
    ) => {
      const payments = overrides.payments ?? [];
      // Phiếu thu của các lần thanh toán còn hiệu lực trên đơn (đơn chưa có HĐ).
      const activePayments = payments.filter((payment) => payment.status !== 2);
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([]),
        order: {
          findUnique: jest.fn().mockResolvedValue({
            id: 1,
            status: ORDER_STATUS.CONFIRMED,
            branchId: 1,
            customerId: 7,
            grandTotal: overrides.grandTotal ?? 100,
            items: [],
            payments,
            invoices: [],
            paymentNotes: [{ paymentType: orderPaymentType }],
            customer: {
              id: 7,
              totalDebt: overrides.totalDebt ?? 0,
              debtPolicy: policy(true),
            },
          }),
        },
        debtTicketCustomer: { findFirst: jest.fn().mockResolvedValue(null) },
        invoice: {
          aggregate: jest.fn().mockResolvedValue({ _sum: { grandTotal: 0 } }),
          findMany: jest.fn().mockResolvedValue([]),
        },
        orderPayment: {
          findMany: jest
            .fn()
            .mockResolvedValue(
              activePayments.map(({ code }) => ({ code, orderId: 1 })),
            ),
        },
        cashFlow: {
          findMany: jest
            .fn()
            .mockResolvedValue(
              activePayments.map(({ code, amount }) => ({ code, amount })),
            ),
        },
      };
      const prisma = {
        $transaction: jest.fn((fn: (client: any) => unknown) => fn(tx)),
      };
      return new InvoicesService(
        prisma as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
    };

    it('chặn khi đơn ghi chú chuyển khoản dù màn tạo hóa đơn chọn tiền mặt', async () => {
      const service = createFromOrderService('transfer');

      await expect(
        service.createFromOrder(
          1,
          { paymentNoteType: 'cash', paymentType: 'cash' } as any,
          1,
          true,
        ),
      ).rejects.toThrow(
        'chọn Tiền mặt ở màn tạo hóa đơn không được miễn kiểm tra',
      );
    });

    it('không tính 2 lần tiền đã trả trên đơn (đơn 1M, trả 500k)', async () => {
      // 500k trả trên đơn đã là phiếu thu → công nợ khách −500k. Trước khi sửa:
      // 500k + 500k (công nợ âm) = đủ → tạo được HĐ còn nợ 500k.
      const service = createFromOrderService('transfer', {
        grandTotal: 1000000,
        payments: [{ amount: 500000, status: 1, code: 'TTDH1-1' }],
        totalDebt: -500000,
      });

      await expect(
        service.createFromOrder(
          1,
          { paymentNoteType: 'transfer', paymentType: 'transfer' } as any,
          1,
          true,
        ),
      ).rejects.toThrow('Đơn hàng chưa được thanh toán đủ nên không thể tạo');
    });

    it('vẫn miễn kiểm tra khi chính đơn ghi chú thu tiền mặt', async () => {
      const service = createFromOrderService('cash');

      // Vượt qua kiểm tra công nợ, dừng ở bước sau vì đơn không có dòng hàng.
      await expect(
        service.createFromOrder(
          1,
          { paymentNoteType: 'cash', paymentType: 'cash' } as any,
          1,
          true,
        ),
      ).rejects.toThrow('Tất cả sản phẩm trong đơn hàng đã được xuất hóa đơn');
    });
  });
});

describe('InvoicesService optimized list contracts', () => {
  const createService = (prisma: any) =>
    new InvoicesService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

  it('getTotals chỉ tải invoice có return order để điều chỉnh totals', async () => {
    const prisma = {
      invoice: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: {
            totalAmount: 1000,
            grandTotal: 1000,
            paidAmount: 100,
            debtAmount: 900,
          },
          _count: { _all: 2 },
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 2,
            grandTotal: 500,
            paidAmount: 0,
          },
        ]),
      },
      returnOrder: {
        groupBy: jest.fn().mockResolvedValue([
          {
            invoiceId: 2,
            status: 4,
            refundType: 'cash_refund',
            _sum: {
              refundAmount: 100,
              refundedAmount: 100,
            },
          },
        ]),
      },
    };
    const service = createService(prisma);
    jest
      .spyOn(service as any, 'buildInvoiceListWhere')
      .mockResolvedValue({ branchId: 1 });

    const totals = await service.getTotals({} as any);

    expect(prisma.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [2] } },
      }),
    );
    expect(totals.returnOrderAmount).toBe(100);
    expect(totals.cashRefundAmount).toBe(100);
    expect(totals.remainingAmount).toBe(900);
  });

  it('findPickupDetails chỉ select dữ liệu cần cho phiếu pick-up', async () => {
    const prisma = {
      invoice: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const service = createService(prisma);

    await service.findPickupDetails([3, 5]);

    expect(prisma.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [3, 5] } },
        select: expect.objectContaining({
          id: true,
          code: true,
          customer: expect.any(Object),
          details: expect.objectContaining({
            select: expect.objectContaining({
              productCode: true,
              productName: true,
              quantity: true,
              conditionType: true,
            }),
          }),
        }),
      }),
    );
  });
});

describe('InvoicesService source shipping fee allocation', () => {
  const service = new InvoicesService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  ) as any;

  it('phân bổ toàn bộ phần phí còn lại khi DTO không gửi shippingFee', () => {
    expect(
      service.allocateSourceShippingFee(
        30_000,
        [{ shippingFee: 10_000, status: INVOICE_STATUS.PROCESSING }],
        undefined,
      ),
    ).toBe(20_000);
  });

  it('từ chối override vượt phần phí còn lại và cho phép explicit 0', () => {
    const priorInvoices = [
      { shippingFee: 20_000, status: INVOICE_STATUS.DELIVERED },
    ];

    expect(() =>
      service.allocateSourceShippingFee(30_000, priorInvoices, 50_000),
    ).toThrow('Phí giao hàng phân bổ không được vượt quá 10000');
    expect(service.allocateSourceShippingFee(30_000, priorInvoices, 0)).toBe(0);
  });

  it('chấp nhận sai số nhỏ khi override sát phần phí còn lại', () => {
    expect(service.allocateSourceShippingFee(30_000, [], 30_000.5)).toBe(
      30_000,
    );
  });

  it('không tính phí của invoice đã hủy/superseded', () => {
    expect(
      service.allocateSourceShippingFee(
        30_000,
        [
          { shippingFee: 30_000, status: INVOICE_STATUS.CANCELLED },
          { shippingFee: 5_000, status: INVOICE_STATUS.PROCESSING },
        ],
        undefined,
      ),
    ).toBe(25_000);
  });
});

describe('InvoicesService resolveScan — đặt xe giao hàng', () => {
  const previousSecret = process.env.DOCUMENT_QR_SECRET;
  beforeAll(() => {
    process.env.DOCUMENT_QR_SECRET = 'test-document-qr-secret';
  });
  afterAll(() => {
    if (previousSecret === undefined) delete process.env.DOCUMENT_QR_SECRET;
    else process.env.DOCUMENT_QR_SECRET = previousSecret;
  });

  const createService = (invoice: any) => {
    const prisma = {
      invoice: { findUnique: jest.fn().mockResolvedValue(invoice) },
      consignment: { findUnique: jest.fn() },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new InvoicesService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return { service, prisma };
  };
  const user = { branchIds: [1], roles: [] };

  it('nhận hóa đơn đang giao của chi nhánh được phép', async () => {
    const { service } = createService({
      id: 9,
      code: 'HD141715',
      branchId: 1,
      grandTotal: 100,
      status: INVOICE_STATUS.LOADING,
      customer: null,
      details: [],
      paymentNotes: [],
    });
    const doc = await service.resolveScan(
      createDocumentQrPayload('invoice', 'HD141715'),
      'delivery-booking',
      user,
    );
    expect(doc).toMatchObject({ kind: 'invoice', id: 9, code: 'HD141715', deliveryBooking: null });
  });

  it('nhận phiếu ký gửi còn cần giao (kèm trạng thái đặt xe), từ chối phiếu đã giao', async () => {
    const { service, prisma } = createService(null);
    const consignment = { id: 4, code: 'KG0001', branchId: 1, grandTotal: 50, customer: null, consignDate: new Date() };
    prisma.consignment.findUnique.mockResolvedValueOnce({ ...consignment, status: 3 });
    const doc = await service.resolveScan(createDocumentQrPayload('consignment', 'KG0001'), 'delivery-booking', user);
    expect(doc).toMatchObject({ kind: 'consignment', id: 4, code: 'KG0001', deliveryBooking: null });
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ entityType: 'consignments' }) }),
    );
    prisma.consignment.findUnique.mockResolvedValueOnce({ ...consignment, status: 5 });
    await expect(
      service.resolveScan(createDocumentQrPayload('consignment', 'KG0001'), 'delivery-booking', user),
    ).rejects.toThrow('Phiếu ký gửi không khả dụng cho đặt xe');
  });

  it('từ chối hóa đơn đã giao', async () => {
    const { service } = createService({
      id: 9,
      code: 'HD141715',
      branchId: 1,
      grandTotal: 100,
      status: INVOICE_STATUS.DELIVERED,
      customer: null,
      details: [],
      paymentNotes: [],
    });
    await expect(
      service.resolveScan(
        createDocumentQrPayload('invoice', 'HD141715'),
        'delivery-booking',
        user,
      ),
    ).rejects.toThrow('Hóa đơn đã giao hoặc đã hoàn thành');
  });
});

describe('InvoicesService đặt xe giao hàng — danh sách & dữ liệu soạn tin', () => {
  const make = (findMany: jest.Mock, consignments: jest.Mock = jest.fn().mockResolvedValue([])) =>
    new InvoicesService(
      {
        invoice: { findMany },
        consignment: { findMany: consignments },
        auditLog: { findMany: jest.fn().mockResolvedValue([]) },
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
  const user = { branchIds: [1], roles: [] };

  it('danh sách: chặn chi nhánh không được phép, lọc trạng thái còn cần giao', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = make(findMany);
    await expect(
      service.findDeliveryBookingCandidates({ branchId: '2' }, user),
    ).rejects.toThrow('Bạn không có quyền truy cập chi nhánh này');
    await service.findDeliveryBookingCandidates(
      { branchId: '1', search: 'HD14' },
      user,
    );
    const where = findMany.mock.calls[0][0].where;
    expect(where.branchId).toBe(1);
    expect(where.status.in).toEqual([
      INVOICE_STATUS.PROCESSING,
      INVOICE_STATUS.PACKED,
      INVOICE_STATUS.LOADING,
    ]);
    expect(where.OR).toHaveLength(2);
    expect(where.purchaseDate).toBeUndefined();
  });

  it('danh sách: gồm phiếu ký gửi còn cần giao của chi nhánh, xếp theo ngày mới nhất', async () => {
    const invoices = jest.fn().mockResolvedValue([
      { id: 1, code: 'HD1', status: INVOICE_STATUS.PACKED, purchaseDate: new Date('2026-12-18T02:00:00Z') },
    ]);
    const consignments = jest.fn().mockResolvedValue([
      { id: 2, code: 'KG2', status: 3, consignDate: new Date('2026-12-18T03:00:00Z') },
    ]);
    const rows = await make(invoices, consignments).findDeliveryBookingCandidates(
      { branchId: '1', from: '2026-12-18T00:00:00Z', to: '2026-12-18T23:59:59Z' },
      user,
    );
    expect(rows.map((r) => [r.kind, r.code, r.deliveryBooking])).toEqual([
      ['consignment', 'KG2', null],
      ['invoice', 'HD1', null],
    ]);
    const where = consignments.mock.calls[0][0].where;
    expect(where.branchId).toBe(1);
    expect(where.status.in).toEqual([2, 3, 4]);
    expect(where.consignDate.gte).toEqual(new Date('2026-12-18T00:00:00Z'));
  });

  it('dữ liệu soạn tin: giữ thứ tự chọn, chặn hóa đơn chi nhánh khác', async () => {
    const service = make(
      jest.fn().mockResolvedValue([
        { id: 5, code: 'HD5', branchId: 1 },
        { id: 7, code: 'HD7', branchId: 1 },
      ]),
    );
    const docs = await service.findDeliveryBookingDocs([7, 5], user);
    expect(docs.map((d) => d?.code)).toEqual(['HD7', 'HD5']);

    const withKg = make(
      jest.fn().mockResolvedValue([{ id: 5, code: 'HD5', branchId: 1 }]),
      jest.fn().mockResolvedValue([{ id: 3, code: 'KG3', branchId: 1 }]),
    );
    const mixed = await withKg.findDeliveryBookingDocs([5], user, [3]);
    expect(mixed.map((d) => [d.kind, d.code])).toEqual([
      ['invoice', 'HD5'],
      ['consignment', 'KG3'],
    ]);

    const other = make(
      jest.fn().mockResolvedValue([{ id: 9, code: 'HD9', branchId: 2 }]),
    );
    await expect(other.findDeliveryBookingDocs([9], user)).rejects.toThrow(
      'Bạn không có quyền truy cập chi nhánh này',
    );
  });
});

describe('InvoicesService getCashPackingLock', () => {
  const createService = (slip: { id: number } | null) => {
    const prisma = {
      packingSlip: { findFirst: jest.fn().mockResolvedValue(slip) },
    };
    const service = new InvoicesService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return { service, prisma };
  };

  it('khóa khi có phiếu giao hàng thu tiền mặt chưa hủy', async () => {
    const { service, prisma } = createService({ id: 9 });

    await expect(service.getCashPackingLock(5)).resolves.toEqual({
      locked: true,
    });
    expect(prisma.packingSlip.findFirst).toHaveBeenCalledWith({
      where: {
        cancelledAt: null,
        paymentMethod: 'cash',
        invoices: { some: { invoiceId: 5 } },
      },
      select: { id: true },
    });
  });

  it('không khóa khi không có phiếu như vậy', async () => {
    const { service } = createService(null);

    await expect(service.getCashPackingLock(5)).resolves.toEqual({
      locked: false,
    });
  });
});
