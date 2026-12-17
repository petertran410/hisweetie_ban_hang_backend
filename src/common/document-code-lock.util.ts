/**
 * Khóa sinh mã chứng từ (BD…, DDH…, TT…/PC…): 2 lần lưu cùng lúc mà cùng đọc
 * "số lớn nhất + 1" sẽ ra trùng mã (code @unique → lần sau lỗi 409, cả giao
 * dịch bị hủy). Khóa advisory theo transaction bắt các lần sinh mã cùng loại
 * chạy lần lượt; khóa giữ tới commit/rollback nên lần sau chỉ đọc số lớn nhất
 * SAU khi lần trước đã ghi xong. Gọi lại trong cùng transaction không sao
 * (khóa đã giữ thì trả về ngay).
 *
 * Cùng cách với orders.generateCode / invoices.generateSafeInvoiceCode.
 */
export async function lockDocumentCode(
  tx: { $executeRaw: (...args: any[]) => Promise<unknown> },
  key: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}::text))`;
}

/**
 * Transaction có khóa sinh mã: thời gian chờ tới lượt tính vào timeout của
 * transaction (mặc định 5 s của Prisma) → nới như INVOICE_TX_OPTIONS /
 * ORDER_TX_OPTIONS.
 */
export const CODE_LOCK_TX_OPTIONS = { timeout: 30000, maxWait: 10000 };

/**
 * Mã phiếu kiểm kho KK: phiếu Kiểm kho và sửa tồn ở trang Hàng hóa (tự tạo
 * phiếu KK) dùng chung một dãy số → chung một khóa.
 */
export const STOCK_AUDIT_CODE_LOCK_KEY = 'stockAudits.generateCode';
