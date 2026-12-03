import {
  ROUTE_EXACT_MAX_STOPS,
  ROUTE_HEURISTIC_BUDGET_MS,
  ROUTE_TIE_SECONDS,
} from '../vehicle-tracking.constants';
import type { TravelTimeProvider } from './travel-time.provider';

/**
 * Bộ giải thứ tự điểm giao (hàm thuần, plan v3.1 §4.4). Nút 0 = kho (cố định đầu và cuối),
 * nút 1..n = điểm dừng. Thời gian phụ thuộc giờ tới từng chặng (TravelTimeProvider).
 */
export interface SolveRouteInput {
  /** Số điểm dừng (không tính kho) */
  n: number;
  travel: TravelTimeProvider;
  /** Giờ rời kho (ms) */
  startAtMs: number;
  /** Thời gian dừng tại điểm i (giây), i = 1..n */
  dwellS: (i: number) => number;
  /**
   * Nút kết thúc (mặc định 0 = quay về nút xuất phát). Tối ưu lại khi xe đang chạy: nút 0 = vị trí xe,
   * nút n+1 = kho về (tuyến mở, không quay về nút 0).
   */
  endNode?: number;
  tieSeconds?: number;
  exactMaxStops?: number;
  budgetMs?: number;
  now?: () => number;
}

export interface RouteCost {
  /** Từ lúc rời kho tới lúc về kho (gồm thời gian dừng) */
  durationS: number;
  distanceM: number;
}

export interface SolveRouteResult extends RouteCost {
  /** Thứ tự điểm dừng (chỉ số 1..n) */
  order: number[];
  method: 'trivial' | 'exact' | 'heuristic';
}

/** Tổng thời gian / quãng đường của 1 thứ tự: kho → order → kho (hoặc → endNode) */
export function evaluateOrder(
  input: Pick<SolveRouteInput, 'travel' | 'startAtMs' | 'dwellS' | 'endNode'>,
  order: number[],
): RouteCost {
  let t = input.startAtMs;
  let d = 0;
  let prev = 0;
  for (const i of order) {
    const leg = input.travel.travel(prev, i, t);
    t += leg.durationS * 1000 + input.dwellS(i) * 1000;
    d += leg.distanceM;
    prev = i;
  }
  const back = input.travel.travel(prev, input.endNode ?? 0, t);
  t += back.durationS * 1000;
  d += back.distanceM;
  return { durationS: (t - input.startAtMs) / 1000, distanceM: d };
}

/**
 * Chọn phương án theo quy tắc chốt: thời gian nhỏ nhất; các phương án chênh ≤ tie so với nhỏ nhất
 * → quãng đường ngắn nhất (rồi thời gian). Trả chỉ số phần tử được chọn.
 */
export function pickBest(
  costs: RouteCost[],
  tieSeconds = ROUTE_TIE_SECONDS,
): number {
  if (!costs.length) return -1;
  const minT = Math.min(...costs.map((c) => c.durationS));
  let best = -1;
  for (const [i, c] of costs.entries()) {
    if (c.durationS > minT + tieSeconds + 1e-9) continue;
    if (
      best < 0 ||
      c.distanceM < costs[best].distanceM - 1e-9 ||
      (Math.abs(c.distanceM - costs[best].distanceM) <= 1e-9 &&
        c.durationS < costs[best].durationS)
    )
      best = i;
  }
  return best;
}

/** a tốt hơn b theo cùng quy tắc (dùng cho tìm kiếm cục bộ) */
export function isBetter(
  a: RouteCost,
  b: RouteCost,
  tieSeconds = ROUTE_TIE_SECONDS,
): boolean {
  if (a.durationS < b.durationS - tieSeconds - 1e-9) return true;
  if (a.durationS > b.durationS + tieSeconds + 1e-9) return false;
  if (a.distanceM < b.distanceM - 1e-6) return true;
  if (a.distanceM > b.distanceM + 1e-6) return false;
  return a.durationS < b.durationS - 1e-6;
}

export function solveRoute(input: SolveRouteInput): SolveRouteResult {
  const { n } = input;
  const tie = input.tieSeconds ?? ROUTE_TIE_SECONDS;
  if (n <= 1) {
    const order = n === 1 ? [1] : [];
    return { order, method: 'trivial', ...evaluateOrder(input, order) };
  }
  if (n <= (input.exactMaxStops ?? ROUTE_EXACT_MAX_STOPS))
    return heldKarp(input, tie);
  return heuristic(input, tie);
}

type Label = { t: number; d: number; prev: number; prevLabel: number };

/**
 * Held–Karp phụ thuộc giờ: trạng thái (tập đã đi, điểm cuối) giữ tập nhãn Pareto (giờ tới, quãng đường).
 * Thời gian chặng FIFO (xuất phát muộn không tới sớm hơn) → nghiệm đúng bằng duyệt mọi hoán vị.
 */
