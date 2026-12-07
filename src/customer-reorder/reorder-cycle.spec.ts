import {
  customerReorder,
  dueProducts,
  dueStocks,
  isControlCustomer,
  lostAfterDays,
  productCycles,
  productStocks,
  remindedThisCycle,
  type ProductCycle,
  type ProductStock,
} from './reorder-cycle';

const TODAY = '2026-12-07';

describe('productCycles', () => {
  it('chu kỳ từng món = trung vị khoảng cách giữa các ngày mua; cùng ngày tính 1; món < 3 ngày bị bỏ', () => {
    const cycles = productCycles(
      new Map([
        // khoảng cách 10, 9, 12 → trung vị 10
        [
          1,
          [
            '2026-10-01',
            '2026-10-11',
            '2026-10-11',
            '2026-10-20',
            '2026-11-01',
          ],
        ],
        [2, ['2026-11-01', '2026-11-20']],
      ]),
      TODAY,
    );
    expect(cycles).toEqual([
      {
        productId: 1,
        cycleDays: 10,
        lastDay: '2026-11-01',
        daysSince: 36,
        ratio: 3.6,
        times: 4,
      },
    ]);
  });
});

const cycle = (
  productId: number,
  daysSince: number,
  cycleDays = 10,
): ProductCycle => ({
  productId,
  cycleDays,
  lastDay: '2026-11-20',
  daysSince,
  ratio: daysSince / cycleDays,
  times: 5,
});

describe('dueProducts (gợi ý bán thêm)', () => {
  it('quá 1,2 chu kỳ → trễ; đã bỏ → không; món trễ nhất trước', () => {
    expect(lostAfterDays(10)).toBe(40);
    expect(lostAfterDays(5)).toBe(30);
    expect(lostAfterDays(60)).toBe(120);
    const due = dueProducts(
      [cycle(1, 11), cycle(2, 13), cycle(3, 35), cycle(4, 41)],
      1.2,
    );
    expect(due.map((d) => d.productId)).toEqual([3, 2]);
  });
});

describe('productStocks', () => {
  const buys = (list: [string, number][]) =>
    list.map(([day, qty]) => ({ day, qty }));

  it('tốc độ dùng = SL các lần trước lần cuối / số ngày; lần cuối đủ dùng → ngày hết hàng', () => {
    // 01/10 → 01/11 (31 ngày) dùng hết 2 + 2 + 4 = 8 gói → ~0,26 gói/ngày; lần cuối 2 gói đủ ~8 ngày → hết 09/11
    const [s] = productStocks(
      new Map([
        [
          1,
          buys([
            ['2026-10-01', 2],
            ['2026-10-11', 2],
            ['2026-10-20', 3],
            ['2026-10-20', 1],
            ['2026-11-01', 2],
          ]),
        ],
      ]),
      '2026-11-06',
    );
    expect(s).toMatchObject({
      productId: 1,
      times: 4,
      lastDay: '2026-11-01',
      lastQty: 2,
      coverDays: 8,
      runOutDay: '2026-11-09',
      daysSince: 5,
      daysLeft: 3,
    });
    expect(s.perDay).toBeCloseTo(8 / 31);
  });

  it('lần cuối lấy gấp đôi → đủ dùng lâu gấp đôi', () => {
    const [s] = productStocks(
      new Map([
        [
          1,
          buys([
            ['2026-10-01', 10],
            ['2026-10-11', 10],
            ['2026-10-21', 20],
          ]),
        ],
      ]),
      '2026-11-01',
    );
    expect(s).toMatchObject({
      perDay: 1,
      coverDays: 20,
      runOutDay: '2026-11-10',
      daysLeft: 9,
    });
  });

  it('mua dưới 3 ngày khác nhau hoặc số lượng 0 → bỏ', () => {
    expect(
      productStocks(
        new Map([
          [
            1,
            buys([
              ['2026-10-01', 2],
              ['2026-10-01', 2],
              ['2026-10-11', 2],
            ]),
          ],
          [
            2,
            buys([
              ['2026-10-01', 0],
              ['2026-10-11', 0],
              ['2026-10-21', 2],
            ]),
          ],
        ]),
        '2026-11-01',
      ),
    ).toEqual([]);
  });
});

