import { actualLegs } from './actual-legs';

const T = (hm: string) => new Date(`2026-12-04T${hm}:00+07:00`);
const stop = (
  id: number,
  kind: string,
  arrive: string | null,
  depart: string | null = null,
  flag: string | null = null,
) => ({
  id,
  kind,
  flag,
  actualArriveAt: arrive ? T(arrive) : null,
  actualDepartAt: depart ? T(depart) : null,
});
// Đi thẳng theo kinh tuyến: 0.01° vĩ độ ≈ 1112 m
const tick = (hm: string, lat: number) => ({
  lat,
  lng: 106.6,
  gpsTime: T(hm),
});

describe('actualLegs', () => {
  const ticks = [
    tick('10:00', 10.0),
    tick('10:05', 10.01),
    tick('10:10', 10.02),
    tick('10:20', 10.02), // dừng giao
    tick('10:25', 10.03),
    tick('10:30', 10.04),
  ];

  it('chặng = rời điểm trước → tới điểm này; quãng đường cộng dồn GPS; điểm chưa tới không có chặng', () => {
    const legs = actualLegs(
      T('10:00'),
      [
        stop(1, 'depot_out', null, '10:00'),
        stop(2, 'customer', '10:10', '10:20'),
        stop(3, 'customer', '10:30'),
        stop(4, 'customer', null),
        stop(5, 'depot_in', null),
      ],
      ticks,
    );
    expect([...legs.keys()]).toEqual([2, 3]);
    expect(legs.get(2)!.durationS).toBe(600);
    expect(legs.get(2)!.distanceM).toBeGreaterThan(2200);
    expect(legs.get(2)!.distanceM).toBeLessThan(2250);
    expect(legs.get(3)!.durationS).toBe(600);
    expect(legs.get(3)!.distanceM).toBeGreaterThan(2200);
  });

  it('giao sai thứ tự: tính theo giờ tới thực tế, không theo seq', () => {
    const legs = actualLegs(
      T('10:00'),
      [stop(2, 'customer', '10:30'), stop(3, 'customer', '10:10', '10:20')],
      ticks,
    );
    expect(legs.get(3)!.durationS).toBe(600);
    expect(legs.get(2)!.durationS).toBe(600);
  });

  it('điểm chưa ghi giờ rời → chặng sau tính từ giờ tới điểm đó', () => {
    const legs = actualLegs(
      T('10:00'),
      [stop(2, 'customer', '10:10'), stop(3, 'depot_in', '10:30')],
      ticks,
    );
    expect(legs.get(3)!.durationS).toBe(1200);
  });

  it('chuyến chưa rời kho / điểm có cờ → không có chặng; thiếu GPS → chỉ có thời gian', () => {
    expect(actualLegs(null, [stop(2, 'customer', '10:10')], ticks).size).toBe(
      0,
    );
    const legs = actualLegs(
      T('10:00'),
      [
        stop(2, 'customer', '10:10', null, 'no_coords'),
        stop(3, 'carrier', '10:10'),
      ],
      [],
    );
    expect(legs.has(2)).toBe(false);
    expect(legs.get(3)).toEqual({ distanceM: null, durationS: 600 });
  });
});
