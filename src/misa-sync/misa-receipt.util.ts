import { createHash } from 'crypto';

/** Mốc bắt đầu đẩy (ngày VN): trước đó kế toán đã nhập tay trên AMIS. */
export const RECEIPT_CUTOFF_DATE = '2026-12-13';
/** Phiếu / giao dịch dưới mức này (vd phiếu làm tròn 0,1 đ) không đồng bộ. */
export const RECEIPT_MIN_AMOUNT = 1000;
export const RECEIPT_VOUCHER_TYPE = 1; // Thu tiền gửi
export const RECEIPT_REFTYPE = 1500;
export const RECEIPT_REASON_TYPE_ID = 29; // Thu tiền khách hàng (không theo hoá đơn)
export const RECEIPT_CREDIT_ACCOUNT = '131';
export const UNMATCHED_CUSTOMER_LABEL = 'khách';

export type ReceiptSourceType = 'SEPAY' | 'CASH_FLOW';

export interface ReceiptMisaObject {
  accountObjectId: string;
  accountObjectCode: string;
  accountObjectName: string | null;
  address: string | null;
}

export interface ReceiptCustomerPart {
  customerId: number | null;
  amount: number;
  misa: ReceiptMisaObject | null;
  /** Mã / tên khách POS: dùng làm mã, tên khách trên chứng từ khi chưa ghép MISA. */
  posCode?: string | null;
  posName?: string | null;
}

export interface ReceiptLine {
  accountObjectId: string | null;
  accountObjectCode: string | null;
  accountObjectName: string | null;
  amount: number;
  customerIds: number[];
  /** Khách chưa ghép MISA: `{mã KH POS} - {tên khách POS}` dùng cho Lý do thu. */
  posLabel?: string | null;
}

/** Khoá dòng trên trang Sổ quỹ Misa: `sepay:{id giao dịch}` | `cf:{id phiếu thu}`. */
export function parseReceiptKey(
  key: string,
): { sourceType: ReceiptSourceType; id: number } | null {
  const m = /^(sepay|cf):(\d+)$/.exec(String(key || '').trim());
  if (!m) return null;
  return {
    sourceType: m[1] === 'sepay' ? 'SEPAY' : 'CASH_FLOW',
    id: Number(m[2]),
  };
}

export function receiptKey(sourceType: ReceiptSourceType, id: number): string {
  return `${sourceType === 'SEPAY' ? 'sepay' : 'cf'}:${id}`;
}

/**
 * Gộp số tiền theo đối tượng MISA: cùng đối tượng → 1 dòng; khách chưa ghép →
 * mỗi khách POS 1 dòng, để trống đối tượng. Giữ thứ tự xuất hiện.
 */
export function groupLinesByMisaObject(
  parts: ReceiptCustomerPart[],
): ReceiptLine[] {
  const lines: ReceiptLine[] = [];
  const byObject = new Map<string, ReceiptLine>();
  const byUnmatchedCustomer = new Map<string, ReceiptLine>();
  for (const part of parts) {
    if (part.misa) {
      const existing = byObject.get(part.misa.accountObjectId);
      if (existing) {
        existing.amount = round2(existing.amount + part.amount);
        if (
          part.customerId != null &&
          !existing.customerIds.includes(part.customerId)
        )
          existing.customerIds.push(part.customerId);
        continue;
      }
      const line: ReceiptLine = {
        accountObjectId: part.misa.accountObjectId,
        accountObjectCode: part.misa.accountObjectCode,
        accountObjectName: part.misa.accountObjectName,
        amount: round2(part.amount),
        customerIds: part.customerId != null ? [part.customerId] : [],
      };
      byObject.set(part.misa.accountObjectId, line);
      lines.push(line);
      continue;
    }
    const key = String(part.customerId ?? `none-${lines.length}`);
    const existing = byUnmatchedCustomer.get(key);
    if (existing) {
      existing.amount = round2(existing.amount + part.amount);
      continue;
    }
    const line: ReceiptLine = {
      accountObjectId: null,
      accountObjectCode: null,
      accountObjectName: null,
      posLabel:
        [part.posCode?.trim(), part.posName?.trim()]
          .filter(Boolean)
          .join(' - ') || null,
      amount: round2(part.amount),
      customerIds: part.customerId != null ? [part.customerId] : [],
    };
    byUnmatchedCustomer.set(key, line);
    lines.push(line);
  }
  return lines;
}

/**
 * Lý do thu = Diễn giải = `Thu tiền của {tên}`. Đã ghép MISA → tên đối tượng
 * MISA; chưa ghép → `{mã KH POS} - {tên khách POS}`. Nhiều khách nối bằng `, `;
 * không có tên nào → `khách`.
 */
export function buildReceiptMemo(lines: ReceiptLine[]): string {
  const names: string[] = [];
  for (const line of lines) {
    const name = (
      line.accountObjectId
        ? line.accountObjectName || line.accountObjectCode || ''
        : line.posLabel || ''
    ).trim();
    if (name && !names.includes(name)) names.push(name);
  }
  if (names.length === 0) names.push(UNMATCHED_CUSTOMER_LABEL);
  return `Thu tiền của ${names.join(', ')}`;
}

