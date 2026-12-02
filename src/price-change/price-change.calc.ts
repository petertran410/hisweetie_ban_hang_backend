// Chênh lệch giá cũ → mới, cùng công thức cột "So với giá cũ" / "Tỷ lệ" trên Lark.
import { Prisma } from '@prisma/client';
import {
  isHcmRetailPriceBook,
  isShopeePriceBook,
} from './price-change.constants';
import type { CostLine, PriceLine } from './price-change.constants';

export function toNum(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n =
    value instanceof Prisma.Decimal ? value.toNumber() : Number(value as any);
  return Number.isFinite(n) ? n : null;
}

export interface CellDiff {
  diff: number | null;
  /** (mới − cũ) / cũ; null khi chưa có giá cũ hoặc giá cũ = 0. */
  ratio: number | null;
}

export function cellDiff(oldValue: unknown, newValue: unknown): CellDiff {
  const o = toNum(oldValue);
  const n = toNum(newValue);
  if (n === null || o === null) return { diff: null, ratio: null };
  return { diff: n - o, ratio: o === 0 ? null : (n - o) / o };
}

export interface ItemLike {
  costs: CostLine[];
  prices: PriceLine[];
}

export interface TicketSummary {
  productCount: number;
  costCells: number;
  priceCells: number;
  increases: number;
  decreases: number;
}

/** Đếm số ô có giá mới và số ô tăng / giảm của cả phiếu. */
export function summarizeItems(items: ItemLike[]): TicketSummary {
  const out: TicketSummary = {
    productCount: items.length,
    costCells: 0,
    priceCells: 0,
    increases: 0,
    decreases: 0,
  };
  const count = (oldV: number | null, newV: number | null) => {
    const { diff } = cellDiff(oldV, newV);
    if (diff === null) return;
    if (diff > 0) out.increases++;
    else if (diff < 0) out.decreases++;
  };
  for (const item of items) {
    for (const c of item.costs) {
      if (c.newCost === null) continue;
      out.costCells++;
      count(c.oldCost, c.newCost);
    }
    for (const p of item.prices) {
      if (p.newPrice === null) continue;
      out.priceCells++;
      count(p.oldPrice, p.newPrice);
    }
  }
  return out;
}

/** Một ô đã ghi lên POS khi áp dụng phiếu (giá trước / sau lúc ghi). */
export interface AppliedChange {
  kind: 'COST' | 'PRICE';
  /** branchId (COST) hoặc priceBookId (PRICE, 0 = Bảng giá chung). */
  targetId: number;
  targetName: string;
  before: number | null;
  after: number;
}

export interface AppliedRow {
  productId: number;
  code: string;
  name: string;
  changes: AppliedChange[];
}

/** Giữ các ô `pick` chọn mà giá thật sự đổi (bỏ ô có giá mới bằng giá đang dùng). */
function changedRows(
  rows: AppliedRow[],
  pick: (c: AppliedChange) => boolean,
): AppliedRow[] {
  return rows
    .map((r) => ({
      ...r,
      changes: r.changes.filter((c) => pick(c) && c.before !== c.after),
    }))
    .filter((r) => r.changes.length > 0);
}

/** Ô giá vốn đã đổi. */
export const costChangeRows = (rows: AppliedRow[]) =>
  changedRows(rows, (c) => c.kind === 'COST');

/** Thứ tự dòng trong tin nhóm Shopee: giá vốn → giá lẻ HCM → giá Shopee; -1 = không báo. */
function shopeeTeamRank(c: AppliedChange): number {
  if (c.kind === 'COST') return 0;
  if (isHcmRetailPriceBook(c.targetName)) return 1;
  if (isShopeePriceBook(c.targetName)) return 2;
  return -1;
}

/** Ô giá vốn, giá lẻ HCM, giá Shopee đã đổi (tin cho người theo dõi giá Shopee). */
export const shopeeTeamRows = (rows: AppliedRow[]) =>
  changedRows(rows, (c) => shopeeTeamRank(c) >= 0).map((r) => ({
    ...r,
    changes: [...r.changes].sort(
      (a, b) => shopeeTeamRank(a) - shopeeTeamRank(b),
    ),
  }));

/** Sản phẩm trong tin đã có dòng giá Shopee chưa. */
export const hasShopeeChange = (r: AppliedRow) =>
  r.changes.some((c) => c.kind === 'PRICE' && isShopeePriceBook(c.targetName));

const DAY_MS = 24 * 60 * 60 * 1000;

/** Số ngày tròn từ `from` tới `now` (≥ 0) — số ngày phiếu đã chờ ở bước hiện tại. */
export function daysSince(from: Date, now: Date = new Date()): number {
  return Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY_MS));
}
