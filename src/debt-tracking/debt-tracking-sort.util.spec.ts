import { compareByLastPayment } from './debt-tracking-sort.util';

const row = (customerId: number, at: string | null, totalDebt = 0) => ({
  customerId,
  totalDebt,
  lastPayment: at ? { transDate: new Date(at) } : null,
});

const sortedIds = (rows: ReturnType<typeof row>[], dir: 1 | -1) =>
  [...rows]
    .sort((a, b) => compareByLastPayment(a, b, dir))
    .map((r) => r.customerId);

describe('compareByLastPayment', () => {
  const rows = [
    row(1, '2026-11-20T09:00:00Z'),
    row(2, null),
    row(3, '2026-11-20T15:30:00Z'),
    row(4, '2025-12-31T23:00:00Z'),
  ];

  it('mới → cũ, tính cả giờ phút', () => {
    expect(sortedIds(rows, -1)).toEqual([3, 1, 4, 2]);
  });

  it('cũ → mới, khách chưa thanh toán vẫn ở cuối', () => {
    expect(sortedIds(rows, 1)).toEqual([4, 1, 3, 2]);
  });

  it.each([1, -1] as const)(
    'cùng thời điểm hoặc cùng chưa thanh toán: nợ lớn trước, rồi tới id (dir %s)',
    (dir) => {
      const same = '2026-11-20T09:00:00Z';
      expect(
        sortedIds(
          [
            row(6, null, 10),
            row(5, null, 10),
            row(4, null, 90),
            row(3, same, 10),
            row(2, same, 10),
            row(1, same, 90),
          ],
          dir,
        ),
      ).toEqual([1, 2, 3, 4, 5, 6]);
    },
  );
});
