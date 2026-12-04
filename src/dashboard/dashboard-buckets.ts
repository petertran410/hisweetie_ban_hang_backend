/**
 * Hàm thuần cho các báo cáo trang chủ (gom mốc thời gian, khung giờ, tỷ lệ).
 * Tách khỏi service để test không cần cơ sở dữ liệu.
 */

export type Trunc = 'hour' | 'day' | 'month';

/**
 * Mức gom nhóm theo kỳ (giống `getRevenueTrend`): hôm nay / hôm qua theo giờ,
 * kỳ khác theo ngày; khoảng tự chọn ≤ 1 ngày theo giờ, ≤ 92 ngày theo ngày,
 * dài hơn theo tháng.
 */
export function trendTrunc(range: string, spanDays: number): Trunc {
  if (range === 'all') return 'month';
  if (range === 'custom') {
    return spanDays <= 1 ? 'hour' : spanDays <= 92 ? 'day' : 'month';
  }
  return range === 'today' || range === 'yesterday' ? 'hour' : 'day';
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Giờ Việt Nam = UTC+7 (không đổi giờ theo mùa). */
const VN_OFFSET_MS = 7 * 3600_000;

/** Mốc date_trunc(vnTime(...)) (giờ VN ghi ở trường UTC) → thời điểm thật. */
export const vnWallToInstant = (d: Date): Date =>
  new Date(new Date(d).getTime() - VN_OFFSET_MS);

/**
 * Đầu từng mốc (giờ / ngày / tuần thứ Hai / tháng) theo giờ Việt Nam từ start → end, dạng Date
 * mang giờ VN ở các trường UTC (giống mốc date_trunc(vnTime(...)) Prisma trả về). Dùng để
 * điền mốc không có hóa đơn = 0 → trục thời gian đủ cả kỳ, không bị nhảy ngày.
 */
export function bucketStarts(
  start: Date,
  end: Date,
  trunc: 'hour' | 'day' | 'week' | 'month',
  max = 400,
): Date[] {
  const s = new Date(start.getTime() + VN_OFFSET_MS);
  const e = new Date(end.getTime() + VN_OFFSET_MS);
  const cur = new Date(
    Date.UTC(
      s.getUTCFullYear(),
      s.getUTCMonth(),
      trunc === 'month' ? 1 : s.getUTCDate(),
      trunc === 'hour' ? s.getUTCHours() : 0,
    ),
  );
  if (trunc === 'week')
    cur.setUTCDate(cur.getUTCDate() - ((cur.getUTCDay() + 6) % 7));
  const out: Date[] = [];
  while (cur.getTime() <= e.getTime() && out.length < max) {
    out.push(new Date(cur));
    if (trunc === 'hour') cur.setUTCHours(cur.getUTCHours() + 1);
    else if (trunc === 'day') cur.setUTCDate(cur.getUTCDate() + 1);
    else if (trunc === 'week') cur.setUTCDate(cur.getUTCDate() + 7);
    else cur.setUTCMonth(cur.getUTCMonth() + 1);
  }
  return out;
}

/**
 * Nhãn mốc thời gian. Mốc đã đổi sang giờ Việt Nam trong SQL (timestamp
 * không múi giờ) nên Prisma trả về như giờ UTC → đọc bằng getUTC* để không
 * phụ thuộc múi giờ của máy chủ.
 */
export function localBucketLabel(d: Date, trunc: Trunc): string {
  if (trunc === 'hour') return pad(d.getUTCHours());
  if (trunc === 'month')
    return `${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}`;
}

export interface HeatCell {
  /** 0 = Chủ nhật … 6 = Thứ Bảy (giống EXTRACT(DOW) của Postgres). */
  dow: number;
  /** 0–23, giờ Việt Nam. */
  hour: number;
  revenue: number;
  count: number;
}

/** Chuẩn hoá hàng SQL của báo cáo khung giờ; bỏ hàng sai (thứ/giờ ngoài khoảng). */
export function toHeatCells(
  rows: { dow: unknown; hour: unknown; revenue: unknown; cnt: unknown }[],
): HeatCell[] {
  const cells: HeatCell[] = [];
  for (const r of rows) {
    const dow = Number(r.dow);
    const hour = Number(r.hour);
    if (!Number.isInteger(dow) || dow < 0 || dow > 6) continue;
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
    cells.push({
      dow,
      hour,
      revenue: Number(r.revenue) || 0,
      count: Number(r.cnt) || 0,
    });
  }
  return cells;
}

/** Tỷ lệ % (1 chữ số thập phân); mẫu số 0 → 0. */
export function ratePct(part: number, whole: number): number {
  if (!whole || whole <= 0) return 0;
  return Math.round((part / whole) * 1000) / 10;
}
