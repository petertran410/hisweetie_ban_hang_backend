import { recalcStockAuditChainBatch } from 'src/common/inventory-onhand.util';
import { UpdateInvoiceDto } from './dto';
import { InvoicesService } from './invoices.service';

jest.mock('src/common/customer-debt.util', () => ({
  ...jest.requireActual<object>('src/common/customer-debt.util'),
  recalcCustomerDebt: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('src/common/inventory-onhand.util', () => ({
  ...jest.requireActual<object>('src/common/inventory-onhand.util'),
  recalcOnHandForPairs: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('src/common/stock-condition-onhand.util', () => ({
  ...jest.requireActual<object>('src/common/stock-condition-onhand.util'),
  recalcConditionBucketsForPairs: jest.fn().mockResolvedValue(undefined),
}));

type Row = Record<string, any>;

/**
 * Sản phẩm 1, tồn đầu 110. HĐ gộp HD600 (ngày 02/08) gồm 10 cái xuất 05/07 và
 * 3 cái xuất 02/08; phiếu kiểm 20/07 đếm được 100 → tồn hiện tại 97.
 */
describe('InvoicesService.update — sửa HĐ đã gộp', () => {
  const purchaseDate = new Date('2026-08-02T00:00:00.000Z');
  const soldAt = new Date('2026-07-05T00:00:00.000Z');
  const base = { productId: 1, branchId: 6 };
  const oldLogs: Row[] = [
    { id: 2, quantity: -10, costPrice: 7000, transactionDate: soldAt },
    { id: 4, quantity: -3, costPrice: 8000, transactionDate: purchaseDate },
  ].map((l) => ({
    ...base,
    refType: 'invoice',
    refId: 600,
    transactionPrice: 10000,
    ...l,
  }));

  const edit = async (
    quantities: number[],
    opts: { merged: boolean; code?: string },
  ) => {
    const code = opts.code ?? 'HD000600';
    const current: Row = {
      id: 600,
      code,
      status: 1,
      branchId: 6,
      customerId: null,
      customer: null,
      orderId: null,
      purchaseDate,
      discount: 0,
      discountRatio: 0,
      shippingFee: 0,
      debtAmount: 0,
      priceBookId: null,
      details: [{ ...base, quantity: 13, price: 10000 }],
      payments: [],
      delivery: null,
      branch: { name: 'Kho test' },
    };
    const written: Row[] = [];
    const mergeFindFirst = jest
      .fn()
      .mockResolvedValue(opts.merged ? { id: 14 } : null);
    const logFindMany = jest.fn().mockResolvedValue(oldLogs);
    const many = () => ({
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    });
    const tx: Row = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      invoice: {
        findUnique: jest.fn().mockResolvedValue(current),
        findMany: jest.fn().mockResolvedValue([{ code }]),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn(({ data }: { data: Row }) =>
          Promise.resolve({
            ...data,
            id: 700,
            details: [],
            customer: null,
            branch: { name: 'Kho test' },
          }),
        ),
      },
      invoiceMerge: { findFirst: mergeFindFirst },
      inventory: {
        findMany: jest.fn().mockResolvedValue([{ productId: 1, cost: 9000 }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      inventoryLog: {
        findMany: logFindMany,
        createMany: jest.fn(({ data }: { data: Row[] }) => {
          written.push(...data);
          return Promise.resolve({ count: data.length });
        }),
      },
      returnOrder: many(),
      invoicePromotionLog: many(),
      packingSlipInvoice: many(),
      packingHangInvoice: many(),
      packingLoadingInvoice: many(),
    };
    const deps = Array.from({ length: 8 }, () => ({
      create: jest.fn().mockResolvedValue(undefined),
      enqueueSync: jest.fn(),
    }));
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ name: 'Người sửa' }) },
      $transaction: jest.fn((callback: (t: Row) => unknown) => callback(tx)),
    };
    const service = new (InvoicesService as unknown as new (
      ...args: unknown[]
    ) => InvoicesService)(prisma, ...deps);
    const internals = service as unknown as Record<string, () => unknown>;
    jest.spyOn(service, 'findOne').mockResolvedValue(current as never);
    jest
      .spyOn(internals, 'markPromoStockDeductionItems')
      .mockImplementation(((_tx: unknown, items: unknown) =>
        Promise.resolve(items)) as () => unknown);
    jest
      .spyOn(internals, 'validateConditionQuantity')
      .mockImplementation(() => Promise.resolve());

    await service.update(
      600,
      {
        skipPromotions: true,
        items: quantities.map((quantity) => ({
          productId: 1,
          productCode: 'SP1',
          productName: 'SP 1',
          quantity,
          price: 10000,
          totalPrice: quantity * 10000,
        })),
      } as unknown as UpdateInvoiceDto,
      9,
      { finalizedEditAuthorized: true },
    );
    return { written, mergeFindFirst, logFindMany };
  };

  /** Tính lại tồn bằng hàm thật: bản cũ (600) đã hủy, bản mới (700) còn hiệu lực. */
  const replay = async (written: Row[]) => {
    const card: Row[] = [
      {
        ...base,
        id: 1,
        quantity: 110,
        refType: null,
        refId: null,
        transactionDate: new Date('2026-07-01T00:00:00.000Z'),
      },
      {
        ...base,
        id: 3,
        quantity: 0,
        refType: 'stock_audit',
        refId: 40,
        transactionType: 'STOCK_AUDIT',
        transactionDate: new Date('2026-07-20T00:00:00.000Z'),
      },
      ...oldLogs,
      ...written.map((l, index) => ({ ...l, id: 10 + index })),
    ];
    card.sort(
      (a, b) =>
        Number(a.transactionDate) - Number(b.transactionDate) || a.id - b.id,
    );
    const auditLogUpdate = jest.fn();
    const inventoryUpdate = jest.fn();
    await recalcStockAuditChainBatch(
      {
        inventoryLog: {
          findMany: jest.fn().mockResolvedValue(card),
          update: auditLogUpdate,
        },
        invoice: { findMany: jest.fn().mockResolvedValue([{ id: 700 }]) },
        stockAudit: { findMany: jest.fn().mockResolvedValue([{ id: 40 }]) },
        stockAuditDetail: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 400,
              productId: 1,
              stockAuditId: 40,
              actualQuantity: 100,
              costAtCheck: 7000,
            },
          ]),
          update: jest.fn(),
        },
        inventory: {
          findMany: jest.fn().mockResolvedValue([
            {
              productId: 1,
              onHand: 0,
              totalWeight: 0,
              product: { weight: 0 },
            },
          ]),
          update: inventoryUpdate,
        },
      },
      [1],
      6,
    );
    const calls = inventoryUpdate.mock.calls as [{ data: Row }][];
    return {
      onHand: calls[0][0].data.onHand as number,
      auditChanged: auditLogUpdate.mock.calls.length > 0,
    };
  };

  it('chỉ đổi cách chia dòng → tồn và số lệch phiếu kiểm không đổi', async () => {
    const { written, logFindMany } = await edit([10, 3], { merged: true });
    expect(logFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { refType: 'invoice', refId: 600, quantity: { lt: 0 } },
      }),
    );
    expect(written).toEqual([
      expect.objectContaining({
        refId: 700,
        refCode: 'HD000600.01',
        quantity: -10,
        costPrice: 7000,
        transactionDate: soldAt,
      }),
      expect.objectContaining({
        quantity: -3,
        costPrice: 8000,
        transactionDate: purchaseDate,
      }),
    ]);
    expect(await replay(written)).toEqual({ onHand: 97, auditChanged: false });
  });

  it.each([
    ['giảm 2', 11, 99],
    ['tăng 2', 15, 95],
  ])('%s cái → tồn hiện tại đổi đúng 2', async (_name, quantity, onHand) => {
    const { written } = await edit([quantity], { merged: true });
    expect(await replay(written)).toEqual({ onHand, auditChanged: false });
  });

  it('sửa tiếp bản .01 vẫn nhận ra HĐ gộp qua mã gốc', async () => {
    const { mergeFindFirst } = await edit([11], {
      merged: true,
      code: 'HD000600.01',
    });
    expect(mergeFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { targetInvoice: { code: 'HD000600' } },
      }),
    );
  });

  it('HĐ thường → như cũ: 1 dòng thẻ kho theo ngày HĐ, giá vốn hiện tại', async () => {
    const { written, logFindMany } = await edit([11], { merged: false });
    expect(logFindMany).not.toHaveBeenCalled();
    expect(written).toEqual([
      expect.objectContaining({
        quantity: -11,
        costPrice: 9000,
        transactionDate: purchaseDate,
      }),
    ]);
  });
});
