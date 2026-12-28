// Phiếu gắn với sản phẩm ĐÃ CÓ: dò sản phẩm nghi trùng và so sánh cũ → mới (hàm thuần).
import { normText } from './new-product-price.rules';

export type DuplicateReason = 'MISA' | 'NAME' | 'SIMILAR';

export interface ProductLite {
  id: number;
  code: string;
  name: string;
  unit: string | null;
  misa_code: string | null;
  tradeMarkId: number | null;
}

export interface DuplicateProduct {
  id: number;
  code: string;
  name: string;
  unit: string | null;
  reasons: DuplicateReason[];
  /** Trùng mã Misa / trùng tên → bắt buộc chọn; tên gần giống → chỉ gợi ý. */
  blocking: boolean;
}

const SIMILAR_MIN = 0.6;
const SIMILAR_MAX_ITEMS = 5;

function words(name: string): Set<string> {
  return new Set(
    normText(name)
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
}

/** Tỉ lệ từ chung giữa hai tên (0–1). */
export function nameSimilarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  const common = [...x].filter((w) => y.has(w)).length;
  return common / (x.size + y.size - common);
}

/** Sản phẩm nghi trùng với phiếu: trùng Misa/tên đứng trước, rồi tới tên gần giống cùng thương hiệu. */
export function findDuplicates(
  ticket: {
    productName: string;
    misaCode: string | null;
    tradeMarkId: number | null;
  },
  products: ProductLite[],
): DuplicateProduct[] {
  const name = normText(ticket.productName);
  const misa = normText(ticket.misaCode);
  const out: DuplicateProduct[] = [];
  const similar: { score: number; item: DuplicateProduct }[] = [];
  for (const p of products) {
    const reasons: DuplicateReason[] = [];
    if (misa && normText(p.misa_code) === misa) reasons.push('MISA');
    if (name && normText(p.name) === name) reasons.push('NAME');
    const item = {
      id: p.id,
      code: p.code,
      name: p.name,
      unit: p.unit,
      reasons,
      blocking: reasons.length > 0,
    };
    if (item.blocking) {
      out.push(item);
      continue;
    }
    if (!ticket.tradeMarkId || p.tradeMarkId !== ticket.tradeMarkId) continue;
    const score = nameSimilarity(ticket.productName, p.name);
    if (score >= SIMILAR_MIN)
      similar.push({ score, item: { ...item, reasons: ['SIMILAR'] } });
  }
  similar.sort((a, b) => b.score - a.score);
  return [...out, ...similar.slice(0, SIMILAR_MAX_ITEMS).map((s) => s.item)];
}

export type LinkValue = string | number | boolean | null;

/** Một mục của phiếu khác với sản phẩm đang có. Danh sách này là TẤT CẢ những gì được phép ghi. */
export interface LinkField {
  key: string;
  label: string;
  group: 'info' | 'cost' | 'price';
  format: 'text' | 'money' | 'number' | 'yesno';
  current: LinkValue;
  next: LinkValue;
  /** Tick sẵn trong bảng so sánh. */
  defaultOn: boolean;
  warning?: string;
}

export interface LinkSource {
  /** Giá trị trên phiếu; null = phiếu để trống hoặc không hợp lệ → không hiện, không ghi. */
  ticket: {
    name: string | null;
    description: string | null;
    parentName: string | null;
    middleName: string | null;
    childName: string | null;
    tradeMarkId: number | null;
    tradeMarkName: string | null;
    unit: string | null;
    weightGram: number | null;
    conversionValue: number | null;
    isDirectSale: boolean | null;
    misaCode: string | null;
    factory: { id: number; text: string } | null;
    images: string[];
    documents: string[];
    costs: {
      group: string;
      label: string;
      cost: number;
      branchIds: number[];
    }[];
    prices: {
      key: string;
      label: string;
      price: number;
      priceBookName: string;
    }[];
  };
  product: {
    name: string;
    description: string | null;
    parentName: string | null;
    middleName: string | null;
    childName: string | null;
    tradeMarkId: number | null;
    tradeMarkName: string | null;
    unit: string | null;
    weightGram: number | null;
    conversionValue: number | null;
    isDirectSale: boolean;
    misaCode: string | null;
    /** Nhà máy của phiếu nếu đã gắn với sản phẩm. */
    factoryText: string | null;
    images: string[];
    documents: string[];
    /** branchId → giá vốn; thiếu = chưa có dòng tồn. */
    costs: Record<number, number | null>;
    /** key bảng giá (HN_RETAIL, SHOPEE…) → giá đang có. */
    prices: Record<string, number | null>;
  };
}

