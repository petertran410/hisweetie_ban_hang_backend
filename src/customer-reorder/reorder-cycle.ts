/**
 * Nhắc khách đặt hàng — các hàm thuần (không đọc DB): tốc độ dùng hàng của TỪNG MÓN của khách → ngày dự kiến hết
 * hàng, trạng thái nhắc, nhóm đối chứng. Gợi ý bán thêm vẫn dùng chu kỳ trung vị (`productCycles`).
 */

export const DAY_MS = 86_400_000;
/** Món khách mua ít nhất chừng này ngày khác nhau trong 12 tháng mới tính chu kỳ ("món quen"). */
export const MIN_PURCHASE_DAYS = 3;
/** Nhắc khách trước ngày dự kiến hết hàng chừng này ngày (user chốt 07/12). */
export const LEAD_DAYS = 2;
/** Nhóm đối chứng: ~20% khách (cố định theo id) không đưa vào danh sách nhắc. */
export const CONTROL_PERCENT = 20;

export const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Ngày (theo giờ VN) dạng YYYY-MM-DD. */
export const vnDay = (d: Date) =>
  new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

/** Số ngày từ `from` tới `to` (cả hai dạng YYYY-MM-DD). */
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/**
 * Quá chừng này ngày mà chưa mua lại món thì coi như khách đã bỏ món (đổi nhà cung cấp) → không nhắc nữa
 * (quá 4 lần chu kỳ hoặc 120 ngày, tối thiểu 30 ngày) — cùng ngưỡng "Lâu chưa đặt lại" của gợi ý bán thêm.
 */
export const lostAfterDays = (cycleDays: number) =>
  Math.min(120, Math.max(30, cycleDays * 4));

export type ProductCycle = {
  productId: number;
  cycleDays: number;
  /** Ngày mua món gần nhất (giờ VN, YYYY-MM-DD). */
  lastDay: string;
  daysSince: number;
  /** daysSince / cycleDays */
  ratio: number;
  /** Số ngày khác nhau đã mua món trong 12 tháng. */
  times: number;
};

/**
 * Chu kỳ từng món: trung vị khoảng cách giữa các ngày mua món đó (mỗi ngày tính 1 lần, giờ VN). Món mua dưới 3 ngày
 * khác nhau → bỏ (chưa đủ để có chu kỳ). `days`: productId → các ngày mua (YYYY-MM-DD, có thể trùng).
 */
export function productCycles(
  days: ReadonlyMap<number, Iterable<string>>,
  today: string,
): ProductCycle[] {
  const out: ProductCycle[] = [];
  for (const [productId, list] of days) {
    const sorted = [...new Set(list)].sort();
    if (sorted.length < MIN_PURCHASE_DAYS) continue;
    const gaps = sorted.slice(1).map((d, i) => daysBetween(sorted[i], d));
    const cycleDays = Math.max(1, Math.round(median(gaps)));
    const lastDay = sorted[sorted.length - 1];
    const daysSince = daysBetween(lastDay, today);
    out.push({
      productId,
      cycleDays,
      lastDay,
      daysSince,
      ratio: daysSince / cycleDays,
      times: sorted.length,
    });
  }
  return out;
}

/** Món đã bỏ: trễ quá lâu so với chu kỳ. */
export const isLost = (c: Pick<ProductCycle, 'cycleDays' | 'daysSince'>) =>
  c.daysSince > lostAfterDays(c.cycleDays);

/** Ngày `day` (YYYY-MM-DD) cộng `n` ngày. */
export const addDays = (day: string, n: number) =>
  new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);

export type ProductStock = {
  productId: number;
  /** Số ngày khác nhau đã mua món trong 12 tháng. */
  times: number;
  /** Ngày mua món gần nhất (giờ VN, YYYY-MM-DD). */
  lastDay: string;
  daysSince: number;
  /** Khách dùng trung bình bao nhiêu (đơn vị cơ bản) / ngày. */
  perDay: number;
  /** Số lượng mua ở lần gần nhất (cộng mọi hoá đơn trong ngày). */
  lastQty: number;
  /** Lần mua gần nhất đủ dùng bao nhiêu ngày (lastQty / perDay, làm tròn, ≥ 1). */
  coverDays: number;
  /** Ngày dự kiến hết hàng = lastDay + coverDays. */
  runOutDay: string;
  /** Còn bao nhiêu ngày tới ngày hết hàng (âm = đã hết chừng ấy ngày). */
  daysLeft: number;
  /** daysSince / coverDays — mức trễ so với lượng hàng khách còn. */
  ratio: number;
};

/**
 * Tốc độ dùng từng món: số lượng khách mua (trừ lần cuối) chia cho số ngày từ lần mua đầu tới lần mua cuối trong
 * 12 tháng — hàng mua lần trước dùng tới lần sau. Lần mua cuối đủ dùng `lastQty / perDay` ngày → ngày dự kiến hết.
 * Cần ≥ 3 ngày mua khác nhau. `purchases`: productId → các lần mua ({ngày YYYY-MM-DD, số lượng}), cùng ngày cộng dồn.
 */
