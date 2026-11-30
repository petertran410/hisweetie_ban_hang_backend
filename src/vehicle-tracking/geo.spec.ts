import { decodePolyline, distanceToPolylineM, haversineM } from './geo';

describe('geo', () => {
  it('giải mã polyline Google (ví dụ chuẩn trong tài liệu Google)', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([
      { lat: 38.5, lng: -120.2 },
      { lat: 40.7, lng: -120.95 },
      { lat: 43.252, lng: -126.453 },
    ]);
  });

  it('khoảng cách haversine ~ 1 độ vĩ ≈ 111 km', () => {
    const d = haversineM({ lat: 10, lng: 106 }, { lat: 11, lng: 106 });
    expect(d).toBeGreaterThan(110_000);
    expect(d).toBeLessThan(112_000);
  });

  it('khoảng cách tới đường gấp khúc: điểm lệch 0,01 độ vĩ khỏi đoạn ngang', () => {
    const line = [
      { lat: 10.8, lng: 106.6 },
      { lat: 10.8, lng: 106.7 },
    ];
    const d = distanceToPolylineM({ lat: 10.81, lng: 106.65 }, line);
    expect(d).toBeGreaterThan(1_100);
    expect(d).toBeLessThan(1_120);
  });
});
