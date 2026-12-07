import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AiComposeService, type ComposeActor } from './ai-compose.service';
import {
  dueProducts,
  dueStocks,
  median,
  productCycles,
  productStocks,
  vnDay,
} from '../../customer-reorder/reorder-cycle';

const DAY_MS = 86_400_000;
/** Chu kỳ mua tính trên hoá đơn 12 tháng (user chốt). */
const HISTORY_DAYS = 365;
/** Mua kèm: thống kê hoá đơn toàn công ty 90 ngày, làm mới mỗi ngày. */
const BASKET_DAYS = 90;
const BASKET_TTL_MS = 24 * 3_600_000;
/** Khách đi nhà xe: có báo đơn phí gửi bến trong 90 ngày. */
const COACH_DAYS = 90;
/** Món mua ít nhất chừng này lần (khác ngày) mới tính chu kỳ. */
const MIN_PURCHASES = 3;
/** Trễ khi quá 1,2 lần chu kỳ. */
const OVERDUE_FACTOR = 1.2;
// Món trễ quá lâu coi như khách đã bỏ → không gợi ý "đặt lại": lostAfterDays (customer-reorder/reorder-cycle.ts)
/** Cặp mua kèm phải xuất hiện cùng nhau ở ít nhất chừng này hoá đơn, và ≥ 10% đơn của món mốc. */
const MIN_SUPPORT = 5;
const MIN_CONFIDENCE = 0.1;
const LIMIT = 5;
/** Nhắc theo món Sale chọn: tối đa chừng này món (ảnh chụp lưu ≤ 10 món / khách). */
const MAX_PICKED = 10;

type Product = {
  id: number;
  code: string;
  name: string;
  unit: string | null;
  cargoType: string | null;
};

export type ReorderItem = {
  productId: number;
  code: string;
  name: string;
  unit: string | null;
  lastDate: string;
  cycleDays: number;
  daysSince: number;
  overdueDays: number;
  times: number;
  price: number | null;
  priceSource: string | null;
};

export type TogetherItem = {
  productId: number;
  code: string;
  name: string;
  unit: string | null;
  /** Món khách hay mua đi kèm với món này. */
  withName: string;
  /** % hoá đơn có món khách mua cũng có món này. */
  confidence: number;
  price: number | null;
  priceSource: string | null;
};

/**
 * Lâu chưa đặt lại: mỗi món khách mua ≥ 3 ngày khác nhau trong 12 tháng → chu kỳ = trung vị khoảng cách giữa các
 * lần; trễ khi đã quá `factor` lần chu kỳ (1,2). Xếp theo mức trễ so với chu kỳ. Nhắc đặt lại dùng `stockDueItems`.
 */
export function overdueItems(
  purchases: { productId: number; date: Date }[],
  now: Date,
  factor = OVERDUE_FACTOR,
): {
  productId: number;
  lastDate: string;
  cycleDays: number;
  daysSince: number;
  times: number;
}[] {
  const days = new Map<number, string[]>();
  for (const p of purchases) {
    const list = days.get(p.productId) ?? [];
    list.push(vnDay(p.date));
    days.set(p.productId, list);
  }
  return dueProducts(productCycles(days, vnDay(now)), factor).map((c) => ({
    productId: c.productId,
    lastDate: c.lastDay,
    cycleDays: c.cycleDays,
    daysSince: c.daysSince,
    times: c.times,
  }));
}

/**
 * Nhắc đặt lại — món sắp hết hàng: tốc độ dùng từng món (số lượng / ngày) → ngày dự kiến hết, nhắc trước 2 ngày.
 * Cùng luật với danh sách Nhắc khách đặt hàng (customer-reorder/reorder-cycle.ts).
 */
export function stockDueItems(
  purchases: { productId: number; date: Date; qty: number }[],
  now: Date,
) {
  return dueStocks(stockItems(purchases, now));
}

/** Lượng hàng ước tính của mọi món quen (mua ≥ 3 ngày khác nhau), kể cả món chưa đến lúc nhắc. */
export function stockItems(
  purchases: { productId: number; date: Date; qty: number }[],
  now: Date,
) {
  const byProduct = new Map<number, { day: string; qty: number }[]>();
  for (const p of purchases) {
    const list = byProduct.get(p.productId) ?? [];
    list.push({ day: vnDay(p.date), qty: p.qty });
    byProduct.set(p.productId, list);
  }
  return productStocks(byProduct, vnDay(now));
}

