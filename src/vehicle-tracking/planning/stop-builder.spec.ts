import {
  dwellFor,
  geocodeStatusOf,
  groupStops,
  type StopItemInput,
} from './stop-builder';

const carrierA = {
  id: 7,
  name: 'Chành Nam Định',
  pickupAddress: 'Bến xe Giáp Bát',
  latitude: 20.98,
  longitude: 105.84,
};

function item(p: Partial<StopItemInput> & { id: number }): StopItemInput {
  return {
    invoiceId: p.id,
    consignmentId: null,
    customer: { id: p.id * 10, name: `Khách ${p.id}` },
    carrier: null,
    delivery: null,
    customerAddressId: null,
    addressText: null,
    // Mỗi khách 1 toạ độ riêng (cách nhau ~1 km) — trùng toạ độ sẽ bị gộp
    point: { lat: 10.78 + p.id * 0.01, lng: 106.7, geocodeStatus: 'ok' },
    ...p,
  };
}

describe('groupStops', () => {
  it('giao tận nơi gộp theo customer_address_id, giữ đủ hoá đơn + thứ tự gốc', () => {
    const stops = groupStops([
      item({ id: 1, customerAddressId: 100 }),
      item({ id: 2, customerAddressId: 200 }),
      item({ id: 3, customerAddressId: 100 }),
    ]);
    expect(stops).toHaveLength(2);
    expect(stops[0]).toMatchObject({
      kind: 'customer',
      customerAddressId: 100,
      invoiceIds: [1, 3],
      seqSource: 1,
      flag: null,
      radiusM: 200,
    });
    expect(stops[0].name).toBe('Khách 1, Khách 3');
    expect(stops[1]).toMatchObject({ invoiceIds: [2], seqSource: 2 });
  });

  it('không có địa chỉ khách → gộp theo địa chỉ chuẩn hoá (bỏ dấu, hoa thường)', () => {
    const stops = groupStops([
      item({ id: 1, addressText: '12 Lê Lợi, Phường Bến Thành' }),
      item({ id: 2, addressText: '12 le loi,  phuong ben thanh' }),
      {
        ...item({ id: 3, addressText: '99 Hai Bà Trưng' }),
        invoiceId: null,
        consignmentId: 33,
      },
    ]);
    expect(stops.map((s) => [s.invoiceIds, s.consignmentIds])).toEqual([
      [[1, 2], []],
      [[], [33]],
    ]);
  });

  it('chứng từ giao chành gộp theo chành (nhiều khách cùng chành = 1 điểm), kể cả khách HCM/HN', () => {
    const withCarrier = (id: number) =>
      item({ id, point: null, carrier: carrierA });
    const stops = groupStops([withCarrier(1), item({ id: 2 }), withCarrier(3)]);
    expect(stops).toHaveLength(2);
    expect(stops[0]).toMatchObject({
      kind: 'carrier',
      carrierId: 7,
      name: 'Chành Nam Định',
      lat: 20.98,
      invoiceIds: [1, 3],
      flag: null,
      radiusM: 500,
      customerId: null,
    });
  });

  it('chọn giao chành mà chành không còn → flag no_carrier; chành / khách thiếu toạ độ → no_coords', () => {
    const stops = groupStops([
      item({ id: 1, carrier: 'missing' }),
      item({
        id: 2,
        carrier: { ...carrierA, id: 8, latitude: null, longitude: null },
      }),
      item({ id: 3, customerAddressId: 300, point: null }),
    ]);
    expect(stops.map((s) => [s.kind, s.flag, s.geocodeStatus])).toEqual([
      ['carrier', 'no_carrier', 'missing'],
      ['carrier', 'no_coords', 'missing'],
      ['customer', 'no_coords', 'missing'],
    ]);
    expect(stops[0]).toMatchObject({ customerId: 10, carrierId: null });
  });

  it('chứng từ giao trực tiếp → điểm khách dù khách có gắn chành (lựa chọn nằm trên chứng từ)', () => {
    const stops = groupStops([
      item({ id: 1, customerAddressId: 100, carrier: null }),
      item({ id: 2, carrier: carrierA }),
    ]);
    expect(stops.map((s) => [s.kind, s.customerId, s.carrierId])).toEqual([
      ['customer', 10, null],
      ['carrier', null, 7],
    ]);
  });

  it('khách khác nhau trùng toạ độ (≤ 30 m) → 1 điểm dừng, cộng hoá đơn + tên, đánh lại thứ tự gốc', () => {
    const same = { lat: 21.03, lng: 105.8, geocodeStatus: 'ok' as const };
    const stops = groupStops([
      item({ id: 1, customerAddressId: 100, point: same }),
      item({ id: 2, customerAddressId: 200 }),
      item({
        id: 3,
        customerAddressId: 300,
        point: { lat: 21.0301, lng: 105.8, geocodeStatus: 'approx' },
      }),
    ]);
    expect(stops).toHaveLength(2);
    expect(stops[0]).toMatchObject({
      customerAddressId: 100,
      invoiceIds: [1, 3],
      name: 'Khách 1, Khách 3',
      geocodeStatus: 'approx',
      seqSource: 1,
    });
    expect(stops[1]).toMatchObject({ invoiceIds: [2], seqSource: 2 });
  });

  it('không gộp: cách > 30 m, khác loại (khách ↔ chành), hoặc điểm có cờ', () => {
    const p = { lat: 20.98, lng: 105.84, geocodeStatus: 'ok' as const };
    const stops = groupStops([
      item({ id: 1, customerAddressId: 100, point: p }),
      item({
        id: 2,
        customerAddressId: 200,
        point: { ...p, lat: 20.9805 },
      }),
      item({ id: 3, carrier: carrierA }),
      item({ id: 4, customerAddressId: 400, point: null }),
    ]);
    expect(stops.map((s) => s.kind)).toEqual([
      'customer',
      'customer',
      'carrier',
      'customer',
    ]);
    expect(stops[3].flag).toBe('no_coords');
  });

  it('thời gian dừng: 15 phút + 10 phút mỗi đơn thêm cùng điểm (chành cùng bến / khách chung địa chỉ)', () => {
    // Bến 29 Tố Hữu: 3 chành khác nhau cùng toạ độ, chành 7 có 2 khách → 3 bên nhận
    const ben = {
      pickupAddress: '29 Tố Hữu',
      latitude: 20.992441,
      longitude: 105.786561,
    };
    const viaCarrier = (id: number, carrierId: number) =>
      item({
        id,
        point: null,
        carrier: { ...ben, id: carrierId, name: `Xe ${carrierId}` },
      });
    const stops = groupStops([
      viaCarrier(1, 7),
      viaCarrier(2, 7),
      viaCarrier(3, 8),
      viaCarrier(4, 9),
      item({ id: 5, customerAddressId: 500 }),
      item({ id: 6, customerAddressId: 500 }),
      item({ id: 7, customerAddressId: 700 }),
    ]);
    // 15' cho đơn đầu + 10' mỗi đơn thêm cùng điểm
    expect(stops.map((s) => [s.kind, s.invoiceIds, s.dwellMin])).toEqual([
      ['carrier', [1, 2, 3, 4], 45],
      ['customer', [5, 6], 25],
      ['customer', [7], 15],
    ]);
    expect([dwellFor(0), dwellFor(1), dwellFor(3)]).toEqual([15, 15, 35]);
  });

  it('geocodeStatusOf: WARD / APPROXIMATE → approx, manual → manual', () => {
    expect(geocodeStatusOf('WARD', 'trackasia')).toBe('approx');
    expect(geocodeStatusOf('APPROXIMATE', 'trackasia')).toBe('approx');
    expect(geocodeStatusOf('EXACT', 'trackasia')).toBe('ok');
    expect(geocodeStatusOf('EXACT', 'manual')).toBe('manual');
  });
});
