import {
  checkDeliveryChoice,
  normalizeCarrierLinks,
  resolveDeliveryChoice,
} from './delivery-choice';

describe('normalizeCarrierLinks', () => {
  it('bỏ trùng; không đánh dấu → chành đầu tiên là mặc định', () => {
    expect(
      normalizeCarrierLinks([
        { carrierId: 3 },
        { carrierId: 5 },
        { carrierId: 3, isDefault: true },
      ]),
    ).toEqual([
      { carrierId: 3, isDefault: true },
      { carrierId: 5, isDefault: false },
    ]);
  });

  it('nhiều chành đánh dấu → giữ chành đánh dấu đầu tiên; rỗng → rỗng', () => {
    expect(
      normalizeCarrierLinks([
        { carrierId: 1 },
        { carrierId: 2, isDefault: true },
        { carrierId: 3, isDefault: true },
      ]).map((l) => l.isDefault),
    ).toEqual([false, true, false]);
    expect(normalizeCarrierLinks([])).toEqual([]);
  });
});

describe('checkDeliveryChoice', () => {
  const doc = { customerId: 7, branchId: 1 };
  const ok = { carrier: { branchId: 1 }, linked: true, unchanged: false };

  it('null / direct không cần chành; carrier hợp lệ → giữ chành', () => {
    expect(checkDeliveryChoice({ deliveryMode: null }, doc, null)).toEqual({
      deliveryMode: null,
      deliveryCarrierId: null,
    });
    expect(
      checkDeliveryChoice(
        { deliveryMode: 'direct', deliveryCarrierId: 9 },
        doc,
        null,
      ),
    ).toEqual({ deliveryMode: 'direct', deliveryCarrierId: null });
    expect(
      checkDeliveryChoice(
        { deliveryMode: 'carrier', deliveryCarrierId: 9 },
        doc,
        ok,
      ),
    ).toEqual({ deliveryMode: 'carrier', deliveryCarrierId: 9 });
  });

  it('từ chối: chành khác chi nhánh, chành không gắn với khách, thiếu chành, khách lẻ', () => {
    const carrier = { deliveryMode: 'carrier', deliveryCarrierId: 9 };
    expect(() =>
      checkDeliveryChoice(carrier, doc, { ...ok, carrier: { branchId: 2 } }),
    ).toThrow('Chành xe phải cùng chi nhánh với chứng từ');
    expect(() =>
      checkDeliveryChoice(carrier, doc, { ...ok, linked: false }),
    ).toThrow('Chành xe không gắn với khách hàng này');
    expect(() =>
      checkDeliveryChoice({ deliveryMode: 'carrier' }, doc, null),
    ).toThrow('Chọn chành xe để giao chành');
    expect(() =>
      checkDeliveryChoice(carrier, { customerId: null, branchId: 1 }, null),
    ).toThrow('Khách lẻ không giao chành được');
    expect(() => checkDeliveryChoice(carrier, doc, null)).toThrow(
      'Chành xe không tồn tại',
    );
  });

  it('giữ nguyên chành cũ của chứng từ dù chành đã bị gỡ khỏi khách', () => {
    expect(
      checkDeliveryChoice(
        { deliveryMode: 'carrier', deliveryCarrierId: 9 },
        doc,
        { ...ok, linked: false, unchanged: true },
      ).deliveryCarrierId,
    ).toBe(9);
  });
});

describe('resolveDeliveryChoice', () => {
  const prisma = (carrier: object | null, link: object | null) => ({
    carrier: { findUnique: jest.fn().mockResolvedValue(carrier) },
    customerCarrier: { findUnique: jest.fn().mockResolvedValue(link) },
  });

  it('không gửi deliveryMode → undefined (không đổi), không tra DB', async () => {
    const p = prisma(null, null);
    await expect(
      resolveDeliveryChoice(p as any, {}, { customerId: 7, branchId: 1 }),
    ).resolves.toBeUndefined();
    expect(p.carrier.findUnique).not.toHaveBeenCalled();
  });

  it('tra chành + liên kết khách; chành đang dùng của chứng từ được giữ', async () => {
    const p = prisma({ branchId: 1 }, null);
    const input = { deliveryMode: 'carrier', deliveryCarrierId: 9 };
    await expect(
      resolveDeliveryChoice(p as any, input, { customerId: 7, branchId: 1 }),
    ).rejects.toThrow('Chành xe không gắn với khách hàng này');
    expect(p.customerCarrier.findUnique).toHaveBeenCalledWith({
      where: { customerId_carrierId: { customerId: 7, carrierId: 9 } },
      select: { id: true },
    });
    await expect(
      resolveDeliveryChoice(
        p as any,
        input,
        { customerId: 7, branchId: 1 },
        { deliveryCarrierId: 9 },
      ),
    ).resolves.toEqual({ deliveryMode: 'carrier', deliveryCarrierId: 9 });
  });
});
