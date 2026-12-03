/** Kiểu dữ liệu nguồn GPS VN Track (plan v3.1 §2, api-inventory §3.1) */

/** 1 thiết bị GPS đã chuẩn hoá từ record VN Track (monitor / customerDeviceAndGpsone) */
export interface VntrackDeviceRecord {
  deviceId: number;
  imei: string;
  deviceName: string;
  /** customerid VN Track của nhánh chứa thiết bị */
  customerId: number;
  lat: number;
  lng: number;
  /** km/h */
  speed: number;
  course: number;
  /** 0 = tắt máy, 1 = nổ máy, null = thiết bị không báo (VN Track trả -1) */
  accStatus: number | null;
  gpsTime: Date;
  heartTime: Date | null;
  odometer: number | null;
  /** Record gốc (lưu vehicle_gps_states.raw, không gửi trình duyệt) */
  raw: Record<string, unknown>;
}

/** 1 điểm lịch sử hành trình (LocationService?method=playback) */
export interface VntrackPlaybackPoint {
  lat: number;
  lng: number;
  gpsTime: Date;
  /** km/h */
  speed: number;
  course: number;
}

/** 1 tài khoản (nhánh) trong cây VN Track */
export interface VntrackCustomerNode {
  customerId: number;
  name: string;
  /** Số thiết bị của riêng nhánh (ownnum) */
  deviceCount: number;
  parentId: number | null;
  hasChild: boolean;
}

/**
 * auth: token hết hạn / sai (errorcode 10002 / 10003 / 10015 — app gốc đăng xuất khi gặp các mã này)
 * network: lỗi mạng / timeout; http: HTTP != 2xx; api: errorcode khác 0; parse: body không đọc được
 */
export type VntrackErrorKind = 'auth' | 'network' | 'http' | 'api' | 'parse';

export class VntrackError extends Error {
  constructor(
    readonly kind: VntrackErrorKind,
    message: string,
    readonly code: string | null = null,
    /** Retry-After (ms) khi VN Track gửi, cho backoff */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'VntrackError';
  }
}

/**
 * Nguồn vị trí xe (plan v3.1 §2: "interface VehiclePositionSource"). Hiện chỉ có VN Track (session token);
 * đổi nhà cung cấp chỉ cần hiện thực lại interface này.
 */
export interface VehiclePositionSource {
  /** Cây tài khoản: gốc + mọi nhánh con */
  fetchCustomerTree(
    token: string,
    rootCustomerId: number,
  ): Promise<VntrackCustomerNode[]>;
  /** Danh sách thiết bị (kèm vị trí) của 1 nhánh — customerDeviceAndGpsone */
  fetchDevices(
    token: string,
    customerId: number,
  ): Promise<VntrackDeviceRecord[]>;
  /** Vị trí mới nhất của 1 nhánh — monitor (poll 10s) */
  fetchPositions(
    token: string,
    customerId: number,
  ): Promise<VntrackDeviceRecord[]>;
  /** Lịch sử hành trình 1 thiết bị trong [begin, end] — playback (bù đoạn thiếu) */
  fetchPlayback(
    token: string,
    deviceId: number,
    begin: Date,
    end: Date,
  ): Promise<VntrackPlaybackPoint[]>;
}

export const VEHICLE_POSITION_SOURCE = Symbol('VEHICLE_POSITION_SOURCE');
