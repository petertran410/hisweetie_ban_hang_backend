import {
  round4,
  stockKey,
  type MisaDailyRow,
} from '../../misa-sync/misa-stock.util';
import { MISA_UNIT_CONVERSIONS } from '../../misa-sync/misa-vat.util';
import type { MisaCompare } from './analytics-ton-kho.dto';

// So tồn POS với tồn Misa cho Phân tích › Tồn Kho Theo Ngày.
//   • So theo MÃ MISA: nhiều sản phẩm POS dùng chung 1 mã Misa thì cộng tồn các sản phẩm đó
//     (kể cả sản phẩm đang bị bộ lọc ẩn) rồi mới so; mỗi dòng ghi rõ dùng chung với mã nào.
//   • Sản phẩm đổi đơn vị khi đẩy Misa (BSA1: 1 bao = 25 kg) quy về đơn vị Misa trước khi so.
//   • Chênh lệch = tồn POS − tồn Misa. Riêng chênh lệch TỔNG lấy tồn POS của mọi chi nhánh đang xem,
//     kể cả chi nhánh không có kho trên Misa, để khớp với cột Tổng tồn.

/** Lệch dưới mức này là do làm tròn. */
const MATCH_EPS = 0.001;

/** Tồn (hoặc lượng bán chưa đẩy) của 1 sản phẩm POS tại 1 chi nhánh. */
export interface PosQty {
  code: string;
  misaCode: string | null;
  branchId: number | null;
  qty: number | null;
}

export interface MisaCell {
  /** Tồn trên Misa. */
  qty: number;
  /** Tồn POS (cả nhóm dùng chung mã) − tồn Misa, theo đơn vị Misa. */
  diff: number;
  /** Đã bán trên POS nhưng đến hết ngày xem chưa đẩy sang Misa. */
  unpushed: number;
}

export interface MisaRow {
  /** Tên hàng trên Misa. */
  name: string | null;
  /** Đơn vị trên Misa, chỉ ghi khi khác đơn vị POS. */
  unit: string | null;
  /** Các mã POS khác dùng chung mã Misa này. */
  sharedWith: string[];
  /** branchId → số so sánh. */
  cells: Record<number, MisaCell>;
  /** branchId → tồn POS cả nhóm dùng chung mã, theo đơn vị Misa, gồm cả chi nhánh không có kho Misa. */
  stock: Record<number, number>;
}

export interface MisaOnlyRow {
  misaCode: string;
  name: string | null;
  unit: string | null;
  stock: Record<number, number>;
}

export interface MisaItemInfo {
  name: string;
  unit: string | null;
}

const norm = (code: string) => code.trim().toUpperCase();
const dropNoise = (diff: number) => (Math.abs(diff) < MATCH_EPS ? 0 : diff);
/** Số lượng POS → đơn vị Misa (BSA1: bao → kg); sản phẩm khác giữ nguyên. */
export const toMisaUnit = (code: string, qty: number) =>
  qty * (MISA_UNIT_CONVERSIONS[code]?.factor ?? 1);

function sumByMisaCode(rows: PosQty[]): Map<string, Map<number, number>> {
  const out = new Map<string, Map<number, number>>();
  for (const r of rows) {
    if (!r.misaCode || r.branchId === null || !r.qty) continue;
    const key = norm(r.misaCode);
    const byBranch = out.get(key) ?? new Map<number, number>();
    byBranch.set(
      r.branchId,
      (byBranch.get(r.branchId) ?? 0) + toMisaUnit(r.code, r.qty),
    );
    out.set(key, byBranch);
  }
  return out;
}

export class MisaComparison {
  private readonly pos: Map<string, Map<number, number>>;
  private readonly unpushed: Map<string, Map<number, number>>;
  private readonly codes = new Map<string, Set<string>>();

  constructor(
    private readonly input: {
      /** Chi nhánh đang xem có kho Misa. */
      branches: { id: number; stockCode: string }[];
      /** Mọi sản phẩm POS có mã Misa, không theo bộ lọc. */
      pos: PosQty[];
      unpushed: PosQty[];
      misa: Map<string, number>;
      misaItems: Map<string, Pick<MisaDailyRow, 'stockCode' | 'itemCode'>>;
      info: Map<string, MisaItemInfo>;
    },
  ) {
    this.pos = sumByMisaCode(input.pos);
    this.unpushed = sumByMisaCode(input.unpushed);
    for (const { code, misaCode } of input.pos) {
      if (!misaCode) continue;
      const key = norm(misaCode);
      this.codes.set(key, (this.codes.get(key) ?? new Set()).add(code));
    }
  }

