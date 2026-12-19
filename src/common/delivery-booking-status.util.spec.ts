import { activeDeliveryBookings } from './delivery-booking-status.util';

describe('activeDeliveryBookings (trạng thái Đã đặt xe giao hàng)', () => {
  const now = new Date('2026-12-18T10:00:00Z').getTime();
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3600_000);
  const logs = [
    // mới nhất trước (như orderBy createdAt desc)
    { id: 9, actionCode: 'SMAX_DELIVERY_BOOKING_RECALL', entityId: '8', createdAt: at(0.5), userName: 'A', metadata: { bookingLogId: 5 } },
    { id: 5, actionCode: 'SMAX_DELIVERY_BOOKING', entityId: '8', createdAt: at(1), userName: 'A', metadata: {} },
    { id: 4, actionCode: 'SMAX_DELIVERY_BOOKING', entityId: '7', createdAt: at(2), userName: 'Thành', metadata: {} },
    { id: 3, actionCode: 'SMAX_DELIVERY_BOOKING', entityId: '7', createdAt: at(3), userName: 'B', metadata: {} },
    { id: 2, actionCode: 'SMAX_DELIVERY_BOOKING', entityId: '6', createdAt: at(30), userName: 'C', metadata: {} },
  ];
  const prisma = { auditLog: { findMany: jest.fn().mockResolvedValue(logs) } };

  it('tin mới nhất chưa thu hồi; đã thu hồi hết → không còn Đã đặt xe; quá 24 giờ → không sửa được', async () => {
    const res = await activeDeliveryBookings(prisma as any, 'invoices', [6, 7, 8, 10], now);
    expect(res.get(7)).toMatchObject({ logId: 4, userName: 'Thành', canEdit: true });
    expect(res.has(8)).toBe(false);
    expect(res.get(6)).toMatchObject({ logId: 2, canEdit: false });
    expect(res.has(10)).toBe(false);
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ entityType: 'invoices', entityId: { in: ['6', '7', '8', '10'] } }) }),
    );
  });

  it('không có chứng từ → không truy vấn', async () => {
    prisma.auditLog.findMany.mockClear();
    expect((await activeDeliveryBookings(prisma as any, 'invoices', [])).size).toBe(0);
    expect(prisma.auditLog.findMany).not.toHaveBeenCalled();
  });
});
