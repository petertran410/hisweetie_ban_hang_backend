import { scheduleFromPosition, scheduleRoute } from './eta';

const at = (hhmm: string) => Date.parse(`2026-11-30T${hhmm}:00+07:00`);

describe('ETA', () => {
  it('arrive[i+1] = depart[i] + chặng có hệ số giờ; depart = arrive + dwell; kho về không dừng', () => {
    const nodes = scheduleRoute({
      startMs: at('10:00'),
      legs: [
        { baseDurationS: 1200, fromCore: true },
        { baseDurationS: 600, fromCore: true },
        { baseDurationS: 900, fromCore: false },
      ],
      dwellMin: [0, 15, 10, 0],
    });
    expect(nodes).toEqual([
      { arriveMs: null, departMs: at('10:00') },
      { arriveMs: at('10:20'), departMs: at('10:35') },
      { arriveMs: at('10:45'), departMs: at('10:55') },
      // 10:55 → 11:00 hệ số 1 (300s), 600s còn lại × 1.05 = 630s
      { arriveMs: at('10:55') + 930_000, departMs: null },
    ]);
  });

  it('dời theo giờ đi thật: cùng chặng, giờ mới tính lại hệ số giờ (giữ thứ tự)', () => {
    const legs = [
      { baseDurationS: 1800, fromCore: true },
      { baseDurationS: 1800, fromCore: true },
    ];
    const planned = scheduleRoute({
      startMs: at('06:00'),
      legs,
      dwellMin: [0, 15, 0],
    });
    const shifted = scheduleRoute({
      startMs: at('07:00'),
      legs,
      dwellMin: [0, 15, 0],
    });
    expect(planned[1].arriveMs).toBe(at('06:30'));
    expect(shifted[1].arriveMs).toBe(at('07:42')); // 1800 × 1.4
    // không chỉ cộng 1 giờ: chặng 2 cũng chịu cao điểm
    expect(shifted[2].arriveMs! - planned[2].arriveMs!).toBeGreaterThan(
      3_600_000,
    );
  });

  it('từ vị trí hiện tại: điểm kế = chặng trực tiếp, sau đó nối chặng đã lưu', () => {
    const out = scheduleFromPosition({
      atMs: at('14:00'),
      firstBaseS: 300,
      fromCore: true,
      legs: [
        { baseDurationS: 9999, fromCore: true },
        { baseDurationS: 600, fromCore: true },
      ],
      dwellMin: [10, 0],
      lastIsDepot: true,
    });
    expect(out).toEqual([
      { arriveMs: at('14:05'), departMs: at('14:15') },
      { arriveMs: at('14:25'), departMs: null },
    ]);
  });
});
