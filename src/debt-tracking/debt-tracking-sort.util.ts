/** Phần của một dòng công nợ cần để sắp theo "Thanh toán gần nhất". */
interface LastPaymentSortRow {
  customerId: number;
  totalDebt: number;
  lastPayment: { transDate: Date } | null;
}

/**
 * So sánh hai dòng theo thời gian thanh toán gần nhất (dir: 1 = cũ → mới,
 * -1 = mới → cũ). Khách chưa có thanh toán nào luôn xuống cuối, dù sắp chiều
 * nào. Cùng thời điểm thì nợ lớn hơn trước, rồi tới id, để thứ tự không đổi giữa
 * các lần gọi (backend cắt trang sau khi sắp).
 */
export function compareByLastPayment(
  a: LastPaymentSortRow,
  b: LastPaymentSortRow,
  dir: 1 | -1,
): number {
  if (a.lastPayment && b.lastPayment) {
    const diff =
      a.lastPayment.transDate.getTime() - b.lastPayment.transDate.getTime();
    if (diff !== 0) return diff * dir;
  } else if (a.lastPayment || b.lastPayment) {
    return a.lastPayment ? -1 : 1;
  }
  return b.totalDebt - a.totalDebt || a.customerId - b.customerId;
}
