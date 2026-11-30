import { Injectable, Logger } from '@nestjs/common';
import { parseRetryAfter } from '../../message-intel/providers/backoff';
import { decodePolyline, haversineM } from '../geo';
import {
  DIRECTIONS_MODE_BY_PROFILE,
  TRACKASIA_TIMEOUT_MS,
} from '../vehicle-tracking.constants';
import type { LatLng, RoutingProfile } from '../vehicle-tracking.types';

const MATRIX_URL = 'https://maps.track-asia.com/distance-matrix/v1';
const DIRECTIONS_URL = 'https://maps.track-asia.com/route/v2/directions/json';
const VRP_URL = 'https://maps.track-asia.com/api/v1/vrp';
/** Key demo công khai — KHÔNG dùng cho routing (docs: chỉ để thử) */
const PUBLIC_KEY = 'public_key';
/** Đo 29/11: 20 waypoints chạy, 25 → MAX_WAYPOINTS_EXCEEDED. Vượt thì chia đoạn và ghép polyline */
export const DIRECTIONS_MAX_WAYPOINTS = 20;
const MAX_RETRIES = 2;
const RETRY_BASE_MS = 500;
const RETRY_CAP_MS = 5_000;
/** Cặp điểm TrackAsia không tìm được đường: ước lượng theo đường chim bay */
const FALLBACK_SPEED_MPS = 25 / 3.6;
const FALLBACK_DETOUR = 1.3;

/** Key server: TRACKASIA_API_KEY, rồi NEXT_PUBLIC_TRACKASIA_API_KEY; không có → null (không dùng public_key) */
export function trackasiaKey(): string | null {
  for (const v of [
    process.env.TRACKASIA_API_KEY,
    process.env.NEXT_PUBLIC_TRACKASIA_API_KEY,
  ]) {
    const key = (v ?? '').trim();
    if (key && key !== PUBLIC_KEY) return key;
  }
  return null;
}

/** Lỗi routing — message không chứa URL / key */
export class TrackAsiaRoutingError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'TrackAsiaRoutingError';
  }
}

export interface RoutingMatrix {
  /** giây */
  durations: number[][];
  /** mét */
  distances: number[][];
}

export interface DirectionsResult {
  /** Google encoded polyline (precision 5) của cả tuyến */
  polyline: string;
  legs: { distanceM: number; durationS: number }[];
}

/** Mã hoá polyline Google (precision 5) — ghép tuyến khi phải chia Directions */
export function encodePolyline(points: LatLng[], precision = 5): string {
  const factor = 10 ** precision;
  let out = '';
  let prevLat = 0;
  let prevLng = 0;
  const enc = (v: number) => {
    let x = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (x >= 0x20) {
      s += String.fromCharCode((0x20 | (x & 0x1f)) + 63);
      x >>= 5;
    }
    return s + String.fromCharCode(x + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * factor);
    const lng = Math.round(p.lng * factor);
    out += enc(lat - prevLat) + enc(lng - prevLng);
    prevLat = lat;
    prevLng = lng;
  }
  return out;
}

/** Chia dãy điểm thành các đoạn ≤ maxWaypoints điểm giữa, đoạn sau bắt đầu ở điểm cuối đoạn trước */
export function chunkRoute<T>(points: T[], maxWaypoints: number): T[][] {
  const size = maxWaypoints + 2;
  if (points.length <= size) return [points];
  const out: T[][] = [];
  for (let i = 0; i < points.length - 1; i += size - 1)
    out.push(points.slice(i, Math.min(points.length, i + size)));
  return out;
}

const fmt = (v: number) => v.toFixed(6);

/** Body Distance Matrix v1 (phần dùng tới) */
interface MatrixBody {
  code?: string;
  message?: string;
  durations?: (number | null)[][];
  distances?: (number | null)[][];
}

/** Body Directions v2 (phần dùng tới; cùng chuẩn Google Directions) */
interface DirectionsBody {
  status?: string;
  error_message?: string;
  routes?: {
    overview_polyline?: string | { points?: string };
    legs?: { distance?: { value?: number }; duration?: { value?: number } }[];
  }[];
}

/** Body VRP v1 (VROOM; phần dùng tới) */
interface VrpBody {
  code?: number;
  error?: string;
  unassigned?: { id?: number }[];
  routes?: { steps?: { type?: string; id?: number; job?: number }[] }[];
}

/**
 * Client routing TrackAsia (plan v3.1 §4.6): Distance Matrix v1 + Directions v2 + VRP v1.
 * fetch + timeout, thử lại khi 429 / 5xx / lỗi mạng; không log URL (chứa key).
 */
@Injectable()
export class TrackAsiaRoutingClient {
  private readonly logger = new Logger(TrackAsiaRoutingClient.name);
  /** Tách ra để test thay được */
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  get configured() {
    return !!trackasiaKey();
  }

