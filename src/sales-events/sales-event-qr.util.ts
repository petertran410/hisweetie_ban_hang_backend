/** TK nhận tiền dùng cho QR thanh toán (cùng các trường VietQR cần). */
export interface SalesEventQrAccount {
  /** id TK trong POS; null = TK nhập tay */
  id: number | null;
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountHolder: string;
}

interface EventQrSource {
  bankAccount?: {
    id?: number;
    bankCode: string;
    bankName?: string | null;
    accountNumber: string;
    accountHolder: string;
  } | null;
  qrBankCode?: string | null;
  qrBankName?: string | null;
  qrAccountNumber?: string | null;
  qrAccountHolder?: string | null;
}

/**
 * TK QR của sự kiện: TK trong POS (bankAccountId) nếu có, không thì TK nhập tay
 * (đủ ngân hàng + số TK + chủ TK). null = sự kiện không cố định TK → QR theo người bán.
 */
export function salesEventQrAccount(
  ev: EventQrSource | null | undefined,
): SalesEventQrAccount | null {
  if (!ev) return null;
  if (ev.bankAccount) {
    return {
      id: ev.bankAccount.id ?? null,
      bankCode: ev.bankAccount.bankCode,
      bankName: ev.bankAccount.bankName ?? '',
      accountNumber: ev.bankAccount.accountNumber,
      accountHolder: ev.bankAccount.accountHolder,
    };
  }
  const bankCode = ev.qrBankCode?.trim();
  const accountNumber = ev.qrAccountNumber?.trim();
  const accountHolder = ev.qrAccountHolder?.trim();
  if (!bankCode || !accountNumber || !accountHolder) return null;
  return {
    id: null,
    bankCode,
    bankName: ev.qrBankName?.trim() || bankCode,
    accountNumber,
    accountHolder,
  };
}
