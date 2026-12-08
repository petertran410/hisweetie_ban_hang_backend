import type { RoutingProfile } from './vehicle-tracking.types';

/** Mọi ngưỡng của module Tracking ở một chỗ (plan v3.1 §5, §4.4, §4.6). */

// ── Nguồn GPS (gps/) ────────────────────────────────────────────────
export const GPS_POLL_INTERVAL_MS = 10_000;
/** Lease leader: chỉ 1 instance poll / login / emit */
export const GPS_LEASE_MS = 30_000;
/** Làm mới cây tài khoản VN Track (treecustomer) */
export const GPS_TREE_REFRESH_MS = 60 * 60_000;
/** Không đăng nhập lại VN Track dày hơn mức này */
export const VNTRACK_LOGIN_COOLDOWN_MS = 10 * 60_000;
export const VNTRACK_MAX_LOGINS_PER_DAY_DEFAULT = 12;
/** Giờ VN làm mới token định kỳ (đăng nhập lại dù token còn sống) — tài khoản VN Track chỉ POS dùng */
export const VNTRACK_REFRESH_HOURS = [6, 20];
/** ACC nổ máy mà heartTime cũ hơn mức này → OFFLINE */
export const GPS_OFFLINE_AFTER_MS = 15 * 60_000;
/** Dưới tốc độ này coi là đứng yên (km/h) */
export const GPS_STOPPED_SPEED_KMH = 5;
/** Số điểm trail trên bản đồ */
export const GPS_TRAIL_POINTS = 50;
export const GPS_RETENTION_DAYS_DEFAULT = 180;

// ── Bù đoạn GPS thiếu (LocationService?method=playback) ────────────
/** Số điểm tối đa mỗi request playback (như app VN Track); trang sau bắt đầu từ gpstime điểm cuối */
export const PLAYBACK_PAGE_SIZE = 1000;
/** Chặn vòng lặp phân trang (20 × 1.000 điểm) */
export const PLAYBACK_MAX_PAGES = 20;
/** Đoạn thiếu cần bù: 2 điểm liên tiếp cách nhau ≥ 3' và xe dời ≥ 300 m (đứng yên thì thiết bị không gửi điểm) */
export const GPS_BACKFILL_MIN_GAP_MS = 3 * 60_000;
export const GPS_BACKFILL_MIN_MOVE_M = 300;
/** Bù ngay lúc poll: đoạn ≤ 6h, tối đa 5 thiết bị / lượt (không làm chậm vòng poll); dài hơn để job đêm */
export const GPS_BACKFILL_LIVE_MAX_GAP_MS = 6 * 60 * 60_000;
export const GPS_BACKFILL_LIVE_MAX_DEVICES = 5;
/** Job đêm: quét lại N ngày gần nhất, tối đa M đoạn / lần chạy */
export const GPS_BACKFILL_LOOKBACK_DAYS = 7;
export const GPS_BACKFILL_NIGHTLY_MAX_GAPS = 300;

// ── Lập kế hoạch (planning/) ────────────────────────────────────────
/** Hai phương án chênh thời gian ≤ mức này → chọn quãng đường ngắn hơn */
export const ROUTE_TIE_SECONDS = 2 * 60;
/** n điểm ≤ mức này → duyệt chính xác (Held–Karp); lớn hơn → heuristic */
export const ROUTE_EXACT_MAX_STOPS = 10;
export const ROUTE_HEURISTIC_BUDGET_MS = 200;
/** Thời gian dừng trả hàng mỗi điểm (phút) — cộng vào ETA điểm kế tiếp */
export const DEFAULT_DWELL_MIN = 15;
/** Mỗi đơn (hoá đơn / ký gửi) thêm cùng điểm cộng ngần này phút */
export const EXTRA_ORDER_DWELL_MIN = 10;
/** Điểm dừng cùng loại cách nhau ≤ mức này (mét) → gộp thành 1 điểm (nhiều khách chung 1 địa chỉ / 1 bến) */
export const STOP_MERGE_RADIUS_M = 30;
export const CUSTOMER_RADIUS_M = 200;
export const DEPOT_RADIUS_M = 500;
export const CARRIER_RADIUS_M = 500;
export const TRACKASIA_TIMEOUT_MS = 8_000;
/** Tính lại ETA khi xe đang chạy: tối đa 1 lần / chuyến / khoảng này */
export const ETA_RECOMPUTE_MIN_INTERVAL_MS = 2 * 60_000;

