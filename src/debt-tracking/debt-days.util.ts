// ====================================================================
// SỐ NGÀY NỢ của khách = từ ngày hóa đơn CŨ NHẤT CÒN NỢ tới hôm nay.
//
// KHÔNG dùng `invoice.debtAmount` (không đáng tin, xem đầu file
// debt-aging.util.ts). Hóa đơn còn nợ xác định bằng FIFO từ
// `customer.totalDebt`, cùng quy ước với `allocateDebtFifo`. Viết bằng SQL để
// không phải tải toàn bộ hóa đơn của khách chỉ để lấy một ngày.
//
// "Ngày hóa đơn" là `purchaseDate`, không phải `createdAt`: sửa hóa đơn sinh
// bản .xx có `createdAt` mới nhưng giữ `purchaseDate` của bản gốc.
// ====================================================================

import { PrismaService } from '../prisma/prisma.service';
import { diffDays } from './debt-aging.util';
import {
  INVOICE_STATUS_CANCELLED,
  MONEY_EPSILON,
} from './debt-tracking.constants';

/** customerId → ngày của hóa đơn cũ nhất còn nợ. Khách không nợ thì không có trong Map. */
export async function getOldestDebtDates(
  prisma: PrismaService,
  customerIds: number[],
): Promise<Map<number, Date>> {
  if (customerIds.length === 0) return new Map();

  // newer_total = tổng các hóa đơn MỚI HƠN. Nợ còn dư sau khi rót hết vào các
  // hóa đơn đó thì hóa đơn này vẫn còn nợ.
  const rows = await prisma.$queryRaw<{ customerId: number; date: Date }[]>`
    SELECT t."customerId", MIN(t."purchaseDate") AS date
    FROM (
      SELECT
        i."customerId",
        i."purchaseDate",
        c."totalDebt",
        SUM(i."grandTotal") OVER (
          PARTITION BY i."customerId"
          ORDER BY COALESCE(i.delivered_at, i."purchaseDate") DESC, i.id DESC
        ) - i."grandTotal" AS newer_total
      FROM invoices i
      JOIN customers c ON c.id = i."customerId"
      WHERE i."customerId" = ANY(${customerIds}::int[])
        AND c."totalDebt" > ${MONEY_EPSILON}
        AND i.status <> ${INVOICE_STATUS_CANCELLED}
        AND i."grandTotal" > ${MONEY_EPSILON}
    ) t
    WHERE t."totalDebt" - t.newer_total > ${MONEY_EPSILON}
    GROUP BY t."customerId"
  `;

  return new Map(rows.map((r) => [r.customerId, r.date]));
}

/**
 * Không nợ → 0. Còn nợ nhưng không có hóa đơn nào (nợ đầu kỳ, điều chỉnh công
 * nợ) → null vì không có mốc để tính.
 */
export function resolveDebtDays(
  totalDebt: number,
  oldestDebtDate: Date | undefined,
  now: Date = new Date(),
): number | null {
  if (totalDebt <= MONEY_EPSILON) return 0;
  if (!oldestDebtDate) return null;
  return Math.max(0, diffDays(oldestDebtDate, now));
}

/**
 * Xếp khách ĐANG NỢ: nợ lâu nhất trước, khách không có mốc ('-') sau cùng, tức
 * nằm sát nhóm khách không nợ.
 */
export function sortDebtorIds(
  ids: number[],
  oldestDebtDates: Map<number, Date>,
): number[] {
  const time = (id: number) => oldestDebtDates.get(id)?.getTime() ?? Infinity;
  return [...ids].sort((a, b) => {
    const ta = time(a);
    const tb = time(b);
    return ta === tb ? a - b : ta - tb;
  });
}

/**
 * Danh sách sắp theo số ngày nợ = nhóm đang nợ (đã xếp) + nhóm không nợ (0 ngày),
 * 'asc' thì đảo lại. Trả về phần của MỘT TRANG rơi vào từng nhóm.
 */
export function splitDebtDaysPage(
  debtorIds: number[],
  nonDebtorCount: number,
  direction: 'asc' | 'desc',
  skip: number,
  take: number,
): { debtorIds: number[]; nonDebtors: { skip: number; take: number } } {
  if (direction === 'desc') {
    const page = debtorIds.slice(skip, skip + take);
    return {
      debtorIds: page,
      nonDebtors: {
        skip: Math.max(0, skip - debtorIds.length),
        take: take - page.length,
      },
    };
  }

  const nonDebtorTake = Math.min(take, Math.max(0, nonDebtorCount - skip));
  const start = Math.max(0, skip - nonDebtorCount);
  return {
    debtorIds: [...debtorIds]
      .reverse()
      .slice(start, start + take - nonDebtorTake),
    nonDebtors: { skip, take: nonDebtorTake },
  };
}