/** Đối tượng đầu chứng từ: dòng đã ghép MISA có số tiền lớn nhất (không có thì để trống). */
export function pickHeaderLine(lines: ReceiptLine[]): ReceiptLine | null {
  let best: ReceiptLine | null = null;
  for (const line of lines) {
    if (!line.accountObjectId) continue;
    if (!best || line.amount > best.amount) best = line;
  }
  return best;
}

/** Số chứng từ trên MISA tối đa 20 ký tự. */
export const MISA_REFNO_MAX_LENGTH = 20;

/**
 * Số chứng từ dài hơn 20 ký tự (mã tham chiếu BIDV, VCB) → chỉ lấy phần trước
 * dấu "-" đầu tiên (vd `202612152a9dc71b-a8e5-...` → `202612152a9dc71b`).
 */
export function shortenRefno(refno: string): string {
  const value = refno.trim();
  if (value.length <= MISA_REFNO_MAX_LENGTH) return value;
  return value.split('-')[0].slice(0, MISA_REFNO_MAX_LENGTH);
}

/**
 * Số chứng từ nguồn SePay: mã tham chiếu (rút gọn nếu > 20 ký tự); trống / trùng
 * giao dịch khác → `{mã|SP}-{sepayId}`, cắt phần mã để vẫn ≤ 20 ký tự.
 */
export function sepayRefno(
  referenceNumber: string | null | undefined,
  sepayId: string,
  duplicated: boolean,
): string {
  const ref = shortenRefno(referenceNumber || '');
  if (ref && !duplicated) return ref;
  const suffix = `-${sepayId}`;
  const head = (ref || 'SP').slice(
    0,
    Math.max(1, MISA_REFNO_MAX_LENGTH - suffix.length),
  );
  return `${head}${suffix}`;
}

/** Date lưu dạng giờ VN "không múi giờ" (Prisma đọc như UTC) → 'YYYY-MM-DD HH:mm:ss'. */
export function formatNaiveVn(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())} ` +
    `${p(date.getUTCHours())}:${p(date.getUTCMinutes())}:${p(date.getUTCSeconds())}`
  );
}

/** Date UTC thật → giờ VN 'YYYY-MM-DD HH:mm:ss'. */
export function formatUtcAsVn(date: Date): string {
  return formatNaiveVn(new Date(date.getTime() + 7 * 3600 * 1000));
}

export interface ReceiptVoucherInput {
  orgRefId: string;
  refno: string;
  date: string; // 'YYYY-MM-DD HH:mm:ss' giờ VN
  branchId: string;
  amount: number;
  lines: ReceiptLine[];
  headerAddress: string | null;
  bankAccount: {
    misaBankAccountId: string;
    accountNumber: string;
    bankName: string | null;
  };
  debitAccount: string;
}

/** Dựng voucher Thu tiền gửi (`ba_deposit`) gửi `/amiskt/v1/save`. */
export function buildDepositVoucher(input: ReceiptVoucherInput) {
  const memo = buildReceiptMemo(input.lines);
  const header = pickHeaderLine(input.lines);
  return {
    voucher_type: RECEIPT_VOUCHER_TYPE,
    reftype: RECEIPT_REFTYPE,
    reason_type_id: RECEIPT_REASON_TYPE_ID,
    reason_type_name: 'Thu tiền khách hàng (không theo hóa đơn)',
    org_refid: input.orgRefId,
    org_refno: input.refno,
    org_reftype_name: 'Thu tiền gửi',
    refno_finance: input.refno,
    branch_id: input.branchId,
    posted_date: input.date,
    refdate: input.date,
    ...(header
      ? {
          account_object_id: header.accountObjectId,
          account_object_code: header.accountObjectCode,
          account_object_name: header.accountObjectName,
          account_object_address: input.headerAddress || undefined,
        }
      : {}),
    bank_account_id: input.bankAccount.misaBankAccountId,
    bank_account_number: input.bankAccount.accountNumber,
    bank_name: input.bankAccount.bankName || undefined,
    journal_memo: memo,
    currency_id: 'VND',
    exchange_rate: 1,
    total_amount: input.amount,
    total_amount_oc: input.amount,
    detail: input.lines.map((line, index) => ({
      description: memo,
      debit_account: input.debitAccount,
      credit_account: RECEIPT_CREDIT_ACCOUNT,
      amount: line.amount,
      amount_oc: line.amount,
      ...(line.accountObjectId
        ? {
            account_object_id: line.accountObjectId,
            account_object_code: line.accountObjectCode,
          }
        : {}),
      sort_order: index + 1,
    })),
  };
}

/** Băm những gì quyết định chứng từ: lệch với lần đẩy trước → "Đã thay đổi sau khi đẩy". */
export function receiptPayloadHash(input: {
  refno: string;
  date: string;
  accountNumber: string | null;
  debitAccount: string | null;
  lines: ReceiptLine[];
}): string {
  const canonical = JSON.stringify({
    refno: input.refno,
    date: input.date,
    accountNumber: input.accountNumber,
    debitAccount: input.debitAccount,
    lines: input.lines.map((l) => [l.accountObjectId, l.amount]),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** Chuẩn hoá tên để so khớp: bỏ khoảng trắng thừa, chữ thường. */
export function normalizeName(name: string | null | undefined): string {
  return (name || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
