import { InvoicesService } from './invoices.service';
import { MergeInvoicesDto } from './dto';
import { recalcConditionBucketsForPairs } from 'src/common/stock-condition-onhand.util';

jest.mock('src/common/customer-debt.util', () => ({
  ...jest.requireActual<Record<string, unknown>>(
    'src/common/customer-debt.util',
  ),
  recalcCustomerDebt: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('src/common/inventory-onhand.util', () => ({
  ...jest.requireActual<Record<string, unknown>>(
    'src/common/inventory-onhand.util',
  ),
  recalcOnHandForPairs: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('src/common/stock-condition-onhand.util', () => ({
  ...jest.requireActual<Record<string, unknown>>(
    'src/common/stock-condition-onhand.util',
  ),
  recalcConditionBucketsForPairs: jest.fn().mockResolvedValue(undefined),
}));

describe('InvoicesService.merge — sổ tồn loại của HĐ đích', () => {
  const purchaseDate = new Date('2026-08-02T00:00:00.000Z');
  const detail = (over: Record<string, unknown>) => ({
    productId: 1,
    productCode: 'SP1',
    productName: 'SP 1',
    quantity: 4,
    quantityUnit: 'base',
    conversionValueSnapshot: 1,
    price: 10000,
    discount: 0,
    discountRatio: 0,
    totalPrice: 40000,
    note: null,
    conditionType: 'normal',
    isGift: false,
    lineType: null,
    promotionId: null,
    lineVatRate: null,
    manufactureDate: null,
    soldExpiryDate: null,
    ...over,
  });
  const sourceInvoice = (id: number, details: ReturnType<typeof detail>[]) => ({
    id,
    code: `HD${id}`,
    status: 1,
    branchId: 6,
    customerId: 77,
    customer: { id: 77, name: 'KH test', totalDebt: 0 },
    details,
    payments: [],
    delivery: null,
    order: null,
    orderId: null,
    description: null,
    purchaseDate,
    discount: 0,
    shippingFee: 0,
    soldById: 9,
    saleChannelId: null,
    priceBookId: null,
    priceBookName: null,
    usingCod: false,
    deliveryMode: null,
    deliveryCarrierId: null,
    misaConfirmed: false,
    misaSyncStatus: null,
    mergeTargets: [],
    packingSlips: [],
    packingHangs: [],
    packingLoadings: [],
    returnOrderDetails: [],
    promotionLogs: [],
  });

  it('chép sổ tồn loại của HĐ nguồn sang HĐ đích trước khi tính lại bucket', async () => {
    const sources = [
      sourceInvoice(501, [
        detail({ conditionType: 'near_expiry', soldExpiryDate: '2026-08-01' }),
        detail({ quantity: 2, isGift: true, lineType: 'gift', totalPrice: 0 }),
      ]),
      sourceInvoice(502, [detail({ quantity: 3, conditionType: 'damaged' })]),
    ];
    const target = {
      id: 600,
      code: 'HD600',
      purchaseDate,
      description: '',
      details: sources.flatMap((s) => s.details),
      payments: [],
      delivery: null,
    };
    const sourceLogs = [
      {
        id: 4,
        productId: 1,
        productCode: 'SP1',
        productName: 'SP 1',
        branchId: 6,
        branchName: 'Kho test',
        bucket: 'NEAR_EXPIRY',
        transactionType: 'SALE_OUT',
        refType: 'invoice',
        refId: 501,
        refCode: 'HD501',
        quantity: -4,
        expiryDate: new Date('2026-08-01'),
        costPrice: 12000,
        note: null,
        createdByName: 'Thu ngân',
      },
      {
        id: 5,
        productId: 1,
        productCode: 'SP1',
        productName: 'SP 1',
        branchId: 6,
        branchName: 'Kho test',
        bucket: 'PROMO',
        transactionType: 'SALE_OUT',
        refType: 'invoice',
        refId: 501,
        refCode: 'HD501',
        quantity: -2,
        expiryDate: null,
        costPrice: 0,
        note: null,
        createdByName: 'Thu ngân',
      },
      {
        id: 6,
        productId: 1,
        productCode: 'SP1',
        productName: 'SP 1',
        branchId: 6,
        branchName: 'Kho test',
        bucket: 'DAMAGED',
        transactionType: 'SALE_OUT',
        refType: 'invoice',
        refId: 502,
        refCode: 'HD502',
        quantity: -3,
        expiryDate: null,
        costPrice: 0,
        note: null,
        createdByName: 'Thu ngân',
      },
    ];
    const conditionFindMany = jest.fn().mockResolvedValue(sourceLogs);
    const conditionCreateMany = jest.fn(
      (args: { data: Record<string, unknown>[] }) =>
        Promise.resolve({ count: args.data.length }),
    );
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      invoice: {
        findMany: jest.fn().mockResolvedValue(sources),
        create: jest.fn().mockResolvedValue(target),
        update: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn().mockResolvedValue(target),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ name: 'Người gộp' }) },
      branch: { findUnique: jest.fn().mockResolvedValue({ name: 'Kho test' }) },
      inventory: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue({ cost: 12000 }),
      },
      inventoryLog: { create: jest.fn().mockResolvedValue({}) },
      stockConditionLog: {
        findMany: conditionFindMany,
        createMany: conditionCreateMany,
      },
      packingSlipInvoice: { deleteMany: jest.fn(), createMany: jest.fn() },
      packingHangInvoice: { deleteMany: jest.fn(), createMany: jest.fn() },
      packingLoadingInvoice: { deleteMany: jest.fn(), createMany: jest.fn() },
      invoiceMerge: {
        create: jest.fn().mockResolvedValue({ id: 1, sources: [] }),
      },
    };
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    };
    const service = new InvoicesService(
      prisma as any,
      {} as any,
      {} as any,
      { create: jest.fn().mockResolvedValue({}) } as any,
      {} as any,
      {} as any,
      { enqueueSync: jest.fn() } as any,
      {} as any,
      {} as any,
    );
    jest
      .spyOn(service as any, 'generateSafeInvoiceCode')
      .mockResolvedValue('HD600');
    jest
      .spyOn(service as any, 'validateConditionQuantity')
      .mockResolvedValue(undefined);
    const copySpy = jest.spyOn(
      service as any,
      'copySaleConditionLogsToInvoice',
    );

    await service.merge(
      {
        sourceInvoiceIds: [501, 502],
        representativeInvoiceId: 501,
      } as MergeInvoicesDto,
      9,
    );

    expect(copySpy).toHaveBeenCalledWith(tx, [501, 502], target, {
      createdByName: 'Người gộp',
    });
    expect(conditionFindMany).toHaveBeenCalledWith({
      where: { refType: 'invoice', refId: { in: [501, 502] } },
      orderBy: { id: 'asc' },
    });
    const written = conditionCreateMany.mock.calls[0][0].data;
    expect(written).toHaveLength(3);
    expect(written).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          refType: 'invoice',
          refId: 600,
          refCode: 'HD600',
          bucket: 'NEAR_EXPIRY',
          quantity: -4,
          expiryDate: new Date('2026-08-01'),
          costPrice: 12000,
          transactionDate: purchaseDate,
          createdByName: 'Người gộp',
        }),
        expect.objectContaining({ refId: 600, bucket: 'PROMO', quantity: -2 }),
        expect.objectContaining({
          refId: 600,
          bucket: 'DAMAGED',
          quantity: -3,
        }),
      ]),
    );
    // Phải ghi sổ TRƯỚC khi recalc kéo cache bucket về Σ log còn hiệu lực.
    const recalc = recalcConditionBucketsForPairs as jest.Mock;
    expect(recalc).toHaveBeenCalled();
    expect(conditionCreateMany.mock.invocationCallOrder[0]).toBeLessThan(
      recalc.mock.invocationCallOrder[0],
    );
  });
});