/**
 * Món khách hay lấy: xếp theo số ngày mua khác nhau trong 12 tháng (nhiều trước). Chu kỳ chỉ tính khi
 * mua ≥ 3 ngày (như "Lâu chưa đặt lại"), ít hơn → null.
 */
export function usualItems(purchases: { productId: number; date: Date }[]): {
  productId: number;
  lastDate: string;
  cycleDays: number | null;
  times: number;
}[] {
  const days = new Map<number, Set<string>>();
  for (const p of purchases) {
    const set = days.get(p.productId) ?? new Set<string>();
    set.add(vnDay(p.date));
    days.set(p.productId, set);
  }
  return [...days.entries()]
    .map(([productId, set]) => {
      const sorted = [...set].sort();
      const stamps = sorted.map((d) => Date.parse(d));
      const gaps = stamps.slice(1).map((t, i) => (t - stamps[i]) / DAY_MS);
      return {
        productId,
        lastDate: sorted[sorted.length - 1],
        cycleDays:
          set.size >= MIN_PURCHASES
            ? Math.max(1, Math.round(median(gaps)))
            : null,
        times: set.size,
      };
    })
    .sort((a, b) => b.times - a.times || b.lastDate.localeCompare(a.lastDate));
}

/**
 * Hay mua kèm: với các món khách mua nhiều nhất, tìm món thường nằm cùng hoá đơn (toàn công ty,
 * 90 ngày) mà khách chưa mua trong 12 tháng. Xếp theo lift (tần suất đi kèm so với tần suất chung).
 */
export function togetherItems(
  baskets: ReadonlyMap<number, ReadonlySet<number>>,
  anchors: number[],
  owned: ReadonlySet<number>,
): { productId: number; withId: number; confidence: number; lift: number }[] {
  const total = baskets.size;
  if (!total) return [];
  const freq = new Map<number, number>();
  for (const items of baskets.values())
    for (const id of items) freq.set(id, (freq.get(id) ?? 0) + 1);
  const best = new Map<
    number,
    { productId: number; withId: number; confidence: number; lift: number }
  >();
  for (const anchor of anchors) {
    const pair = new Map<number, number>();
    let anchorCount = 0;
    for (const items of baskets.values()) {
      if (!items.has(anchor)) continue;
      anchorCount += 1;
      for (const id of items)
        if (id !== anchor && !owned.has(id))
          pair.set(id, (pair.get(id) ?? 0) + 1);
    }
    if (!anchorCount) continue;
    for (const [id, count] of pair) {
      const confidence = count / anchorCount;
      if (count < MIN_SUPPORT || confidence < MIN_CONFIDENCE) continue;
      const lift = confidence / ((freq.get(id) ?? 1) / total);
      const current = best.get(id);
      if (lift > 1.5 && (!current || lift > current.lift))
        best.set(id, { productId: id, withId: anchor, confidence, lift });
    }
  }
  return [...best.values()].sort((a, b) => b.lift - a.lift);
}

