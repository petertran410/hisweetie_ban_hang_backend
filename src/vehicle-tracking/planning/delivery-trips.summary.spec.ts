import type { DeliveryTripStop } from '@prisma/client';
import {
  type CarrierFees,
  entryFees,
  stopPackingSlips,
  tripSteps,
  tripSummary,
} from './delivery-trips.service';

const stop = (over: Partial<DeliveryTripStop>) =>
  ({
    kind: 'customer',
    flag: null,
    status: 'pending',
    deliveredAt: null,
    plannedArriveAt: new Date('2026-11-29T08:00:00Z'),
    ...over,
  }) as DeliveryTripStop;

describe('tripSummary', () => {
  const now = new Date('2026-11-29T08:30:00Z');
  const stops = [
    stop({}),
    stop({ flag: 'no_carrier', kind: 'carrier' }),
    stop({ kind: 'depot_in' }),
  ];

  it('chuyến đang chạy: trễ = phút quá ETA của điểm chưa tới (bỏ điểm có cờ, kho)', () => {
    expect(tripSummary({ status: 'running' }, stops, now)).toMatchObject({
      stopCount: 2,
      flaggedCount: 1,
      maxDelayMin: 30,
    });
  });

  it('chuyến chờ chạy: chưa tính trễ (ETA chưa dời theo giờ đi thật)', () => {
    expect(tripSummary({ status: 'planned' }, stops, now).maxDelayMin).toBe(
      null,
    );
  });
});

describe('tripSteps', () => {
  it('xếp theo seq, chỉ giữ trường cho stepper, giờ dạng ISO', () => {
    const steps = tripSteps([
      stop({
        id: 2,
        seq: 1,
        name: 'A',
        deliveredAt: new Date('2026-11-29T08:05:00Z'),
      }),
      stop({
        id: 1,
        seq: 0,
        kind: 'depot_out',
        name: 'Kho',
        plannedArriveAt: null,
      }),
    ]);
    expect(steps.map((s) => s.id)).toEqual([1, 2]);
    expect(steps[1]).toEqual({
      id: 2,
      seq: 1,
      kind: 'customer',
      name: 'A',
      status: 'pending',
      flag: null,
      actualLegDistanceM: null,
      actualLegDurationS: null,
      plannedArriveAt: '2026-11-29T08:00:00.000Z',
      actualArriveAt: null,
      deliveredAt: '2026-11-29T08:05:00.000Z',
    });
  });
});

