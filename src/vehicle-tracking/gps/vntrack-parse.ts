import {
  VntrackCustomerNode,
  VntrackDeviceRecord,
  VntrackError,
  VntrackPlaybackPoint,
} from './vntrack.types';

/**
 * errorcode token hết hạn / sai: app web gốc (app.js, interceptor response) đăng xuất khi gặp 10002 / 10003 / 10015.
 * Chưa quan sát trực tiếp body lỗi — lấy từ mã nguồn app gốc.
 */
export const VNTRACK_AUTH_ERROR_CODES = new Set(['10002', '10003', '10015']);

/** Chuỗi / số → chuỗi; kiểu khác → fallback */
export function text(v: unknown, fallback = ''): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v) : fallback;
}

const JSONP_RE = /^\s*[\w$.]+\s*\(([\s\S]*)\)\s*;?\s*$/;

/** Body JSONP (`jsonp123({...})`) hoặc JSON thuần → object; errorcode khác 0 → VntrackError */
export function parseVntrackBody(payload: string): Record<string, unknown> {
  const trimmed = payload.trim();
  const json = JSONP_RE.exec(trimmed)?.[1] ?? trimmed;
  let body: unknown;
  try {
    body = JSON.parse(json);
  } catch {
    throw new VntrackError('parse', 'VN Track trả dữ liệu không đọc được');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const kind = Array.isArray(body)
      ? 'array'
      : body === null
        ? 'null'
        : typeof body;
    throw new VntrackError(
      'parse',
      `VN Track trả dữ liệu không đúng dạng (${kind})`,
    );
  }
  const obj = body as Record<string, unknown>;
  const c = text(obj.errorcode, '0');
  if (c !== '0') {
    if (VNTRACK_AUTH_ERROR_CODES.has(c)) {
      throw new VntrackError(
        'auth',
        `Token VN Track hết hạn / không hợp lệ (errorcode ${c})`,
        c,
      );
    }
    throw new VntrackError('api', `VN Track báo lỗi errorcode ${c}`, c);
  }
  return obj;
}

/**
 * Body chỉ có `{"errorcode":0}` (không `record` / `records`) = VN Track trả rỗng — quan sát 29/11 khi request
 * thiếu header trình duyệt (Referer / User-Agent). Coi là lỗi, không coi là "0 thiết bị".
 */
export function requireData(
  body: Record<string, unknown>,
  key: 'record' | 'records',
): Record<string, unknown> {
  if (body[key] === undefined || body[key] === null) {
    throw new VntrackError(
      'api',
      `VN Track trả rỗng (thiếu ${key}) — request bị từ chối ngầm`,
    );
  }
  return body;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Mốc ms (VN Track) → Date; 0 / thiếu → null */
const msDate = (v: unknown): Date | null => {
  const n = num(v);
  return n && n > 0 ? new Date(n) : null;
};

export type DeviceInfo = { imei: string; deviceName: string };

/**
 * Chuẩn hoá 1 record thiết bị (§3.1). `monitor` không trả imei / devicename (chỉ deviceid) → tra `info`
 * lấy từ customerDeviceAndGpsone. Thiếu imei / toạ độ / gpstime → null (bỏ qua).
 */
export function normalizeDeviceRecord(
  raw: Record<string, unknown>,
  customerId: number,
  info?: DeviceInfo,
): VntrackDeviceRecord | null {
  const deviceId = num(raw.deviceid);
  const imei = text(raw.imei, info?.imei ?? '').trim();
  const lat = num(raw.lat);
  const lng = num(raw.lng);
  const gpsTime = msDate(raw.gpstime);
  if (deviceId === null || !imei || lat === null || lng === null || !gpsTime)
    return null;
  if (lat === 0 && lng === 0) return null;
  const acc = num(raw.accstatus);
  return {
    deviceId,
    imei,
    deviceName: text(raw.devicename, info?.deviceName ?? '').trim(),
    customerId,
    lat,
    lng,
    speed: Math.max(0, num(raw.speed) ?? 0),
    course: Math.round(num(raw.course) ?? 0),
    accStatus: acc === 0 || acc === 1 ? acc : null,
    gpsTime,
    heartTime: msDate(raw.hearttime),
    odometer: num(raw.odometer),
    raw,
  };
}

/** `records` của LocationService → danh sách đã chuẩn hoá */
export function parseDeviceRecords(
  body: Record<string, unknown>,
  customerId: number,
  infoByDeviceId?: Map<number, DeviceInfo>,
): VntrackDeviceRecord[] {
  const records = Array.isArray(body.records) ? body.records : [];
  const out: VntrackDeviceRecord[] = [];
  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    const raw = r as Record<string, unknown>;
    const info = infoByDeviceId?.get(Number(raw.deviceid));
    const rec = normalizeDeviceRecord(raw, customerId, info);
    if (rec) out.push(rec);
  }
  return out;
}

