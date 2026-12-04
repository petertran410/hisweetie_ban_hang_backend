/** Cột chành cần cho thông báo (card Lark / tin Zalo n8n) */
export const CARRIER_NOTIFY_SELECT = {
  code: true,
  name: true,
  yard: true,
  pickupAddress: true,
  phone: true,
  destinationArea: true,
} as const;

export interface CarrierLineInput {
  name?: string | null;
  yard?: string | null;
  pickupAddress?: string | null;
  phone?: string | null;
}

/**
 * Chành tóm tắt 1 dòng: "tên · bến bãi · địa chỉ nhận hàng · SĐT …" — bỏ phần trống.
 * Cùng thứ tự với biến Dong_Chanh_Xe trên phiếu in. Dùng cho card Lark đơn chốt
 * và tin Zalo báo giao hàng (n8n).
 */
export function carrierLine(c: CarrierLineInput | null | undefined): string {
  if (!c) return '';
  return [c.name, c.yard, c.pickupAddress, c.phone ? `SĐT ${c.phone}` : null]
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(' · ');
}
