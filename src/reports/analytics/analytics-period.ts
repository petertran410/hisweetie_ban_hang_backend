// Tính kỳ hiện tại / kỳ so sánh cho báo cáo Phân tích, gốc từ logic DAX của
// Power BI (dataset_sale: growth_*_samePeriod, switch_dynamics_metrics_sameYear),
// riêng kỳ so sánh giữ đúng ngày cuối tháng (DAX làm rơi 31/10, 31/12/2024…).
// Toàn bộ là hàm thuần trên ngày dạng 'YYYY-MM-DD' (không múi giờ).

export const CALENDAR_START = '2022-01-01'; // dim_date = CALENDAR(DATE(2022,1,1), TODAY())

export type IsoDate = string; // 'YYYY-MM-DD'

const pad = (n: number) => String(n).padStart(2, '0');

/** DATE(y, m, d) của DAX: tự tràn (vd 2025-02-29 → 2025-03-01, tháng 13 → năm sau). */
export function daxDate(y: number, m: number, d: number): IsoDate {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function parts(date: IsoDate): { y: number; m: number; d: number } {
  const [y, m, d] = date.split('-').map(Number);
  return { y, m, d };
}

export function addDays(date: IsoDate, days: number): IsoDate {
  const { y, m, d } = parts(date);
  return daxDate(y, m, d + days);
}

/** Số ngày từ a đến b (DATEDIFF(a, b, DAY)). */
export function diffDays(a: IsoDate, b: IsoDate): number {
  const ta = Date.UTC(parts(a).y, parts(a).m - 1, parts(a).d);
  const tb = Date.UTC(parts(b).y, parts(b).m - 1, parts(b).d);
  return Math.round((tb - ta) / 86400000);
}

/** EDATE(date, n): cộng n tháng, ngày vượt cuối tháng thì lấy ngày cuối tháng. */
export function edate(date: IsoDate, months: number): IsoDate {
  const { y, m, d } = parts(date);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const ty = first.getUTCFullYear();
  const tm = first.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  return `${ty}-${pad(tm)}-${pad(Math.min(d, lastDay))}`;
}

/** Như EDATE nhưng ngày cuối tháng → ngày cuối tháng đích (30/11 lùi 1 tháng = 31/10). */
export function edateEom(date: IsoDate, months: number): IsoDate {
  const { y, m } = parts(date);
  return date === daxDate(y, m + 1, 0)
    ? daxDate(y, m + months + 1, 0)
    : edate(date, months);
}

/** Gộp các khoảng ngày chồng / liền nhau (sắp theo ngày bắt đầu). */
export function mergeRanges(
  ranges: { from: IsoDate; to: IsoDate }[],
): { from: IsoDate; to: IsoDate }[] {
  const out: { from: IsoDate; to: IsoDate }[] = [];
  for (const r of [...ranges].sort((a, b) => a.from.localeCompare(b.from))) {
    const last = out[out.length - 1];
    if (last && r.from <= addDays(last.to, 1)) {
      if (r.to > last.to) last.to = r.to;
    } else out.push({ from: r.from, to: r.to });
  }
  return out;
}

/** Hôm nay theo giờ Việt Nam (UTC+7). */
export function todayVn(now: Date = new Date()): IsoDate {
  const vn = new Date(now.getTime() + 7 * 3600 * 1000);
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())}`;
}

export interface PeriodSelection {
  year: number;
  months: number[]; // rỗng = cả năm
}

export interface CurrentPeriod {
  /** Ngày nhỏ nhất / lớn nhất của tập ngày đang lọc (đã cắt tới hôm nay). */
  min: IsoDate;
  max: IsoDate;
  /** Các tháng thực sự có ngày trong tập (sau khi cắt tới hôm nay). */
  months: number[];
  /** COUNTROWS(VALUES(dim_date[Month])) = 1 */
  hasMonthFilter: boolean;
}

/**
 * Tập ngày đang lọc = các ngày của năm (và các tháng chọn), nằm trong
 * [CALENDAR_START, hôm nay]. Trả null nếu tập rỗng (vd năm tương lai).
 */
export function currentPeriod(
  sel: PeriodSelection,
  today: IsoDate,
): CurrentPeriod | null {
  const months = (
    sel.months.length
      ? [...new Set(sel.months)]
      : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
  )
    .filter((m) => m >= 1 && m <= 12)
    .sort((a, b) => a - b);
  const valid: number[] = [];
  let min: IsoDate | null = null;
  let max: IsoDate | null = null;
  for (const m of months) {
    let from = daxDate(sel.year, m, 1);
    let to = daxDate(sel.year, m + 1, 0);
    if (from < CALENDAR_START) from = CALENDAR_START;
    if (to > today) to = today;
    if (from > to) continue;
    valid.push(m);
    if (!min || from < min) min = from;
    if (!max || to > max) max = to;
  }
  if (!min || !max) return null;
  return { min, max, months: valid, hasMonthFilter: valid.length === 1 };
}

export interface DateRange {
  from: IsoDate;
  to: IsoDate;
}

export interface CompareWindow {
  /** Ngày đầu / cuối của kỳ so sánh. */
  from: IsoDate;
  to: IsoDate;
  /**
   * Các khoảng ngày thật sự đem so: kỳ liền mạch → 1 khoảng (= from–to); chọn tháng rời
   * (VD tháng 1 + 3) → mỗi đoạn 1 khoảng, KHÔNG gồm tháng ở giữa. Truy vấn phải lọc theo ranges.
   */
  ranges: DateRange[];
  /** Các tháng của kỳ so sánh (năm của from). */
  months: number[];
  /** Nhãn "vs …": 'MM/yyyy' (so tháng trước) hoặc 'YYYY' (so năm trước). */
  label: string;
}

/**
 * Kỳ so sánh của các thẻ (growth_*_samePeriod):
 *  - Đúng 1 tháng: lùi 1 tháng (tháng đủ → cả tháng trước, vd 01–30/11 → 01–31/10;
 *    tháng đang chạy → cùng ngày tháng trước); nhãn MM/yyyy của ngày cuối.
 *  - Còn lại: cùng các tháng năm trước, mỗi tháng lùi 12 tháng (sameYearRange); tháng rời thì
 *    kỳ so sánh cũng rời (xem ranges); nhãn = YEAR(max)-1.
 */
export function compareWindow(p: CurrentPeriod): CompareWindow {
  if (p.hasMonthFilter) {
    const from = edate(p.min, -1);
    const to = edateEom(p.max, -1);
    const { y, m } = parts(to);
    return {
      from,
      to,
      ranges: [{ from, to }],
      months: [m],
      label: `${pad(m)}/${y}`,
    };
  }
  // Cùng các tháng năm trước, từng tháng một rồi nối các tháng liền nhau: chọn tháng 1 + 3 thì so
  // với tháng 1 + 3 năm trước (không lấy cả tháng 2 như khi so một khoảng min–max).
  const y = parts(p.min).y;
  const ranges: DateRange[] = [];
  for (const m of p.months) {
    const from = maxDate(daxDate(y, m, 1), p.min);
    const to = minDate(daxDate(y, m + 1, 0), p.max);
    const r = sameYearRange(from, to);
    const last = ranges[ranges.length - 1];
    if (last && addDays(last.to, 1) === r.from) last.to = r.to;
    else ranges.push(r);
  }
  return {
    from: ranges[0].from,
    to: ranges[ranges.length - 1].to,
    ranges,
    months: [...p.months],
    label: String(parts(p.max).y - 1),
  };
}

const maxDate = (a: IsoDate, b: IsoDate) => (a > b ? a : b);
const minDate = (a: IsoDate, b: IsoDate) => (a < b ? a : b);

/**
 * Cùng kỳ năm trước theo ngày lịch (switch_dynamics_metrics_sameYear).
 * DAX cộng cùng số ngày nên lệch 1 ngày khi có 29/02 (năm 2025 → 01/01–30/12/2024,
 * tháng 2/2024 → 01/02–01/03/2023); ở đây lùi đúng 12 tháng, giữ ngày cuối tháng.
 */
export function sameYearRange(
  min: IsoDate,
  max: IsoDate,
): { from: IsoDate; to: IsoDate } {
  return { from: edate(min, -12), to: edateEom(max, -12) };
}

/** Lùi 1 năm cho từng ngày (dùng cho trục Ngày / Thứ). */
export function shiftYear(date: IsoDate): IsoDate {
  const { y, m, d } = parts(date);
  return daxDate(y - 1, m, d);
}

/** Liệt kê mọi ngày trong tập đang lọc. */
export function listDates(p: CurrentPeriod, year: number): IsoDate[] {
  const out: IsoDate[] = [];
  for (const m of p.months) {
    let cur = daxDate(year, m, 1);
    const end = daxDate(year, m + 1, 0);
    while (cur <= end) {
      if (cur >= p.min && cur <= p.max) out.push(cur);
      cur = addDays(cur, 1);
    }
  }
  return out;
}

/** Thứ theo kiểu Power BI (vie_week_day): 1=Thứ 2 … 7=Chủ Nhật. */
export function isoWeekday(date: IsoDate): number {
  const { y, m, d } = parts(date);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=CN
  return wd === 0 ? 7 : wd;
}
