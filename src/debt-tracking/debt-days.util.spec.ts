import {
  resolveDebtDays,
  sortDebtorIds,
  splitDebtDaysPage,
} from './debt-days.util';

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

describe('sortDebtorIds', () => {
  it('nợ lâu nhất trước, khách không có mốc sau cùng, trùng ngày thì theo id', () => {
    const dates = new Map([
      [2, new Date(2026, 10, 1)],
      [9, new Date(2026, 5, 1)],
      [4, new Date(2026, 10, 1)],
    ]);
    expect(sortDebtorIds([7, 4, 2, 9, 3], dates)).toEqual([9, 2, 4, 3, 7]);
  });
});

describe('splitDebtDaysPage', () => {
  const debtors = [1, 2, 3, 4, 5];
  // Nhóm không nợ giả lập: id 101..107.
  const others = [101, 102, 103, 104, 105, 106, 107];

  const pageIds = (
    direction: 'asc' | 'desc',
    skip: number,
    take: number,
    debtorIds = debtors,
    nonDebtorIds = others,
  ) => {
    const page = splitDebtDaysPage(
      debtorIds,
      nonDebtorIds.length,
      direction,
      skip,
      take,
    );
    const rest = nonDebtorIds.slice(
      page.nonDebtors.skip,
      page.nonDebtors.skip + page.nonDebtors.take,
    );
    return direction === 'desc'
      ? [...page.debtorIds, ...rest]
      : [...rest, ...page.debtorIds];
  };

  it('desc: trang nằm vắt qua ranh giới lấy đủ hai nhóm', () => {
    expect(pageIds('desc', 0, 4)).toEqual([1, 2, 3, 4]);
    expect(pageIds('desc', 4, 4)).toEqual([5, 101, 102, 103]);
    expect(pageIds('desc', 8, 4)).toEqual([104, 105, 106, 107]);
  });

  it('asc: khách không nợ trước, khách nợ mới nhất rồi tới lâu nhất', () => {
    expect(pageIds('asc', 0, 4)).toEqual([101, 102, 103, 104]);
    expect(pageIds('asc', 4, 4)).toEqual([105, 106, 107, 5]);
    expect(pageIds('asc', 8, 4)).toEqual([4, 3, 2, 1]);
  });

  it.each(['asc', 'desc'] as const)(
    '%s: lật hết các trang thì mỗi khách xuất hiện đúng một lần, với mọi cỡ trang',
    (direction) => {
      for (const [d, o] of [
        [debtors, others],
        [debtors, []],
        [[], others],
      ]) {
        const expected =
          direction === 'desc' ? [...d, ...o] : [...o, ...[...d].reverse()];
        for (let take = 1; take <= 14; take++) {
          const seen: number[] = [];
          for (let skip = 0; skip < expected.length; skip += take) {
            seen.push(...pageIds(direction, skip, take, d, o));
          }
          expect(seen).toEqual(expected);
        }
      }
    },
  );

  it('trang nằm ngoài danh sách thì rỗng', () => {
    expect(pageIds('desc', 50, 10)).toEqual([]);
    expect(pageIds('asc', 50, 10)).toEqual([]);
  });

  it('không làm thay đổi mảng đầu vào', () => {
    pageIds('asc', 0, 20);
    expect(debtors).toEqual([1, 2, 3, 4, 5]);
  });
});
