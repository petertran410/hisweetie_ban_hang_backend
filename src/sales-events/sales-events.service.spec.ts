import { BadRequestException } from '@nestjs/common';
import { SalesEventsService } from './sales-events.service';

/**
 * DB giả: trả dữ liệu dựng sẵn theo bảng (lọc where là việc của Prisma — ở đây
 * chỉ kiểm phép cộng/trừ và cách chặn). invoiceDetail có 2 truy vấn: đã bán theo
 * sự kiện, và đã ra hóa đơn theo đơn (where.invoice.orderId).
 */
const makeDb = (data: {
  received?: { productId: number; receivedQuantity: number }[];
  sold?: { productId: number; quantity: number }[];
  returned?: { productId: number; confirmedQuantity: number }[];
  orderItems?: { orderId: number; productId: number; quantity: number }[];
  invoicedByOrder?: { orderId: number; productId: number; quantity: number }[];
  event?: Record<string, unknown> | null;
}) => {
  const named = (p: { productId: number }) => ({
    ...p,
    productCode: `SP${p.productId}`,
    productName: `Bánh ${p.productId}`,
  });
  const executeRaw = jest.fn().mockResolvedValue(1);
  const db = {
    $executeRaw: executeRaw,
    transferDetail: {
      findMany: jest.fn().mockResolvedValue((data.received ?? []).map(named)),
    },
    invoiceDetail: {
      findMany: jest.fn().mockImplementation(({ where }: any) =>
        Promise.resolve(
          where?.invoice?.orderId
            ? (data.invoicedByOrder ?? []).map((d) => ({
                productId: d.productId,
                quantity: d.quantity,
                invoice: { orderId: d.orderId },
              }))
            : (data.sold ?? []).map(named),
        ),
      ),
    },
    returnOrderDetail: {
      findMany: jest.fn().mockResolvedValue((data.returned ?? []).map(named)),
    },
    orderItem: {
      findMany: jest.fn().mockResolvedValue((data.orderItems ?? []).map(named)),
    },
    salesEvent: {
      findFirst: jest.fn().mockResolvedValue(data.event ?? null),
      findUnique: jest.fn().mockResolvedValue(data.event ?? null),
    },
    product: {
      findMany: jest.fn().mockImplementation(({ where }: any) =>
        Promise.resolve(
          where.id.in.map((id: number) => ({
            code: `SP${id}`,
            name: `Bánh ${id}`,
          })),
        ),
      ),
    },
  };
  return { db, executeRaw };
};

const EVENT = {
  id: 9,
  branchId: 2,
  customerId: 100,
  transferIds: [50],
  isActive: true,
};

describe('SalesEventsService.computeStock', () => {
  const service = new SalesEventsService({} as any);

  it('tồn = nhận − (hóa đơn − trả) − đơn còn giữ', async () => {
    const { db } = makeDb({
      received: [
        { productId: 1, receivedQuantity: 10 },
        { productId: 2, receivedQuantity: 5 },
      ],
      sold: [
        { productId: 1, quantity: 3 },
        { productId: 1, quantity: 2 },
      ],
      returned: [{ productId: 1, confirmedQuantity: 1 }],
      // Đơn 70 đặt 4 SP1, đã ra HĐ 1 → còn giữ 3; đơn 71 đặt 2 SP2, ra HĐ 5 → giữ 0
      orderItems: [
        { orderId: 70, productId: 1, quantity: 4 },
        { orderId: 71, productId: 2, quantity: 2 },
      ],
      invoicedByOrder: [
        { orderId: 70, productId: 1, quantity: 1 },
        { orderId: 71, productId: 2, quantity: 5 },
      ],
    });
    const stock = await service.computeStock(db as any, EVENT, {});
    expect(stock.get(1)).toMatchObject({
      received: 10,
      sold: 4,
      reserved: 3,
      remaining: 3,
    });
    expect(stock.get(2)).toMatchObject({
      received: 5,
      reserved: 0,
      remaining: 5,
    });
  });

  it('hóa đơn từ đơn: SL hóa đơn trừ vào phần đơn đang giữ', async () => {
    const { db } = makeDb({
      received: [{ productId: 1, receivedQuantity: 10 }],
      orderItems: [{ orderId: 70, productId: 1, quantity: 6 }],
    });
    const stock = await service.computeStock(db as any, EVENT, {
      consumeOrder: { orderId: 70, items: [{ productId: 1, quantity: 4 }] },
    });
    expect(stock.get(1)).toMatchObject({ reserved: 2, remaining: 8 });
  });
});

describe('SalesEventsService.applyToDocument', () => {
  const service = new SalesEventsService({} as any);

  it('khách không có sự kiện → null, không khóa', async () => {
    const { db, executeRaw } = makeDb({ event: null });
    await expect(
      service.applyToDocument(db as any, {
        customerId: 1,
        branchId: 2,
        items: [{ productId: 1, quantity: 99 }],
      }),
    ).resolves.toBeNull();
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it('đủ tồn → trả salesEventId và khóa theo sự kiện', async () => {
    const { db, executeRaw } = makeDb({
      event: EVENT,
      received: [{ productId: 1, receivedQuantity: 5 }],
      sold: [{ productId: 1, quantity: 2 }],
    });
    await expect(
      service.applyToDocument(db as any, {
        customerId: 100,
        branchId: 2,
        // 2 dòng cùng SP (dòng thường + quà) cộng dồn = 3 = còn lại
        items: [
          { productId: 1, quantity: 2 },
          { productId: 1, quantity: 1 },
        ],
      }),
    ).resolves.toBe(9);
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });

  it('vượt tồn hoặc SP ngoài phiếu → chặn, nêu rõ SP', async () => {
    const { db } = makeDb({
      event: EVENT,
      received: [{ productId: 1, receivedQuantity: 2 }],
    });
    const run = service.applyToDocument(db as any, {
      customerId: 100,
      branchId: 2,
      items: [
        { productId: 1, quantity: 3 },
        { productId: 8, quantity: 1 },
      ],
    });
    await expect(run).rejects.toBeInstanceOf(BadRequestException);
    await expect(run).rejects.toThrow(/SP1 Bánh 1: còn 2, đang bán 3/);
    await expect(run).rejects.toThrow(/Không có trong phiếu chuyển.*SP8/);
  });

  it('sự kiện đã tắt → giữ salesEventId cũ, không kiểm tra', async () => {
    const { db, executeRaw } = makeDb({ event: { ...EVENT, isActive: false } });
    await expect(
      service.applyToDocument(db as any, {
        customerId: 100,
        branchId: 2,
        existingSalesEventId: 9,
        items: [{ productId: 1, quantity: 999 }],
      }),
    ).resolves.toBe(9);
    expect(executeRaw).not.toHaveBeenCalled();
  });
});
