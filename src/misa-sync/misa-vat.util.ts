/**
 * Tính VAT theo cách Misa AMIS — dùng chung giữa:
 *  - misa-voucher.service.ts (đẩy chứng từ thật lên Misa)
 *  - invoices.service.ts findAllVat/getVatTotals (trang /don-hang/hoa-don-vat)
 *
 * Logic bê nguyên từ misa-voucher.service.ts (buildVoucherPayload) để
 * số liệu trang list và voucher thật KHÔNG bao giờ lệch nhau.
 */

export const MISA_VAT_RATE = 8;

/**
 * Sản phẩm có ô chọn GTGT dòng trên POS (0 | 5, lưu ở `lineVatRate`).
 * PHẢI giữ giống LINE_VAT_PRODUCT_CODES ở pos-hisweetie/lib/utils/line-vat.ts.
 */
export const LINE_VAT_PRODUCT_CODES = ['SP007601'];

/** Mã thuế suất Misa "KKKNT — Không kê khai nộp thuế" (tài liệu AMIS KT OpenAPI). */
export const MISA_VAT_RATE_KKKNT = -2;

/**
 * Loại thuế của 1 dòng khi đẩy Misa / hiển thị hóa đơn VAT.
 *  - VAT  : chịu thuế GTGT theo `misaVatRate` (%).
 *  - KKKNT: không kê khai nộp thuế — KHÔNG phải thuế suất 0%; không bóc thuế,
 *           tiền thuế = 0, gửi Misa vat_rate = -2.
 */
export type LineVatKind = 'VAT' | 'KKKNT';

export interface ResolvedLineVat {
  kind: LineVatKind;
  /** Giá trị gửi trường vat_rate của Misa (5, 8, … hoặc -2 cho KKKNT). */
  misaVatRate: number;
  /** Nhãn hiển thị: "8%", "5%" hoặc "KKKNT" (không bao giờ "0%" cho KKKNT). */
  label: string;
}

/**
 * Quy tắc thuế 1 dòng:
 *  - Sản phẩm trong LINE_VAT_PRODUCT_CODES đã chọn GTGT trên POS:
 *      lineVatRate = 5 → VAT 5%
 *      lineVatRate = 0 → KKKNT (lựa chọn "0%" trên POS nghĩa là không kê khai nộp thuế)
 *  - Còn lại (sản phẩm khác — kể cả lineVatRate = 0 do mặc định DB —, hoặc dòng
 *    chứng từ cũ lineVatRate trống) → VAT theo fallbackRate như trước giờ.
 */
export function resolveLineVatRate(
  line: { productCode?: string | null; lineVatRate?: VatNumeric | null },
  fallbackRate: number = MISA_VAT_RATE,
): ResolvedLineVat {
  const code = line.productCode?.trim() ?? '';
  if (LINE_VAT_PRODUCT_CODES.includes(code) && line.lineVatRate != null) {
    const chosen = Number(line.lineVatRate);
    if (chosen === 0) {
      return {
        kind: 'KKKNT',
        misaVatRate: MISA_VAT_RATE_KKKNT,
        label: 'KKKNT',
      };
    }
    if (Number.isFinite(chosen) && chosen > 0) {
      return { kind: 'VAT', misaVatRate: chosen, label: `${chosen}%` };
    }
  }
  return { kind: 'VAT', misaVatRate: fallbackRate, label: `${fallbackRate}%` };
}

export interface VatComputableLine {
  quantity: VatNumeric;
  price: VatNumeric;
  discount?: VatNumeric | null;
  /**
   * % VAT riêng của dòng (vd lấy từ product.vat). Nếu không set thì dùng
   * tham số vatRate của computeInvoiceVat (mặc định MISA_VAT_RATE = 8).
   */
  vatRate?: number | null;
  /**
   * Loại thuế đã resolve (resolveLineVatRate). Nếu có thì ưu tiên hơn vatRate —
   * dùng cho dòng KKKNT (không bóc thuế) và GTGT dòng POS.
   */
  resolvedVat?: ResolvedLineVat | null;
}

/** Chấp nhận cả Prisma Decimal (có toString/valueOf) lẫn number/string. */
export type VatNumeric = number | string | { toString(): string };

export interface VatLineResult {
  /** Đơn giá đã gồm thuế sau khi trừ chiết khấu (price - discount) */
  unitPriceAfterTax: number;
  /** Đơn giá trước thuế (đã bóc VAT) */
  unitPrice: number;
  /** Thành tiền trước thuế của dòng */
  amountBeforeTax: number;
  /** Tiền thuế VAT của dòng */
  vatAmount: number;
  /** Thành tiền sau thuế của dòng */
  amountAfterTax: number;
}

