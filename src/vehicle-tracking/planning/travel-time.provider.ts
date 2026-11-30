import { DEFAULT_PEAK_FACTORS } from '../vehicle-tracking.constants';
import type { LatLng } from '../vehicle-tracking.types';
import { isCoreArea } from './area';

/** Hệ số giờ cao điểm: khung giờ VN [from, to) × nội thành cũ (core) / ngoại thành (outer) */
export type PeakFactor = (typeof DEFAULT_PEAK_FACTORS)[number];

const VN_OFFSET_MIN = 7 * 60;
const DAY_MIN = 24 * 60;

const toMinutes = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
};

/** Phút trong ngày theo giờ VN (UTC+7, không có giờ mùa hè) */
export function vnMinuteOfDay(ms: number): number {
  const m = (ms / 60_000 + VN_OFFSET_MIN) % DAY_MIN;
  return m < 0 ? m + DAY_MIN : m;
}

/** `vehicle_tracking_runtime.peak_factors` (cùng shape DEFAULT_PEAK_FACTORS); sai shape / rỗng → mặc định */
export function loadPeakFactors(raw: unknown): PeakFactor[] {
  if (!Array.isArray(raw) || !raw.length) return DEFAULT_PEAK_FACTORS;
  const ok = raw.every((item: unknown) => {
    if (!item || typeof item !== 'object') return false;
    const f = item as Record<string, unknown>;
    return (
      typeof f.from === 'string' &&
      typeof f.to === 'string' &&
      Number.isFinite(toMinutes(f.from)) &&
      Number.isFinite(toMinutes(f.to)) &&
      typeof f.core === 'number' &&
      f.core > 0 &&
      typeof f.outer === 'number' &&
      f.outer > 0
    );
  });
  return ok ? (raw as PeakFactor[]) : DEFAULT_PEAK_FACTORS;
}

/** Hệ số tại thời điểm `ms` (ngoài mọi khung → 1) */
export function peakFactorAt(
  ms: number,
  core: boolean,
  factors: PeakFactor[] = DEFAULT_PEAK_FACTORS,
): number {
  const minute = vnMinuteOfDay(ms);
  for (const f of factors) {
    const from = toMinutes(f.from);
    const to = toMinutes(f.to);
    const inside =
      from <= to
        ? minute >= from && minute < to
        : minute >= from || minute < to;
    if (inside) return core ? f.core : f.outer;
  }
  return 1;
}

/**
 * Thời gian chặng có hệ số giờ (giây). Tốc độ = tốc độ TrackAsia / hệ số tại từng thời điểm, tích phân
 * qua các mốc khung giờ → xuất phát muộn hơn không bao giờ tới sớm hơn (FIFO), nên bộ giải chính xác
 * vẫn đúng. Trong 1 khung giờ = thời gian TrackAsia × hệ số.
 */
export function adjustedDurationS(
  baseS: number,
  departMs: number,
  core: boolean,
  factors: PeakFactor[] = DEFAULT_PEAK_FACTORS,
): number {
  if (!(baseS > 0)) return 0;
  const bounds = [
    ...new Set(factors.flatMap((f) => [toMinutes(f.from), toMinutes(f.to)])),
  ]
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (!bounds.length) return baseS;
  let t = departMs;
  let remaining = baseS;
  for (let guard = 0; remaining > 1e-9 && guard < 10_000; guard++) {
    const f = peakFactorAt(t, core, factors);
    const minute = vnMinuteOfDay(t);
    const next = bounds.find((b) => b > minute + 1e-9) ?? bounds[0] + DAY_MIN;
    const windowS = (next - minute) * 60;
    const progress = windowS / f;
    if (remaining <= progress) {
      t += remaining * f * 1000;
      remaining = 0;
    } else {
      remaining -= progress;
      t += windowS * 1000;
    }
  }
  return (t - departMs) / 1000;
}

/** Thời gian / quãng đường chặng i → j khi xuất phát lúc `departAtMs` */
export interface TravelTimeProvider {
  travel(
    from: number,
    to: number,
    departAtMs: number,
  ): { durationS: number; distanceM: number };
}

/**
 * Bản hiện thực tạm (chưa có traffic từ TrackAsia): ma trận TrackAsia × hệ số giờ cao điểm,
 * khu vực theo điểm đi (`isCoreArea` theo toạ độ).
 */
export class MatrixTravelTimeProvider implements TravelTimeProvider {
  private readonly core: boolean[];

  constructor(
    private readonly matrix: { durations: number[][]; distances: number[][] },
    points: LatLng[],
    private readonly factors: PeakFactor[] = DEFAULT_PEAK_FACTORS,
  ) {
    this.core = points.map((p) => isCoreArea({ lat: p.lat, lng: p.lng }));
  }

  travel(from: number, to: number, departAtMs: number) {
    if (from === to) return { durationS: 0, distanceM: 0 };
    return {
      durationS: adjustedDurationS(
        this.matrix.durations[from][to],
        departAtMs,
        this.core[from],
        this.factors,
      ),
      distanceM: this.matrix.distances[from][to],
    };
  }
}
