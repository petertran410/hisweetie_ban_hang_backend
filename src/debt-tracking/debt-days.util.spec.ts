import { resolveDebtDays } from './debt-days.util';

describe('resolveDebtDays', () => {
  const now = new Date(2026, 11, 1, 8, 0);

  it('trả 0 khi khách không nợ hoặc đang dư tiền', () => {
    const old = new Date(2026, 0, 1);
    expect(resolveDebtDays(0, old, now)).toBe(0);
    expect(resolveDebtDays(-500_000, old, now)).toBe(0);
  });

  it('trả null khi còn nợ nhưng không có hóa đơn để tính mốc', () => {
    expect(resolveDebtDays(500_000, undefined, now)).toBeNull();
  });

  it('đếm theo ngày lịch, không theo khối 24 giờ', () => {
    expect(resolveDebtDays(1000, new Date(2026, 11, 1, 23, 0), now)).toBe(0);
    expect(resolveDebtDays(1000, new Date(2026, 10, 30, 23, 0), now)).toBe(1);
    expect(resolveDebtDays(1000, new Date(2026, 10, 1, 9, 0), now)).toBe(30);
  });

  it('không trả số âm khi hóa đơn có ngày ở tương lai', () => {
    expect(resolveDebtDays(1000, new Date(2026, 11, 5), now)).toBe(0);
  });
});
