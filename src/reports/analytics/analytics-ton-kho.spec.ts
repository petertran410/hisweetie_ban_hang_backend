import { describeFilters } from './analytics-ton-kho-excel';
import {
  STOCK_LOG_START,
  matchesStockState,
  resolveStockDate,
} from './analytics-ton-kho.service';

describe('Tồn Kho Theo Ngày', () => {
  const today = '2026-12-23';

  it('ngày xem: bỏ trống / tương lai = hôm nay, trước mốc thẻ kho = mốc đầu', () => {
    expect(resolveStockDate(undefined, today)).toBe(today);
    expect(resolveStockDate('2026-12-31', today)).toBe(today);
    expect(resolveStockDate('2026-12-21', today)).toBe('2026-12-21');
    expect(resolveStockDate('2026-01-01', today)).toBe(STOCK_LOG_START);
  });

  it('lọc tồn kho theo từng chi nhánh, không theo tổng', () => {
    // +5 và -5: tổng bằng 0 nhưng vẫn là có tồn / có chi nhánh âm.
    expect(matchesStockState([5, -5])).toBe(true);
    expect(matchesStockState([5, -5], 'negative')).toBe(true);
    expect(matchesStockState([5, -5], 'positive')).toBe(true);
    expect(matchesStockState([5, -5], 'zero')).toBe(false);
    expect(matchesStockState([], 'zero')).toBe(true);
    expect(matchesStockState([])).toBe(false);
    expect(matchesStockState([], 'all')).toBe(true);
  });

  it('dòng bộ lọc trong file chỉ ghi mục đang chọn', () => {
    expect(describeFilters({}, [])).toBe('Bộ lọc: Tồn kho: Khác 0');
    expect(
      describeFilters(
        { branchIds: [1], brands: ['A', '__blank__'], stock: 'negative' },
        [{ id: 1, name: 'Kho A' }],
      ),
    ).toBe(
      'Bộ lọc: Chi nhánh: Kho A · Thương hiệu: A, (Trống) · Tồn kho: Tồn âm',
    );
  });
});
