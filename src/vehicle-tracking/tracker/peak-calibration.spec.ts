import { DEFAULT_PEAK_FACTORS } from '../vehicle-tracking.constants';
import {
  buildLegSamples,
  calibratePeakFactors,
  peakWindowIndex,
  vnMinuteOfDay,
  type LegSample,
  type LegStop,
} from './peak-calibration';

/** Giờ VN → Date UTC */
const vn = (hm: string, day = '2026-11-23') =>
  new Date(`${day}T${hm}:00+07:00`);

const sample = (
  hm: string,
  ratio: number,
  area: 'core' | 'outer' = 'core',
): LegSample => ({ departAt: vn(hm), actualS: 600 * ratio, baseS: 600, area });

describe('peak-calibration', () => {
  it('giờ VN và khung giờ [from, to)', () => {
    expect(vnMinuteOfDay(vn('07:30'))).toBe(450);
    expect(peakWindowIndex(DEFAULT_PEAK_FACTORS, vn('07:00'))).toBe(0);
    expect(peakWindowIndex(DEFAULT_PEAK_FACTORS, vn('09:00'))).toBe(-1);
    expect(peakWindowIndex(DEFAULT_PEAK_FACTORS, vn('17:00'))).toBe(2);
  });

  it('ô đủ ≥ 10 mẫu → trung vị; thiếu mẫu giữ hệ số hiện hành', () => {
    const samples = [
      ...Array.from({ length: 11 }, (_, i) =>
        sample('07:15', 1.5 + (i - 5) * 0.01),
      ),
      ...Array.from({ length: 9 }, () => sample('07:15', 2, 'outer')),
    ];
    const { factors, cells } = calibratePeakFactors(samples);
    expect(factors[0]).toEqual({
      from: '07:00',
      to: '09:00',
      core: 1.5,
      outer: 1.15,
    });
    expect(factors.slice(1)).toEqual(DEFAULT_PEAK_FACTORS.slice(1));
    expect(
      cells.find((c) => c.from === '07:00' && c.area === 'outer'),
    ).toMatchObject({
      samples: 9,
      applied: false,
    });
  });

  it('kẹp trong [0.8, 2.5]; mẫu ngoài khung giờ bị bỏ', () => {
    const samples = [
      ...Array.from({ length: 10 }, () => sample('17:00', 4)),
      ...Array.from({ length: 10 }, () => sample('12:00', 0.5, 'outer')),
      ...Array.from({ length: 10 }, () => sample('14:00', 3)),
    ];
    const { factors } = calibratePeakFactors(samples);
    expect(factors[2].core).toBe(2.5);
    expect(factors[1].outer).toBe(0.8);
    expect(factors.map((f) => [f.from, f.to])).toEqual(
      DEFAULT_PEAK_FACTORS.map((f) => [f.from, f.to]),
    );
  });

  it('buildLegSamples: thực tế rời điểm trước → tới điểm sau vs legDurationS gốc; bỏ chặng có điểm skipped / flag', () => {
    const s = (p: Partial<LegStop> & Pick<LegStop, 'seq'>): LegStop => ({
      kind: 'customer',
      status: 'departed',
      flag: null,
      lat: 10.8,
      lng: 106.7,
      legDurationS: null,
      actualArriveAt: null,
      actualDepartAt: null,
      ...p,
    });
    const stops: LegStop[] = [
      s({
        seq: 0,
        kind: 'depot_out',
        lat: 11.5,
        actualDepartAt: vn('07:40'),
      }),
      // chặng kho → khách 1: TrackAsia 1000s, thực tế 1500s
      s({
        seq: 1,
        legDurationS: 1000,
        actualArriveAt: vn('08:05'),
        actualDepartAt: vn('08:20'),
      }),
      s({
        seq: 2,
        status: 'skipped',
        legDurationS: 600,
        actualArriveAt: vn('08:40'),
      }),
      s({
        seq: 3,
        legDurationS: 600,
        actualArriveAt: vn('09:00'),
        actualDepartAt: vn('09:10'),
      }),
      s({
        seq: 4,
        kind: 'depot_in',
        status: 'arrived',
        legDurationS: 900,
        actualArriveAt: vn('09:30'),
      }),
      s({
        seq: 5,
        flag: 'no_carrier',
        legDurationS: 100,
        actualArriveAt: vn('09:40'),
      }),
    ];
    const out = buildLegSamples(stops, (from) =>
      from.lat! > 11 ? 'outer' : 'core',
    );
    expect(out).toEqual([
      { departAt: vn('07:40'), actualS: 1500, baseS: 1000, area: 'outer' },
      { departAt: vn('09:10'), actualS: 1200, baseS: 900, area: 'core' },
    ]);
  });
});
