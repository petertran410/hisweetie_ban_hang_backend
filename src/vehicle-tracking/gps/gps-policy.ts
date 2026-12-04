import { retryDelayMs } from '../../message-intel/providers/backoff';
import { haversineM } from '../geo';
import {
  GPS_BACKFILL_MIN_GAP_MS,
  GPS_BACKFILL_MIN_MOVE_M,
  GPS_OFFLINE_AFTER_MS,
  GPS_POLL_INTERVAL_MS,
  GPS_RETENTION_DAYS_DEFAULT,
  GPS_STOPPED_SPEED_KMH,
  VNTRACK_LOGIN_COOLDOWN_MS,
  VNTRACK_MAX_LOGINS_PER_DAY_DEFAULT,
  VNTRACK_REFRESH_HOURS,
} from '../vehicle-tracking.constants';
import type { VehicleMotion } from '../vehicle-tracking.types';
import { text } from './vntrack-parse';
import type { VntrackDeviceRecord } from './vntrack.types';

/** Hàm thuần của nguồn GPS (cấu hình env, luật login, chọn nhánh cần poll, trạng thái xe) — có spec */

const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));

/**
 * Env (đọc mỗi lượt): VEHICLE_TRACKING_ENABLED=true mới chạy nền (sandbox / dev luôn false);
 * VNTRACK_CUSTOMER_ID = customerid tài khoản gốc; VNTRACK_MAX_LOGINS_PER_DAY; VEHICLE_GPS_RETENTION_DAYS.
 */
export function gpsConfig(env: NodeJS.ProcessEnv = process.env) {
  const root = Number(env.VNTRACK_CUSTOMER_ID);
  const maxLogins = Number(env.VNTRACK_MAX_LOGINS_PER_DAY);
  const retention = Number(env.VEHICLE_GPS_RETENTION_DAYS);
  return {
    enabled: env.VEHICLE_TRACKING_ENABLED === 'true',
    rootCustomerId: Number.isInteger(root) && root > 0 ? root : null,
    maxLoginsPerDay:
      env.VNTRACK_MAX_LOGINS_PER_DAY && Number.isFinite(maxLogins)
        ? clamp(Math.floor(maxLogins), 0, 100)
        : VNTRACK_MAX_LOGINS_PER_DAY_DEFAULT,
    retentionDays:
      Number.isFinite(retention) && retention > 0
        ? clamp(Math.floor(retention), 1, 3650)
        : GPS_RETENTION_DAYS_DEFAULT,
  };
}

/** Ngày theo giờ VN (YYYY-MM-DD) — đếm số lần login / ngày */
export const vnDay = (d: Date) =>
  new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

export type LoginCounters = {
  lastLoginAt: Date | null;
  loginsDay: string | null;
  loginsToday: number;
};

/** Số lần login hôm nay (sang ngày mới → 0) */
export const loginsTodayOf = (c: LoginCounters, now: Date) =>
  c.loginsDay === vnDay(now) ? c.loginsToday : 0;

/** Được login lại không: cooldown 10' giữa 2 lần + tối đa N lần / ngày (giờ VN) */
export function loginDecision(
  c: LoginCounters,
  now: Date,
  maxPerDay: number,
): { allowed: true } | { allowed: false; reason: string } {
  if (loginsTodayOf(c, now) >= maxPerDay) {
    return {
      allowed: false,
      reason: `Đã đăng nhập VN Track ${maxPerDay} lần hôm nay — chờ dán token tay`,
    };
  }
  if (
    c.lastLoginAt &&
    now.getTime() - c.lastLoginAt.getTime() < VNTRACK_LOGIN_COOLDOWN_MS
  ) {
    const waitMin = Math.ceil(
      (VNTRACK_LOGIN_COOLDOWN_MS - (now.getTime() - c.lastLoginAt.getTime())) /
        60_000,
    );
    return {
      allowed: false,
      reason: `Chờ ${waitMin} phút nữa mới được đăng nhập lại VN Track`,
    };
  }
  return { allowed: true };
}

/** Bộ đếm sau 1 lần login (thành công hay không đều tính — tránh login dồn dập) */
export function countLogin(c: LoginCounters, now: Date): LoginCounters {
  return {
    lastLoginAt: now,
    loginsDay: vnDay(now),
    loginsToday: loginsTodayOf(c, now) + 1,
  };
}

const VN_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

