import { BadRequestException } from '@nestjs/common';
import { InvoicesService } from './invoices.service';
import {
  BUCKET_DAMAGED,
  BUCKET_NEAR_EXPIRY,
  BUCKET_PROMO,
  computeBucketTotals,
  computeNearExpiryLots,
} from '../common/stock-condition-onhand.util';

// Sổ cái giả trong bộ nhớ: đủ where/in/not cho các hàm tính tồn loại thật
// (computeBucketTotals, computeNearExpiryLots, getActiveLogKeys → invoice).
type Row = Record<string, unknown>;
type Where = { where?: Row };

const matchesWhere = (row: Row, where: Row = {}) =>
  Object.entries(where).every(([key, cond]) => {
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as { in?: unknown[]; not?: unknown };
      if (c.in) return c.in.includes(row[key]);
      if ('not' in c) return row[key] !== c.not;
    }
    return row[key] === cond;
  });

const createLedgerTx = (logs: Row[], invoiceStatus: Record<number, number>) => {
  let nextId = 1000;
  return {
    logs,
    invoiceStatus,
    stockConditionLog: {
      findMany: jest.fn(({ where }: Where) =>
        Promise.resolve(logs.filter((l) => matchesWhere(l, where))),
      ),
      createMany: jest.fn(({ data }: { data: Row[] }) => {
        for (const row of data) logs.push({ id: nextId++, ...row });
        return Promise.resolve({ count: data.length });
      }),
    },
    invoice: {
      findMany: jest.fn(({ where }: Where) =>
        Promise.resolve(
          Object.entries(invoiceStatus)
            .map(([id, status]) => ({ id: Number(id), status }))
            .filter((inv) => matchesWhere(inv, where))
            .map((inv) => ({ id: inv.id })),
        ),
      ),
    },
  };
};

type CopyLogs = (
  tx: unknown,
  sourceInvoiceIds: number[],
  target: { id: number; code: string; purchaseDate: Date },
  opts?: { createdByName?: string | null },
) => Promise<number>;
const copyLogsOf = (service: InvoicesService): CopyLogs => {
  const svc = service as unknown as {
    copySaleConditionLogsToInvoice: CopyLogs;
  };
  return (...args) => svc.copySaleConditionLogsToInvoice(...args);
};

