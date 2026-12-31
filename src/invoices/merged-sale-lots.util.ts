/** Một phần số lượng bán, kèm ngày xuất kho và giá vốn của phần đó. */
export interface SaleLot {
  quantity: number;
  transactionDate: Date;
  costPrice: number;
}

interface OldSaleLog {
  productId: number;
  quantity: unknown;
  costPrice: unknown;
  transactionPrice: unknown;
  transactionDate: Date;
}

interface SaleItem {
  productId: number;
  quantity: unknown;
  price: unknown;
}

const EPS = 1e-6;

/**
 * Sửa HĐ đã gộp: chia số lượng mới của từng dòng hàng về các ngày xuất kho gốc
 * trên thẻ kho của bản cũ. Nếu dồn hết về ngày HĐ đại diện, phiếu kiểm nằm giữa
 * sẽ làm tồn bị trừ 2 lần.
 *
 * - Giảm số lượng: bớt ở lần xuất MỚI NHẤT trước, để phần trả lại vào đúng tồn
 *   hiện tại thay vì bị một phiếu kiểm cũ nuốt mất.
 * - Tăng số lượng / thêm sản phẩm: phần thêm lấy theo `fallback` (ngày HĐ, giá
 *   vốn hiện tại), giống sửa HĐ thường.
 *
 * Trả về theo đúng thứ tự `items`; tổng mỗi phần tử luôn bằng số lượng dòng đó.
 */
export function splitItemsByOriginalLots(
  items: SaleItem[],
  oldLogs: OldSaleLog[],
  fallback: (productId: number) => Omit<SaleLot, 'quantity'>,
): SaleLot[][] {
  const needed = new Map<number, number>();
  for (const item of items) {
    needed.set(
      item.productId,
      (needed.get(item.productId) ?? 0) + Number(item.quantity),
    );
  }

  // Giữ các lần xuất cũ nhất, tới khi đủ tổng số lượng mới của sản phẩm.
  const lots = oldLogs
    .filter((log) => Number(log.quantity) < 0)
    .sort((a, b) => a.transactionDate.getTime() - b.transactionDate.getTime())
    .map((log) => {
      const need = needed.get(log.productId) ?? 0;
      const left = Math.min(-Number(log.quantity), need);
      needed.set(log.productId, need - left);
      return {
        productId: log.productId,
        price: Number(log.transactionPrice),
        costPrice: Number(log.costPrice),
        transactionDate: log.transactionDate,
        left,
      };
    });

  const result: SaleLot[][] = items.map(() => []);
  const remaining = items.map((item) => Number(item.quantity));
  // Lượt 1 ghép đúng giá bán cũ, lượt 2 lấy phần còn lại của cùng sản phẩm.
  for (const samePrice of [true, false]) {
    items.forEach((item, index) => {
      for (const lot of lots) {
        if (remaining[index] <= EPS) break;
        if (lot.productId !== item.productId || lot.left <= EPS) continue;
        if (samePrice && Math.abs(lot.price - Number(item.price)) > EPS)
          continue;
        const quantity = Math.min(lot.left, remaining[index]);
        lot.left -= quantity;
        remaining[index] -= quantity;
        result[index].push({
          quantity,
          transactionDate: lot.transactionDate,
          costPrice: lot.costPrice,
        });
      }
    });
  }

  items.forEach((item, index) => {
    if (remaining[index] > EPS || result[index].length === 0) {
      result[index].push({
        quantity: remaining[index],
        ...fallback(item.productId),
      });
    }
  });
  return result;
}
