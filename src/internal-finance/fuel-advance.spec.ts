import {
  FUEL_ADVANCE_FROM,
  buildFuelAdvanceLedger,
  changeFuelAdvanceConfig,
  fuelAdvanceEnabled,
  fuelAdvanceEntryWhere,
  fuelAdvanceFromManual,
  fuelAdvanceFromVoucher,
  fuelAdvanceUsedWhere,
  fuelApprovedAt,
  isFuelAdvanceEntry,
  isKhoHnFuelVoucher,
  loadFuelAdvancePeriods,
  resolveFuelAdvanceConfig,
  serializeFuelAdvanceConfig,
} from './fuel-advance';

/** Chưa từng bấm công tắc: đang bật từ 14/11/2026 cho mọi xe Kho HN. */
const DEFAULT_CONFIG = resolveFuelAdvanceConfig(null);
const DEFAULT_PERIODS = DEFAULT_CONFIG.periods;

const METHOD = 'widget17321753417610001';
const CASH_SOURCE = 'widget17643292059530001';
const AMOUNT = 'widget17321752802850001';

function voucherForm(patch: Record<string, unknown> = {}) {
  const fields = {
    department: 'Kho Hà Nội',
    expenseType: 'Chi phí kho',
    expenseItem: 'Xăng xe: oto, xe tại kho',
    method: 'Chuyển khoản công ty',
    cashSource: '',
    amount: 20000000,
    ...patch,
  };
  return JSON.stringify([
    { id: METHOD, name: 'Phương thức thanh toán', value: fields.method },
    { id: CASH_SOURCE, name: 'Nguồn Tiền Mặt', value: fields.cashSource },
    { id: AMOUNT, name: 'Số tiền', value: fields.amount },
    { id: 'a', name: 'Chi phí thuộc phòng ban', value: fields.department },
    { id: 'b', name: 'Loại chi phí', value: fields.expenseType },
    { id: 'c', name: 'Khoản mục chi phí', value: fields.expenseItem },
  ]);
}

const voucher = (patch: Record<string, unknown> = {}, id = 1) => ({
  id,
  completedAt: new Date('2026-11-15T03:00:00.000Z'),
  amount: 20000000,
  description: 'Ứng xăng tháng 11',
  requesterName: 'Kế toán',
  form: voucherForm(patch),
});