export function productStocks(
  purchases: ReadonlyMap<number, Iterable<{ day: string; qty: number }>>,
  today: string,
): ProductStock[] {
  const out: ProductStock[] = [];
  for (const [productId, list] of purchases) {
    const byDay = new Map<string, number>();
    for (const p of list) byDay.set(p.day, (byDay.get(p.day) ?? 0) + p.qty);
    const days = [...byDay.keys()].sort();
    if (days.length < MIN_PURCHASE_DAYS) continue;
    const lastDay = days[days.length - 1];
    const lastQty = byDay.get(lastDay)!;
    const used = days.slice(0, -1).reduce((s, d) => s + byDay.get(d)!, 0);
    const perDay = used / daysBetween(days[0], lastDay);
    if (!(perDay > 0) || !(lastQty > 0)) continue;
    const coverDays = Math.max(1, Math.round(lastQty / perDay));
    const daysSince = daysBetween(lastDay, today);
    out.push({
      productId,
      times: days.length,
      lastDay,
      daysSince,
      perDay,
      lastQty,
      coverDays,
      runOutDay: addDays(lastDay, coverDays),
      daysLeft: coverDays - daysSince,
      ratio: daysSince / coverDays,
    });
  }
  return out;
}

/** Món đã bỏ: hết hàng quá lâu (quá 4 lần số ngày đủ dùng, 30–120 ngày) → khách đã lấy chỗ khác, không nhắc. */
export const isStockLost = (s: Pick<ProductStock, 'coverDays' | 'daysSince'>) =>
  s.daysSince > lostAfterDays(s.coverDays);

/**
 * Món cần nhắc: còn ≤ 2 ngày là hết hàng (hoặc đã hết), chưa bỏ, và không nhắc ngay trong ngày vừa mua.
 * Xếp món trễ nhất (so với số ngày đủ dùng) trước.
 */
export function dueStocks(stocks: ProductStock[]) {
  return stocks
    .filter(
      (s) => s.daysLeft <= LEAD_DAYS && s.daysSince >= 1 && !isStockLost(s),
    )
    .sort((a, b) => b.ratio - a.ratio || a.productId - b.productId);
}

/** Gợi ý bán thêm — món trễ: quá `factor` lần chu kỳ trung vị và chưa bỏ. Xếp món trễ nhất (so với chu kỳ) trước. */
export function dueProducts(cycles: ProductCycle[], factor: number) {
  return cycles
    .filter((c) => c.daysSince > c.cycleDays * factor && !isLost(c))
    .sort((a, b) => b.ratio - a.ratio || a.productId - b.productId);
}

/** Nhóm đối chứng cố định theo id khách (băm nhân Knuth → 0–99). */
export const isControlCustomer = (customerId: number) =>
  (Math.imul(customerId, 2654435761) >>> 0) % 100 < CONTROL_PERCENT;

export const REORDER_STATUSES = [
  'due',
  'not_due',
  'lost',
  'control',
  'skip_open_order',
  'skip_reminded',
] as const;
export type ReorderStatus = (typeof REORDER_STATUSES)[number];

/**
 * Trạng thái nhắc của khách trong ngày `today`, từ lượng hàng các món quen:
 * - `lost`: mọi món quen đều đã bỏ; `not_due`: chưa món nào sắp hết (còn > 2 ngày);
 * - có món sắp hết / đã hết: `control` (nhóm đối chứng, không nhắc) → `skip_open_order` (đang có đơn mở) →
 *   `skip_reminded` (đã nhắc trong lượt này, chưa mua lại) → `due` (cần nhắc).
 * `lead`: món đại diện cho khách (sắp xếp, số đo) — món trễ nhất còn chưa bỏ; bỏ hết thì món trễ nhất.
 */
export function customerReorder(
  stocks: ProductStock[],
  opts: {
    today: string;
    /** Ngày mua gần nhất của khách (món bất kỳ). */
    lastPurchaseDay: string;
    isControl: boolean;
    openOrders: number;
    /** Ngày nhắc gần nhất (giờ VN, YYYY-MM-DD). */
    lastReminderDay: string | null;
  },
): {
  status: ReorderStatus;
  lead: ProductStock;
  dueItems: ProductStock[];
} | null {
  if (!stocks.length) return null;
  const byRatio = [...stocks].sort((a, b) => b.ratio - a.ratio);
  const active = byRatio.filter((s) => !isStockLost(s));
  const lead = active[0] ?? byRatio[0];
  const dueItems = dueStocks(stocks);
  const status: ReorderStatus = !active.length
    ? 'lost'
    : !dueItems.length
      ? 'not_due'
      : opts.isControl
        ? 'control'
        : opts.openOrders > 0
          ? 'skip_open_order'
          : remindedThisCycle(
                Math.min(...dueItems.map((d) => d.coverDays)),
                opts.lastPurchaseDay,
                opts.lastReminderDay,
                opts.today,
              )
            ? 'skip_reminded'
            : 'due';
  return { status, lead, dueItems };
}

/**
 * Mỗi lượt nhắc 1 lần: đã nhắc sau lần mua gần nhất của khách và chưa qua số ngày đủ dùng ngắn nhất của các món
 * cần nhắc.
 * Khách mua lại (món bất kỳ) sau lần nhắc → nhắc lại được.
 */
export function remindedThisCycle(
  cycleDays: number,
  lastPurchaseDay: string,
  lastReminderDay: string | null,
  today: string,
) {
  return (
    !!lastReminderDay &&
    lastReminderDay >= lastPurchaseDay &&
    daysBetween(lastReminderDay, today) < cycleDays
  );
}