function heldKarp(input: SolveRouteInput, tie: number): SolveRouteResult {
  const { n, travel, startAtMs } = input;
  const full = (1 << n) - 1;
  // labels[mask][last] = danh sách nhãn; last 0-based (điểm last+1)
  const labels: Label[][][] = Array.from({ length: 1 << n }, () =>
    Array.from({ length: n }, () => [] as Label[]),
  );
  const push = (list: Label[], l: Label) => {
    for (const o of list) if (o.t <= l.t + 1e-6 && o.d <= l.d + 1e-6) return; // bị trội
    for (let k = list.length - 1; k >= 0; k--)
      if (l.t <= list[k].t + 1e-6 && l.d <= list[k].d + 1e-6) list.splice(k, 1);
    list.push(l);
  };
  for (let j = 0; j < n; j++) {
    const leg = travel.travel(0, j + 1, startAtMs);
    push(labels[1 << j][j], {
      t: startAtMs + leg.durationS * 1000 + input.dwellS(j + 1) * 1000,
      d: leg.distanceM,
      prev: -1,
      prevLabel: -1,
    });
  }
  // duyệt mask tăng dần: mọi mask con nhỏ hơn mask cha
  for (let mask = 1; mask <= full; mask++) {
    for (let last = 0; last < n; last++) {
      const list = labels[mask][last];
      if (!list.length) continue;
      for (let next = 0; next < n; next++) {
        if (mask & (1 << next)) continue;
        const target = labels[mask | (1 << next)][next];
        for (const [li, l] of list.entries()) {
          const leg = travel.travel(last + 1, next + 1, l.t);
          push(target, {
            t: l.t + leg.durationS * 1000 + input.dwellS(next + 1) * 1000,
            d: l.d + leg.distanceM,
            prev: last,
            prevLabel: li,
          });
        }
      }
    }
  }
  // prevLabel ổn định: danh sách của mask X chỉ nhận nhãn từ mask con (< X, đã xử lý xong) nên
  // không còn splice khi X được mở rộng.
  const finals: { cost: RouteCost; last: number; li: number }[] = [];
  for (let last = 0; last < n; last++)
    for (const [li, l] of labels[full][last].entries()) {
      const back = travel.travel(last + 1, input.endNode ?? 0, l.t);
      finals.push({
        cost: {
          durationS: (l.t + back.durationS * 1000 - startAtMs) / 1000,
          distanceM: l.d + back.distanceM,
        },
        last,
        li,
      });
    }
  const best =
    finals[
      pickBest(
        finals.map((f) => f.cost),
        tie,
      )
    ];
  const order: number[] = [];
  let mask = full;
  let last = best.last;
  let li = best.li;
  while (last >= 0) {
    order.push(last + 1);
    const l = labels[mask][last][li];
    mask &= ~(1 << last);
    last = l.prev;
    li = l.prevLabel;
  }
  order.reverse();
  return { order, method: 'exact', ...best.cost };
}

/** Láng giềng gần nhất + 2-opt / or-opt trong giới hạn thời gian */
function heuristic(input: SolveRouteInput, tie: number): SolveRouteResult {
  const { n, travel } = input;
  const now = input.now ?? Date.now;
  const deadline = now() + (input.budgetMs ?? ROUTE_HEURISTIC_BUDGET_MS);

  // Láng giềng gần nhất theo chặng kế tiếp (thời gian → quãng đường)
  const order: number[] = [];
  const left = new Set(Array.from({ length: n }, (_, i) => i + 1));
  let prev = 0;
  let t = input.startAtMs;
  while (left.size) {
    let bestJ = -1;
    let bestLeg: { durationS: number; distanceM: number } | null = null;
    for (const j of left) {
      const leg = travel.travel(prev, j, t);
      if (!bestLeg || isBetter(leg, bestLeg, 0)) {
        bestJ = j;
        bestLeg = leg;
      }
    }
    order.push(bestJ);
    left.delete(bestJ);
    t += bestLeg!.durationS * 1000 + input.dwellS(bestJ) * 1000;
    prev = bestJ;
  }

  let best = order;
  let bestCost = evaluateOrder(input, best);
  let improved = true;
  while (improved && now() < deadline) {
    improved = false;
    // 2-opt: đảo đoạn [i..k]
    for (let i = 0; i < n - 1 && !improved && now() < deadline; i++)
      for (let k = i + 1; k < n && !improved; k++) {
        const cand = [
          ...best.slice(0, i),
          ...best.slice(i, k + 1).reverse(),
          ...best.slice(k + 1),
        ];
        const c = evaluateOrder(input, cand);
        if (isBetter(c, bestCost, tie)) {
          best = cand;
          bestCost = c;
          improved = true;
        }
      }
    // or-opt: dời đoạn 1–3 điểm sang vị trí khác
    for (let len = 1; len <= 3 && !improved && now() < deadline; len++)
      for (let i = 0; i + len <= n && !improved; i++) {
        const seg = best.slice(i, i + len);
        const rest = [...best.slice(0, i), ...best.slice(i + len)];
        for (let p = 0; p <= rest.length && !improved; p++) {
          if (p === i) continue;
          const cand = [...rest.slice(0, p), ...seg, ...rest.slice(p)];
          const c = evaluateOrder(input, cand);
          if (isBetter(c, bestCost, tie)) {
            best = cand;
            bestCost = c;
            improved = true;
          }
        }
      }
  }
  return { order: best, method: 'heuristic', ...bestCost };
}