  /** Ma trận thời gian + quãng đường; sources / destinations là chỉ số trong `points` (mặc định tất cả) */
  async matrix(
    profile: RoutingProfile,
    points: LatLng[],
    opts: { sources?: number[]; destinations?: number[] } = {},
  ): Promise<RoutingMatrix> {
    const key = this.requireKey();
    if (points.length < 2)
      throw new TrackAsiaRoutingError('Ma trận cần ít nhất 2 điểm');
    const coords = points.map((p) => `${fmt(p.lng)},${fmt(p.lat)}`).join(';');
    const query = ['annotations=duration,distance'];
    if (opts.sources) query.push(`sources=${opts.sources.join(';')}`);
    if (opts.destinations)
      query.push(`destinations=${opts.destinations.join(';')}`);
    query.push(`key=${encodeURIComponent(key)}`);
    const body = (await this.requestJson(
      `${MATRIX_URL}/${profile}/${coords}?${query.join('&')}`,
      'Distance Matrix',
    )) as MatrixBody | null;
    if (body?.code !== 'Ok' || !Array.isArray(body.durations))
      throw new TrackAsiaRoutingError(
        `TrackAsia Distance Matrix lỗi: ${body?.code ?? 'không có dữ liệu'}${body?.message ? ` (${body.message})` : ''}`,
        body?.code,
      );
    const src = opts.sources ?? points.map((_, i) => i);
    const dst = opts.destinations ?? points.map((_, i) => i);
    const durations: number[][] = [];
    const distances: number[][] = [];
    for (const [r, si] of src.entries()) {
      durations.push([]);
      distances.push([]);
      for (const [c, di] of dst.entries()) {
        const dur = body.durations?.[r]?.[c];
        const dist = body.distances?.[r]?.[c];
        if (typeof dur === 'number' && typeof dist === 'number') {
          durations[r].push(dur);
          distances[r].push(dist);
        } else {
          // Không có đường: đường chim bay × hệ số vòng, tốc độ dự phòng
          const crow = haversineM(points[si], points[di]) * FALLBACK_DETOUR;
          durations[r].push(si === di ? 0 : crow / FALLBACK_SPEED_MPS);
          distances[r].push(si === di ? 0 : crow);
        }
      }
    }
    return { durations, distances };
  }

