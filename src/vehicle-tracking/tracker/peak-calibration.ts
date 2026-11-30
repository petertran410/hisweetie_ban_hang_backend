import { DEFAULT_PEAK_FACTORS } from '../vehicle-tracking.constants';
import type { StopKind, StopStatus } from '../vehicle-tracking.types';

/**
 * Hiệu chỉnh hệ số giờ cao điểm từ chặng thực tế (plan v3.1 §4.6) — hàm thuần.
 * Hệ số = thời gian thực / thời gian TrackAsia gốc, theo khung giờ (giờ VN) × nội thành cũ / ngoại thành.
 */

export type PeakFactor = (typeof DEFAULT_PEAK_FACTORS)[number];
export type PeakArea = 'core' | 'outer';

/** Số chặng tối thiểu mỗi ô (khung giờ × khu vực) mới ghi đè */
export const PEAK_MIN_SAMPLES = 10;
export const PEAK_FACTOR_MIN = 0.8;
export const PEAK_FACTOR_MAX = 2.5;
export const PEAK_CALIBRATION_DAYS = 28;

const VN_OFFSET_MIN = 7 * 60;

/** Phút trong ngày theo giờ VN (UTC+7) */
export function vnMinuteOfDay(d: Date): number {
  const m = Math.floor(d.getTime() / 60_000) + VN_OFFSET_MIN;
  return ((m % 1440) + 1440) % 1440;
}

const parseHm = (hm: string) => {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
};

/** Khung giờ chứa thời điểm (from ≤ t < to), -1 = ngoài giờ cao điểm */
export function peakWindowIndex(factors: PeakFactor[], at: Date): number {
  const t = vnMinuteOfDay(at);
  return factors.findIndex((f) => t >= parseHm(f.from) && t < parseHm(f.to));
}

export interface LegStop {
  seq: number;
  kind: StopKind;
  status: StopStatus;
  flag: string | null;
  lat: number | null;
  lng: number | null;
  /** Thời gian chặng TrackAsia gốc (chưa nhân hệ số giờ) từ điểm trước tới điểm này */
  legDurationS: number | null;
  actualArriveAt: Date | null;
  actualDepartAt: Date | null;
}

export interface LegSample {
  /** Giờ rời điểm trước (thực tế) — xác định khung giờ */
  departAt: Date;
  actualS: number;
  /** Thời gian TrackAsia gốc = legDurationS */
  baseS: number;
  area: PeakArea;
}

/**
 * Chặng đã hoàn thành của 1 chuyến: 2 điểm liền nhau trong tuyến (bỏ điểm có flag), không điểm nào skipped,
 * có actualDepartAt điểm trước → actualArriveAt điểm sau. Khu vực theo điểm đi (như planner).
 */
export function buildLegSamples(
  stops: LegStop[],
  areaOf: (from: LegStop) => PeakArea,
): LegSample[] {
  const route = [...stops].filter((s) => !s.flag).sort((a, b) => a.seq - b.seq);
  const out: LegSample[] = [];
  for (let i = 1; i < route.length; i++) {
    const prev = route[i - 1];
    const cur = route[i];
    if (prev.status === 'skipped' || cur.status === 'skipped') continue;
    if (!prev.actualDepartAt || !cur.actualArriveAt || !cur.legDurationS) {
      continue;
    }
    const actualS =
      (cur.actualArriveAt.getTime() - prev.actualDepartAt.getTime()) / 1000;
    if (actualS <= 0) continue;
    out.push({
      departAt: prev.actualDepartAt,
      actualS,
      baseS: cur.legDurationS,
      area: areaOf(prev),
    });
  }
  return out;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const clamp = (x: number) =>
  Math.min(PEAK_FACTOR_MAX, Math.max(PEAK_FACTOR_MIN, x));

export interface PeakCalibration {
  factors: PeakFactor[];
  /** Số mẫu + trung vị từng ô (để log / hiển thị) */
  cells: {
    from: string;
    to: string;
    area: PeakArea;
    samples: number;
    ratio: number | null;
    applied: boolean;
  }[];
}

/**
 * Trung vị tỉ lệ thực / gốc mỗi ô; ô ≥ PEAK_MIN_SAMPLES mẫu mới ghi đè, kẹp [0.8, 2.5]; ô thiếu mẫu giữ `current`.
 * Khung giờ lấy theo DEFAULT_PEAK_FACTORS (cùng shape).
 */
export function calibratePeakFactors(
  samples: LegSample[],
  current: PeakFactor[] = DEFAULT_PEAK_FACTORS,
): PeakCalibration {
  const windows = DEFAULT_PEAK_FACTORS;
  const buckets = windows.map(() => ({
    core: [] as number[],
    outer: [] as number[],
  }));
  for (const s of samples) {
    if (!(s.baseS > 0)) continue;
    const i = peakWindowIndex(windows, s.departAt);
    if (i >= 0) buckets[i][s.area].push(s.actualS / s.baseS);
  }
  const cells: PeakCalibration['cells'] = [];
  const factors = windows.map((w, i) => {
    const prev = current.find((c) => c.from === w.from && c.to === w.to) ?? w;
    const next: PeakFactor = {
      from: w.from,
      to: w.to,
      core: prev.core,
      outer: prev.outer,
    };
    for (const area of ['core', 'outer'] as const) {
      const ratios = buckets[i][area];
      const ratio = ratios.length ? median(ratios) : null;
      const applied = ratio != null && ratios.length >= PEAK_MIN_SAMPLES;
      if (applied) next[area] = Math.round(clamp(ratio) * 100) / 100;
      cells.push({
        from: w.from,
        to: w.to,
        area,
        samples: ratios.length,
        ratio,
        applied,
      });
    }
    return next;
  });
  return { factors, cells };
}