export interface InvoiceVatResult {
  lines: VatLineResult[];
  totalPreTax: number;
  totalVat: number;
  totalAfterTax: number;
}

/**
 * Tính VAT cho 1 dòng hàng. Giá nhập (price) là giá ĐÃ GỒM thuế.
 *  - unitPriceAfterTax = price - discount                       (đơn giá sau thuế)
 *  - unitPrice         = round((price - discount)/(1+rate/100), 2)
 *  - amountAfterTax    = round(unitPriceAfterTax * quantity)    (neo vào gross)
 *  - amountBeforeTax   = round(amountAfterTax / (1 + rate/100))
 *  - vatAmount         = amountAfterTax - amountBeforeTax       (VAT = phần bù)
 *
 * Neo thành tiền sau thuế vào gross rồi bóc ngược tiền trước thuế + VAT đảm bảo
 * TRÊN TỪNG DÒNG: amountBeforeTax + vatAmount === amountAfterTax. Nhờ vậy tổng
 * sau thuế của cả hóa đơn luôn bằng tổng tiền hàng, không lệch do làm tròn.
 */
export function computeLineVat(
  line: VatComputableLine,
  vatRate: number = MISA_VAT_RATE,
): VatLineResult {
  const quantity = Number(line.quantity);
  const originalPrice = Number(line.price);
  const discountAmount = Number(line.discount || 0);

  const unitPriceAfterTax = originalPrice - discountAmount;
  const unitPrice =
    Math.round((unitPriceAfterTax / (1 + vatRate / 100)) * 100) / 100;
  const amountAfterTax = Math.round(unitPriceAfterTax * quantity);
  const amountBeforeTax = Math.round(amountAfterTax / (1 + vatRate / 100));
  const vatAmount = amountAfterTax - amountBeforeTax;

  return {
    unitPriceAfterTax,
    unitPrice,
    amountBeforeTax,
    vatAmount,
    amountAfterTax,
  };
}

/**
 * Tính tiền 1 dòng theo loại thuế đã resolve:
 *  - KKKNT: không bóc thuế — tiền trước thuế = sau thuế = gross, thuế = 0.
 *  - VAT  : computeLineVat với misaVatRate như cũ.
 */
export function computeLineVatForKind(
  line: VatComputableLine,
  resolved: ResolvedLineVat,
): VatLineResult {
  if (resolved.kind === 'KKKNT') {
    const unitPriceAfterTax = Number(line.price) - Number(line.discount || 0);
    const amountAfterTax = Math.round(
      unitPriceAfterTax * Number(line.quantity),
    );
    return {
      unitPriceAfterTax,
      unitPrice: unitPriceAfterTax,
      amountBeforeTax: amountAfterTax,
      vatAmount: 0,
      amountAfterTax,
    };
  }
  return computeLineVat(line, resolved.misaVatRate);
}

/**
 * Tính tổng VAT cho toàn hóa đơn bằng cách cộng dồn từng dòng. Vì mỗi dòng đã
 * đảm bảo amountBeforeTax + vatAmount === amountAfterTax (neo vào gross) nên
 * tổng sau thuế luôn khớp tổng tiền hàng — không cần fix-up chênh lệch. Bên gọi
 * nên lọc dòng có misa_code trước nếu muốn khớp tuyệt đối với voucher.
 */
export function computeInvoiceVat(
  lines: VatComputableLine[],
  vatRate: number = MISA_VAT_RATE,
): InvoiceVatResult {
  const lineResults: VatLineResult[] = [];
  let totalPreTax = 0;
  let totalVat = 0;
  let totalAfterTax = 0;

  for (const line of lines) {
    const result = line.resolvedVat
      ? computeLineVatForKind(line, line.resolvedVat)
      : computeLineVat(line, line.vatRate ?? vatRate);
    lineResults.push(result);
    totalPreTax += result.amountBeforeTax;
    totalVat += result.vatAmount;
    totalAfterTax += result.amountAfterTax;
  }

  return { lines: lineResults, totalPreTax, totalVat, totalAfterTax };
}

