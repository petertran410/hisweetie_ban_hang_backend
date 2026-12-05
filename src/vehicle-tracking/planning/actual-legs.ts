import { haversineM } from '../geo';

/** Chặng đã đi thực tế tới 1 điểm: quãng đường theo GPS (null = thiếu điểm GPS) + thời gian chạy */
export interface ActualLeg {
  distanceM: number | null;
  durationS: number;
}

type LegStop = {
  id: number;
  kind: string;
  flag: string | null;
  actualArriveAt: Date | null;
  actualDepartAt: Date | null;
};

type Tick = { lat: number; lng: number; gpsTime: Date };

/**
 * Chặng thực tế của chuyến: các điểm đã tới xếp theo giờ tới; chặng tới điểm = từ lúc rời điểm tới trước đó (kho:
 * giờ xuất kho thật; điểm chưa ghi giờ rời → giờ tới) đến giờ tới điểm này. Quãng đường = cộng dồn điểm GPS trong
 * khoảng đó. Chuyến chưa rời kho (GPS) / điểm chưa tới → không có chặng.
 */
export function actualLegs(
  actualDepartAt: Date | null,
  stops: LegStop[],
  ticks: Tick[],
): Map<number, ActualLeg> {
  const legs = new Map<number, ActualLeg>();
  if (!actualDepartAt) return legs;
  const visited = stops
    .filter(
      (s) =>
        s.kind !== 'depot_out' &&
        !s.flag &&
        s.actualArriveAt &&
        s.actualArriveAt > actualDepartAt,
    )
    .sort((a, b) => a.actualArriveAt!.getTime() - b.actualArriveAt!.getTime());
  let from = actualDepartAt;
  for (const s of visited) {
    const to = s.actualArriveAt!;
    if (to > from) legs.set(s.id, measure(from, to, ticks));
    const left = s.actualDepartAt ?? to;
    if (left > from) from = left;
  }
  return legs;
}

/** Thời gian [from, to] + cộng dồn quãng đường các điểm GPS trong khoảng (ticks tăng dần theo giờ) */
function measure(from: Date, to: Date, ticks: Tick[]): ActualLeg {
  let distance = 0;
  let prev: Tick | null = null;
  let points = 0;
  for (const t of ticks) {
    if (t.gpsTime < from) continue;
    if (t.gpsTime > to) break;
    if (prev) distance += haversineM(prev, t);
    prev = t;
    points += 1;
  }
  return {
    distanceM: points >= 2 ? Math.round(distance) : null,
    durationS: Math.round((to.getTime() - from.getTime()) / 1000),
  };
}
