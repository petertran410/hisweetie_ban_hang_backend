import { ConflictException } from '@nestjs/common';
import { CODE_LOCK_TX_OPTIONS } from '../common/document-code-lock.util';
import { ReturnOrdersService } from '../return-orders/return-orders.service';
import { SupplierReturnsService } from '../supplier-returns/supplier-returns.service';
import {
  firstFreeCashFlowCode,
  latestCashFlowCodeNumber,
  lockCashFlowCodes,
  maxCashFlowCodeNumber,
  SUPPLIER_PAYMENT_CODE_LOCK_KEY,
} from './cash-flow-code.util';
import { CashFlowsService } from './cashflows.service';

// Prisma gọi $executeRaw/$queryRaw dạng tagged template: fn(strings, ...values).
const sqlOf = (call: any[]) => (call[0] as string[]).join('?');
const paramsOf = (call: any[]) => call.slice(1);

const isLockCall = (call: any[]) =>
  sqlOf(call).includes('pg_advisory_xact_lock(hashtext(') &&
  paramsOf(call)[0] === 'cashflows.code';

/** tx giả: $queryRaw trả `n`, các mã trong `taken` coi như đã có phiếu dùng. */
const buildCodeTx = (n: number | null, taken: string[] = []) => ({
  $executeRaw: jest.fn().mockResolvedValue(0),
  $queryRaw: jest.fn().mockResolvedValue(n === null ? [] : [{ n }]),
  cashFlow: {
    findMany: jest.fn(),
    findUnique: jest.fn(({ where }: { where: { code: string } }) =>
      Promise.resolve(taken.includes(where.code) ? { id: 1 } : null),
    ),
  },
});

