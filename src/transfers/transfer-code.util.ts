// Mã phiếu chuyển hàng: CK + chi nhánh chuyển + ddMMyy (ngày tạo, giờ VN) + .STT
// trong ngày của chi nhánh đó. Ví dụ: CKHN151226.01, CKHCM151226.02.

/** Tên ngắn chi nhánh chuyển (giống ô "Về việc" chứng từ MISA). */
const BRANCH_CODE_BY_ID: Record<number, string> = { 6: 'HN', 1: 'HCM' };

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/** ddMMyy theo giờ Việt Nam (server có thể chạy UTC). */
export function transferCodeDate(date: Date): string {
  const vn = new Date(date.getTime() + VN_OFFSET_MS);
  const dd = String(vn.getUTCDate()).padStart(2, '0');
  const mm = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const yy = String(vn.getUTCFullYear() % 100).padStart(2, '0');
  return `${dd}${mm}${yy}`;
}

/**
 * Ký hiệu chi nhánh: HN / HCM; chi nhánh khác dùng mã chi nhánh (bỏ ký tự lạ),
 * chưa có mã thì CN<id>.
 */
export function transferBranchCode(
  branchId: number,
  branchCode?: string | null,
): string {
  const known = BRANCH_CODE_BY_ID[branchId];
  if (known) return known;
  const cleaned = (branchCode ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return cleaned || `CN${branchId}`;
}

/** Tiền tố trong ngày, vd. "CKHN151226." */
export function transferCodePrefix(
  branchId: number,
  branchCode: string | null | undefined,
  date: Date,
): string {
  return `CK${transferBranchCode(branchId, branchCode)}${transferCodeDate(date)}.`;
}

/** Mã kế tiếp từ các mã đã có cùng tiền tố (STT tối thiểu 2 chữ số). */
export function nextTransferCode(
  prefix: string,
  existingCodes: string[],
): string {
  let max = 0;
  for (const code of existingCodes) {
    if (!code.startsWith(prefix)) continue;
    const seq = code.slice(prefix.length);
    if (!/^\d+$/.test(seq)) continue;
    max = Math.max(max, Number(seq));
  }
  return `${prefix}${String(max + 1).padStart(2, '0')}`;
}
