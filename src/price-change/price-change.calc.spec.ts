import {
  cellDiff,
  costChangeRows,
  daysSince,
  summarizeItems,
} from './price-change.calc';

describe('price-change calc', () => {
  it('chênh lệch và tỷ lệ = (mới − cũ) / cũ', () => {
    expect(cellDiff(100, 110)).toEqual({ diff: 10, ratio: 0.1 });
    expect(cellDiff(200, 150)).toEqual({ diff: -50, ratio: -0.25 });
  });

  it('không có giá mới hoặc giá cũ → không tính; giá cũ 0 → không có tỷ lệ', () => {
    expect(cellDiff(100, null)).toEqual({ diff: null, ratio: null });
    expect(cellDiff(null, 100)).toEqual({ diff: null, ratio: null });
    expect(cellDiff(0, 100)).toEqual({ diff: 100, ratio: null });
  });

  it('chỉ lấy ô giá vốn thật sự đổi khi áp dụng', () => {
    const change = (
      kind: 'COST' | 'PRICE',
      before: number | null,
      after: number,
    ) => ({ kind, targetId: 1, targetName: 'Kho Hà Nội', before, after });
    const row = (productId: number, changes: ReturnType<typeof change>[]) => ({
      productId,
      code: `SP${productId}`,
      name: `Hàng ${productId}`,
      changes,
    });
    const rows = costChangeRows([
      row(1, [change('COST', 100, 110), change('PRICE', 200, 250)]),
      row(2, [change('PRICE', 200, 250)]),
      row(3, [change('COST', 100, 100)]),
      row(4, [change('COST', null, 50)]),
    ]);
    expect(rows.map((r) => [r.code, r.changes.length])).toEqual([
      ['SP1', 1],
      ['SP4', 1],
    ]);
  });

  it('tóm tắt số ô đổi và tăng / giảm', () => {
    const s = summarizeItems([
      {
        costs: [
          { branchId: 1, branchName: 'A', oldCost: 100, newCost: 120 },
          { branchId: 2, branchName: 'B', oldCost: 100, newCost: null },
        ],
        prices: [
          { priceBookId: 0, priceBookName: 'C', oldPrice: 200, newPrice: 180 },
        ],
      },
    ]);
    expect(s).toEqual({
      productCount: 1,
      costCells: 1,
      priceCells: 1,
      increases: 1,
      decreases: 1,
    });
  });
});

describe('daysSince', () => {
  it('số ngày tròn, không âm', () => {
    const now = new Date('2026-11-27T10:00:00Z');
    expect(daysSince(new Date('2026-11-27T09:00:00Z'), now)).toBe(0);
    expect(daysSince(new Date('2026-11-25T09:00:00Z'), now)).toBe(2);
    expect(daysSince(new Date('2026-11-28T09:00:00Z'), now)).toBe(0);
  });
});
