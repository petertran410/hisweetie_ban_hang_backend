import {
  analyzeFuel,
  computeFuelMetrics,
  type FuelRow,
} from './vehicle-metrics';

const day = (value: string) => new Date(`${value}T05:00:00+07:00`);

const fill = (
  id: number,
  date: string,
  odo: number | null,
  liters: number | null,
  amount: number,
  vehicleId = 9,
): FuelRow => ({
  id,
  vehicleId,
  odo,
  liters,
  amount,
  occurredAt: day(date),
});

// Minh họa xe "29D - 223.09 - Xăng": phiếu 01/07 nhập nhầm ODO 59,465
// (cao hơn các lần đổ tháng 10), các phiếu tháng 10 nhập đúng.
const rows: FuelRow[] = [
  fill(1, '2026-07-01', 59465, 19.8113, 420000),
  fill(2, '2026-10-16', 59170, 18.5, 500000),
  fill(3, '2026-10-19', 59352, 7.4, 200000),
  fill(4, '2026-10-20', 59437, 18.5, 500000),
  fill(5, '2026-10-23', 59647, 24.99, 630000),
];

describe('analyzeFuel', () => {
  it('gắn cờ đúng phiếu ODO lệch thứ tự và không để nó làm sai phiếu bên cạnh', () => {
    const metrics = computeFuelMetrics(rows, new Map());

    expect(metrics.get(1)?.odoCheck).toBe('BACKWARD');
    expect(metrics.get(1)?.litersPer100Km).toBeNull();
    expect(metrics.get(1)?.nextOdo).toBe(59170);
    // 20/10: lần trước là 19/10, lần sau là 23/10 (không phải phiếu 01/07).
    expect(metrics.get(4)?.prevOdo).toBe(59352);
    expect(metrics.get(4)?.nextOdo).toBe(59647);
    expect(metrics.get(4)?.odoCheck).toBeNull();
  });

  it('km trong kỳ = ODO phiếu − ODO lần đổ trước; lít, tiền của chính phiếu ÷ km đó', () => {
    const metrics = computeFuelMetrics(rows, new Map());

    // 19/10: 59,352 − 59,170 = 182 km, 7.4 L, 200k.
    expect(metrics.get(3)?.kmInPeriod).toBe(182);
    expect(metrics.get(3)?.litersPer100Km).toBeCloseTo(4.07, 2);
    expect(metrics.get(3)?.costPerKm).toBe(1099);
    // 20/10: 59,437 − 59,352 = 85 km.
    expect(metrics.get(4)?.kmInPeriod).toBe(85);
    expect(metrics.get(4)?.litersPer100Km).toBeCloseTo(21.76, 2);
  });

  it('phiếu đầu tiên chưa có lần đổ trước; phiếu mới nhất có kết quả ngay', () => {
    const metrics = computeFuelMetrics(rows, new Map());
    const first = metrics.get(2);

    expect(first?.prevOdo).toBeNull();
    expect(first?.nextOdo).toBe(59352);
    expect(first?.kmInPeriod).toBeNull();
    expect(first?.litersPer100Km).toBeNull();
    expect(first?.consumptionCheck).toBeNull();

    expect(metrics.get(5)?.nextOdo).toBeNull();
    expect(metrics.get(5)?.kmInPeriod).toBe(210);
    expect(metrics.get(5)?.litersPer100Km).toBeCloseTo(11.9, 2);
  });

  const normOf = (fuelNorm: number) =>
    computeFuelMetrics(
      rows,
      new Map([[9, { min: null, max: null, fuelNorm }]]),
    );

  it('so L/100km của từng phiếu với định mức của xe, cho phép lệch ±1', () => {
    // Từng phiếu: 19/10 = 4.07, 20/10 = 21.76, 23/10 = 11.9.
    const metrics = normOf(11);

    expect(metrics.get(3)?.consumptionCheck).toBe('ABNORMAL'); // thấp quá
    expect(metrics.get(4)?.consumptionCheck).toBe('ABNORMAL'); // cao quá
    expect(metrics.get(5)?.consumptionCheck).toBe('NORMAL');
    expect(metrics.get(5)?.norm).toBe(11);
  });

  it('lệch đúng 1.00 L/100km (sau khi làm tròn) vẫn bình thường', () => {
    // 23/10 = 11.9.
    expect(normOf(10.9).get(5)?.consumptionCheck).toBe('NORMAL');
    expect(normOf(12.9).get(5)?.consumptionCheck).toBe('NORMAL');
    expect(normOf(10.89).get(5)?.consumptionCheck).toBe('ABNORMAL');
    expect(normOf(12.91).get(5)?.consumptionCheck).toBe('ABNORMAL');
  });

  it('không kết luận định mức khi xe chưa đặt định mức', () => {
    const metrics = computeFuelMetrics(rows, new Map()).get(4);

    expect(metrics?.norm).toBeNull();
    expect(metrics?.consumptionCheck).toBeNull();
  });

  it('kiểm tra đ/km của từng phiếu khi xe đã đặt ngưỡng', () => {
    // 23/10: 630,000 ÷ 210 km = 3,000 đ/km.
    const within = computeFuelMetrics(
      rows,
      new Map([[9, { min: 2000, max: 4000 }]]),
    ).get(5);
    const outside = computeFuelMetrics(
      rows,
      new Map([[9, { min: 3500, max: 4000 }]]),
    ).get(5);

    expect(within?.costPerKm).toBe(3000);
    expect(within?.costCheck).toBe('NORMAL');
    expect(outside?.costCheck).toBe('ABNORMAL');
  });

  it('km trong kỳ quá xa thì gắn cờ JUMP và không tính tiêu hao cho kỳ đó', () => {
    const metrics = computeFuelMetrics(
      [
        fill(11, '2026-10-01', 1000, 20, 500000),
        fill(12, '2026-10-05', 3500, 20, 500000),
        fill(13, '2026-10-08', 3800, 30, 750000),
      ],
      new Map(),
    );

    expect(metrics.get(11)?.litersPer100Km).toBeNull();
    expect(metrics.get(12)?.odoCheck).toBe('JUMP');
    expect(metrics.get(12)?.kmInPeriod).toBe(2500);
    expect(metrics.get(12)?.litersPer100Km).toBeNull();
    expect(metrics.get(13)?.litersPer100Km).toBeCloseTo(10, 6);
  });

  it('gộp các phiếu cùng ODO thành một lần đổ', () => {
    const metrics = computeFuelMetrics(
      [
        fill(21, '2026-10-01', 5000, 20, 500000),
        fill(22, '2026-10-04', 5200, 10, 250000),
        fill(23, '2026-10-04', 5200, 12, 300000),
        fill(24, '2026-10-07', 5400, 15, 400000),
      ],
      new Map(),
    );

    expect(metrics.get(24)?.litersPer100Km).toBeCloseTo(7.5, 6);
    // 10 + 12 L, 250k + 300k cho 200 km từ lần đổ trước.
    expect(metrics.get(22)?.litersPer100Km).toBeCloseTo(11, 6);
    expect(metrics.get(23)?.costPerKm).toBe(2750);
  });

  it('bỏ qua phiếu không có ODO và không trộn giữa các xe', () => {
    const metrics = computeFuelMetrics(
      [
        ...rows,
        fill(31, '2026-10-21', 0, 2.4, 70000),
        fill(32, '2026-10-22', 59500, 11, 300000, 10),
      ],
      new Map(),
    );

    expect(metrics.has(31)).toBe(false);
    expect(metrics.get(4)?.nextOdo).toBe(59647);
    expect(metrics.get(32)?.nextOdo).toBeNull();
    expect(metrics.get(32)?.prevOdo).toBeNull();
  });

  it('L/100km thực tế của xe = tổng lít ÷ tổng km các lần đổ trong 2 tháng gần nhất', () => {
    // Tới 25/11: từ 25/09 → kỳ 19/10, 20/10, 23/10 (16/10 chưa có lần trước).
    const all = analyzeFuel(
      rows,
      new Map(),
      new Date('2026-11-25T12:00:00+07:00'),
    ).vehicles;
    // (7.4 + 18.5 + 24.99) ÷ (182 + 85 + 210) × 100.
    expect(all.get(9)).toEqual({
      litersPer100Km: 10.67,
      samples: 3,
      km: 477,
      liters: 50.89,
    });

    // Tới 20/12: từ 20/10 → chỉ kỳ 20/10, 23/10: (18.5 + 24.99) ÷ (85 + 210).
    const recent = analyzeFuel(
      rows,
      new Map(),
      new Date('2026-12-20T00:00:00+07:00'),
    ).vehicles;
    expect(recent.get(9)).toEqual({
      litersPer100Km: 14.74,
      samples: 2,
      km: 295,
      liters: 43.49,
    });

    // Không có lần đổ nào trong 2 tháng → không có số.
    const none = analyzeFuel(
      rows,
      new Map(),
      new Date('2027-03-01T00:00:00+07:00'),
    ).vehicles;
    expect(none.has(9)).toBe(false);
  });
});
