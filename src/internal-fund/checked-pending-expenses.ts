import { Prisma } from '@prisma/client';
import { INTERNAL_FINANCE_STATUS } from '../internal-finance/internal-finance.constants';
import {
  isFuelAdvanceEntry,
  loadFuelAdvancePeriods,
} from '../internal-finance/fuel-advance';
import {
  approvedExpenseDate,
  fundDateKey,
  isLarkLedgerRecorded,
} from './internal-fund-ledger.service';

type Db = Pick<Prisma.TransactionClient, 'internalFinanceEntry' | 'settings'>;

/** Phiếu chi đã đồng kiểm nhưng chưa ghi quỹ, kèm ngày quỹ sẽ ghi. */
export interface CheckedPendingExpense {
  id: number;
  code: string;
  branchId: number;
  category: string;
  amount: Prisma.Decimal;
  description: string | null;
  /** Ngày quỹ (YYYY-MM-DD giờ VN) mà Approval tuần sẽ ghi dòng chi. */
  day: string;
}

/**
 * Phiếu chi đủ hai tick Quản lý kho và Kế toán kho mà quỹ chưa trừ, dù
 * Approval tuần đã gửi hay chưa. Chốt sổ dùng tập này để xem số quỹ sau khi
 * Approval duyệt. Điều kiện phải khớp với tập phiếu `issueApprovedBatch` ghi
 * quỹ, và ngày tính là ngày Approval sẽ ghi (`approvedExpenseDate`).
 */
export async function loadCheckedPendingExpenses(
  db: Db,
  branchIds: number[],
): Promise<CheckedPendingExpense[]> {
  if (!branchIds.length) return [];
  const fuelAdvancePeriods = await loadFuelAdvancePeriods(db);
  const rows = await db.internalFinanceEntry.findMany({
    where: {
      branchId: { in: branchIds },
      direction: 'EXPENSE',
      managerReviewedAt: { not: null },
      accountantReviewedAt: { not: null },
      status: {
        notIn: [
          INTERNAL_FINANCE_STATUS.CANCELLED,
          INTERNAL_FINANCE_STATUS.REJECTED,
        ],
      },
      cashIssued: false,
      cashFlowId: null,
      fundTransaction: null,
    },
    select: {
      id: true,
      code: true,
      branchId: true,
      category: true,
      // Phiếu xăng chỉ trừ tiền ứng khi xe nằm trong danh sách áp dụng.
      vehicleId: true,
      amount: true,
      occurredAt: true,
      description: true,
      sourceSnapshot: true,
    },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
  });
  return (
    (rows ?? [])
      // Phiếu xăng trừ tiền ứng và phiếu đã trừ trên sổ quỹ Lark: duyệt xong
      // cũng không trừ quỹ POS.
      .filter(
        (row) =>
          !isFuelAdvanceEntry(row, fuelAdvancePeriods) &&
          !isLarkLedgerRecorded(row),
      )
      .map((row) => ({
        id: row.id,
        code: row.code,
        branchId: row.branchId,
        category: row.category,
        amount: new Prisma.Decimal(row.amount),
        description: row.description,
        day: fundDateKey(approvedExpenseDate(row)),
      }))
  );
}

/** Tổng tiền chờ duyệt theo ngày của một quỹ. */
export function pendingByDay(
  rows: CheckedPendingExpense[],
  branchId: number,
): Map<string, Prisma.Decimal> {
  const result = new Map<string, Prisma.Decimal>();
  for (const row of rows) {
    if (row.branchId !== branchId) continue;
    result.set(
      row.day,
      (result.get(row.day) ?? new Prisma.Decimal(0)).plus(row.amount),
    );
  }
  return result;
}