/** treeCustomerDetail → nút gốc (tên, số thiết bị riêng, có nhánh con) */
export function parseCustomerDetail(
  body: Record<string, unknown>,
  customerId: number,
): VntrackCustomerNode {
  const r = (body.record ?? {}) as Record<string, unknown>;
  return {
    customerId: num(r.id) ?? num(r.customerid) ?? customerId,
    name: text(r.name, String(customerId)),
    deviceCount: num(r.ownnum) ?? 0,
    parentId: null,
    hasChild: r.hadchild === true,
  };
}

/** treecustomer (puretree=1) → các nhánh con trực tiếp */
export function parseCustomerChildren(
  body: Record<string, unknown>,
  parentId: number,
): VntrackCustomerNode[] {
  const list = Array.isArray(body.record) ? body.record : [];
  const out: VntrackCustomerNode[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = num(r.id);
    if (id === null) continue;
    out.push({
      customerId: id,
      name: text(r.name, String(id)),
      deviceCount: num(r.ownnum) ?? 0,
      parentId: num(r.pid) ?? parentId,
      hasChild: r.hadchild === true,
    });
  }
  return out;
}

/**
 * gpstime của playback: mốc ms (app gốc dùng làm begintime trang sau); phòng khi là giây hoặc chuỗi
 * "YYYY-MM-DD HH:mm:ss" (request gửi timezone=0 → hiểu là UTC)
 */
function playbackTime(v: string): Date | null {
  const s = v.trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (!n) return null;
    return new Date(n < 1e12 ? n * 1000 : n);
  }
  const ms = Date.parse(
    `${s.replace(' ', 'T')}${/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z'}`,
  );
  return Number.isFinite(ms) ? new Date(ms) : null;
}

/**
 * `record` của playback: chuỗi "lng,lat,gpstime,speed,course;…" → điểm hợp lệ (bỏ điểm thiếu / sai toạ độ /
 * sai giờ). `count` = số mục thô (kể cả mục bỏ) — dùng xét trang cuối (< PLAYBACK_PAGE_SIZE).
 * Phòng ngược thứ tự lat/lng: ở VN kinh độ > 90 nên số nào > 90 là kinh độ.
 */
export function parsePlaybackRecord(record: unknown): {
  points: VntrackPlaybackPoint[];
  count: number;
} {
  if (typeof record !== 'string' || !record.trim())
    return { points: [], count: 0 };
  const items = record.split(';').filter((x) => x.trim());
  const points: VntrackPlaybackPoint[] = [];
  for (const item of items) {
    const p = item.split(',');
    if (p.length < 3) continue;
    let lng = num(p[0]);
    let lat = num(p[1]);
    if (lng === null || lat === null) continue;
    if (Math.abs(lng) <= 90 && Math.abs(lat) > 90) [lat, lng] = [lng, lat];
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0))
      continue;
    const gpsTime = playbackTime(p[2]);
    if (!gpsTime) continue;
    points.push({
      lat,
      lng,
      gpsTime,
      speed: num(p[3]) ?? 0,
      course: num(p[4]) ?? 0,
    });
  }
  return { points, count: items.length };
}
