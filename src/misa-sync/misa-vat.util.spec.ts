import {
  MISA_VAT_RATE,
  planMisaInvoiceLines,
  type MisaPlanLineInput,
  type ResolvedLineVat,
} from './misa-vat.util';

const VAT8: ResolvedLineVat = { kind: 'VAT', misaVatRate: 8, label: '8%' };
const KKKNT: ResolvedLineVat = {
  kind: 'KKKNT',
  misaVatRate: -2,
  label: 'KKKNT',
};

const line = (
  id: number,
  productCode: string,
  quantity: number,
  price: number,
  extra: Partial<MisaPlanLineInput> = {},
): MisaPlanLineInput => ({
  id,
  productCode,
  quantity,
  price,
  discount: 0,
  resolvedVat: VAT8,
  ...extra,
});

describe('planMisaInvoiceLines', () => {
  it('phân bổ phí ship vào giá (ví dụ HNYM 36 × 75.000 + ship 50.000)', () => {
    const plan = planMisaInvoiceLines([line(1, 'HNYM', 36, 75000)], {
      shippingFee: 50000,
      discount: 0,
    });

    expect(plan.pool).toBe(50000);
    expect(plan.totalAfterTax).toBe(2750000);
    const [l] = plan.lines;
    expect(l.allocation).toBe(50000);
    expect(l.amountAfterTax).toBe(2750000);
    expect(l.amountBeforeTax).toBe(2546296);
    expect(l.vatAmount).toBe(203704);
    expect(l.unitPrice).toBe(70730.44);
  });

  it('không có ship / giảm giá / BSA1 → giữ nguyên số cũ', () => {
    const plan = planMisaInvoiceLines([line(1, 'A', 7, 12345)], {});
    expect(plan.lines[0]).toMatchObject({
      allocation: 0,
      misaQuantity: 7,
      unitPriceAfterTax: 12345,
      unitPrice: Math.round((12345 / (1 + MISA_VAT_RATE / 100)) * 100) / 100,
      amountAfterTax: 86415,
    });
  });

  it('BSA1: SL × 25, đơn giá ÷ 25, phân bổ theo SL bao trên POS', () => {
    // 10 bao BSA1 × 250.000 + 20 hộp A × 100.000, ship 30.000 → 1.000đ / đơn vị POS
    const plan = planMisaInvoiceLines(
      [line(1, 'BSA1', 10, 250000), line(2, 'A', 20, 100000)],
      { shippingFee: 30000 },
    );
    const [bsa, a] = plan.lines;
    expect(bsa.misaQuantity).toBe(250);
    expect(bsa.unitName).toBe('Kg');
    expect(bsa.allocation).toBe(10000);
    expect(bsa.unitPriceAfterTax).toBe((250000 + 1000) / 25);
    expect(a.allocation).toBe(20000);
    expect(plan.totalAfterTax).toBe(2500000 + 2000000 + 30000);
  });

  it('BSA1 không ship: chỉ đổi đơn vị, thành tiền không đổi', () => {
    const plan = planMisaInvoiceLines([line(1, 'BSA1', 10, 250)], {});
    expect(plan.lines[0]).toMatchObject({
      misaQuantity: 250,
      unitPriceAfterTax: 10,
      amountAfterTax: 2500,
    });
  });

  it('thùng xốp TX: bỏ dòng, tiền chia cho SP > 0đ (không tính SP 0đ)', () => {
    const plan = planMisaInvoiceLines(
      [
        line(1, 'A', 3, 100000),
        line(2, 'TX', 1, 20000),
        line(3, 'GIFT', 5, 0),
        line(4, 'B', 4, 50000),
      ],
      { shippingFee: 15000 },
    );
    const [a, tx, gift, b] = plan.lines;
    expect(plan.pool).toBe(35000);
    expect(tx.excluded).toBe(true);
    expect(tx.amountAfterTax).toBe(0);
    expect(gift.allocation).toBe(0);
    expect(gift.amountAfterTax).toBe(0);
    expect(a.allocation + b.allocation).toBe(35000);
    expect(a.allocation).toBe(15000);
    expect(b.allocation).toBe(20000);
    expect(plan.totalAfterTax).toBe(300000 + 20000 + 200000 + 15000);
  });

  it('giảm giá tổng hóa đơn: trừ vào giá, tổng = Tổng cộng POS', () => {
    const plan = planMisaInvoiceLines(
      [line(1, 'A', 3, 99000), line(2, 'B', 7, 41000)],
      { discount: 10000, shippingFee: 0 },
    );
    expect(plan.pool).toBe(-10000);
    expect(plan.lines[0].allocation + plan.lines[1].allocation).toBe(-10000);
    expect(plan.totalAfterTax).toBe(297000 + 287000 - 10000);
  });

  it('không lệch 1đ khi chia lẻ (làm tròn lũy kế)', () => {
    const lines = [
      line(5, 'A', 3, 33333),
      line(2, 'B', 3, 77777),
      line(9, 'C', 1, 12345),
    ];
    const plan = planMisaInvoiceLines(lines, {
      shippingFee: 10001,
      discount: 7,
    });
    const sumAlloc = plan.lines.reduce((s, l) => s + l.allocation, 0);
    expect(sumAlloc).toBe(9994);
    expect(plan.totalAfterTax).toBe(99999 + 233331 + 12345 + 9994);
    for (const l of plan.lines) {
      expect(l.amountBeforeTax + l.vatAmount).toBe(l.amountAfterTax);
    }
  });

  it('KKKNT: phân bổ nhưng không bóc thuế', () => {
    const plan = planMisaInvoiceLines(
      [line(1, 'SP007601', 2, 50000, { resolvedVat: KKKNT })],
      { shippingFee: 1000 },
    );
    expect(plan.lines[0]).toMatchObject({
      amountAfterTax: 101000,
      amountBeforeTax: 101000,
      vatAmount: 0,
    });
  });

  it('chỉ có TX + quà 0đ → không phân bổ được, giữ TX như cũ', () => {
    const plan = planMisaInvoiceLines(
      [line(1, 'TX', 1, 20000), line(2, 'GIFT', 1, 0)],
      { shippingFee: 5000 },
    );
    expect(plan.unallocated).toBe(25000);
    expect(plan.lines[0].excluded).toBe(false);
    expect(plan.lines[0].amountAfterTax).toBe(20000);
  });

  describe('giảm giá lớn: dòng đáng lẽ âm → 0đ, phần dư chuyển dòng khác', () => {
    const noNegative = (plan: ReturnType<typeof planMisaInvoiceLines>) => {
      for (const l of plan.lines) {
        expect(l.amountAfterTax).toBeGreaterThanOrEqual(0);
        expect(l.amountBeforeTax).toBeGreaterThanOrEqual(0);
        expect(l.vatAmount).toBeGreaterThanOrEqual(0);
      }
    };

    it('HD141129 (giảm 100%): mọi dòng 0đ, không dòng nào âm', () => {
      const plan = planMisaInvoiceLines(
        [
          line(1, 'SP000368', 2, 135000),
          line(2, 'SP007596', 1, 135000),
          line(3, 'SP007357', 2, 125000),
          line(4, 'SP007405', 2, 120000),
          line(5, 'SP007598', 1, 140000),
          line(6, 'SP007603', 2, 195000),
          line(7, 'SP007492', 2, 135000),
          line(8, 'SP000552', 2, 120000),
          line(9, 'SP000617', 2, 125000),
          line(10, 'SP000593', 2, 125000),
        ],
        { discount: 2435000 },
      );
      noNegative(plan);
      expect(plan.lines.map((l) => l.amountAfterTax)).toEqual(
        Array(10).fill(0),
      );
      expect(plan.totalAfterTax).toBe(0);
      expect(plan.unallocated).toBe(0);
    });

    it('dòng rẻ về 0đ, phần dư dồn sang dòng còn lại; SP 0đ không bị đụng', () => {
      // Chia đều 90.000 / 3 = 30.000 → B (20.000) sẽ âm −10.000.
      // B về 0đ, còn 70.000 chia cho 2 hộp A → mỗi hộp −35.000.
      const plan = planMisaInvoiceLines(
        [
          line(1, 'A', 2, 100000),
          line(2, 'B', 1, 20000),
          line(3, 'GIFT', 1, 0),
        ],
        { discount: 90000 },
      );
      noNegative(plan);
      const [a, b, gift] = plan.lines;
      expect(b.amountAfterTax).toBe(0);
      expect(a.amountAfterTax).toBe(130000);
      expect(gift.allocation).toBe(0);
      expect(gift.amountAfterTax).toBe(0);
      expect(plan.totalAfterTax).toBe(220000 - 90000);
    });

    it('về 0đ dây chuyền (dòng thứ 2 cũng thiếu sau khi nhận phần dư)', () => {
      // 120.000 / 3 = 40.000 → A âm; A về 0 → 110.000 / 2 = 55.000 → B âm;
      // B về 0 → C chịu 70.000.
      const plan = planMisaInvoiceLines(
        [
          line(1, 'A', 1, 10000),
          line(2, 'B', 1, 40000),
          line(3, 'C', 1, 100000),
        ],
        { discount: 120000 },
      );
      noNegative(plan);
      expect(plan.lines.map((l) => l.amountAfterTax)).toEqual([0, 0, 30000]);
      expect(plan.totalAfterTax).toBe(30000);
    });

    it('giảm giá nhỏ: chia đều như cũ (không dòng nào chạm 0)', () => {
      const plan = planMisaInvoiceLines([line(1, 'A', 60, 225000)], {
        discount: 25000,
      });
      expect(plan.lines[0].amountAfterTax).toBe(13475000);
    });

    it('giảm giá lớn hơn tiền hàng (HD115399) = hóa đơn 0đ: mọi dòng 0đ', () => {
      const plan = planMisaInvoiceLines([line(1, 'A', 1, 50000)], {
        discount: 60000,
      });
      noNegative(plan);
      expect(plan.lines[0].amountAfterTax).toBe(0);
      expect(plan.unallocated).toBe(-10000);
    });
  });
});
