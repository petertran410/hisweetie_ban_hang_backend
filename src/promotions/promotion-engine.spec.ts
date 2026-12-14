import {
  EngineContext,
  EnginePromotion,
  evaluatePromotions,
  resolveGiftSwapLines,
} from './promotion-engine';
import { PromotionsService } from './promotions.service';

const context = (items: EngineContext['items']): EngineContext => ({
  branchId: 1,
  now: new Date('2026-10-07T10:00:00.000Z'),
  items,
  stockMap: { 999: 100 },
  productNameMap: { 101: 'SP A', 102: 'SP B', 999: 'Quà' },
  productCodeMap: { 101: 'A', 102: 'B', 999: 'GIFT' },
  categoryProductMap: {},
});

const promotion: EnginePromotion = {
  id: 7,
  code: 'KM-7',
  name: 'Mua 2 tặng 1',
  type: 'BUY_X_GET_Y',
  priority: 1,
  stackable: true,
  autoApply: false,
  applyWeekdays: [],
  minOrderValue: 0,
  minQuantity: 0,
  usageCount: 0,
  rewards: [
    {
      buyQuantity: 2,
      rewardType: 'gift',
      rewardProductId: 999,
      rewardQuantity: 1,
      rewardValue: 0,
      buyItems: [{ productId: 101 }, { productId: 102 }],
      rewardItems: [{ productId: 999 }],
    },
  ],
};

