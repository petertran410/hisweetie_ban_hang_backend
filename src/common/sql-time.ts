import { Prisma } from '@prisma/client';

/**
 * Thời gian trong `$queryRaw` với cột TIMESTAMP (không múi giờ) chứa giờ UTC như Prisma client ghi.
 *
 * Prisma gửi Date dạng timestamptz; Postgres so / đổi cột không múi giờ theo múi giờ của phiên (production:
 * Asia/Ho_Chi_Minh) → lệch 7 giờ (vd báo cáo "ngày 01/12" thành 07:00 01/12 → 07:00 02/12 giờ VN).
 * Prisma client (findMany / aggregate) không bị — chỉ SQL thô.
 *
 * KHÔNG dùng cho cột timestamptz (bảng delivery_trip*, vehicle_gps_*, vehicle_tracking_runtime) — so thẳng.
 */

/** Mốc so với cột TIMESTAMP lưu UTC: `col >= ${utcTs(from)}` */
export const utcTs = (d: Date | string) =>
  Prisma.sql`(${d}::timestamptz AT TIME ZONE 'UTC')`;

/** Giờ Việt Nam của cột TIMESTAMP lưu UTC — để nhóm / lọc theo ngày, giờ VN (date_trunc, ::date, EXTRACT…) */
export const vnTime = (col: Prisma.Sql) =>
  Prisma.sql`(${col} AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh')`;