describe('Kho HN fuel advance', () => {
  it('only takes PHIẾU CHI for Kho Hà Nội / Chi phí kho / Xăng xe, with or without accents', () => {
    expect(
      isKhoHnFuelVoucher({
        department: 'Kho Hà Nội',
        expenseType: 'Chi phí kho',
        expenseItem: 'Xăng xe: oto, xe tại kho',
      }),
    ).toBe(true);
    expect(
      isKhoHnFuelVoucher({
        department: 'kho ha noi',
        expenseType: 'chi phi kho',
        expenseItem: 'xang xe oto xe tai kho',
      }),
    ).toBe(true);
    for (const wrong of [
      { department: 'Kho Sài Gòn' },
      { expenseType: 'Chi phí văn phòng' },
      { expenseItem: 'Sửa chữa, bảo dưỡng; oto xe máy' },
      { department: null },
    ])
      expect(
        isKhoHnFuelVoucher({
          department: 'Kho Hà Nội',
          expenseType: 'Chi phí kho',
          expenseItem: 'Xăng xe: oto, xe tại kho',
          ...wrong,
        }),
      ).toBe(false);
  });

  it('counts every payment method and keeps the cash source of cash vouchers', () => {
    expect(fuelAdvanceFromVoucher(voucher())).toMatchObject({
      amount: 20000000,
      method: 'Chuyển khoản công ty',
      cashSource: null,
      cashAmount: null,
    });
    expect(
      fuelAdvanceFromVoucher(
        voucher({ method: 'Tiền mặt', cashSource: 'Tiền Mặt Văn Phòng HN' }),
      ),
    ).toMatchObject({
      amount: 20000000,
      cashSource: 'Tiền Mặt Văn Phòng HN',
      cashAmount: 20000000,
    });
    expect(fuelAdvanceFromVoucher(voucher({ department: 'Kho SG' }))).toBe(
      null,
    );
    expect(
      fuelAdvanceFromVoucher({ ...voucher(), form: 'không phải JSON' }),
    ).toBe(null);
  });

  it('turns a manual advance into an advance row without fund details', () => {
    expect(
      fuelAdvanceFromManual({
        id: 3,
        occurredAt: FUEL_ADVANCE_FROM,
        amount: '20000000',
        note: 'Ứng xăng trước khi lên POS',
        creatorName: 'Kế toán kho',
      }),
    ).toEqual({
      source: 'MANUAL',
      id: 3,
      at: FUEL_ADVANCE_FROM,
      amount: 20000000,
      description: 'Ứng xăng trước khi lên POS',
      requesterName: 'Kế toán kho',
      method: null,
      cashSource: null,
      cashAmount: null,
    });
  });

  it('applies to Kho HN fuel from 14/11/2026 only', () => {
    const at = (iso: string) => new Date(iso);
    expect(
      isFuelAdvanceEntry(
        {
          branchId: 6,
          category: 'FUEL',
          occurredAt: FUEL_ADVANCE_FROM,
          vehicleId: 7,
        },
        DEFAULT_PERIODS,
      ),
    ).toBe(true);
    expect(
      isFuelAdvanceEntry(
        {
          branchId: 6,
          category: 'FUEL',
          occurredAt: at('2026-11-13T16:59:59.000Z'),
          vehicleId: 7,
        },
        DEFAULT_PERIODS,
      ),
    ).toBe(false);
    expect(
      isFuelAdvanceEntry(
        {
          branchId: 1,
          category: 'FUEL',
          occurredAt: at('2026-11-20T00:00:00.000Z'),
          vehicleId: 7,
        },
        DEFAULT_PERIODS,
      ),
    ).toBe(false);
    expect(
      isFuelAdvanceEntry(
        {
          branchId: 6,
          category: 'VEHICLE_CARE',
          occurredAt: at('2026-11-20T00:00:00.000Z'),
          vehicleId: 7,
        },
        DEFAULT_PERIODS,
      ),
    ).toBe(false);
  });

  it('defaults to one open period from 14/11/2026 for every Kho HN vehicle when never toggled', () => {
    expect(DEFAULT_CONFIG).toEqual({
      vehicleIds: null,
      periods: [{ from: FUEL_ADVANCE_FROM, to: null, vehicleIds: null }],
    });
    expect(fuelAdvanceEnabled(DEFAULT_PERIODS)).toBe(true);
    // Dòng sai dạng bị bỏ, còn lại sắp theo thời gian; xe bỏ trùng, sắp tăng.
    expect(
      resolveFuelAdvanceConfig({
        vehicleIds: [9, 3, 3, 'x', -1],
        periods: [
          { from: '2026-12-20T03:00:00.000Z', to: null, vehicleIds: [9, 3] },
          { from: 'không phải ngày', to: null },
          { from: '2026-11-13T17:00:00.000Z', to: '2026-12-10T08:00:00.000Z' },
        ],
      }),
    ).toEqual({
      vehicleIds: [3, 9],
      periods: [
        {
          from: new Date('2026-11-13T17:00:00.000Z'),
          to: new Date('2026-12-10T08:00:00.000Z'),
          vehicleIds: null,
        },
        {
          from: new Date('2026-12-20T03:00:00.000Z'),
          to: null,
          vehicleIds: [3, 9],
        },
      ],
    });
  });

  it('still reads the old array-only column (before vehicles could be chosen)', () => {
    expect(
      resolveFuelAdvanceConfig([
        { from: '2026-11-13T17:00:00.000Z', to: '2026-12-10T08:00:00.000Z' },
      ]),
    ).toEqual({
      vehicleIds: null,
      periods: [
        {
          from: new Date('2026-11-13T17:00:00.000Z'),
          to: new Date('2026-12-10T08:00:00.000Z'),
          vehicleIds: null,
        },
      ],
    });
  });

  it('reads the periods from settings, default when the row or column is empty', async () => {
    const findFirst = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        fuelAdvancePeriods: {
          vehicleIds: [3],
          periods: [
            {
              from: '2026-11-13T17:00:00.000Z',
              to: '2026-12-10T08:00:00.000Z',
              vehicleIds: null,
            },
          ],
        },
      });
    const db = { settings: { findFirst } } as any;

    expect(await loadFuelAdvancePeriods(db)).toEqual(DEFAULT_PERIODS);
    expect(fuelAdvanceEnabled(await loadFuelAdvancePeriods(db))).toBe(false);
  });

  it('closes the open period when turned off and opens a new one with the chosen vehicles when turned on', () => {
    const off = new Date('2026-12-10T08:00:00.000Z');
    const on = new Date('2026-12-20T03:00:00.000Z');
    const afterOff = changeFuelAdvanceConfig(
      DEFAULT_CONFIG,
      { enabled: false },
      off,
    );
    expect(afterOff).toEqual({
      vehicleIds: null,
      periods: [{ from: FUEL_ADVANCE_FROM, to: off, vehicleIds: null }],
    });
    expect(fuelAdvanceEnabled(afterOff.periods)).toBe(false);
    // Bấm tắt lần nữa: không đổi.
    expect(changeFuelAdvanceConfig(afterOff, { enabled: false }, on)).toBe(
      afterOff,
    );

    const afterOn = changeFuelAdvanceConfig(
      afterOff,
      { enabled: true, vehicleIds: [9, 3] },
      on,
    );
    expect(afterOn).toEqual({
      vehicleIds: [3, 9],
      periods: [
        { from: FUEL_ADVANCE_FROM, to: off, vehicleIds: null },
        { from: on, to: null, vehicleIds: [3, 9] },
      ],
    });
    // Lưu rồi đọc lại ra đúng cấu hình.
    expect(
      resolveFuelAdvanceConfig(
        JSON.parse(JSON.stringify(serializeFuelAdvanceConfig(afterOn))),
      ),
    ).toEqual(afterOn);
  });

  it('changing vehicles while on closes the period and opens a new one from now', () => {
    const pick = new Date('2026-12-10T08:00:00.000Z');
    const repick = new Date('2026-12-12T08:00:00.000Z');
    const picked = changeFuelAdvanceConfig(
      DEFAULT_CONFIG,
      { vehicleIds: [3, 9] },
      pick,
    );
    expect(picked).toEqual({
      vehicleIds: [3, 9],
      periods: [
        { from: FUEL_ADVANCE_FROM, to: pick, vehicleIds: null },
        { from: pick, to: null, vehicleIds: [3, 9] },
      ],
    });
    // Cùng danh sách (thứ tự khác): không đổi.
    expect(
      changeFuelAdvanceConfig(picked, { vehicleIds: [9, 3] }, repick),
    ).toBe(picked);
    // Bỏ xe 9: đóng khoảng cũ, mở khoảng mới chỉ còn xe 3.
    expect(
      changeFuelAdvanceConfig(picked, { vehicleIds: [3] }, repick).periods,
    ).toEqual([
      { from: FUEL_ADVANCE_FROM, to: pick, vehicleIds: null },
      { from: pick, to: repick, vehicleIds: [3, 9] },
      { from: repick, to: null, vehicleIds: [3] },
    ]);
  });

  it('changing vehicles while off only keeps the list for the next turn on', () => {
    const off = new Date('2026-12-10T08:00:00.000Z');
    const pick = new Date('2026-12-11T08:00:00.000Z');
    const on = new Date('2026-12-12T08:00:00.000Z');
    const afterOff = changeFuelAdvanceConfig(
      DEFAULT_CONFIG,
      { enabled: false },
      off,
    );
    const picked = changeFuelAdvanceConfig(afterOff, { vehicleIds: [3] }, pick);
    expect(picked).toEqual({ vehicleIds: [3], periods: afterOff.periods });

    expect(
      changeFuelAdvanceConfig(picked, { enabled: true }, on).periods,
    ).toEqual([
      { from: FUEL_ADVANCE_FROM, to: off, vehicleIds: null },
      { from: on, to: null, vehicleIds: [3] },
    ]);
  });

  it('deducts only fuel poured inside an open period, by a chosen vehicle', () => {
    const off = new Date('2026-12-10T08:00:00.000Z');
    const on = new Date('2026-12-20T03:00:00.000Z');
    const { periods } = changeFuelAdvanceConfig(
      changeFuelAdvanceConfig(DEFAULT_CONFIG, { enabled: false }, off),
      { enabled: true, vehicleIds: [3] },
      on,
    );
    const fuel = (iso: string, vehicleId: number | null = 3) => ({
      branchId: 6,
      category: 'FUEL',
      occurredAt: new Date(iso),
      vehicleId,
    });

    // Đổ trước lúc tắt: vẫn trừ tiền ứng, mọi xe (khoảng mặc định).
    expect(isFuelAdvanceEntry(fuel('2026-12-10T07:59:59.000Z'), periods)).toBe(
      true,
    );
    expect(
      isFuelAdvanceEntry(fuel('2026-12-10T07:59:59.000Z', 9), periods),
    ).toBe(true);
    // Từ lúc tắt tới lúc bật lại: vào Approval tuần.
    expect(isFuelAdvanceEntry(fuel('2026-12-10T08:00:00.000Z'), periods)).toBe(
      false,
    );
    expect(isFuelAdvanceEntry(fuel('2026-12-15T00:00:00.000Z'), periods)).toBe(
      false,
    );
    // Từ lúc bật lại: chỉ xe 3 trừ tiền ứng; xe khác / không gắn xe vào Approval tuần.
    expect(isFuelAdvanceEntry(fuel('2026-12-20T03:00:00.000Z'), periods)).toBe(
      true,
    );
    expect(
      isFuelAdvanceEntry(fuel('2026-12-20T03:00:00.000Z', 9), periods),
    ).toBe(false);
    expect(
      isFuelAdvanceEntry(fuel('2026-12-20T03:00:00.000Z', null), periods),
    ).toBe(false);
  });

  it('builds the where for every period, with its vehicles, and one that matches nothing without periods', () => {
    const off = new Date('2026-12-10T08:00:00.000Z');
    const on = new Date('2026-12-20T03:00:00.000Z');
    const { periods } = changeFuelAdvanceConfig(
      changeFuelAdvanceConfig(DEFAULT_CONFIG, { enabled: false }, off),
      { enabled: true, vehicleIds: [3, 9] },
      on,
    );

    expect(fuelAdvanceEntryWhere(periods)).toEqual({
      branchId: 6,
      category: 'FUEL',
      OR: [
        { occurredAt: { gte: FUEL_ADVANCE_FROM, lt: off } },
        { occurredAt: { gte: on }, vehicleId: { in: [3, 9] } },
      ],
    });
    expect(fuelAdvanceEntryWhere(DEFAULT_PERIODS)).toEqual({
      branchId: 6,
      category: 'FUEL',
      OR: [{ occurredAt: { gte: FUEL_ADVANCE_FROM } }],
    });
    expect(fuelAdvanceEntryWhere([])).toEqual({
      branchId: 6,
      category: 'FUEL',
      id: { in: [] },
    });
  });

  it('keeps both the period OR and the weekly batch OR in the used where', () => {
    const where = fuelAdvanceUsedWhere(DEFAULT_PERIODS) as any;

    expect(where.AND[0]).toEqual(fuelAdvanceEntryWhere(DEFAULT_PERIODS));
    expect(where.AND[1].OR[0]).toEqual({ weeklyBatchId: null });
    expect(where.AND[1]).toMatchObject({
      direction: 'EXPENSE',
      cashIssued: false,
      cashFlowId: null,
    });
  });

  it('deducts a fuel entry when its second tick lands', () => {
    expect(
      fuelApprovedAt({
        managerReviewedAt: new Date('2026-11-16T02:00:00.000Z'),
        accountantReviewedAt: new Date('2026-11-17T09:00:00.000Z'),
      }),
    ).toEqual(new Date('2026-11-17T09:00:00.000Z'));
  });

  it('builds the opening balance, running balance, overspend and totals per creator', () => {
    const advance = (id: number, iso: string, amount: number) => ({
      source: 'LARK' as const,
      id,
      at: new Date(iso),
      amount,
      description: null,
      requesterName: null,
      method: null,
      cashSource: null,
      cashAmount: null,
    });
    const fuel = (
      id: number,
      iso: string,
      amount: number,
      creator: number,
    ) => ({
      id,
      code: `XD${id}`,
      at: new Date(iso),
      occurredAt: new Date(iso),
      amount,
      vehicle: '29D',
      creatorId: creator,
      creatorName: `Lái xe ${creator}`,
    });
    const ledger = buildFuelAdvanceLedger(
      [
        advance(1, '2026-11-14T03:00:00.000Z', 20000000),
        advance(2, '2026-11-25T03:00:00.000Z', 5000000),
      ],
      [
        fuel(10, '2026-11-15T03:00:00.000Z', 3000000, 7),
        fuel(11, '2026-11-20T03:00:00.000Z', 15000000, 7),
        fuel(12, '2026-11-21T03:00:00.000Z', 6000000, 8),
        fuel(13, '2026-11-26T03:00:00.000Z', 1000000, 8),
      ],
      {
        from: new Date('2026-11-19T17:00:00.000Z'),
        to: new Date('2026-11-25T17:00:00.000Z'),
      },
    );

    // Trước kỳ: ứng 20tr, đã dùng 3tr.
    expect(ledger.opening).toBe(17000000);
    expect(ledger.advanced).toBe(5000000);
    expect(ledger.used).toBe(21000000);
    expect(ledger.closing).toBe(1000000);
    expect(ledger.rows.map((row) => [row.kind, row.id, row.balance])).toEqual([
      ['FUEL', 11, 2000000],
      // Dùng vượt số ứng: số dư âm.
      ['FUEL', 12, -4000000],
      ['ADVANCE', 2, 1000000],
    ]);
    expect(ledger.byCreator).toEqual([
      { creatorId: 7, creatorName: 'Lái xe 7', count: 1, amount: 15000000 },
      { creatorId: 8, creatorName: 'Lái xe 8', count: 1, amount: 6000000 },
    ]);
  });
});