/** Gợi ý bán thêm cho khách đang chat (thống kê hoá đơn, không gọi AI). */
@Injectable()
export class UpsellService {
  private baskets: {
    at: number;
    data: Promise<Map<number, Set<number>>>;
  } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly compose: AiComposeService,
  ) {}

  async forCustomer(actor: ComposeActor, customerId: number, now = new Date()) {
    const { purchases, owned, anchors, viaCoach, baskets } = await this.load(
      customerId,
      now,
    );
    const due = overdueItems(purchases, now);
    const together = togetherItems(baskets, anchors, owned);
    const ids = [
      ...new Set([
        ...due.map((d) => d.productId),
        ...together.map((t) => t.productId),
        ...together.map((t) => t.withId),
      ]),
    ];
    const { products, sellable } = await this.catalog(ids, viaCoach);
    const reorder = due.filter((d) => sellable(d.productId)).slice(0, LIMIT);
    const extra = together.filter((t) => sellable(t.productId)).slice(0, LIMIT);
    const prices = await this.compose.suggestedPrices(actor, customerId, [
      ...reorder.map((r) => r.productId),
      ...extra.map((t) => t.productId),
    ]);
    const info = (id: number) => {
      const p = products.get(id) as Product;
      const price = prices.get(id);
      return {
        productId: id,
        code: p.code,
        name: p.name,
        unit: p.unit,
        // Giá 0 (chưa đặt giá) → không hiện
        price: price?.price ? price.price : null,
        priceSource: price?.source ?? null,
      };
    };
    return {
      viaCoach,
      historyMonths: 12,
      reorder: reorder.map(
        (r): ReorderItem => ({
          ...info(r.productId),
          lastDate: r.lastDate,
          cycleDays: r.cycleDays,
          daysSince: r.daysSince,
          overdueDays: r.daysSince - r.cycleDays,
          times: r.times,
        }),
      ),
      together: extra.map(
        (t): TogetherItem => ({
          ...info(t.productId),
          withName: products.get(t.withId)?.name ?? '',
          confidence: Math.round(t.confidence * 100),
        }),
      ),
    };
  }

  /**
   * Khối dữ liệu cho AI soạn tin nhắc khách đặt lại (mode reorder): món khách hay lấy (món sắp hết hàng trước,
   * thiếu thì bù món mua nhiều ngày nhất) với giá hiện tại THEO BẢNG GIÁ của khách, và tối đa 2 món hay mua kèm.
   * `productIds`: Sale chọn món cần nhắc (Báo cáo → Nhắc khách đặt hàng) → chỉ đúng các món đó, không bù / gợi ý
   * mua kèm. Không gọi AI.
   */
  async reorderFacts(
    actor: ComposeActor,
    customerId: number,
    productIds?: number[],
    now = new Date(),
  ) {
    const picked = productIds?.length ? [...new Set(productIds)] : null;
    const { purchases, owned, anchors, viaCoach, baskets } = await this.load(
      customerId,
      now,
    );
    // Cùng luật với danh sách Nhắc khách đặt hàng (còn ≤ 2 ngày là hết hàng)
    const due = picked
      ? (() => {
          const stocks = new Map(
            stockItems(purchases, now).map((s) => [s.productId, s]),
          );
          return picked.flatMap((id) => stocks.get(id) ?? []);
        })()
      : stockDueItems(purchases, now);
    const together = picked ? [] : togetherItems(baskets, anchors, owned);
    const usual = usualItems(purchases);
    const { products, sellable } = await this.catalog(
      [
        ...new Set([
          ...due.map((d) => d.productId),
          ...usual.map((u) => u.productId),
          ...together.map((t) => t.productId),
          ...together.map((t) => t.withId),
        ]),
      ],
      viaCoach,
    );
    const items: {
      productId: number;
      lastDate: string;
      cycleDays: number | null;
      stock?: (typeof due)[number];
    }[] = due
      .filter((d) => sellable(d.productId))
      .slice(0, picked ? MAX_PICKED : LIMIT)
      .map((d) => ({
        productId: d.productId,
        lastDate: d.lastDay,
        cycleDays: null,
        stock: d,
      }));
    for (const u of picked ? [] : usual) {
      if (items.length >= 3) break;
      if (
        sellable(u.productId) &&
        !items.some((i) => i.productId === u.productId)
      )
        items.push(u);
    }
    const extra = together.filter((t) => sellable(t.productId)).slice(0, 2);
    const { book, prices } = await this.compose.bookPrices(actor, customerId, [
      ...items.map((i) => i.productId),
      ...extra.map((t) => t.productId),
    ]);
    const priceText = (id: number) => {
      const price = prices.get(id);
      return price ? `${Math.round(price).toLocaleString('vi-VN')} đ` : null;
    };
    const name = (id: number) => {
      const p = products.get(id)!;
      return `${p.name}${p.unit ? ` (${p.unit})` : ''}`;
    };
    const date = (d: string) =>
      `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
    const lines: string[] = [];
    if (items.length) {
      const head = picked
        ? 'Món Sale đã chọn để nhắc (nhắc đủ và chỉ các món này'
        : 'Món khách hay lấy (';
      lines.push(
        book
          ? `${head}${picked ? '; ' : ''}giá hiện tại theo ${book}):`
          : `${head}${picked ? '; ' : ''}không có giá — không ghi giá trong tin):`,
      );
      const qty = (n: number) =>
        n.toLocaleString('vi-VN', { maximumFractionDigits: n < 1 ? 2 : 1 });
      for (const i of items) {
        const price = priceText(i.productId);
        const unit = products.get(i.productId)?.unit;
        const amount = (n: number) => (unit ? `${qty(n)} ${unit}` : qty(n));
        const s = i.stock;
        const runOut = !s
          ? ''
          : s.daysLeft > 0
            ? `dự kiến hết hàng ${date(s.runOutDay)} (còn ${s.daysLeft} ngày)`
            : s.daysLeft === 0
              ? 'dự kiến hết hàng hôm nay'
              : `dự kiến đã hết hàng từ ${date(s.runOutDay)}`;
        const usage = s
          ? `lần cuối ${date(i.lastDate)} lấy ${amount(s.lastQty)}, dùng ~${amount(s.perDay)}/ngày → ${runOut}`
          : `${i.cycleDays ? `thường ~${i.cycleDays} ngày/lần, ` : ''}lần cuối ${date(i.lastDate)}`;
        lines.push(
          `- ${name(i.productId)}${price ? `: ${price}` : ''} — ${usage}`,
        );
      }
    }
    if (extra.length) {
      lines.push('Món hay mua kèm (khách chưa mua, gợi ý nhẹ):');
      for (const t of extra) {
        const price = priceText(t.productId);
        lines.push(
          `- ${name(t.productId)}${price ? `: ${price}` : ''} — khách khác hay mua cùng ${products.get(t.withId)?.name ?? 'món khách đang lấy'}`,
        );
      }
    }
    return lines.join('\n');
  }

  /** Dòng hoá đơn 12 tháng của khách + dữ liệu mua kèm. */
  private async load(customerId: number, now: Date) {
    const since = new Date(now.getTime() - HISTORY_DAYS * DAY_MS);
    const [lines, viaCoach, baskets] = await Promise.all([
      this.prisma.invoiceDetail.findMany({
        where: {
          productId: { not: null },
          isGift: false,
          lineType: 'normal',
          invoice: {
            customerId,
            status: { not: 2 },
            purchaseDate: { gte: since },
          },
        },
        select: {
          productId: true,
          quantity: true,
          invoice: { select: { purchaseDate: true } },
        },
      }),
      this.viaCoach(customerId, now),
      this.loadBaskets(now),
    ]);
    const purchases = lines.map((l) => ({
      productId: l.productId!,
      date: l.invoice.purchaseDate,
      qty: Number(l.quantity),
    }));
    const owned = new Set(purchases.map((p) => p.productId));
    // Món khách mua nhiều nhất (theo số hoá đơn) làm mốc tìm món đi kèm
    const counts = new Map<number, number>();
    for (const p of purchases)
      counts.set(p.productId, (counts.get(p.productId) ?? 0) + 1);
    const anchors = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([id]) => id);

    return { purchases, owned, anchors, viaCoach, baskets };
  }

  /** Thông tin sản phẩm + lọc hàng gợi ý được: đang bán trực tiếp; khách đi nhà xe → bỏ hàng lạnh. */
  private async catalog(ids: number[], viaCoach: boolean) {
    const products = new Map(
      (
        await this.prisma.product.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            code: true,
            name: true,
            unit: true,
            cargoType: true,
            isActive: true,
            isDirectSale: true,
          },
        })
      ).map((p) => [p.id, p]),
    );
    const sellable = (id: number) => {
      const p = products.get(id);
      return (
        !!p &&
        p.isActive &&
        p.isDirectSale &&
        !(viaCoach && p.cargoType === 'COLD')
      );
    };
    return { products, sellable };
  }

  /** Khách nhận hàng qua nhà xe: báo đơn 90 ngày có phí gửi bến. */
  private async viaCoach(customerId: number, now: Date) {
    const found = await this.prisma.packingSlip.findFirst({
      where: {
        createdAt: { gte: new Date(now.getTime() - COACH_DAYS * DAY_MS) },
        feeGuiBen: { gt: 0 },
        invoices: { some: { invoice: { customerId } } },
      },
      select: { id: true },
    });
    return !!found;
  }

  /** Hoá đơn 90 ngày toàn công ty → tập sản phẩm mỗi hoá đơn (cache 24 giờ). */
  private loadBaskets(now: Date) {
    if (!this.baskets || now.getTime() - this.baskets.at > BASKET_TTL_MS) {
      const data = this.prisma.invoiceDetail
        .findMany({
          where: {
            productId: { not: null },
            isGift: false,
            lineType: 'normal',
            invoice: {
              status: { not: 2 },
              purchaseDate: {
                gte: new Date(now.getTime() - BASKET_DAYS * DAY_MS),
              },
            },
          },
          select: { invoiceId: true, productId: true },
        })
        .then((rows) => {
          const map = new Map<number, Set<number>>();
          for (const r of rows) {
            const set = map.get(r.invoiceId) ?? new Set<number>();
            set.add(r.productId!);
            map.set(r.invoiceId, set);
          }
          return map;
        });
      this.baskets = { at: now.getTime(), data };
      data.catch(() => (this.baskets = null));
    }
    return this.baskets.data;
  }
}
