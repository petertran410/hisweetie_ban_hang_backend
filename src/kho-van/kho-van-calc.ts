/**
 * Báo cáo Kho vận — các hàm / hằng số thuần (không đọc DB).
 *
 * Quy trình theo hoá đơn: Phiếu đóng hàng (`packing_hangs`, phụ kho kiểm đủ hàng; có thể không có) → Phiếu
 * loading (`packing_loadings`, lái/phụ xe; 1 phiếu = 1 chuyến) → Phiếu giao hàng (`packing_slips`, giao thành công).
 */

export const DAY_MS = 86_400_000;
export const VN_OFFSET_MS = 7 * 3_600_000;

/** Hoá đơn đã lên xe mà quá chừng này giờ chưa có phiếu giao → "Cần xử lý" (user chốt 09/12/2026). */
export const ON_TRUCK_HOURS = 24;
/** Xe đến điểm trễ từ chừng này phút trở lên → "Cần xử lý" (sự kiện GPS DELAY_30). */
export const LATE_MINUTES = 30;
/** "Giao trong ngày": hoá đơn tạo trước giờ này (giờ VN) có phiếu giao cùng ngày. */
export const SAME_DAY_CUTOFF_HOUR = 15;
/** Đến điểm / xuất bến "đúng giờ": trễ không quá chừng này phút so với kế hoạch. */
export const ON_TIME_TOLERANCE_MINUTES = 15;
/** Khoảng ngày tối đa một lần xem. */
export const MAX_RANGE_DAYS = 92;

/**
 * Hoá đơn sửa `HDxxx.01`, `.02`… thay cho hoá đơn gốc `HDxxx` (đã huỷ): thời gian tính từ lúc tạo hoá đơn gốc
 * (user chốt 09/12/2026). Trả mã gốc, hoặc null nếu không phải hoá đơn sửa.
 */
export const rootInvoiceCode = (code: string) => {
  const root = code.replace(/\.\d+$/, '');
  return root === code ? null : root;
};

/** Ngày `YYYY-MM-DD` (giờ VN) → mốc UTC: from = 00:00 ngày đầu, to = 00:00 ngày sau ngày cuối (không gồm). */
export function vnDayRange(from: string, to: string) {
  const start = new Date(Date.parse(`${from}T00:00:00Z`) - VN_OFFSET_MS);
  const end = new Date(Date.parse(`${to}T00:00:00Z`) - VN_OFFSET_MS + DAY_MS);
  return {
    start,
    end,
    days: Math.round((end.getTime() - start.getTime()) / DAY_MS),
  };
}

/** Các ngày `YYYY-MM-DD` từ `from` tới `to` (gồm cả hai). */
export function dayList(from: string, to: string) {
  const out: string[] = [];
  for (
    let t = Date.parse(`${from}T00:00:00Z`);
    t <= Date.parse(`${to}T00:00:00Z`);
    t += DAY_MS
  )
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Số phút (median Postgres trả số thực / null) → làm tròn phút. */
export const minutes = (v: number | string | null | undefined) =>
  v === null || v === undefined ? null : Math.round(Number(v));
