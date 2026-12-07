import {
  overdueItems,
  stockDueItems,
  togetherItems,
  UpsellService,
  usualItems,
} from './upsell.service';

const NOW = new Date('2026-11-23T03:00:00Z');
const d = (s: string) => new Date(`${s}T03:00:00Z`);

describe('overdueItems (chu kỳ = trung vị khoảng cách, trễ > 1,2 × chu kỳ)', () => {
  it('món mua đều 10 ngày/lần, 20 ngày chưa mua → trễ', () => {
    const purchases = [
      '2026-10-04',
      '2026-10-14',
      '2026-10-24',
      '2026-11-03',
    ].map((x) => ({
      productId: 1,
      date: d(x),
    }));
    expect(overdueItems(purchases, NOW)).toEqual([
      {
        productId: 1,
        lastDate: '2026-11-03',
        cycleDays: 10,
        daysSince: 20,
        times: 4,
      },
    ]);
  });
  it('chưa tới hạn, hoặc mua < 3 ngày khác nhau → không gợi ý', () => {
    const due = ['2026-10-23', '2026-11-02', '2026-11-12', '2026-11-20'].map(
      (x) => ({ productId: 2, date: d(x) }),
    );
    const few = ['2026-09-01', '2026-09-01', '2026-10-01'].map((x) => ({
      productId: 3,
      date: d(x),
    }));
    expect(overdueItems([...due, ...few], NOW)).toEqual([]);
  });
  it('trễ quá lâu (> 4 chu kỳ hoặc > 120 ngày) coi như đã bỏ → không gợi ý', () => {
    const stopped = ['2026-04-01', '2026-04-08', '2026-04-15'].map((x) => ({
      productId: 7,
      date: d(x),
    }));
    expect(overdueItems(stopped, NOW)).toEqual([]);
  });
  it('xếp theo mức trễ so với chu kỳ', () => {
    const a = ['2026-08-01', '2026-08-31', '2026-09-30'].map((x) => ({
      productId: 10,
      date: d(x),
    })); // 30 ngày, trễ ~54
    const b = ['2026-10-20', '2026-10-25', '2026-10-30'].map((x) => ({
      productId: 11,
      date: d(x),
    })); // 5 ngày, trễ 24
    expect(overdueItems([...a, ...b], NOW).map((x) => x.productId)).toEqual([
      11, 10,
    ]);
  });
});

describe('togetherItems', () => {
  // Món 1 (mứt) hay đi kèm món 2 (siro); món 3 phổ biến khắp nơi (lift thấp)
  const baskets = new Map<number, Set<number>>();
  let id = 0;
  for (let i = 0; i < 10; i++) baskets.set(++id, new Set([1, 2, 3]));
  for (let i = 0; i < 40; i++) baskets.set(++id, new Set([3, 4]));
  for (let i = 0; i < 10; i++) baskets.set(++id, new Set([5]));

  it('gợi ý món hay đi kèm mà khách chưa mua, theo lift', () => {
    const result = togetherItems(baskets, [1], new Set([1]));
    expect(result.map((r) => r.productId)).toEqual([2]);
    expect(result[0]).toMatchObject({ withId: 1, confidence: 1 });
  });
  it('bỏ món khách đã mua và cặp dưới 5 hoá đơn', () => {
    expect(togetherItems(baskets, [1], new Set([1, 2]))).toEqual([]);
    expect(
      togetherItems(new Map([[1, new Set([1, 9])]]), [1], new Set([1])),
    ).toEqual([]);
  });
});

describe('usualItems (món khách hay lấy)', () => {
  it('xếp theo số ngày mua; chu kỳ chỉ khi mua ≥ 3 ngày', () => {
    const items = usualItems([
      { productId: 1, date: d('2026-10-01') },
      { productId: 1, date: d('2026-10-01') },
      { productId: 1, date: d('2026-10-11') },
      { productId: 1, date: d('2026-10-21') },
      { productId: 2, date: d('2026-11-01') },
      { productId: 2, date: d('2026-11-05') },
    ]);
    expect(items).toEqual([
      { productId: 1, lastDate: '2026-10-21', cycleDays: 10, times: 3 },
      { productId: 2, lastDate: '2026-11-05', cycleDays: null, times: 2 },
    ]);
  });
});

describe('stockDueItems (nhắc đặt lại theo tốc độ dùng)', () => {
  it('dùng 1 gói/ngày, lần cuối lấy 10 gói ngày 15/11 → hết 25/11, ngày 23/11 còn 2 ngày → nhắc', () => {
    const buy = (productId: number, day: string, qty: number) => ({
      productId,
      date: d(day),
      qty,
    });
    const items = stockDueItems(
      [
        buy(1, '2026-10-26', 10),
        buy(1, '2026-11-05', 10),
        buy(1, '2026-11-15', 10),
        // món 2: lần cuối lấy 20 gói → còn 12 ngày → chưa nhắc
        buy(2, '2026-10-26', 10),
        buy(2, '2026-11-05', 10),
        buy(2, '2026-11-15', 20),
      ],
      NOW,
    );
    expect(items).toEqual([
      expect.objectContaining({
        productId: 1,
        runOutDay: '2026-11-25',
        daysLeft: 2,
      }),
    ]);
  });
});

describe('UpsellService.reorderFacts — món Sale chọn', () => {
  const line = (productId: number, day: string, quantity: number) => ({
    productId,
    quantity,
    invoice: { purchaseDate: d(day) },
  });
  // Món 1, 2 sắp hết; món 3 còn nhiều hàng (chưa đến lúc nhắc); khách lấy cả 3
  const lines = [
    ...['2026-10-26', '2026-11-05', '2026-11-15'].flatMap((day) => [
      line(1, day, 10),
      line(2, day, 10),
      line(3, day, 10),
    ]),
    line(3, '2026-11-20', 100),
  ];
  const make = () => {
    const prisma: any = {
      invoiceDetail: {
        findMany: jest.fn(({ where }) =>
          Promise.resolve(where.invoice.customerId ? lines : []),
        ),
      },
      packingSlip: { findFirst: jest.fn().mockResolvedValue(null) },
      product: {
        findMany: jest.fn(({ where }) =>
          where.id.in.map((id: number) => ({
            id,
            code: `SP${id}`,
            name: `Món ${id}`,
            unit: 'Túi',
            cargoType: null,
            isActive: true,
            isDirectSale: true,
          })),
        ),
      },
    };
    const compose: any = {
      bookPrices: jest.fn(async (_a, _c, ids: number[]) => ({
        book: 'Bảng giá chung',
        prices: new Map(ids.map((id) => [id, 100_000])),
      })),
    };
    return new UpsellService(prisma, compose);
  };

  it('không chọn → các món sắp hết, bù món hay lấy', async () => {
    const facts = await make().reorderFacts(
      { id: 1 } as any,
      9,
      undefined,
      NOW,
    );
    expect(facts).toContain('Món khách hay lấy');
    expect(facts).toContain('Món 1');
    expect(facts).toContain('Món 2');
  });

  it('chọn 1 món → chỉ món đó (kể cả món chưa đến lúc nhắc), không gợi ý thêm', async () => {
    const facts = await make().reorderFacts({ id: 1 } as any, 9, [3], NOW);
    expect(facts).toContain('Món Sale đã chọn để nhắc');
    expect(facts).toContain('Món 3 (Túi): 100.000 đ');
    expect(facts).not.toContain('Món 1');
    expect(facts).not.toContain('Món hay mua kèm');
  });
});
