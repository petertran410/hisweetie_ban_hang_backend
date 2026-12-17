import { ConflictException } from '@nestjs/common';
import { lockDocumentCode } from '../common/document-code-lock.util';

/**
 * Mã phiếu thu/chi trong bảng cash_flows: TT, PC, PCM, PCNH, PCVDT + 6 số.
 *
 * Nhiều nơi cùng sinh mã trong các dải này (cashflows, return-orders,
 * supplier-returns) nên mọi nơi dùng CHUNG một khóa. Một khóa cho mọi dải để
 * giao dịch cần cả mã chi lẫn mã thu (chuyển quỹ) không phải lấy 2 khóa theo
 * thứ tự.
 *
 * Giao dịch nào khóa/ghi dòng khác (khách, NCC, hóa đơn, phiếu duyệt…) trước
 * khi sinh mã thì gọi lockCashFlowCodes ở ĐẦU transaction: nếu không, bên đang
 * giữ khóa mã có thể phải đợi đúng dòng mà bên kia giữ trong khi bên kia đợi
 * khóa mã → hai bên chờ nhau.
 */
export const CASH_FLOW_CODE_LOCK_KEY = 'cashflows.code';

type CashFlowCodeTx = {
  $executeRaw: (...args: any[]) => Promise<unknown>;
  $queryRaw: (...args: any[]) => Promise<unknown>;
  cashFlow: {
    findUnique: (args: {
      where: { code: string };
      select: { id: true };
    }) => Promise<unknown>;
  };
};

export function lockCashFlowCodes(tx: CashFlowCodeTx): Promise<void> {
  return lockDocumentCode(tx, CASH_FLOW_CODE_LOCK_KEY);
}

/**
 * Mã thanh toán NCC: PCPN (thanh toán phiếu nhập) và PCPDN (thanh toán phiếu
 * đặt hàng nhập) — vừa là mã payment vừa là mã phiếu chi trong cash_flows.
 * Khóa riêng (không chung với TT/PC) để lập phiếu nhập không bắt phiếu thu
 * của bán hàng phải chờ.
 *
 * Thứ tự khi 1 giao dịch cần nhiều khóa: lockCashFlowCodes → khóa này → khóa
 * mã chứng từ (PN, PDN…). Khóa này lấy ở ĐẦU giao dịch, trước khi ghi phiếu
 * nhập/đặt hàng hay khóa dòng NCC: "chi NCC hàng loạt" khóa dòng NCC rồi mới
 * sinh mã PCPN, nên bên nào ghi dòng tham chiếu NCC trước rồi mới chờ khóa
 * này sẽ kẹt với nó.
 */
export const SUPPLIER_PAYMENT_CODE_LOCK_KEY = 'cashflows.code:supplier';

export function lockSupplierPaymentCodes(tx: {
  $executeRaw: (...args: any[]) => Promise<unknown>;
}): Promise<void> {
  return lockDocumentCode(tx, SUPPLIER_PAYMENT_CODE_LOCK_KEY);
}

const codePattern = (prefix: string) => `^${prefix}([0-9]{6})$`;

/**
 * Số LỚN NHẤT trong các mã đúng dạng `<prefix>` + 6 số (cùng loại thu/chi).
 * Bỏ mã khác dạng: TTHD000123-1, PCM000001 khi prefix = PC…
 */
export async function maxCashFlowCodeNumber(
  tx: CashFlowCodeTx,
  prefix: string,
  isReceipt: boolean,
): Promise<number> {
  const rows = (await tx.$queryRaw`
    SELECT max(substring(code from ${codePattern(prefix)}::text)::int) AS n
    FROM cash_flows
    WHERE "isReceipt" = ${isReceipt} AND code LIKE ${`${prefix}%`}::text
  `) as Array<{ n: number | null }>;
  return Number(rows[0]?.n ?? 0);
}

/**
 * Số của mã đúng dạng `<prefix>` + 6 số thuộc phiếu MỚI TẠO NHẤT (id lớn
 * nhất) — cách lập phiếu thu/chi tay vẫn đánh số từ trước tới nay.
 */
export async function latestCashFlowCodeNumber(
  tx: CashFlowCodeTx,
  prefix: string,
  isReceipt: boolean,
): Promise<number> {
  const pattern = codePattern(prefix);
  const rows = (await tx.$queryRaw`
    SELECT substring(code from ${pattern}::text)::int AS n
    FROM cash_flows
    WHERE "isReceipt" = ${isReceipt} AND code ~ ${pattern}::text
    ORDER BY id DESC
    LIMIT 1
  `) as Array<{ n: number | null }>;
  return Number(rows[0]?.n ?? 0);
}

/**
 * `<prefix>` + 6 số bắt đầu từ `start`; số nào đã có phiếu dùng (mã nhập/đồng
 * bộ từ nơi khác) thì lấy số kế tiếp thay vì lỗi. Gọi sau lockCashFlowCodes.
 */
export async function firstFreeCashFlowCode(
  tx: CashFlowCodeTx,
  prefix: string,
  start: number,
  errorMessage: string,
): Promise<string> {
  for (let n = start; n < start + 50; n++) {
    const code = `${prefix}${String(n).padStart(6, '0')}`;
    const taken = await tx.cashFlow.findUnique({
      where: { code },
      select: { id: true },
    });
    if (!taken) return code;
  }
  throw new ConflictException(errorMessage);
}