describe('InvoicesService condition stock', () => {
  const createService = (logs: any[] = []) => {
    const create = jest.fn().mockResolvedValue(undefined);
    const prisma = {
      stockConditionLog: {
        create,
        findMany: jest.fn().mockResolvedValue(logs),
      },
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
    return { service, prisma, create };
  };

  const params = {
    branchId: 6,
    branchName: 'Kho test',
    invoiceCode: 'HD-TEST',
    invoiceId: 100,
    transactionDate: new Date('2026-07-30T00:00:00.000Z'),
  };

  it.each([
    {
      name: 'bán hàng bục rách',
      item: {
        productId: 1,
        productCode: 'SP1',
        productName: 'SP 1',
        quantity: 3,
        conditionType: 'damaged',
      },
      expected: { bucket: BUCKET_DAMAGED, quantity: -3, expiryDate: null },
    },
    {
      name: 'bán hàng cận date đúng lô',
      item: {
        productId: 1,
        productCode: 'SP1',
        productName: 'SP 1',
        quantity: 4,
        conditionType: 'near_expiry',
        soldExpiryDate: '2026-08-01',
      },
      expected: {
        bucket: BUCKET_NEAR_EXPIRY,
        quantity: -4,
        expiryDate: new Date('2026-08-01'),
      },
    },
    {
      name: 'xuất quà khuyến mãi',
      item: {
        productId: 1,
        productCode: 'SP1',
        productName: 'SP 1',
        quantity: 2,
        conditionType: 'normal',
        isGift: true,
      },
      expected: { bucket: BUCKET_PROMO, quantity: -2, expiryDate: null },
    },
  ])('ghi SALE_OUT khi $name', async ({ item, expected }) => {
    const { service, create } = createService();

    await (service as any).writeSaleConditionLog(
      { stockConditionLog: { create } },
      {
        ...params,
        item,
      },
    );

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        transactionType: 'SALE_OUT',
        refType: 'invoice',
        refId: params.invoiceId,
        bucket: expected.bucket,
        quantity: expected.quantity,
        expiryDate: expected.expiryDate,
      }),
    });
  });

  it('không ghi StockConditionLog khi bán hàng thường', async () => {
    const { service, create } = createService();

    await (service as any).writeSaleConditionLog(
      { stockConditionLog: { create } },
      {
        ...params,
        item: {
          productId: 1,
          productCode: 'SP1',
          productName: 'SP 1',
          quantity: 1,
          conditionType: 'normal',
        },
      },
    );

    expect(create).not.toHaveBeenCalled();
  });

  it('chặn bán cận date vượt tồn đúng lô dù tổng bucket còn đủ', async () => {
    const logs = [
      {
        quantity: 2,
        bucket: BUCKET_NEAR_EXPIRY,
        expiryDate: new Date('2026-08-01T00:00:00.000Z'),
        refType: 'manual',
        refId: 1,
      },
      {
        quantity: 10,
        bucket: BUCKET_NEAR_EXPIRY,
        expiryDate: new Date('2026-09-01T00:00:00.000Z'),
        refType: 'manual',
        refId: 2,
      },
    ];
    const { service, prisma } = createService(logs);

    await expect(
      (service as any).validateConditionQuantity(
        prisma,
        1,
        6,
        3,
        'near_expiry',
        '2026-08-01',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('cho bán khi đúng lô còn đủ tồn', async () => {
    const logs = [
      {
        quantity: 5,
        bucket: BUCKET_NEAR_EXPIRY,
        expiryDate: new Date('2026-08-01T00:00:00.000Z'),
        refType: 'manual',
        refId: 1,
      },
    ];
    const { service, prisma } = createService(logs);

    await expect(
      (service as any).validateConditionQuantity(
        prisma,
        1,
        6,
        5,
        'near_expiry',
        '2026-08-01',
      ),
    ).resolves.toBeUndefined();
  });

  describe('gộp HĐ giữ nguyên tồn loại', () => {
    const LOT = new Date('2026-08-01T00:00:00.000Z');
    const log = (over: Row): Row => ({
      productId: 1,
      productCode: 'SP1',
      productName: 'SP 1',
      branchId: 6,
      branchName: 'Kho test',
      transactionType: 'SALE_OUT',
      expiryDate: null,
      costPrice: 0,
      note: null,
      transactionDate: new Date('2026-07-30T00:00:00.000Z'),
      createdByName: 'Thu ngân',
      ...over,
    });
    // Tồn ban đầu (chứng từ 'manual' = luôn còn hiệu lực) + 2 HĐ nguồn đã bán.
    const seed = () => [
      log({
        id: 1,
        bucket: BUCKET_NEAR_EXPIRY,
        quantity: 20,
        expiryDate: LOT,
        refType: 'manual',
        refId: 1,
        refCode: 'CLT',
        transactionType: 'CLT_IN',
      }),
      log({
        id: 2,
        bucket: BUCKET_DAMAGED,
        quantity: 10,
        refType: 'manual',
        refId: 2,
        refCode: 'TH',
        transactionType: 'RETURN_IN',
      }),
      log({
        id: 3,
        bucket: BUCKET_PROMO,
        quantity: 30,
        refType: 'manual',
        refId: 3,
        refCode: 'PN',
        transactionType: 'PURCHASE_IN',
      }),
      log({
        id: 4,
        bucket: BUCKET_NEAR_EXPIRY,
        quantity: -4,
        expiryDate: LOT,
        refType: 'invoice',
        refId: 501,
        refCode: 'HD501',
        costPrice: 12000,
      }),
      log({
        id: 5,
        bucket: BUCKET_PROMO,
        quantity: -2,
        refType: 'invoice',
        refId: 501,
        refCode: 'HD501',
      }),
      log({
        id: 6,
        bucket: BUCKET_DAMAGED,
        quantity: -3,
        refType: 'invoice',
        refId: 502,
        refCode: 'HD502',
      }),
    ];
    const target = {
      id: 600,
      code: 'HD600',
      purchaseDate: new Date('2026-08-02T00:00:00.000Z'),
    };
    const BEFORE = { damaged: 7, nearExpiry: 16, promo: 28 };

    it('chép sổ HĐ nguồn sang HĐ đích → tồn loại và lô cận date không đổi', async () => {
      const { service } = createService();
      const tx = createLedgerTx(seed(), { 501: 1, 502: 1 });
      expect(await computeBucketTotals(tx, 1, 6)).toEqual(BEFORE);

      // Gộp: hủy 2 HĐ nguồn, tạo HĐ đích, chép sổ.
      tx.invoiceStatus[501] = 2;
      tx.invoiceStatus[502] = 2;
      tx.invoiceStatus[600] = 1;
      const copied = await copyLogsOf(service)(tx, [501, 502], target, {
        createdByName: 'Người gộp',
      });

      expect(copied).toBe(3);
      expect(await computeBucketTotals(tx, 1, 6)).toEqual(BEFORE);
      expect(await computeNearExpiryLots(tx, 1, 6)).toEqual([
        { expiryDate: '2026-08-01', quantity: 16 },
      ]);
      const targetLogs = tx.logs.filter((l) => l.refId === 600);
      expect(targetLogs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            refType: 'invoice',
            refCode: 'HD600',
            bucket: BUCKET_NEAR_EXPIRY,
            quantity: -4,
            expiryDate: LOT,
            costPrice: 12000,
            // Giữ ngày xuất gốc, không dời sang ngày HĐ gộp
            transactionDate: new Date('2026-07-30T00:00:00.000Z'),
            createdByName: 'Người gộp',
          }),
          expect.objectContaining({ bucket: BUCKET_PROMO, quantity: -2 }),
          expect.objectContaining({ bucket: BUCKET_DAMAGED, quantity: -3 }),
        ]),
      );
    });

    it('không chép thì tồn loại bị cộng thừa (lỗi cũ)', async () => {
      const tx = createLedgerTx(seed(), { 501: 2, 502: 2, 600: 1 });
      expect(await computeBucketTotals(tx, 1, 6)).toEqual({
        damaged: 10,
        nearExpiry: 20,
        promo: 30,
      });
    });

    it('HĐ nguồn không có sổ tồn loại → không ghi gì', async () => {
      const { service } = createService();
      const tx = createLedgerTx([], { 501: 2, 600: 1 });
      const copied = await copyLogsOf(service)(tx, [501], target);
      expect(copied).toBe(0);
      expect(tx.stockConditionLog.createMany).not.toHaveBeenCalled();
    });
  });
});
