import type { Prisma, PrismaClient } from '@prisma/client';

/** Nhật ký đặt xe giao hàng / thu hồi tin đặt xe (mỗi chứng từ 1 dòng). */
export const DELIVERY_BOOKING_CODE = 'SMAX_DELIVERY_BOOKING';
export const DELIVERY_RECALL_CODE = 'SMAX_DELIVERY_BOOKING_RECALL';
/** Zalo chỉ cho kênh thu hồi tin của mình trong 24 giờ: quá hạn thì không sửa / thu hồi được. */
export const DELIVERY_RECALL_WINDOW_MS = 24 * 60 * 60_000;

export const bookingMeta = (
  metadata: Prisma.JsonValue | null | undefined,
): Record<string, unknown> =>
  metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : {};

/** Tin đặt xe đang hiệu lực của 1 chứng từ: tin mới nhất chưa thu hồi. */
export interface ActiveDeliveryBooking {
  logId: number;
  sentAt: Date;
  userName: string;
  /** Còn trong 24 giờ: sửa / thu hồi được. */
  canEdit: boolean;
}

/**
 * "Đã đặt xe giao hàng": chứng từ có tin đặt xe đã gửi và chưa thu hồi (theo nhật ký).
 * Trả map id chứng từ → tin mới nhất còn hiệu lực; chứng từ không có thì không có trong map.
 */
export async function activeDeliveryBookings(
  prisma: Pick<PrismaClient, 'auditLog'>,
  entityType: 'invoices' | 'consignments' | 'orders',
  ids: number[],
  now = Date.now(),
): Promise<Map<number, ActiveDeliveryBooking>> {
  const out = new Map<number, ActiveDeliveryBooking>();
  if (!ids.length) return out;
  const logs = await prisma.auditLog.findMany({
    where: {
      actionCode: { in: [DELIVERY_BOOKING_CODE, DELIVERY_RECALL_CODE] },
      entityType,
      entityId: { in: ids.map(String) },
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      actionCode: true,
      entityId: true,
      createdAt: true,
      userName: true,
      metadata: true,
    },
  });
  const recalled = new Set(
    logs
      .filter((l) => l.actionCode === DELIVERY_RECALL_CODE)
      .map((l) => Number(bookingMeta(l.metadata).bookingLogId)),
  );
  for (const l of logs) {
    const id = Number(l.entityId);
    if (l.actionCode !== DELIVERY_BOOKING_CODE || recalled.has(l.id) || out.has(id)) continue;
    out.set(id, {
      logId: l.id,
      sentAt: l.createdAt,
      userName: l.userName,
      canEdit: now - l.createdAt.getTime() < DELIVERY_RECALL_WINDOW_MS,
    });
  }
  return out;
}