describe('promotion engine per-line opt-in', () => {
  it('only counts lines that explicitly enable a promotion', () => {
    const result = evaluatePromotions(
      [promotion],
      context([
        {
          productId: 101,
          quantity: 2,
          price: 100,
          enabledPromotionIds: [7],
        },
        {
          productId: 102,
          quantity: 2,
          price: 100,
          enabledPromotionIds: [],
        },
      ]),
    );

    expect(result.progress[0]).toEqual(
      expect.objectContaining({
        promotionId: 7,
        currentQuantity: 2,
        matchedProductIds: [101],
      }),
    );
    expect(result.eligiblePromotions[0]).toEqual(
      expect.objectContaining({
        promotionId: 7,
        matchedProductIds: [101],
      }),
    );
  });

  it('keeps legacy behavior when enabledPromotionIds is omitted', () => {
    const result = evaluatePromotions(
      [promotion],
      context([
        { productId: 101, quantity: 1, price: 100 },
        { productId: 102, quantity: 1, price: 100 },
      ]),
    );

    expect(result.progress[0]).toEqual(
      expect.objectContaining({
        currentQuantity: 2,
        matchedProductIds: [101, 102],
      }),
    );
  });

  it('does not re-enable excluded lines during invoice re-validation', async () => {
    const service = new PromotionsService({} as any);
    jest.spyOn(service as any, 'loadCandidates').mockResolvedValue([promotion]);
    const buildContext = jest
      .spyOn(service as any, 'buildContext')
      .mockImplementation(
        async (
          _branchId: number,
          _customerId: number | null,
          _userId: number | null,
          _now: Date,
          items: EngineContext['items'],
        ) => context(items),
      );

    const result = await service.evaluateForInvoice({
      branchId: 1,
      items: [
        {
          productId: 101,
          quantity: 2,
          price: 100,
          enabledPromotionIds: [7],
        },
        {
          productId: 102,
          quantity: 2,
          price: 100,
          enabledPromotionIds: [],
        },
      ],
      appliedPromotionIds: [7],
    });

    expect(buildContext).toHaveBeenCalledWith(
      1,
      null,
      null,
      expect.any(Date),
      expect.arrayContaining([
        expect.objectContaining({
          productId: 102,
          enabledPromotionIds: [],
        }),
      ]),
      [promotion],
    );
    expect((result as any).applied[0]).toEqual(
      expect.objectContaining({
        promotionId: 7,
        matchedProductIds: [101],
      }),
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Mua N tặng M cùng loại theo thùng, lọc nhóm hàng + TH + đơn vị, loại trừ SP,
// quà = SP có đơn giá bán trên đơn thấp nhất mỗi suất (ví dụ CT LerMao 12+1).
// ─────────────────────────────────────────────────────────────────────────

const LERMAO = 5;
// id → [tên, danh mục, thương hiệu, đơn vị, số túi/thùng]
const CATALOG: Record<number, [string, string, number, string, number]> = {
  201: ['Mứt Đào', 'Mứt', LERMAO, 'Túi', 12],
  202: ['Mứt Dâu', 'Mứt', LERMAO, 'Túi', 12],
  203: ['Siro Đào', 'Siro', LERMAO, 'túi', 12],
  204: ['Siro Đường Đen 1kg', 'Siro', LERMAO, 'Túi', 12],
  205: ['Mứt Dâu chai', 'Mứt', LERMAO, 'Chai', 12],
  206: ['Mứt hãng khác', 'Mứt', 99, 'Túi', 12],
  207: ['Mứt Xoài 6 túi', 'Mứt', LERMAO, 'Túi', 6],
  // Hàng mẫu thử: cùng nhóm con "Mứt", cùng TH + đơn vị Túi nhưng 1 túi/thùng.
  208: ['Mẫu thử Mứt Đào 100gr', 'Mứt', LERMAO, 'Túi', 1],
};
for (let i = 0; i < 12; i++)
  CATALOG[300 + i] = [`Vị ${i}`, 'Mứt', LERMAO, 'Túi', 12];

/** Dòng giỏ: số THÙNG + giá 1 TÚI (engine nhận SL/giá theo túi). */
const line = (
  productId: number,
  thung: number,
  pricePerTui: number,
  discount = 0,
) => {
  const [, cat, tm, unit, conv] = CATALOG[productId];
  return {
    productId,
    quantity: thung * conv,
    price: pricePerTui,
    discount,
    childName: cat,
    tradeMarkId: tm,
    unit,
    conversionValue: conv,
  };
};

const lermaoCtx = (
  items: EngineContext['items'],
  extra: Partial<EngineContext> = {},
): EngineContext => {
  const ids = Object.keys(CATALOG).map(Number);
  return {
    branchId: 1,
    now: new Date('2026-12-20T03:00:00.000Z'),
    items,
    stockMap: Object.fromEntries(ids.map((id) => [id, 0])),
    normalStockMap: Object.fromEntries(ids.map((id) => [id, 500])),
    productNameMap: Object.fromEntries(ids.map((id) => [id, CATALOG[id][0]])),
    productCodeMap: Object.fromEntries(ids.map((id) => [id, `SP${id}`])),
    conversionValueMap: Object.fromEntries(
      ids.map((id) => [id, CATALOG[id][4]]),
    ),
    categoryProductMap: {},
    ...extra,
  };
};

const lermaoPromo = (
  patch: Partial<EnginePromotion> = {},
): EnginePromotion => ({
  id: 50,
  code: 'LERMAO-12-1',
  name: 'Mua 12 thùng tặng 1 thùng',
  type: 'BUY_N_GET_M_SAME',
  priority: 0,
  stackable: true,
  autoApply: false,
  unitMode: 'carton',
  promoStockMode: 'none',
  applyWeekdays: [],
  minOrderValue: 0,
  minQuantity: 0,
  usageCount: 0,
  rewards: [
    {
      buyQuantity: 12,
      rewardType: 'gift',
      rewardQuantity: 1,
      rewardValue: 0,
      buyItems: [
        { categoryName: 'Mứt', tradeMarkId: LERMAO, unitName: 'Túi' },
        { categoryName: 'Siro', tradeMarkId: LERMAO, unitName: 'Túi' },
      ],
      excludeProductIds: [204],
    },
  ],
  ...patch,
});

const giftsOf = (
  items: EngineContext['items'],
  promo = lermaoPromo(),
  extra = {},
) => {
  const res = evaluatePromotions([promo], lermaoCtx(items, extra));
  const r = res.eligiblePromotions.find((e) => e.promotionId === promo.id);
  return {
    r,
    progress: res.progress[0],
    gifts: Object.fromEntries(
      (r?.giftLines ?? []).map((g) => [g.productId, g.quantity]),
    ),
  };
};

describe('BUY_N_GET_M_SAME cheapest-per-set (LerMao 12+1)', () => {
  it('filter ref = category AND brand AND unit (unit case-insensitive), with exclusion', () => {
    const { progress } = giftsOf([
      line(201, 1, 10000),
      line(203, 1, 10000), // đơn vị "túi" thường vẫn khớp "Túi"
      line(204, 5, 10000), // loại trừ
      line(205, 5, 10000), // Chai → không khớp dạng túi
      line(206, 5, 10000), // khác thương hiệu
    ]);
    expect(progress.matchedProductIds.sort()).toEqual([201, 203]);
    expect(progress.currentQuantity).toBe(2);
  });

  it('12 thùng cùng vị → tặng 1 thùng cùng vị (quy ra túi)', () => {
    const { r, gifts } = giftsOf([line(201, 12, 10000)]);
    expect(gifts).toEqual({ 201: 12 });
    expect(r?.autoGift).toBe(true);
    expect(r?.requiresChoice).toBe(false);
  });

  it('12 thùng, mỗi thùng 1 SP khác nhau → tặng SP giá bán trên đơn thấp nhất', () => {
    const items = Array.from({ length: 12 }, (_, i) =>
      line(300 + i, 1, 20000 - (i === 7 ? 9000 : i * 100)),
    );
    const { gifts } = giftsOf(items);
    expect(gifts).toEqual({ 307: 12 });
  });

  it('chia suất theo giá: 12 A (đắt) + 12 B (rẻ) → 1 A + 1 B', () => {
    const { gifts, r } = giftsOf([line(201, 12, 15000), line(202, 12, 10000)]);
    expect(gifts).toEqual({ 201: 12, 202: 12 });
    expect(r?.rewardTimes).toBe(2);
  });

  it('7 A (đắt) + 5 B (rẻ) → 1 B', () => {
    const { gifts } = giftsOf([line(201, 7, 15000), line(202, 5, 10000)]);
    expect(gifts).toEqual({ 202: 12 });
  });

  it('giảm giá dòng làm SP thành rẻ nhất thì SP đó được tặng', () => {
    const { gifts } = giftsOf([
      line(201, 6, 12000, 3000), // giá bán thực tế 9.000
      line(202, 6, 10000),
    ]);
    expect(gifts).toEqual({ 201: 12 });
  });

  it('so theo giá/thùng khi SP khác số túi/thùng', () => {
    // 207: 6 túi/thùng × 15.000 = 90.000/thùng; 201: 12 × 10.000 = 120.000/thùng
    const { gifts } = giftsOf([line(201, 6, 10000), line(207, 6, 15000)]);
    expect(gifts).toEqual({ 207: 6 });
  });

  it('trần tổng chương trình cắt số suất', () => {
    const promo = lermaoPromo({ maxRewardQuantity: 1 });
    const { gifts, r } = giftsOf(
      [line(201, 12, 15000), line(202, 12, 10000)],
      promo,
    );
    expect(r?.rewardTimes).toBe(1);
    expect(gifts).toEqual({ 201: 12 });
  });

  it("promoStockMode 'none' báo tồn thường, các mode khác báo tồn KM", () => {
    const none = giftsOf([line(201, 12, 10000)]).r!;
    expect(none.giftLines[0].availableStock).toBe(500);
    expect(none.giftLines[0].stockEnough).toBe(true);
    expect(none.promoStockMode).toBe('none');

    const all = giftsOf(
      [line(201, 12, 10000)],
      lermaoPromo({ promoStockMode: 'all' }),
    ).r!;
    expect(all.giftLines[0].availableStock).toBe(0);
    expect(all.giftLines[0].stockEnough).toBe(false);
  });

  it('không cộng dồn: mỗi vị tự đạt ngưỡng, quà cùng vị', () => {
    const res = evaluatePromotions(
      [lermaoPromo({ stackable: false })],
      lermaoCtx([line(201, 12, 15000), line(202, 11, 10000)]),
    );
    expect(res.eligiblePromotions).toHaveLength(1);
    expect(res.eligiblePromotions[0].giftLines.map((g) => g.productId)).toEqual(
      [201],
    );
  });

  describe('đổi thùng quà ghép giữa SP đồng giá', () => {
    // 201: 18 thùng, 202: 18 thùng → mỗi SP 1 suất khóa, 1 suất ghép (6 + 6).
    const items = () => [line(201, 18, 10000), line(202, 18, 10000)];
    const result = () => giftsOf(items()).r!;
    const qty = (lines: { productId: number; quantity: number }[] | null) =>
      lines && Object.fromEntries(lines.map((g) => [g.productId, g.quantity]));

    it('khóa suất đủ theo SP, còn suất ghép đổi được; quà mặc định không đổi', () => {
      const r = result();
      expect(r.giftSwap).toEqual({
        totalTimes: 3,
        perTime: 1,
        defaultTimes: { 201: 1, 202: 2 },
        lockedTimes: { 201: 1, 202: 1 },
        groups: [{ times: 1, productIds: [201, 202] }],
      });
      expect(qty(r.giftLines)).toEqual({ 201: 12, 202: 24 });
      expect(r.autoGift).toBe(true);
      expect(r.requiresChoice).toBe(false);
    });

    it('đổi suất ghép sang SP kia', () => {
      const lines = resolveGiftSwapLines(result(), [
        { productId: 201, rewardTimes: 2 },
        { productId: 202, rewardTimes: 1 },
      ]);
      expect(qty(lines)).toEqual({ 201: 24, 202: 12 });
    });

    it('đổi được sang SP đã mua nhưng engine không tự tặng', () => {
      // 201: 13, 202: 6, 203: 5 → suất khóa của 201, suất ghép chọn 1 trong 3.
      const r = giftsOf([
        line(201, 13, 10000),
        line(202, 6, 10000),
        line(203, 5, 10000),
      ]).r!;
      const lines = resolveGiftSwapLines(r, [
        { productId: 201, rewardTimes: 1 },
        { productId: 202, rewardTimes: 1 },
      ]);
      expect(qty(lines)).toEqual({ 201: 12, 202: 12 });
    });

    it('từ chối lựa chọn phá suất khóa, sai tổng hoặc SP lạ', () => {
      const r = result();
      const pick = (a: number, b: number) =>
        resolveGiftSwapLines(r, [
          { productId: 201, rewardTimes: a },
          { productId: 202, rewardTimes: b },
        ]);
      expect(pick(3, 0)).toBeNull();
      expect(pick(1, 1)).toBeNull();
      expect(pick(2, 2)).toBeNull();
      expect(
        resolveGiftSwapLines(r, [{ productId: 999, rewardTimes: 3 }]),
      ).toBeNull();
    });

    it('không gửi lựa chọn: giữ quà đã đổi theo dòng quà client, lệch thì mặc định', () => {
      const r = result();
      const kept = resolveGiftSwapLines(
        r,
        [],
        new Map([
          [201, 24],
          [202, 12],
        ]),
      );
      expect(qty(kept)).toEqual({ 201: 24, 202: 12 });
      const stale = resolveGiftSwapLines(r, [], new Map([[201, 12]]));
      expect(qty(stale)).toEqual({ 201: 12, 202: 24 });
    });

    it('khác giá: suất ghép đổi xuống SP rẻ hơn được, đổi lên SP đắt hơn thì không', () => {
      // Theo DH133630: 3 mức giá, 2 suất ghép.
      const r = giftsOf([
        line(201, 8, 120000),
        line(202, 5, 104000),
        line(203, 5, 98000),
        line(207, 12, 98000), // 6 túi/thùng → giá/thùng thấp nhất
      ]).r!;
      expect(r.giftSwap?.groups.map((g) => g.productIds)).toEqual([
        [202],
        [203],
        [207],
      ]);
      const pick = (sel: [number, number][]) =>
        resolveGiftSwapLines(
          r,
          sel.map(([productId, rewardTimes]) => ({ productId, rewardTimes })),
        );
      // Cả 2 suất xuống SP rẻ hơn mặc định: được.
      expect(pick([[207, 2]])).not.toBeNull();
      // Dồn lên SP đắt hơn mức của suất, hoặc đắt nhất: từ chối.
      expect(pick([[202, 2]])).toBeNull();
      expect(
        pick([
          [201, 1],
          [207, 1],
        ]),
      ).toBeNull();
    });

    it('SP có 2 mức giá trong giỏ giữ nguyên mặc định', () => {
      const r = giftsOf([
        line(201, 9, 10000),
        line(201, 9, 10000, 500),
        line(202, 18, 10000),
      ]).r!;
      expect(r.giftSwap).toBeUndefined();
    });

    it('đủ suất theo từng SP thì không có gì để đổi', () => {
      const r = giftsOf([line(201, 12, 10000), line(202, 24, 10000)]).r!;
      expect(r.giftSwap).toBeUndefined();
    });

    it('trần tổng chương trình giới hạn số suất đổi', () => {
      const r = giftsOf(items(), lermaoPromo({ maxRewardQuantity: 2 })).r!;
      const total = Object.values(r.giftSwap?.defaultTimes ?? {});
      expect(total.reduce((s, n) => s + n, 0)).toBeLessThanOrEqual(2);
    });
  });

  it('BUY_X_GET_Y nhóm quà Y theo bộ lọc dùng refProductMap và bỏ SP loại trừ', () => {
    const promo: EnginePromotion = {
      ...lermaoPromo({ type: 'BUY_X_GET_Y', promoStockMode: 'gift_only' }),
      rewards: [
        {
          buyQuantity: 1,
          rewardType: 'gift',
          rewardQuantity: 1,
          rewardValue: 0,
          buyItems: [{ productId: 206 }],
          rewardItems: [{ categoryName: 'Siro', tradeMarkId: LERMAO }],
          excludeProductIds: [204],
        },
      ],
    };
    const res = evaluatePromotions(
      [promo],
      lermaoCtx([line(206, 1, 10000)], {
        refProductMap: { [`c:Siro|t:${LERMAO}|u:`]: [203, 204] },
      }),
    );
    expect(
      res.eligiblePromotions[0].rewardOptions?.map((o) => o.productId),
    ).toEqual([203]);
  });

  it('loại trừ theo nhóm: mẫu thử (nhóm cha "Mẫu thử") không tính thùng, không thành quà', () => {
    const sample = { ...line(208, 1, 30000), parentName: 'Mẫu thử' };
    const items = [line(201, 11, 10000), sample];
    // Chưa loại trừ: 1 túi mẫu thử bị tính là 1 thùng → đủ 12, quà là mẫu thử.
    const before = giftsOf(items);
    expect(before.gifts).toEqual({ 208: 1 });

    const promo = lermaoPromo();
    promo.rewards[0].excludeRefs = [{ categoryName: 'Mẫu thử' }];
    const after = giftsOf(items, promo);
    expect(after.progress.matchedProductIds).toEqual([201]);
    expect(after.progress.currentQuantity).toBe(11);
    expect(after.r).toBeUndefined();
  });

  it('loại trừ theo nhóm áp cho cả quà Y resolve từ refProductMap', () => {
    const promo: EnginePromotion = {
      ...lermaoPromo({ type: 'BUY_X_GET_Y', promoStockMode: 'gift_only' }),
      rewards: [
        {
          buyQuantity: 1,
          rewardType: 'gift',
          rewardQuantity: 1,
          rewardValue: 0,
          buyItems: [{ productId: 206 }],
          rewardItems: [
            { categoryName: 'Mứt', tradeMarkId: LERMAO, unitName: 'Túi' },
          ],
          excludeRefs: [{ categoryName: 'Mẫu thử' }],
        },
      ],
    };
    const res = evaluatePromotions(
      [promo],
      lermaoCtx([line(206, 1, 10000)], {
        refProductMap: {
          [`c:Mứt|t:${LERMAO}|u:túi`]: [201, 208],
          'c:Mẫu thử|t:|u:': [208],
        },
      }),
    );
    expect(
      res.eligiblePromotions[0].rewardOptions?.map((o) => o.productId),
    ).toEqual([201]);
  });
});

describe('CATEGORY_DISCOUNT loại trừ SP khỏi nhóm', () => {
  it('bỏ SP loại trừ (theo mã và theo bộ lọc) khỏi giảm giá nhóm', () => {
    const promo: EnginePromotion = {
      ...promotion,
      id: 21,
      code: 'KM-NHOM',
      name: 'Giảm 10% nhóm Mứt',
      type: 'CATEGORY_DISCOUNT',
      autoApply: true,
      rewards: [
        {
          buyCategoryName: 'Mứt',
          buyQuantity: 0,
          rewardType: 'discount_percent',
          rewardQuantity: 0,
          rewardValue: 10,
          excludeProductIds: [102],
          excludeRefs: [{ tradeMarkId: 9 }],
        },
      ],
    };
    const res = evaluatePromotions(
      [promo],
      context([
        { productId: 101, quantity: 2, price: 100, parentName: 'Mứt' },
        // trong nhóm nhưng bị loại theo mã SP
        { productId: 102, quantity: 1, price: 200, parentName: 'Mứt' },
        // trong nhóm (cấp con) nhưng bị loại theo thương hiệu
        {
          productId: 103,
          quantity: 1,
          price: 300,
          childName: 'Mứt',
          tradeMarkId: 9,
        },
        // ngoài nhóm
        { productId: 104, quantity: 1, price: 400, parentName: 'Bánh' },
      ]),
    );
    const km = res.eligiblePromotions.find((p) => p.promotionId === 21);
    expect(km?.discountLines.map((l) => l.productId)).toEqual([101]);
    expect(km?.discountAmount).toBe(20);
  });
});