/**
 * Bóc VAT từ TỔNG hóa đơn đã gồm thuế (dùng cho trang hiển thị hóa đơn VAT).
 *
 * Khác với computeInvoiceVat (cộng dồn từng dòng — phục vụ đẩy voucher Misa),
 * hàm này tính trực tiếp từ grandTotal nên LUÔN đảm bảo:
 *    totalPreTax + totalVat === totalAfterTax === grandTotal
 * Không bị lệch vài đồng do làm tròn từng dòng, và không phụ thuộc việc sản
 * phẩm có map misa_code hay không.
 *
 *  - totalAfterTax = grandTotal (giá đã gồm VAT)
 *  - totalPreTax   = round(grandTotal / (1 + rate/100))
 *  - totalVat      = grandTotal - totalPreTax
 */
export function computeInvoiceVatFromTotal(
  grandTotal: VatNumeric | null | undefined,
  vatRate: number = MISA_VAT_RATE,
): { totalPreTax: number; totalVat: number; totalAfterTax: number } {
  const totalAfterTax = Math.round(Number(grandTotal || 0));
  const totalPreTax = Math.round(totalAfterTax / (1 + vatRate / 100));
  const totalVat = totalAfterTax - totalPreTax;

  return { totalPreTax, totalVat, totalAfterTax };
}

// ─── Quy tắc riêng khi đẩy hóa đơn lên Misa ────────────────────────────────

/**
 * Sản phẩm bao bì (thùng xốp) — KHÔNG đẩy thành dòng riêng lên Misa; tiền của
 * dòng được phân bổ vào giá các sản phẩm khác (như phí ship).
 * PHẢI giữ giống MISA_PACKAGING_PRODUCT_CODES ở pos-hisweetie/lib/utils/vat.ts.
 */
export const MISA_PACKAGING_PRODUCT_CODES = ['TX'];

/**
 * Sản phẩm đổi đơn vị khi đẩy Misa: số lượng × factor, đơn giá ÷ factor
 * (thành tiền giữ nguyên). Vd BSA1: 1 bao trên POS = 25 kg trên Misa.
 * PHẢI giữ giống MISA_UNIT_CONVERSIONS ở pos-hisweetie/lib/utils/vat.ts.
 */
export const MISA_UNIT_CONVERSIONS: Record<
  string,
  { factor: number; unitName: string }
> = {
  BSA1: { factor: 25, unitName: 'Kg' },
};

export interface MisaPlanLineInput {
  /** id dòng chi tiết — thứ tự phân bổ theo id tăng dần (khớp SQL getVatTotals). */
  id?: number | null;
  productCode?: string | null;
  quantity: VatNumeric;
  price: VatNumeric;
  discount?: VatNumeric | null;
  resolvedVat: ResolvedLineVat;
}

export interface MisaPlanLine {
  /** Vị trí dòng trong mảng đầu vào. */
  index: number;
  /** true = không đẩy Misa (thùng xốp đã phân bổ vào giá) — tiền = 0. */
  excluded: boolean;
  posQuantity: number;
  /** Số lượng gửi Misa (đã × factor đổi đơn vị). */
  misaQuantity: number;
  /** Đơn vị tính bắt buộc trên Misa (vd "Kg" cho BSA1), null = theo danh mục. */
  unitName: string | null;
  /** Thành tiền gốc trên POS: round((price - discount) × quantity). */
  baseAmount: number;
  /** Tiền phân bổ thêm (ship + thùng xốp − giảm giá tổng hóa đơn). */
  allocation: number;
  /** Đơn giá sau thuế theo đơn vị Misa. */
  unitPriceAfterTax: number;
  /** Đơn giá trước thuế theo đơn vị Misa. */
  unitPrice: number;
  amountBeforeTax: number;
  vatAmount: number;
  /** = baseAmount + allocation (0 nếu excluded). */
  amountAfterTax: number;
}

export interface MisaInvoicePlan {
  lines: MisaPlanLine[];
  /** Tổng tiền cần phân bổ = phí ship + thùng xốp − giảm giá tổng hóa đơn. */
  pool: number;
  /**
   * Phần pool không phân bổ được: không có SP > 0đ (giữ cách cũ), hoặc giảm giá
   * lớn hơn tiền hàng (phần giảm thừa, âm).
   */
  unallocated: number;
  totalPreTax: number;
  totalVat: number;
  totalAfterTax: number;
}

const productCodeOf = (code?: string | null) => (code ?? '').trim();

