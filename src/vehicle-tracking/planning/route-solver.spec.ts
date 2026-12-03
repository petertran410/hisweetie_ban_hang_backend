import { evaluateOrder, pickBest, solveRoute } from './route-solver';
import {
  MatrixTravelTimeProvider,
  type TravelTimeProvider,
} from './travel-time.provider';

/** PRNG có seed (mulberry32) */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function permutations(n: number): number[][] {
  if (n === 0) return [[]];
  const out: number[][] = [];
  const rec = (cur: number[], left: number[]) => {
    if (!left.length) return out.push(cur);
    left.forEach((x, i) =>
      rec([...cur, x], [...left.slice(0, i), ...left.slice(i + 1)]),
    );
  };
  rec(
    [],
    Array.from({ length: n }, (_, i) => i + 1),
  );
  return out;
}

/** Ma trận bất đối xứng ngẫu nhiên quanh TP.HCM (nội thành cũ → hệ số core) */
function randomInstance(n: number, seed: number) {
  const r = rng(seed);
  const points = Array.from({ length: n + 1 }, () => ({
    lat: 10.7 + r() * 0.15,
    lng: 106.6 + r() * 0.2,
  }));
  const durations = points.map((a, i) =>
    points.map((b, j) => (i === j ? 0 : 300 + Math.floor(r() * 2400))),
  );
  const distances = points.map((a, i) =>
    points.map((b, j) => (i === j ? 0 : 1000 + Math.floor(r() * 15000))),
  );
  return { points, durations, distances };
}

// 06:30 giờ VN — tuyến cắt qua khung cao điểm 07:00–09:00
const START = Date.parse('2026-11-30T06:30:00+07:00');