/** Các mốc làm mới (giờ VN) của hôm qua / hôm nay / ngày mai, tăng dần */
function refreshSlots(now: Date, hours = VNTRACK_REFRESH_HOURS): number[] {
  const dayStart =
    Math.floor((now.getTime() + VN_OFFSET_MS) / DAY_MS) * DAY_MS - VN_OFFSET_MS;
  const sorted = [...hours].sort((a, b) => a - b);
  return [-1, 0, 1].flatMap((d) =>
    sorted.map((h) => dayStart + d * DAY_MS + h * 3_600_000),
  );
}

/** Mốc làm mới gần nhất đã qua (≤ now) */
export const lastRefreshSlot = (now: Date, hours = VNTRACK_REFRESH_HOURS) =>
  new Date(
    refreshSlots(now, hours)
      .filter((t) => t <= now.getTime())
      .at(-1)!,
  );

/** Mốc làm mới kế tiếp (> now) */
export const nextRefreshSlot = (now: Date, hours = VNTRACK_REFRESH_HOURS) =>
  new Date(refreshSlots(now, hours).find((t) => t > now.getTime())!);

/**
 * Tới hạn làm mới token định kỳ: token lấy trước mốc gần nhất và chưa thử đăng nhập từ mốc đó
 * (mỗi mốc thử 1 lần — lỗi thì chờ mốc sau; token chết giữa chừng vẫn đăng nhập theo luồng token chết).
 */
export function refreshDue(
  c: { tokenAt: Date | null; lastLoginAt: Date | null },
  now: Date,
  hours = VNTRACK_REFRESH_HOURS,
): boolean {
  const slot = lastRefreshSlot(now, hours).getTime();
  return (
    (!c.tokenAt || c.tokenAt.getTime() < slot) &&
    (!c.lastLoginAt || c.lastLoginAt.getTime() < slot)
  );
}

/** Lỗi mạng / 5xx liên tiếp → chờ trước lượt poll sau (backoff message-intel, trần 5 phút) */
export const pollBackoffMs = (
  failures: number,
  retryAfterMs: number | null = null,
  random = Math.random,
) => Math.min(5 * 60_000, retryDelayMs(failures, retryAfterMs, random));

/** Nhánh VN Track lưu trong vehicle_tracking_runtime.customer_tree */
export interface StoredCustomerNode {
  customerId: number;
  name: string;
  deviceCount: number;
  /** Thiết bị của nhánh (lần lấy danh sách thiết bị gần nhất); thiếu = chưa lấy */
  devices?: { imei: string; deviceName: string }[];
}

export function readStoredTree(json: unknown): StoredCustomerNode[] {
  if (!Array.isArray(json)) return [];
  const out: StoredCustomerNode[] = [];
  for (const n of json) {
    if (!n || typeof n !== 'object') continue;
    const o = n as Record<string, unknown>;
    const id = Number(o.customerId);
    if (!Number.isInteger(id)) continue;
    out.push({
      customerId: id,
      name: text(o.name, String(id)),
      deviceCount: Number(o.deviceCount) || 0,
      devices: Array.isArray(o.devices)
        ? (o.devices as Record<string, unknown>[])
            .filter((d) => d && typeof d.imei === 'string')
            .map((d) => ({
              imei: text(d.imei),
              deviceName: text(d.deviceName),
            }))
        : undefined,
    });
  }
  return out;
}

/**
 * Nhánh cần poll (§2.4): chỉ nhánh có thiết bị đã gán xe POS. Vị trí của IMEI biết qua danh sách thiết bị
 * trong cây (tải mới ở tab Cấu hình), không có mới dùng vehicle_gps_states.vntrack_customer_id — thiết bị bị chuyển
 * nhánh trên VN Track thì state còn ghi nhánh cũ (poll nhánh cũ không còn trả IMEI đó → xe "mất tín hiệu").
 * Có IMEI chưa rõ nhánh → poll mọi nhánh cho tới khi thấy (vài call, chỉ lúc mới gán).
 */