/** Loại xe POS → profile TrackAsia (Distance Matrix) và mode (Directions v2) */
export const ROUTING_PROFILE_BY_VEHICLE_TYPE: Record<string, RoutingProfile> = {
  MOTORBIKE: 'moto',
  CAR: 'car',
  PICKUP: 'car',
  TRUCK_SMALL: 'truck',
  TRUCK_LARGE: 'truck',
};
export const DIRECTIONS_MODE_BY_PROFILE: Record<RoutingProfile, string> = {
  car: 'driving',
  moto: 'motorcycling',
  truck: 'truck',
};

/**
 * Hệ số giờ cao điểm mặc định (nhân vào thời gian TrackAsia) — theo giờ VN, khu vực nội thành cũ / ngoại thành.
 * Hiệu chỉnh hằng tuần từ GPS sẽ ghi đè bằng vehicle_tracking_runtime.peak_factors.
 */
export const DEFAULT_PEAK_FACTORS: {
  from: string;
  to: string;
  core: number;
  outer: number;
}[] = [
  { from: '07:00', to: '09:00', core: 1.4, outer: 1.15 },
  { from: '11:00', to: '13:00', core: 1.15, outer: 1.05 },
  { from: '16:30', to: '19:00', core: 1.5, outer: 1.2 },
];

// ── Theo dõi chuyến (tracker/) ──────────────────────────────────────
export const ARRIVE_MIN_TICKS = 2;
/**
 * Xe tới điểm khác điểm dự kiến kế tiếp: phải đứng yên trong geofence điểm đó lâu hơn mới tính là đã tới
 * (tránh tối ưu lại lộ trình chỉ vì xe đi ngang / dừng đèn đỏ trước cửa khách)
 */
export const OUT_OF_ORDER_MIN_STAY_MS = 3 * 60_000;
/**
 * Xe đứng yên lâu gần một điểm chưa tới nhưng ngoài geofence (toạ độ khách lệch, xe đỗ xa cửa): đứng ≥ 5 phút trong
 * vòng 400 m, không có điểm nào khác (kể cả điểm đã giao, kho) gần hơn → tính là đã tới điểm đó
 */
export const LONG_STOP_RADIUS_M = 400;
export const LONG_STOP_MIN_MS = 5 * 60_000;
/**
 * Xe đang chạy lệch đường của chặng đang đi (tới điểm kế tiếp hoặc về kho) > 300 m, liên tục ≥ 2 phút → tính lại từ
 * vị trí xe: thứ tự tối ưu đổi thì sắp lại các điểm còn lại, không đổi thì chỉ tìm đường lại (đường dự kiến luôn là
 * đường xe đi được). Mỗi chuyến tối đa 1 lần / OFF_LEG_COOLDOWN_MS cho cùng điểm kế tiếp.
 */
export const OFF_LEG_M = 300;
export const OFF_LEG_MIN_MS = 2 * 60_000;
export const OFF_LEG_COOLDOWN_MS = 5 * 60_000;
export const DEPART_EXTRA_M = 300;
export const DELAY_THRESHOLDS_MIN = [10, 20, 30] as const;
export const EARLY_MIN = 30;
export const OFF_ROUTE_M = 2_000;
export const OFF_ROUTE_MIN_TICKS = 3;
export const DWELL_GRACE_MIN = 20;
export const STALE_PLAN_HOURS = 12;
