import { buildSaleCostLookup } from './sale-unit-cost.util';

describe('buildSaleCostLookup', () => {
  const prisma = {
    inventoryLog: {
      findMany: jest.fn().mockResolvedValue([
        { refId: 1, productId: 10, quantity: -2, costPrice: 100 },
        { refId: 1, productId: 10, quantity: -1, costPrice: 400 },
      ]),
    },
    inventory: {
      findMany: jest.fn().mockResolvedValue([
        { productId: 11, branchId: 1, cost: 50 },
        { productId: 11, branchId: 2, cost: 70 },
      ]),
    },
  } as any;

  it('ưu tiên giá vốn lúc bán, thiếu thì lấy giá vốn hiện tại', async () => {
    const lines = [
      { invoiceId: 1, productId: 10, branchId: 1 },
      { invoiceId: 1, productId: 11, branchId: 1 },
      { invoiceId: null, productId: 11, branchId: null },
      { invoiceId: 1, productId: null, branchId: 1 },
    ];
    const costOf = await buildSaleCostLookup(prisma, lines);
    expect(lines.map(costOf)).toEqual([200, 50, 70, null]);
    expect(prisma.inventory.findMany.mock.calls[0][0].where).toEqual({
      productId: { in: [11] },
    });
  });
});