export const isMisaPackagingProduct = (code?: string | null) =>
  MISA_PACKAGING_PRODUCT_CODES.includes(productCodeOf(code));

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Dựng các dòng hóa đơn đúng như sẽ đẩy lên Misa:
 *  1. Thùng xốp (TX) không thành dòng riêng — tiền của nó gộp vào "pool".
 *  2. pool = phí ship + tiền thùng xốp − giảm giá tổng hóa đơn, chia đều theo
 *     SỐ LƯỢNG (đơn vị POS) cho các dòng còn lại có thành tiền > 0 (bỏ dòng 0đ).
 *     Chia bằng làm tròn lũy kế: extra_i = round(pool·Q_i/Q) − round(pool·Q_{i−1}/Q)
 *     (Q_i = tổng SL lũy kế theo id dòng) → tổng extra === pool, không lệch 1đ,
 *     nên tổng sau thuế === tổng tiền hàng − giảm giá + ship (Tổng cộng POS).
 *  3. Giảm giá lớn: dòng nào bị trừ quá tiền của nó thì về 0đ (không âm), phần
 *     dư chuyển sang chia đều cho các dòng còn lại. Giảm 100% → mọi dòng 0đ.
 *  4. Đổi đơn vị (BSA1): SL × 25, đơn giá (đã cộng phân bổ) ÷ 25 — thành tiền
 *     không đổi.
 * Không có dòng nào để phân bổ → giữ nguyên cách cũ (TX vẫn là dòng riêng, ship
 * và giảm giá bỏ qua), unallocated = pool để bên gọi cảnh báo. Giảm giá ≥ tiền
 * hàng → về bản chất là hóa đơn 0đ: mọi dòng 0đ, unallocated = phần giảm thừa
 * (âm, bỏ qua).
 */
