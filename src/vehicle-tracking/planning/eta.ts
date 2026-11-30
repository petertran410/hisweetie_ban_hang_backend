import type { PeakFactor } from './travel-time.provider';
import { adjustedDurationS } from './travel-time.provider';

/**
 * ETA theo tuyến cố định (plan v3.1 §4.4, hàm thuần): nút 0 = kho đi, nút cuối = kho về.
 * planned_arrive[i+1] = planned_depart[i] + t(i→i+1, giờ); planned_depart[i] = planned_arrive[i] + dwell.
 */
export interface EtaLeg {
  /** Thời gian chặng TrackAsia (giây, chưa nhân hệ số giờ) từ nút trước tới nút này */
  baseDurationS: number;
  /** Điểm đi của chặng thuộc nội thành cũ (chọn hệ số core / outer) */
  fromCore: boolean;
}

export interface EtaNode {
  arriveMs: number | null;
  departMs: number | null;
}

/**
 * @param legs chặng thứ i đi từ nút i tới nút i+1 (legs.length = số nút − 1)
 * @param dwellMin thời gian dừng tại nút 1..cuối−1 (dwellMin[i] ứng với nút i; nút 0 / cuối bỏ qua)
 */
export function scheduleRoute(input: {
  startMs: number;
  legs: EtaLeg[];
  dwellMin: number[];
  factors?: PeakFactor[];
}): EtaNode[] {
  const nodes: EtaNode[] = [{ arriveMs: null, departMs: input.startMs }];
  let t = input.startMs;
  for (const [i, leg] of input.legs.entries()) {
    t +=
      adjustedDurationS(leg.baseDurationS, t, leg.fromCore, input.factors) *
      1000;
    const isLast = i === input.legs.length - 1;
    const arrive = Math.round(t);
    t += isLast ? 0 : (input.dwellMin[i + 1] ?? 0) * 60_000;
    nodes.push({ arriveMs: arrive, departMs: isLast ? null : Math.round(t) });
  }
  return nodes;
}

/**
 * ETA phần còn lại khi xe đang chạy: điểm kế tiếp = `atMs` + chặng từ vị trí hiện tại (`firstBaseS`),
 * các điểm sau nối chặng đã lưu. `legs[0]` bỏ qua baseDurationS (thay bằng firstBaseS).
 */
export function scheduleFromPosition(input: {
  atMs: number;
  firstBaseS: number;
  fromCore: boolean;
  legs: EtaLeg[];
  dwellMin: number[];
  /** Nút cuối là kho về (không dừng) */
  lastIsDepot: boolean;
  factors?: PeakFactor[];
}): EtaNode[] {
  const out: EtaNode[] = [];
  let t = input.atMs;
  for (const [i, leg] of input.legs.entries()) {
    const base = i === 0 ? input.firstBaseS : leg.baseDurationS;
    const core = i === 0 ? input.fromCore : leg.fromCore;
    t += adjustedDurationS(base, t, core, input.factors) * 1000;
    const arrive = Math.round(t);
    const noDwell = input.lastIsDepot && i === input.legs.length - 1;
    t += noDwell ? 0 : (input.dwellMin[i] ?? 0) * 60_000;
    out.push({ arriveMs: arrive, departMs: noDwell ? null : Math.round(t) });
  }
  return out;
}