export function customersToPoll(
  assignedImeis: string[],
  tree: StoredCustomerNode[],
  stateCustomerByImei: Map<string, number>,
): { customerIds: number[]; unlocated: string[] } {
  const treeIds = new Set(tree.map((n) => n.customerId));
  const byImei = new Map<string, number>();
  for (const n of tree)
    for (const d of n.devices ?? []) byImei.set(d.imei, n.customerId);
  const ids = new Set<number>();
  const unlocated: string[] = [];
  for (const imei of assignedImeis) {
    const id = byImei.get(imei) ?? stateCustomerByImei.get(imei);
    if (id !== undefined && (treeIds.size === 0 || treeIds.has(id)))
      ids.add(id);
    else unlocated.push(imei);
  }
  if (unlocated.length) for (const id of treeIds) ids.add(id);
  return { customerIds: [...ids].sort((a, b) => a - b), unlocated };
}

/** Gộp record nhiều nhánh theo imei, giữ bản gpsTime mới nhất; chỉ IMEI đã gán */
export function mergeByImei(
  records: VntrackDeviceRecord[],
  assigned: Set<string>,
): VntrackDeviceRecord[] {
  const best = new Map<string, VntrackDeviceRecord>();
  for (const r of records) {
    if (!assigned.has(r.imei)) continue;
    const cur = best.get(r.imei);
    if (!cur || r.gpsTime > cur.gpsTime) best.set(r.imei, r);
  }
  return [...best.values()];
}

/**
 * Trạng thái hiển thị: tắt máy (accStatus=0) → acc_off; còn lại (nổ máy hoặc thiết bị không báo ACC) mà
 * hearttime (thiếu thì gpstime) cũ hơn 15' → offline; tốc độ ≥ 5 km/h → moving; còn lại stopped.
 */
export function motionOf(
  s: {
    accStatus: number | null;
    speed: number;
    gpsTime: Date;
    heartTime: Date | null;
  },
  now: Date,
): VehicleMotion {
  if (s.accStatus === 0) return 'acc_off';
  const last = s.heartTime ?? s.gpsTime;
  if (now.getTime() - last.getTime() > GPS_OFFLINE_AFTER_MS) return 'offline';
  return s.speed >= GPS_STOPPED_SPEED_KMH ? 'moving' : 'stopped';
}

type GapPoint = { lat: number; lng: number; gpsTime: Date };

/**
 * 2 điểm GPS liên tiếp của 1 thiết bị là đoạn thiếu cần bù (playback): cách nhau ≥ 3' (≤ `maxGapMs`) và xe dời
 * ≥ 300 m. Đứng yên thì thiết bị không gửi điểm mới (khoảng trống bình thường, không bù).
 */
export function isBackfillGap(
  prev: GapPoint,
  cur: GapPoint,
  maxGapMs = Infinity,
): boolean {
  const gap = cur.gpsTime.getTime() - prev.gpsTime.getTime();
  return (
    gap >= GPS_BACKFILL_MIN_GAP_MS &&
    gap <= maxGapMs &&
    haversineM(prev, cur) >= GPS_BACKFILL_MIN_MOVE_M
  );
}

/** Các đoạn thiếu trong chuỗi tick (tăng dần theo giờ) của 1 thiết bị */
export function findBackfillGaps(
  ticks: GapPoint[],
  maxGapMs = Infinity,
): { from: Date; to: Date }[] {
  const gaps: { from: Date; to: Date }[] = [];
  for (let i = 1; i < ticks.length; i++) {
    if (isBackfillGap(ticks[i - 1], ticks[i], maxGapMs))
      gaps.push({ from: ticks[i - 1].gpsTime, to: ticks[i].gpsTime });
  }
  return gaps;
}

/**
 * Điểm vừa bù → các lượt gọi tracker giả lập vòng poll: mỗi điểm 1 lượt (now = giờ điểm); điểm sau cách
 * ≥ 2 chu kỳ poll (xe đứng ở đó) thì thêm 1 lượt cùng vị trí ngay trước điểm sau — tracker cần ≥ 2 tick đứng
 * trong geofence mới tính là đã tới. `nextAt` = giờ điểm GPS kế tiếp sau đoạn bù.
 */
export function backfillTrackerCalls<T extends { gpsTime: Date }>(
  points: T[],
  nextAt: Date,
): { point: T; now: Date }[] {
  const calls: { point: T; now: Date }[] = [];
  points.forEach((point, i) => {
    const t = point.gpsTime.getTime();
    const next = (points[i + 1]?.gpsTime ?? nextAt).getTime();
    calls.push({ point, now: new Date(t) });
    if (next - t >= 2 * GPS_POLL_INTERVAL_MS)
      calls.push({ point, now: new Date(next - GPS_POLL_INTERVAL_MS) });
  });
  return calls;
}
