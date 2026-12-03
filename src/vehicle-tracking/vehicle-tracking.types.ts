/**
 * Hợp đồng dùng chung giữa 3 phần của module Tracking (plan v3.1):
 *   gps/      — nguồn GPS VN Track (poll, token, leader lease) → gọi TripTrackerService.onPositions
 *   planning/ — lập chuyến từ phiếu loading, routing TrackAsia, ETA (TripPlannerService)
 *   tracker/  — theo dõi chuyến theo GPS, sự kiện (TripTrackerService)
 * Thay đổi chữ ký ở đây = thay đổi hợp đồng giữa các phần.
 */

export type LatLng = { lat: number; lng: number };

/** Vị trí đã chuẩn hoá của 1 thiết bị đã gán xe POS (sau mỗi lần poll) */
export interface GpsPosition {
  imei: string;
  vehicleId: number;
  lat: number;
  lng: number;
  /** km/h */
  speed: number;
  /** độ, 0 = Bắc */
  course: number;
  /** 0 = tắt máy, 1 = nổ máy, null = không rõ */
  accStatus: number | null;
  gpsTime: Date;
  heartTime: Date | null;
}

/** Trạng thái hiển thị của xe trên bản đồ */
export type VehicleMotion = 'moving' | 'stopped' | 'acc_off' | 'offline';

/** Profile routing TrackAsia */
export type RoutingProfile = 'car' | 'moto' | 'truck';

export type TripStatus = 'planned' | 'running' | 'done' | 'cancelled';
export type PlanStatus = 'pending' | 'ok' | 'partial' | 'failed';
export type StopKind = 'depot_out' | 'customer' | 'carrier' | 'depot_in';
export type StopStatus = 'pending' | 'arrived' | 'departed' | 'skipped';
export type StopFlag = 'no_carrier' | 'no_coords';
export type GeocodeStatus = 'ok' | 'approx' | 'missing' | 'manual';

export type TripEventType =
  | 'DEPARTED_DEPOT'
  | 'ARRIVED'
  | 'DEPARTED'
  | 'DELIVERED'
  | 'DELAY_10'
  | 'DELAY_20'
  | 'DELAY_30'
  | 'EARLY'
  | 'OFF_ROUTE'
  | 'DWELL_TOO_LONG'
  | 'ACC_OFF'
  | 'OFFLINE'
  | 'TRIP_DONE'
  | 'STALE_PLAN'
  | 'ROUTE_REORDERED';

/** Socket: sự kiện gửi tới room vehicles:branch:{id} (và vehicles:all) */
export const VEHICLE_POSITIONS_EVENT = 'vehicle.positions';
export const DELIVERY_TRIP_CHANGED_EVENT = 'delivery_trip.changed';