export function planMisaInvoiceLines(
  lines: MisaPlanLineInput[],
  invoice: { shippingFee?: VatNumeric | null; discount?: VatNumeric | null },
): MisaInvoicePlan {
  const base = lines.map((line) => {
    const quantity = Number(line.quantity);
    const unitAfterTax = Number(line.price) - Number(line.discount || 0);
    return {
      quantity,
      baseAmount: Math.round(unitAfterTax * quantity),
      isPackaging: isMisaPackagingProduct(line.productCode),
    };
  });

  const eligible = base
    .map((b, index) => ({ ...b, index, id: lines[index].id }))
    .filter((b) => !b.isPackaging && b.baseAmount > 0 && b.quantity > 0);
  const eligibleQty = eligible.reduce((sum, b) => sum + b.quantity, 0);
  const canAllocate = eligible.length > 0 && eligibleQty > 0;

  const packagingAmount = base
    .filter((b) => b.isPackaging)
    .reduce((sum, b) => sum + b.baseAmount, 0);
  const pool =
    Math.round(Number(invoice.shippingFee || 0)) -
    Math.round(Number(invoice.discount || 0)) +
    packagingAmount;

  const allocation = new Map<number, number>();
  let unallocated = canAllocate ? 0 : pool;
  if (canAllocate && pool !== 0) {
    // Thứ tự cố định theo id dòng (dòng chưa có id giữ thứ tự đầu vào).
    const byId = (a: (typeof eligible)[number], b: (typeof eligible)[number]) =>
      (a.id ?? Number.MAX_SAFE_INTEGER) - (b.id ?? Number.MAX_SAFE_INTEGER) ||
      a.index - b.index;

    let active = eligible;
    let activePool = pool;

    if (pool < 0) {
      // Giảm giá: dòng nào bị trừ quá tiền của nó thì dừng ở 0đ, phần dư chia
      // tiếp cho các dòng còn lại. Xét từ đơn giá thấp → cao; dòng k về 0đ khi
      //   đơn giá_k ≤ (giảm giá − tiền các dòng rẻ hơn) / (SL còn lại từ dòng k)
      // (nhân chéo để không chia; y hệt SQL getVatTotals).
      const discountLeft = -pool;
      const byUnitPrice = [...eligible].sort(
        (a, b) =>
          a.baseAmount * b.quantity - b.baseAmount * a.quantity || byId(a, b),
      );
      const zeroed = new Set<number>();
      let amountBefore = 0;
      let qtyBefore = 0;
      for (const line of byUnitPrice) {
        if (
          line.baseAmount * (eligibleQty - qtyBefore) <=
          (discountLeft - amountBefore) * line.quantity
        ) {
          zeroed.add(line.index);
          allocation.set(line.index, -line.baseAmount);
          activePool += line.baseAmount;
        }
        amountBefore += line.baseAmount;
        qtyBefore += line.quantity;
      }
      active = eligible.filter((line) => !zeroed.has(line.index));
      if (active.length === 0) {
        // Giảm giá ≥ tiền hàng = hóa đơn 0đ: mọi dòng 0đ, bỏ phần giảm thừa.
        unallocated = activePool;
        activePool = 0;
      }
    }

    const activeQty = active.reduce((sum, line) => sum + line.quantity, 0);
    let cumulativeQty = 0;
    let allocatedSoFar = 0;
    for (const line of [...active].sort(byId)) {
      cumulativeQty += line.quantity;
      const target = Math.round((activePool * cumulativeQty) / activeQty);
      allocation.set(line.index, target - allocatedSoFar);
      allocatedSoFar = target;
    }
  }

  const planLines: MisaPlanLine[] = lines.map((line, index) => {
    const { quantity, baseAmount, isPackaging } = base[index];
    const conversion = MISA_UNIT_CONVERSIONS[productCodeOf(line.productCode)];
    const factor = conversion?.factor ?? 1;
    const misaQuantity = quantity * factor;

    if (isPackaging && canAllocate) {
      return {
        index,
        excluded: true,
        posQuantity: quantity,
        misaQuantity,
        unitName: conversion?.unitName ?? null,
        baseAmount,
        allocation: 0,
        unitPriceAfterTax: 0,
        unitPrice: 0,
        amountBeforeTax: 0,
        vatAmount: 0,
        amountAfterTax: 0,
      };
    }

    const extra = allocation.get(index) ?? 0;
    const lineVat = computeLineVatForKind(
      { quantity: line.quantity, price: line.price, discount: line.discount },
      line.resolvedVat,
    );

    if (extra === 0 && factor === 1) {
      // Dòng không phân bổ, không đổi đơn vị → y hệt cách tính cũ.
      return {
        index,
        excluded: false,
        posQuantity: quantity,
        misaQuantity,
        unitName: null,
        baseAmount,
        allocation: 0,
        unitPriceAfterTax: lineVat.unitPriceAfterTax,
        unitPrice: lineVat.unitPrice,
        amountBeforeTax: lineVat.amountBeforeTax,
        vatAmount: lineVat.vatAmount,
        amountAfterTax: lineVat.amountAfterTax,
      };
    }

    const amountAfterTax = baseAmount + extra;
    const amountBeforeTax =
      line.resolvedVat.kind === 'KKKNT'
        ? amountAfterTax
        : Math.round(amountAfterTax / (1 + line.resolvedVat.misaVatRate / 100));
    return {
      index,
      excluded: false,
      posQuantity: quantity,
      misaQuantity,
      unitName: conversion?.unitName ?? null,
      baseAmount,
      allocation: extra,
      unitPriceAfterTax: misaQuantity
        ? round2(amountAfterTax / misaQuantity)
        : 0,
      unitPrice: misaQuantity ? round2(amountBeforeTax / misaQuantity) : 0,
      amountBeforeTax,
      vatAmount: amountAfterTax - amountBeforeTax,
      amountAfterTax,
    };
  });

  let totalPreTax = 0;
  let totalVat = 0;
  let totalAfterTax = 0;
  for (const l of planLines) {
    totalPreTax += l.amountBeforeTax;
    totalVat += l.vatAmount;
    totalAfterTax += l.amountAfterTax;
  }

  return {
    lines: planLines,
    pool,
    unallocated,
    totalPreTax,
    totalVat,
    totalAfterTax,
  };
}

/**
 * planMisaInvoiceLines cho trang /don-hang/hoa-don-vat (list, export): thuế
 * từng dòng theo product.vat (mặc định 8) + GTGT dòng SP007601 như trước.
 */
export function planInvoiceVatFromDetails(invoice: {
  shippingFee?: VatNumeric | null;
  discount?: VatNumeric | null;
  details?:
    | {
        id?: number | null;
        productCode?: string | null;
        quantity: VatNumeric;
        price: VatNumeric;
        discount?: VatNumeric | null;
        lineVatRate?: VatNumeric | null;
        product?: { code?: string | null; vat?: VatNumeric | null } | null;
      }[]
    | null;
}): MisaInvoicePlan {
  return planMisaInvoiceLines(
    (invoice.details || []).map((d) => {
      const productCode = d.product?.code ?? d.productCode;
      return {
        id: d.id,
        productCode,
        quantity: d.quantity,
        price: d.price,
        discount: d.discount,
        resolvedVat: resolveLineVatRate(
          { productCode, lineVatRate: d.lineVatRate },
          Number(d.product?.vat ?? MISA_VAT_RATE),
        ),
      };
    }),
    invoice,
  );
}
