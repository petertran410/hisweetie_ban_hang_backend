import {
  bucketStarts,
  localBucketLabel,
  ratePct,
  toHeatCells,
  trendTrunc,
} from './dashboard-buckets';

describe('trendTrunc', () => {
  it('kỳ có sẵn: hôm nay/hôm qua theo giờ, còn lại theo ngày', () => {
    expect(trendTrunc('today', 0.5)).toBe('hour');
    expect(trendTrunc('yesterday', 1)).toBe('hour');
    expect(trendTrunc('week', 7)).toBe('day');
    expect(trendTrunc('lastMonth', 31)).toBe('day');
  });

  it('khoảng tự chọn: ≤ 1 ngày theo giờ, ≤ 92 ngày theo ngày, dài hơn theo tháng', () => {
    expect(trendTrunc('custom', 0.99)).toBe('hour');
    expect(trendTrunc('custom', 30)).toBe('day');
    expect(trendTrunc('custom', 92)).toBe('day');
    expect(trendTrunc('custom', 120)).toBe('month');
  });
});

describe('localBucketLabel', () => {
  // Mốc đã là giờ Việt Nam, Prisma trả như UTC.
  const d = new Date(Date.UTC(2026, 10, 5, 9, 0, 0));

  it('đọc theo UTC nên không lệch múi giờ máy chủ', () => {
    expect(localBucketLabel(d, 'hour')).toBe('09');
    expect(localBucketLabel(d, 'day')).toBe('05/11');
    expect(localBucketLabel(d, 'month')).toBe('11/2026');
  });
});

describe('toHeatCells', () => {
  it('đổi số và bỏ hàng sai', () => {
    expect(
      toHeatCells([
        { dow: '1', hour: '9', revenue: '1500000', cnt: '3' },
        { dow: 7, hour: 9, revenue: 1, cnt: 1 },
        { dow: 2, hour: 24, revenue: 1, cnt: 1 },
        { dow: 0, hour: 23, revenue: null, cnt: null },
      ]),
    ).toEqual([
      { dow: 1, hour: 9, revenue: 1500000, count: 3 },
      { dow: 0, hour: 23, revenue: 0, count: 0 },
    ]);
  });
});

describe('ratePct', () => {
  it('làm tròn 1 chữ số, mẫu số 0 thì 0', () => {
    expect(ratePct(1, 3)).toBe(33.3);
    expect(ratePct(5, 0)).toBe(0);
  });
});

describe('bucketStarts', () => {
  // 00:00 giờ VN = 17:00 UTC hôm trước.
  const vn = (y: number, m: number, d: number, h = 0) =>
    new Date(Date.UTC(y, m - 1, d, h - 7));

  it('30 ngày qua theo ngày: đủ 30 mốc, kể cả ngày không có hóa đơn', () => {
    const b = bucketStarts(vn(2026, 11, 4), vn(2026, 12, 3, 16), 'day');
    expect(b).toHaveLength(30);
    expect(localBucketLabel(b[0], 'day')).toBe('04/11');
    expect(localBucketLabel(b[29], 'day')).toBe('03/12');
  });

  it('theo giờ: từ đầu ngày tới giờ hiện tại', () => {
    const b = bucketStarts(vn(2026, 12, 3), vn(2026, 12, 3, 9), 'hour');
    expect(b.map((d) => localBucketLabel(d, 'hour'))).toEqual([
      '00',
      '01',
      '02',
      '03',
      '04',
      '05',
      '06',
      '07',
      '08',
      '09',
    ]);
  });

  it('theo tuần: mốc là thứ Hai (như date_trunc week)', () => {
    const b = bucketStarts(vn(2026, 11, 4), vn(2026, 12, 3), 'week');
    expect(b.every((d) => d.getUTCDay() === 1)).toBe(true);
    expect(localBucketLabel(b[0], 'day')).toBe('02/11');
    expect(b).toHaveLength(5);
  });
});