const stock = (
  productId: number,
  daysSince: number,
  coverDays = 10,
): ProductStock => ({
  productId,
  times: 5,
  lastDay: '2026-11-20',
  daysSince,
  perDay: 1,
  lastQty: coverDays,
  coverDays,
  runOutDay: '2026-11-30',
  daysLeft: coverDays - daysSince,
  ratio: daysSince / coverDays,
});

describe('dueStocks', () => {
  it('còn ≤ 2 ngày là hết hoặc đã hết → nhắc; còn 3 ngày / đã bỏ / vừa mua hôm nay → không', () => {
    const due = dueStocks([
      stock(1, 7),
      stock(2, 8),
      stock(3, 35),
      stock(4, 41),
      stock(5, 0, 1),
    ]);
    expect(due.map((d) => d.productId)).toEqual([3, 2]);
  });
});

describe('customerReorder', () => {
  const base = {
    today: TODAY,
    lastPurchaseDay: '2026-12-05',
    isControl: false,
    openOrders: 0,
    lastReminderDay: null,
  };

  it('khách vẫn mua đều món khác nhưng sắp hết 1 món → cần nhắc đúng món đó', () => {
    const r = customerReorder([stock(1, 2, 7), stock(2, 25, 10)], base)!;
    expect(r.status).toBe('due');
    expect(r.dueItems.map((d) => d.productId)).toEqual([2]);
    expect(r.lead.productId).toBe(2);
  });

  it('nhắc trước 2 ngày: còn 2 ngày là hết → cần nhắc; còn 3 ngày → chưa', () => {
    expect(customerReorder([stock(1, 8)], base)!.status).toBe('due');
    expect(customerReorder([stock(1, 7)], base)!.status).toBe('not_due');
  });

  it('mọi món đều đã bỏ → lost; còn 1 món chưa bỏ thì không lost', () => {
    expect(customerReorder([stock(1, 50), stock(2, 45)], base)!.status).toBe(
      'lost',
    );
    const r = customerReorder([stock(1, 50), stock(2, 5)], base)!;
    expect(r.status).toBe('not_due');
    expect(r.lead.productId).toBe(2);
  });

  it('đối chứng → đơn mở → đã nhắc', () => {
    const due = [stock(1, 15)];
    expect(
      customerReorder(due, { ...base, isControl: true, openOrders: 1 })!.status,
    ).toBe('control');
    expect(customerReorder(due, { ...base, openOrders: 2 })!.status).toBe(
      'skip_open_order',
    );
    expect(
      customerReorder(due, { ...base, lastReminderDay: '2026-12-06' })!.status,
    ).toBe('skip_reminded');
  });

  it('không có món quen → null', () => {
    expect(customerReorder([], base)).toBeNull();
  });
});

describe('remindedThisCycle', () => {
  it('nhắc sau lần mua cuối, chưa qua chu kỳ ngắn nhất → không nhắc lại', () => {
    expect(
      remindedThisCycle(10, '2026-11-20', '2026-12-01', '2026-12-10'),
    ).toBe(true);
  });
  it('đủ 1 chu kỳ kể từ lần nhắc → nhắc lại được', () => {
    expect(
      remindedThisCycle(10, '2026-11-20', '2026-12-01', '2026-12-11'),
    ).toBe(false);
  });
  it('khách mua lại (món bất kỳ) sau lần nhắc → chu kỳ mới', () => {
    expect(
      remindedThisCycle(10, '2026-12-03', '2026-12-01', '2026-12-05'),
    ).toBe(false);
  });
  it('chưa nhắc', () => {
    expect(remindedThisCycle(10, '2026-11-20', null, '2026-12-01')).toBe(false);
  });
});

describe('isControlCustomer', () => {
  it('ổn định và chiếm khoảng 20% khách', () => {
    const ids = Array.from({ length: 20_000 }, (_, i) => i + 1);
    const share = ids.filter(isControlCustomer).length / ids.length;
    expect(share).toBeGreaterThan(0.18);
    expect(share).toBeLessThan(0.22);
    expect(isControlCustomer(12345)).toBe(isControlCustomer(12345));
  });
});