  /**
   * Thứ tự tối ưu 1 xe bằng VRP v1 trên ma trận truyền vào (nút 0 = kho: xuất phát và quay về; nút 1..n = điểm giao,
   * `serviceS[i - 1]` = thời gian dừng). Trả thứ tự chỉ số 1..n; VRP báo lỗi / bỏ sót điểm → TrackAsiaRoutingError.
   */
  async vrpOrder(
    profile: RoutingProfile,
    matrix: RoutingMatrix,
    serviceS: number[],
  ): Promise<number[]> {
    const key = this.requireKey();
    const n = serviceS.length;
    const int = (m: number[][]) => m.map((r) => r.map((v) => Math.round(v)));
    const body = (await this.requestJson(
      `${VRP_URL}?key=${encodeURIComponent(key)}`,
      'VRP',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jobs: serviceS.map((service, i) => ({
            id: i + 1,
            location_index: i + 1,
            service: Math.round(service),
          })),
          vehicles: [{ id: 1, profile, start_index: 0, end_index: 0 }],
          matrices: {
            [profile]: {
              durations: int(matrix.durations),
              distances: int(matrix.distances),
            },
          },
        }),
      },
    )) as VrpBody | null;
    if (body?.code !== 0)
      throw new TrackAsiaRoutingError(
        `TrackAsia VRP lỗi: ${body?.error ?? `code ${body?.code ?? 'không có dữ liệu'}`}`,
        `VRP_${body?.code ?? 'EMPTY'}`,
      );
    const order = (body.routes?.[0]?.steps ?? [])
      .filter((st) => st.type === 'job')
      .map((st) => Number(st.id ?? st.job));
    const complete =
      order.length === n &&
      new Set(order).size === n &&
      order.every((i) => i >= 1 && i <= n);
    if (!complete || body.unassigned?.length)
      throw new TrackAsiaRoutingError(
        `TrackAsia VRP không xếp đủ ${n} điểm (xếp ${order.length}, bỏ sót ${body.unassigned?.length ?? 0})`,
        'VRP_INCOMPLETE',
      );
    return order;
  }

  /** Chỉ đường theo đúng thứ tự `points` (điểm đầu → waypoints → điểm cuối) */
  async directions(
    profile: RoutingProfile,
    points: LatLng[],
  ): Promise<DirectionsResult> {
    if (points.length < 2)
      throw new TrackAsiaRoutingError('Chỉ đường cần ít nhất 2 điểm');
    return this.directionsChunked(profile, points, DIRECTIONS_MAX_WAYPOINTS);
  }

  private async directionsChunked(
    profile: RoutingProfile,
    points: LatLng[],
    maxWaypoints: number,
  ): Promise<DirectionsResult> {
    const parts: DirectionsResult[] = [];
    for (const chunk of chunkRoute(points, maxWaypoints)) {
      try {
        parts.push(await this.directionsOnce(profile, chunk));
      } catch (error) {
        // Giới hạn waypoint thấp hơn mức đo được (theo profile / gói) → chia nhỏ hơn
        if (
          error instanceof TrackAsiaRoutingError &&
          error.code === 'MAX_WAYPOINTS_EXCEEDED' &&
          maxWaypoints > 1
        ) {
          parts.push(
            await this.directionsChunked(
              profile,
              chunk,
              Math.floor(maxWaypoints / 2),
            ),
          );
          continue;
        }
        throw error;
      }
    }
    if (parts.length === 1) return parts[0];
    const line: LatLng[] = [];
    for (const p of parts) {
      const pts = decodePolyline(p.polyline);
      line.push(...(line.length ? pts.slice(1) : pts));
    }
    return {
      polyline: encodePolyline(line),
      legs: parts.flatMap((p) => p.legs),
    };
  }

  private async directionsOnce(
    profile: RoutingProfile,
    points: LatLng[],
  ): Promise<DirectionsResult> {
    const key = this.requireKey();
    const ll = (p: LatLng) => `${fmt(p.lat)},${fmt(p.lng)}`;
    const params = new URLSearchParams({
      origin: ll(points[0]),
      destination: ll(points[points.length - 1]),
      mode: DIRECTIONS_MODE_BY_PROFILE[profile],
      key,
    });
    if (points.length > 2)
      params.set('waypoints', points.slice(1, -1).map(ll).join('|'));
    const body = (await this.requestJson(
      `${DIRECTIONS_URL}?${params.toString()}`,
      'Directions',
    )) as DirectionsBody | null;
    const route = body?.routes?.[0];
    if (body?.status !== 'OK' || !route)
      throw new TrackAsiaRoutingError(
        `TrackAsia Directions lỗi: ${body?.status ?? 'không có dữ liệu'}${body?.error_message ? ` (${body.error_message})` : ''}`,
        body?.status,
      );
    const legs = (route.legs ?? []).map((l) => ({
      distanceM: Number(l?.distance?.value ?? 0),
      durationS: Number(l?.duration?.value ?? 0),
    }));
    if (legs.length !== points.length - 1)
      throw new TrackAsiaRoutingError(
        `TrackAsia Directions trả ${legs.length} chặng, cần ${points.length - 1}`,
      );
    const poly = route.overview_polyline;
    const polyline = typeof poly === 'string' ? poly : (poly?.points ?? '');
    return { polyline, legs };
  }

  private requireKey() {
    const key = trackasiaKey();
    if (!key)
      throw new TrackAsiaRoutingError(
        'Chưa cấu hình TRACKASIA_API_KEY cho routing',
        'NO_KEY',
      );
    return key;
  }

  /** Gọi JSON (mặc định GET), thử lại khi 429 / 5xx / lỗi mạng; lỗi khác ném ngay. Không đưa URL vào log / lỗi */
  private async requestJson(
    url: string,
    label: string,
    init: RequestInit = {},
  ): Promise<unknown> {
    let lastError = '';
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      let retryAfter: number | null = null;
      try {
        const res = await fetch(url, {
          ...init,
          signal: AbortSignal.timeout(TRACKASIA_TIMEOUT_MS),
        });
        if (res.ok) return (await res.json()) as unknown;
        lastError = `HTTP ${res.status}`;
        if (res.status !== 429 && res.status < 500) {
          // 4xx: body thường có code / message (vd InvalidQuery) — trả để caller báo lỗi rõ
          const body = (await res.json().catch(() => null)) as unknown;
          if (body && typeof body === 'object') return body;
          throw new TrackAsiaRoutingError(
            `TrackAsia ${label} lỗi: ${lastError}`,
            String(res.status),
          );
        }
        retryAfter = parseRetryAfter(
          Object.fromEntries(res.headers?.entries?.() ?? []),
        );
      } catch (error) {
        if (error instanceof TrackAsiaRoutingError) throw error;
        const cause = (error as { cause?: { message?: string } }).cause
          ?.message;
        lastError = `${(error as Error).name ?? 'Error'}: ${(error as Error).message}${cause ? ` (${cause})` : ''}`;
      }
      if (attempt < MAX_RETRIES) {
        const wait = Math.min(
          RETRY_CAP_MS,
          retryAfter ?? RETRY_BASE_MS * 2 ** attempt,
        );
        this.logger.warn(
          `TrackAsia ${label} lỗi (${lastError}), thử lại sau ${wait}ms`,
        );
        await this.sleep(wait);
      }
    }
    throw new TrackAsiaRoutingError(
      `TrackAsia ${label} lỗi: ${lastError}`,
      'UNAVAILABLE',
    );
  }
}
