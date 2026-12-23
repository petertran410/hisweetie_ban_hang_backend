/** Tồn trên Misa cuối ngày `date` của 1 mã hàng tại 1 kho Misa. */
export interface MisaDailyRow {
  date: string; // YYYY-MM-DD
  stockCode: string;
  itemCode: string;
  quantity: number;
}

/** Làm tròn 4 số lẻ; dưới ngưỡng đó coi là 0 (nhiễu số lẻ). */
export const round4 = (v: number) => {
  const r = Math.round(v * 10_000) / 10_000;
  return Math.abs(r) < 0.0001 ? 0 : r;
};

/** Khoá kho × mã hàng (mã hàng không phân biệt hoa thường, khoảng trắng thừa). */
export const stockKey = (stockCode: string, itemCode: string) =>
  `${stockCode}\t${itemCode.trim().toUpperCase()}`;
