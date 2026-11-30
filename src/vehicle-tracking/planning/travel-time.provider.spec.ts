import { DEFAULT_PEAK_FACTORS } from '../vehicle-tracking.constants';
import {
  adjustedDurationS,
  loadPeakFactors,
  MatrixTravelTimeProvider,
  peakFactorAt,
} from './travel-time.provider';

const at = (hhmm: string) => Date.parse(`2026-11-30T${hhmm}:00+07:00`);

describe('travel-time.provider', () => {
  it('hệ số theo giờ VN và khu vực', () => {
    expect(peakFactorAt(at('07:30'), true)).toBe(1.4);
    expect(peakFactorAt(at('07:30'), false)).toBe(1.15);
    expect(peakFactorAt(at('09:00'), true)).toBe(1); // [from, to)
    expect(peakFactorAt(at('17:00'), true)).toBe(1.5);
    expect(peakFactorAt(at('22:00'), true)).toBe(1);
  });

  it('trong 1 khung = thời gian × hệ số; vắt qua mốc thì tích phân', () => {
    expect(adjustedDurationS(600, at('07:10'), true)).toBeCloseTo(840, 6);
    expect(adjustedDurationS(600, at('10:00'), true)).toBeCloseTo(600, 6);
    // 06:50 + 600s: 10' đầu hệ số 1, rồi 0s còn lại → đúng 600
    expect(adjustedDurationS(600, at('06:50'), true)).toBeCloseTo(600, 6);
    // 06:55: 300s ở hệ số 1, 300s còn lại × 1.4 = 420 → 720
    expect(adjustedDurationS(600, at('06:55'), true)).toBeCloseTo(720, 6);
    // 08:55: 300s ở 1.4 (tiến 214.3s), còn 385.7s × 1 → 685.7
    expect(adjustedDurationS(600, at('08:55'), true)).toBeCloseTo(
      300 + (600 - 300 / 1.4),
      6,
    );
  });

  it('FIFO: xuất phát muộn hơn không bao giờ tới sớm hơn', () => {
    let prevArrive = -Infinity;
    for (let m = 0; m < 24 * 60; m += 1) {
      const depart = at('00:00') + m * 60_000;
      const arrive = depart + adjustedDurationS(1800, depart, true) * 1000;
      expect(arrive).toBeGreaterThanOrEqual(prevArrive - 1e-6);
      prevArrive = arrive;
    }
  });

  it('peak_factors runtime đúng shape thì dùng, sai shape → mặc định', () => {
    const custom = [{ from: '06:00', to: '08:00', core: 2, outer: 1.5 }];
    expect(loadPeakFactors(custom)).toBe(custom);
    expect(peakFactorAt(at('06:30'), true, loadPeakFactors(custom))).toBe(2);
    expect(loadPeakFactors(null)).toBe(DEFAULT_PEAK_FACTORS);
    expect(loadPeakFactors([{ from: 'x', to: '08:00', core: 2 }])).toBe(
      DEFAULT_PEAK_FACTORS,
    );
  });

  it('MatrixTravelTimeProvider: khu vực theo điểm đi', () => {
    const p = new MatrixTravelTimeProvider(
      {
        durations: [
          [0, 600],
          [600, 0],
        ],
        distances: [
          [0, 5000],
          [5000, 0],
        ],
      },
      [
        { lat: 10.7769, lng: 106.7009 }, // nội thành cũ
        { lat: 10.346, lng: 107.0843 }, // Vũng Tàu
      ],
    );
    expect(p.travel(0, 1, at('07:30')).durationS).toBeCloseTo(840, 6);
    expect(p.travel(1, 0, at('07:30')).durationS).toBeCloseTo(690, 6);
    expect(p.travel(1, 0, at('07:30')).distanceM).toBe(5000);
  });
});