describe('entryFees', () => {
  const fees = (over: Partial<CarrierFees>): CarrierFees => ({
    feeXeMay: null,
    feeBanTai: null,
    feeTaiNho: null,
    feeTaiLon: null,
    yard: null,
    pickupAddress: null,
    ...over,
  });
  const carriers = new Map([
    [7, fees({ feeBanTai: 30000, feeTaiNho: 50000, pickupAddress: 'Bãi A' })],
    [8, fees({ feeXeMay: 20000, feeBanTai: 70000, pickupAddress: 'Bãi B' })],
  ]);
  const stops = [
    stop({ id: 1, seq: 0, kind: 'depot_out' }),
    stop({ id: 2, seq: 1, kind: 'carrier', carrierId: 7 }),
    stop({ id: 3, seq: 2, kind: 'customer' }),
    stop({ id: 4, seq: 3, kind: 'carrier', carrierId: 8 }),
    stop({ id: 5, seq: 4, kind: 'carrier', carrierId: 8, status: 'skipped' }),
    stop({
      id: 6,
      seq: 5,
      kind: 'carrier',
      carrierId: null,
      flag: 'no_carrier',
    }),
  ];

  it('mỗi bến 1 lần phí theo loại xe; bỏ điểm bỏ qua / chưa gắn chành', () => {
    const r = entryFees('PICKUP', stops, carriers);
    expect(r).toMatchObject({ entryFee: 100000, entryFeeMissing: 0 });
    expect([...r.stopFee]).toEqual([
      [2, { fee: 30000, sharedWith: null }],
      [4, { fee: 70000, sharedWith: null }],
    ]);
  });

  it('chành khác nhau cùng 1 bến (Bến bãi / địa chỉ, khác điểm dừng) → tính 1 lần ở điểm ghé đầu, lấy mức cao nhất', () => {
    const ben = new Map([
      [
        11,
        fees({ feeTaiNho: 30000, yard: 'Tố Hữu', pickupAddress: '29 Tố Hữu' }),
      ],
      [12, fees({ feeTaiNho: 40000, yard: 'to huu', pickupAddress: 'khác' })],
      [13, fees({ feeTaiNho: 50000, pickupAddress: 'Cảng HN - Cua C' })],
      [14, fees({ feeTaiNho: null, pickupAddress: 'cang hn cua c' })],
    ]);
    const r = entryFees(
      'TRUCK_SMALL',
      [
        stop({ id: 21, seq: 3, kind: 'carrier', carrierId: 12 }),
        stop({ id: 22, seq: 1, kind: 'carrier', carrierId: 11 }),
        stop({ id: 23, seq: 2, kind: 'carrier', carrierId: 13 }),
        stop({ id: 24, seq: 4, kind: 'carrier', carrierId: 14 }),
      ],
      ben,
    );
    expect(r).toMatchObject({ entryFee: 90000, entryFeeMissing: 0 });
    expect(Object.fromEntries(r.stopFee)).toEqual({
      22: { fee: 40000, sharedWith: null },
      21: { fee: null, sharedWith: 1 },
      23: { fee: 50000, sharedWith: null },
      24: { fee: null, sharedWith: 2 },
    });
  });

  it('bến chưa có phí cho loại xe / loại xe không có cột phí → đếm thiếu', () => {
    expect(entryFees('TRUCK_SMALL', stops, carriers)).toMatchObject({
      entryFee: 50000,
      entryFeeMissing: 1,
    });
    expect(entryFees('CAR', stops, carriers)).toMatchObject({
      entryFee: 0,
      entryFeeMissing: 2,
    });
  });

  it('chuyến không vào chành → null', () => {
    expect(
      entryFees('PICKUP', [stop({ id: 9, seq: 1 })], carriers).entryFee,
    ).toBe(null);
  });
});

describe('stopPackingSlips', () => {
  const slip = (id: number, min: number) => ({
    id,
    code: `BD${id}`,
    createdAt: new Date(`2026-11-29T08:${String(min).padStart(2, '0')}:00Z`),
    numberOfPackages: 2,
    paymentMethod: 'cash',
    cashAmount: { toString: () => '150000' },
    note: null,
    creator: { name: 'Tài xế A' },
    _count: { images: 1 },
  });
  const s1 = slip(1, 30);
  const s2 = slip(2, 10);
  const links = [
    { invoiceId: 11, consignmentId: null, packingSlip: s1 },
    { invoiceId: 12, consignmentId: null, packingSlip: s1 },
    { invoiceId: null, consignmentId: 21, packingSlip: s2 },
    { invoiceId: 99, consignmentId: null, packingSlip: slip(3, 0) },
  ];
  const code = (l: (typeof links)[number]) =>
    l.invoiceId != null ? `HD${l.invoiceId}` : `KG${l.consignmentId}`;

  it('chỉ báo đơn của chứng từ ở điểm, mỗi báo đơn 1 lần kèm mã chứng từ, theo giờ tạo', () => {
    const r = stopPackingSlips(
      { invoiceIds: [11, 12], consignmentIds: [21] },
      links,
      code,
    );
    expect(r.map((x) => [x.code, x.docs])).toEqual([
      ['BD2', ['KG21']],
      ['BD1', ['HD11', 'HD12']],
    ]);
    expect(r[1]).toMatchObject({
      createdAt: '2026-11-29T08:30:00.000Z',
      creatorName: 'Tài xế A',
      cashAmount: 150000,
      imageCount: 1,
    });
  });

  it('điểm không có chứng từ khớp → rỗng', () => {
    expect(
      stopPackingSlips({ invoiceIds: [5], consignmentIds: [] }, links, code),
    ).toEqual([]);
  });
});