  row(code: string, misaCode: string, posUnit: string | null): MisaRow {
    const key = norm(misaCode);
    const pos = this.pos.get(key) ?? new Map<number, number>();
    const cells: MisaRow['cells'] = {};
    for (const { id, stockCode } of this.input.branches) {
      const qty = this.input.misa.get(stockKey(stockCode, misaCode)) ?? 0;
      const diff = round4((pos.get(id) ?? 0) - qty);
      const unpushed = round4(this.unpushed.get(key)?.get(id) ?? 0);
      if (qty || diff || unpushed)
        cells[id] = { qty, diff: dropNoise(diff), unpushed };
    }
    const stock: MisaRow['stock'] = {};
    for (const [id, qty] of pos) if (round4(qty)) stock[id] = round4(qty);
    const info = this.input.info.get(key);
    const unit = info?.unit ?? null;
    const expected = MISA_UNIT_CONVERSIONS[code]?.unitName ?? posUnit;
    const same =
      !unit ||
      unit.trim().toLowerCase() === (expected ?? '').trim().toLowerCase();
    return {
      name: info?.name ?? null,
      unit: same && !MISA_UNIT_CONVERSIONS[code] ? null : unit,
      sharedWith: [...(this.codes.get(key) ?? [])]
        .filter((c) => c !== code)
        .sort(),
      cells,
      stock,
    };
  }

  /** POS không còn tồn (cả nhóm dùng chung mã) nhưng Misa vẫn còn. */
  onlyOnMisa(misaCode: string): boolean {
    const key = norm(misaCode);
    return this.input.branches.some(
      ({ id, stockCode }) =>
        this.input.misa.get(stockKey(stockCode, misaCode)) &&
        !round4(this.pos.get(key)?.get(id) ?? 0),
    );
  }

  /** Mã còn tồn trên Misa mà không gắn với sản phẩm POS nào. */
  unlinked(): MisaOnlyRow[] {
    const branchOf = new Map(
      this.input.branches.map((b) => [b.stockCode, b.id]),
    );
    const out = new Map<string, MisaOnlyRow>();
    for (const [key, qty] of this.input.misa) {
      const item = this.input.misaItems.get(key);
      const branchId = item && branchOf.get(item.stockCode);
      if (!item || !branchId || !qty) continue;
      const code = norm(item.itemCode);
      if (this.codes.has(code)) continue;
      const info = this.input.info.get(code);
      const row = out.get(code) ?? {
        misaCode: item.itemCode,
        name: info?.name ?? null,
        unit: info?.unit ?? null,
        stock: {},
      };
      row.stock[branchId] = qty;
      out.set(code, row);
    }
    return [...out.values()].sort((a, b) =>
      a.misaCode.localeCompare(b.misaCode),
    );
  }
}

export function matchesMisaCompare(
  row: MisaRow | null,
  compare?: MisaCompare,
): boolean {
  if (!compare) return true;
  if (!row) return false;
  const differs = Object.values(row.cells).some((c) => c.diff !== 0);
  return compare === 'diff' ? differs : !differs;
}

/** Đưa các mã POS dùng chung mã Misa về cạnh nhau (tại chỗ của mã đứng đầu), còn lại giữ thứ tự. */
export function gatherByMisaCode<T extends { misaCode: string | null }>(
  rows: T[],
): T[] {
  const groups = new Map<string | T, T[]>();
  for (const r of rows) {
    const key = r.misaCode ? norm(r.misaCode) : r;
    const group = groups.get(key);
    if (group) group.push(r);
    else groups.set(key, [r]);
  }
  return [...groups.values()].flat();
}

const sum = (values: number[]) => round4(values.reduce((a, b) => a + b, 0));

/** Tổng các kho của 1 mã Misa: tồn Misa và chênh lệch với tồn POS; null = cả hai bên đều bằng 0. */
export function misaTotal(
  row: MisaRow | null,
): { qty: number; diff: number } | null {
  if (!row) return null;
  const qty = sum(Object.values(row.cells).map((c) => c.qty));
  const diff = dropNoise(sum([...Object.values(row.stock), -qty]));
  return qty || diff || Object.keys(row.cells).length ? { qty, diff } : null;
}

/** Tổng theo chi nhánh; các dòng dùng chung mã Misa chỉ tính 1 lần. */
export function misaTotals(
  rows: { misaCode: string | null; misa: MisaRow | null }[],
): Record<number, MisaCell> {
  const seen = new Set<string>();
  const out: Record<number, MisaCell> = {};
  for (const r of rows) {
    if (!r.misaCode || !r.misa || seen.has(norm(r.misaCode))) continue;
    seen.add(norm(r.misaCode));
    for (const [id, c] of Object.entries(r.misa.cells)) {
      const t = (out[Number(id)] ??= { qty: 0, diff: 0, unpushed: 0 });
      t.qty = round4(t.qty + c.qty);
      t.diff = round4(t.diff + c.diff);
      t.unpushed = round4(t.unpushed + c.unpushed);
    }
  }
  return out;
}