describe('solveRoute', () => {
  it('n ≤ 7 ngẫu nhiên (seed): Held–Karp khớp duyệt toàn bộ hoán vị, có hệ số giờ', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const n = 2 + (seed % 6);
      const inst = randomInstance(n, seed);
      const input = {
        n,
        travel: new MatrixTravelTimeProvider(inst, inst.points),
        startAtMs: START,
        dwellS: (i: number) => (i % 3) * 300,
      };
      const res = solveRoute(input);
      expect(res.method).toBe('exact');
      const all = permutations(n).map((o) => evaluateOrder(input, o));
      const best = all[pickBest(all)];
      expect(res.durationS).toBeCloseTo(best.durationS, 6);
      expect(res.distanceM).toBeCloseTo(best.distanceM, 6);
      // thứ tự trả về đúng là thứ tự có chi phí đó
      const self = evaluateOrder(input, res.order);
      expect(self.durationS).toBeCloseTo(res.durationS, 6);
      expect([...res.order].sort((a, b) => a - b)).toEqual(
        Array.from({ length: n }, (_, i) => i + 1),
      );
    }
  });

  it('kho cố định đầu và cuối: tính cả chặng về kho', () => {
    // 0 → 1 → 2 → 0: chặng về kho từ 2 rất dài nên phải đi 0 → 2 → 1 → 0
    const d = [
      [0, 100, 100],
      [100, 0, 100],
      [100, 100, 0],
    ];
    d[2][0] = 5000;
    const travel: TravelTimeProvider = {
      travel: (i, j) => ({ durationS: d[i][j], distanceM: d[i][j] }),
    };
    const res = solveRoute({ n: 2, travel, startAtMs: 0, dwellS: () => 0 });
    expect(res.order).toEqual([2, 1]);
    expect(res.durationS).toBe(300);
  });

  it('tie-break: chênh thời gian ≤ 2 phút → chọn quãng đường ngắn hơn; > 2 phút → nhanh hơn', () => {
    // thứ tự [1,2]: 1000 s, 10 km; [2,1]: 1000 + delta s, 5 km
    const make = (delta: number): TravelTimeProvider => ({
      travel: (i, j) => {
        const key = `${i}${j}`;
        const t: Record<string, [number, number]> = {
          '01': [300, 4000],
          '12': [400, 4000],
          '20': [300, 2000],
          '02': [300 + delta, 1000],
          '21': [400, 2000],
          '10': [300, 2000],
        };
        return { durationS: t[key][0], distanceM: t[key][1] };
      },
    });
    const near = solveRoute({
      n: 2,
      travel: make(110),
      startAtMs: 0,
      dwellS: () => 0,
    });
    expect(near.order).toEqual([2, 1]);
    const far = solveRoute({
      n: 2,
      travel: make(130),
      startAtMs: 0,
      dwellS: () => 0,
    });
    expect(far.order).toEqual([1, 2]);
  });

  it('phụ thuộc giờ: cùng ma trận, giờ đi khác → thứ tự khác', () => {
    // điểm 1 nội thành (tắc giờ cao điểm), điểm 2 ngoại thành
    const points = [
      { lat: 10.5, lng: 107.2 }, // kho ngoài khung nội thành
      { lat: 10.78, lng: 106.7 }, // nội thành cũ
      { lat: 11.2, lng: 106.4 }, // ngoại thành
    ];
    const durations = [
      [0, 3600, 3700],
      [3600, 0, 3600],
      [3700, 3600, 0],
    ];
    const distances = [
      [0, 10000, 10000],
      [10000, 0, 10000],
      [10000, 10000, 0],
    ];
    const travel = new MatrixTravelTimeProvider(
      { durations, distances },
      points,
    );
    const at = (hhmm: string) => Date.parse(`2026-11-30T${hhmm}:00+07:00`);
    // 05:00: đi 1 trước (11.455s) — chặng tắc chỉ là 2→kho ngoại thành (×1.15)
    // 06:00: đi 1 trước thì rời điểm 1 (nội thành) đúng 07:00 → ×1.4 (12.622s) > đi 2 trước (12.296s)
    const early = solveRoute({
      n: 2,
      travel,
      startAtMs: at('05:00'),
      dwellS: () => 0,
    });
    const late = solveRoute({
      n: 2,
      travel,
      startAtMs: at('06:00'),
      dwellS: () => 0,
    });
    expect(early.order).toEqual([1, 2]);
    expect(late.order).toEqual([2, 1]);
  });

  it('n > 10 → heuristic trong giới hạn thời gian, không tệ hơn thứ tự gốc', () => {
    const n = 14;
    const inst = randomInstance(n, 99);
    const input = {
      n,
      travel: new MatrixTravelTimeProvider(inst, inst.points),
      startAtMs: START,
      dwellS: () => 600,
    };
    const t0 = Date.now();
    const res = solveRoute(input);
    expect(res.method).toBe('heuristic');
    expect(Date.now() - t0).toBeLessThan(1000);
    const source = evaluateOrder(
      input,
      Array.from({ length: n }, (_, i) => i + 1),
    );
    expect(res.durationS).toBeLessThanOrEqual(source.durationS + 120);
    expect(new Set(res.order).size).toBe(n);
  });
});

describe('solveRoute — tuyến mở (endNode)', () => {
  it('không quay về nút 0: kết thúc ở endNode, chọn thứ tự tối ưu cho tuyến mở', () => {
    // 0 = vị trí xe, 1..2 = điểm, 3 = kho về. Vòng kín 0→…→0 chọn khác tuyến mở 0→…→3
    const D = [
      [0, 100, 500, 900],
      [100, 0, 100, 900],
      [500, 100, 0, 100],
      [900, 900, 100, 0],
    ];
    const travel: TravelTimeProvider = {
      travel: (i, j) => ({ durationS: D[i][j], distanceM: D[i][j] }),
    };
    const input = { n: 2, travel, startAtMs: 0, dwellS: () => 0 };
    const open = solveRoute({ ...input, endNode: 3 });
    expect(open.order).toEqual([1, 2]);
    expect(open.durationS).toBe(300);
    expect(evaluateOrder({ ...input, endNode: 3 }, [2, 1]).durationS).toBe(
      1500,
    );
  });
});