const UNIT_WARNING =
  'Đổi mục này ảnh hưởng cách hiểu số lượng ở tồn kho và chứng từ cũ';

/** Khối lượng sản phẩm quy về gram. */
export function toGram(
  weight: number | null,
  unit: string | null,
): number | null {
  if (weight === null) return null;
  return (unit ?? 'kg').toLowerCase() === 'kg'
    ? Math.round(weight * 1_000_000) / 1000
    : weight;
}

/** Các mục phiếu có giá trị VÀ khác với sản phẩm. */
export function buildLinkFields({ ticket: t, product: p }: LinkSource) {
  const out: LinkField[] = [];
  const info = (
    key: string,
    label: string,
    current: LinkValue,
    next: LinkValue,
    extra: Partial<LinkField> = {},
  ) => {
    if (next === null || next === '' || next === current) return;
    out.push({
      key,
      label,
      group: 'info',
      format: 'text',
      current: current === '' ? null : current,
      next,
      defaultOn: true,
      ...extra,
    });
  };
  info('name', 'Tên hàng', p.name, t.name);
  info('description', 'Mô tả', p.description, t.description);
  info('parentName', 'Loại hàng', p.parentName, t.parentName);
  info('middleName', 'Nguồn gốc', p.middleName, t.middleName);
  info('childName', 'Danh mục', p.childName, t.childName);
  if (t.tradeMarkId && t.tradeMarkId !== p.tradeMarkId)
    info('tradeMarkId', 'Thương hiệu', p.tradeMarkName, t.tradeMarkName, {
      defaultOn: true,
    });
  info('weight', 'Khối lượng (g)', p.weightGram, t.weightGram, {
    format: 'number',
  });
  info('isDirectSale', 'Bán trực tiếp', p.isDirectSale, t.isDirectSale, {
    format: 'yesno',
  });
  info('misa', 'Mã Misa', p.misaCode, t.misaCode);
  if (t.factory) info('factory', 'Nhà máy', p.factoryText, t.factory.text);
  info('unit', 'Đơn vị tính', p.unit, t.unit, {
    defaultOn: false,
    warning: UNIT_WARNING,
  });
  info(
    'conversionValue',
    'Định lượng đóng gói',
    p.conversionValue,
    t.conversionValue,
    { format: 'number', defaultOn: false, warning: UNIT_WARNING },
  );
  for (const [key, label, noun] of [
    ['images', 'Ảnh', 'ảnh'],
    ['documents', 'Tài liệu', 'tài liệu'],
  ] as const) {
    const added = t[key].filter((u) => !p[key].includes(u)).length;
    if (added)
      info(key, label, `${p[key].length} ${noun}`, `Thêm ${added} ${noun}`, {
        defaultOn: p[key].length === 0,
      });
  }

  for (const c of t.costs) {
    const now = c.branchIds.map((id) => p.costs[id] ?? null);
    if (!now.length || now.every((v) => v === c.cost)) continue;
    const uniq = [...new Set(now)];
    out.push({
      key: `cost:${c.group}`,
      label: c.label,
      group: 'cost',
      format: 'money',
      current: uniq.length === 1 ? uniq[0] : 'Khác nhau theo chi nhánh',
      next: c.cost,
      defaultOn: true,
    });
  }
  for (const x of t.prices) {
    const now = p.prices[x.key] ?? null;
    if (now === x.price) continue;
    out.push({
      key: `price:${x.key}`,
      label: `${x.label} (${x.priceBookName})`,
      group: 'price',
      format: 'money',
      current: now,
      next: x.price,
      defaultOn: true,
    });
  }
  return out;
}
