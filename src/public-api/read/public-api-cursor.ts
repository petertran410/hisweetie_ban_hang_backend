import { badRequest } from '../core/public-api-errors';

/**
 * Vị trí trong thứ tự `(cột thay đổi, id)` tăng dần. Tên `updatedAt` giữ từ
 * bản đầu (con trỏ webhook đã lưu theo nó); với resource khác cột thì đây là
 * giá trị của cột đó.
 */
export interface KeysetPosition {
  updatedAt: Date;
  id: number;
}

/**
 * Con trỏ mờ (opaque) cho đối tác: base64url của `{r, t, i}`. Gắn tên resource
 * để con trỏ của resource này không dùng nhầm cho resource khác.
 */
export function encodeCursor(resource: string, position: KeysetPosition) {
  return Buffer.from(
    JSON.stringify({
      r: resource,
      t: position.updatedAt.toISOString(),
      i: position.id,
    }),
  ).toString('base64url');
}

export function decodeCursor(resource: string, cursor: string): KeysetPosition {
  try {
    const raw = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const updatedAt = new Date(raw?.t);
    const id = Number(raw?.i);
    if (
      raw?.r === resource &&
      !Number.isNaN(updatedAt.getTime()) &&
      Number.isInteger(id) &&
      id >= 0
    ) {
      return { updatedAt, id };
    }
  } catch {
    // rơi xuống lỗi chung bên dưới
  }
  throw badRequest('Con trỏ phân trang không hợp lệ hoặc thuộc resource khác', {
    field: 'cursor',
  });
}

/**
 * Điều kiện "sau vị trí này" theo `(field, id)`; mặc định `field = updatedAt`.
 * `field = 'id'` (bảng không có cột cập nhật): chỉ so `id`, thời điểm trong
 * con trỏ khi đó chỉ để hiển thị.
 */
export function afterPosition(
  position: KeysetPosition | null | undefined,
  field = 'updatedAt',
) {
  if (!position) return null;
  if (field === 'id') return { id: { gt: position.id } };
  if (position.id > 0) {
    return {
      OR: [
        { [field]: { gt: position.updatedAt } },
        { [field]: position.updatedAt, id: { gt: position.id } },
      ],
    };
  }
  return { [field]: { gt: position.updatedAt } };
}
