import { splitItemsByOriginalLots } from './merged-sale-lots.util';

const JUL05 = new Date('2026-07-05T00:00:00.000Z');
const AUG02 = new Date('2026-08-02T00:00:00.000Z');
const log = (over: Record<string, unknown> = {}) => ({
  productId: 1,
  quantity: -10,
  costPrice: 7000,
  transactionPrice: 10000,
  transactionDate: JUL05,
  ...over,
});
const newer = log({ quantity: -3, costPrice: 8000, transactionDate: AUG02 });
const item = (quantity: number, price = 10000, productId = 1) => ({
  productId,
  quantity,
  price,
});
const fallback = () => ({ transactionDate: AUG02, costPrice: 9999 });
const lot = (quantity: number, transactionDate: Date, costPrice: number) => ({
  quantity,
  transactionDate,
  costPrice,
});

describe('splitItemsByOriginalLots', () => {
  it('giữ nguyên số lượng → giữ nguyên ngày và giá vốn', () => {
    expect(
      splitItemsByOriginalLots([item(10), item(3)], [newer, log()], fallback),
    ).toEqual([[lot(10, JUL05, 7000)], [lot(3, AUG02, 8000)]]);
  });

  it('giảm số lượng → bớt ở lần xuất mới nhất trước', () => {
    expect(
      splitItemsByOriginalLots([item(11)], [log(), newer], fallback),
    ).toEqual([[lot(10, JUL05, 7000), lot(1, AUG02, 8000)]]);
  });

  it('tăng số lượng, thêm sản phẩm → phần thêm lấy theo ngày HĐ', () => {
    expect(
      splitItemsByOriginalLots(
        [item(12), item(5, 20000, 2)],
        [log()],
        fallback,
      ),
    ).toEqual([
      [lot(10, JUL05, 7000), lot(2, AUG02, 9999)],
      [lot(5, AUG02, 9999)],
    ]);
  });

  it('cùng sản phẩm khác giá → ghép đúng dòng theo giá bán', () => {
    const cheap = log({ transactionPrice: 0 });
    expect(
      splitItemsByOriginalLots(
        [item(3), item(10, 0)],
        [cheap, newer],
        fallback,
      ),
    ).toEqual([[lot(3, AUG02, 8000)], [lot(10, JUL05, 7000)]]);
  });

  it('đổi giá bán → vẫn giữ ngày xuất gốc', () => {
    expect(
      splitItemsByOriginalLots([item(10, 12000)], [log()], fallback),
    ).toEqual([[lot(10, JUL05, 7000)]]);
  });

  it('không có thẻ kho cũ (HĐ thường) → 1 phần theo ngày HĐ', () => {
    expect(splitItemsByOriginalLots([item(4)], [], fallback)).toEqual([
      [lot(4, AUG02, 9999)],
    ]);
  });
});