describe('cash-flow-code.util', () => {
  it('lockCashFlowCodes dùng 1 khóa chung cho mọi mã phiếu thu/chi', async () => {
    const tx = buildCodeTx(0);
    await lockCashFlowCodes(tx);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(isLockCall(tx.$executeRaw.mock.calls[0])).toBe(true);
  });

  it('maxCashFlowCodeNumber: số lớn nhất của mã đúng dạng, theo loại thu/chi', async () => {
    const tx = buildCodeTx(57);

    await expect(maxCashFlowCodeNumber(tx, 'TT', true)).resolves.toBe(57);

    const call = tx.$queryRaw.mock.calls[0];
    expect(sqlOf(call)).toMatch(/max\(substring\(code from \?::text\)::int\)/);
    expect(sqlOf(call)).toMatch(/FROM cash_flows/);
    expect(sqlOf(call)).toMatch(/"isReceipt" = \?/);
    expect(paramsOf(call)).toEqual(['^TT([0-9]{6})$', true, 'TT%']);
  });

  it('latestCashFlowCodeNumber: số của phiếu mới tạo nhất (id lớn nhất)', async () => {
    const tx = buildCodeTx(12);

    await expect(latestCashFlowCodeNumber(tx, 'PCM', false)).resolves.toBe(12);

    const call = tx.$queryRaw.mock.calls[0];
    expect(sqlOf(call)).toMatch(/ORDER BY id DESC\s+LIMIT 1/);
    expect(sqlOf(call)).toMatch(/code ~ \?::text/);
    expect(paramsOf(call)).toEqual(['^PCM([0-9]{6})$', false, '^PCM([0-9]{6})$']);
  });

  it('chưa có phiếu nào → 0', async () => {
    await expect(maxCashFlowCodeNumber(buildCodeTx(null), 'PC', false)).resolves.toBe(0);
    await expect(latestCashFlowCodeNumber(buildCodeTx(null), 'TT', true)).resolves.toBe(0);
  });

  it('firstFreeCashFlowCode: bỏ qua số đã có phiếu dùng', async () => {
    const tx = buildCodeTx(0, ['TT000058', 'TT000059']);
    await expect(firstFreeCashFlowCode(tx, 'TT', 58, 'x')).resolves.toBe('TT000060');
  });

  it('firstFreeCashFlowCode: hết 50 số liền vẫn trùng → báo lỗi rõ ràng', async () => {
    const taken = Array.from({ length: 50 }, (_, i) => `PC${String(1 + i).padStart(6, '0')}`);
    await expect(
      firstFreeCashFlowCode(buildCodeTx(0, taken), 'PC', 1, 'Không thể tạo mã'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('CashFlowsService — sinh mã phiếu thu/chi', () => {
  const service = () => new CashFlowsService({} as any, {} as any) as any;

  it.each([
    [true, 'cash', 'TT', 'TT000043'],
    [false, 'cash', 'PCM', 'PCM000043'],
    [false, 'transfer', 'PCNH', 'PCNH000043'],
    [false, 'ewallet', 'PCVDT', 'PCVDT000043'],
    [false, 'other', 'PC', 'PC000043'],
  ])(
    'lập phiếu tay (isReceipt=%p, %s): khóa rồi lấy số phiếu mới nhất + 1 → %s',
    async (isReceipt, method, prefix, expected) => {
      const tx = buildCodeTx(42);

      await expect(service().generateManualCode(isReceipt, method, tx)).resolves.toBe(expected);

      expect(isLockCall(tx.$executeRaw.mock.calls[0])).toBe(true);
      expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.$queryRaw.mock.invocationCallOrder[0],
      );
      expect(sqlOf(tx.$queryRaw.mock.calls[0])).toMatch(/ORDER BY id DESC/);
      expect(paramsOf(tx.$queryRaw.mock.calls[0])[0]).toBe(`^${prefix}([0-9]{6})$`);
      // Không còn tải toàn bộ mã về JS.
      expect(tx.cashFlow.findMany).not.toHaveBeenCalled();
    },
  );

  it('thu nợ/chi NCC (generateSafeCashFlowCode): khóa rồi lấy số lớn nhất + 1', async () => {
    const tx = buildCodeTx(99);

    await expect(service().generateSafeCashFlowCode(false, tx)).resolves.toBe('PC000100');

    expect(isLockCall(tx.$executeRaw.mock.calls[0])).toBe(true);
    expect(sqlOf(tx.$queryRaw.mock.calls[0])).toMatch(/max\(substring/);
    expect(tx.cashFlow.findMany).not.toHaveBeenCalled();
  });
});

/**
 * Giao dịch đã khóa/ghi dòng khác trước khi sinh mã phải lấy khóa mã ĐẦU
 * TIÊN. tx giả ghi lại thứ tự gọi; lần đọc đầu tiên ném lỗi để dừng sớm.
 */
const buildOrderTx = () => {
  const calls: string[] = [];
  const stop = new Error('dừng test');
  const record = (name: string, fail = true) =>
    jest.fn((..._args: any[]) => {
      calls.push(name);
      return fail ? Promise.reject(stop) : Promise.resolve(0);
    });
  const tx: any = {
    $executeRaw: jest.fn((...args: any[]) => {
      calls.push(
        isLockCall(args)
          ? 'lock'
          : paramsOf(args)[0] === SUPPLIER_PAYMENT_CODE_LOCK_KEY
            ? 'lock:supplier'
            : 'executeRaw',
      );
      return Promise.resolve(0);
    }),
    $queryRaw: record('queryRaw'),
    customer: { findUnique: record('customer.findUnique') },
    approvalRequest: { findUnique: record('approvalRequest.findUnique') },
    internalFinanceEntry: { findUnique: record('internalFinanceEntry.findUnique') },
    returnOrder: { findUnique: record('returnOrder.findUnique') },
    supplierReturn: { findUnique: record('supplierReturn.findUnique') },
  };
  const prisma = {
    $transaction: jest.fn((callback: (client: any) => unknown) =>
      Promise.resolve().then(() => callback(tx)),
    ),
  };
  return { tx, prisma, calls, stop };
};

describe('Khóa mã phiếu thu/chi được lấy đầu giao dịch', () => {
  it.each([
    ['createCustomerPayment', ['lock', 'customer.findUnique'], (s: any) => s.createCustomerPayment({ customerId: 1 }, 1)],
    // Chi NCC hàng loạt sinh cả PC lẫn PCPN → 2 khóa mã (đúng thứ tự) trước khi khóa dòng NCC.
    ['createSupplierPayment', ['lock', 'lock:supplier', 'queryRaw'], (s: any) => s.createSupplierPayment({ supplierId: 1 }, 1)],
    ['createApprovalCashFlow', ['lock', 'approvalRequest.findUnique'], (s: any) => s.createApprovalCashFlow({ approvalRequestId: 1 }, 1)],
    [
      'createApprovalTransferCashFlows',
      ['lock', 'approvalRequest.findUnique'],
      (s: any) => s.createApprovalTransferCashFlows({ approvalRequestId: 1 }, 1),
    ],
    [
      'createInternalFinanceCashFlow',
      ['lock', 'internalFinanceEntry.findUnique'],
      (s: any) => s.createInternalFinanceCashFlow({ entryId: 1 }, 1),
    ],
  ])('%s', async (_name, expectedCalls, run) => {
    const { prisma, calls, stop } = buildOrderTx();
    const service = new CashFlowsService(prisma as any, {} as any);

    await expect(run(service)).rejects.toBe(stop);

    expect(calls.slice(0, expectedCalls.length)).toEqual(expectedCalls);
    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      CODE_LOCK_TX_OPTIONS,
    );
  });

  it('hoàn tiền phiếu trả hàng (ReturnOrdersService.confirmRefund)', async () => {
    const { prisma, calls, stop } = buildOrderTx();
    const service = new ReturnOrdersService(prisma as any, {} as any, {} as any);

    await expect(service.confirmRefund(1, {} as any, 1)).rejects.toBe(stop);

    expect(calls.slice(0, 2)).toEqual(['lock', 'returnOrder.findUnique']);
    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      CODE_LOCK_TX_OPTIONS,
    );
  });

  it('hoàn tiền trả hàng nhập (SupplierReturnsService.confirmRefund)', async () => {
    const { prisma, calls, stop } = buildOrderTx();
    const service = new SupplierReturnsService(prisma as any, {} as any, {} as any);

    await expect(service.confirmRefund(1, {} as any, 1)).rejects.toBe(stop);

    expect(calls.slice(0, 2)).toEqual(['lock', 'supplierReturn.findUnique']);
    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      CODE_LOCK_TX_OPTIONS,
    );
  });

  it('mã chi hoàn tiền trả hàng (generateSafePCCode) và mã thu/chi trả hàng nhập dùng cùng khóa', async () => {
    const txA = buildCodeTx(7);
    const txB = buildCodeTx(7);

    await expect(
      (new ReturnOrdersService({} as any, {} as any, {} as any) as any).generateSafePCCode(txA),
    ).resolves.toBe('PC000008');
    await expect(
      (new SupplierReturnsService({} as any, {} as any, {} as any) as any).generateCashFlowCode(true, txB),
    ).resolves.toBe('TT000008');

    expect(isLockCall(txA.$executeRaw.mock.calls[0])).toBe(true);
    expect(isLockCall(txB.$executeRaw.mock.calls[0])).toBe(true);
  });
});
