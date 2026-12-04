import {
  backfillTrackerCalls,
  countLogin,
  customersToPoll,
  findBackfillGaps,
  gpsConfig,
  isBackfillGap,
  loginDecision,
  lastRefreshSlot,
  loginsTodayOf,
  mergeByImei,
  nextRefreshSlot,
  refreshDue,
  motionOf,
  pollBackoffMs,
  readStoredTree,
  vnDay,
} from './gps-policy';
import type { VntrackDeviceRecord } from './vntrack.types';

const NOW = new Date('2026-11-29T05:00:00Z'); // 12:00 giờ VN
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;

describe('gpsConfig', () => {
  it('mặc định tắt, 12 lần login/ngày, giữ tick 180 ngày', () => {
    expect(gpsConfig({})).toEqual({
      enabled: false,
      rootCustomerId: null,
      maxLoginsPerDay: 12,
      retentionDays: 180,
    });
  });

  it('đọc env', () => {
    expect(
      gpsConfig({
        VEHICLE_TRACKING_ENABLED: 'true',
        VNTRACK_CUSTOMER_ID: '905991',
        VNTRACK_MAX_LOGINS_PER_DAY: '0',
        VEHICLE_GPS_RETENTION_DAYS: '90',
      }),
    ).toEqual({
      enabled: true,
      rootCustomerId: 905991,
      maxLoginsPerDay: 0,
      retentionDays: 90,
    });
    expect(gpsConfig({ VEHICLE_TRACKING_ENABLED: '1' }).enabled).toBe(false);
  });
});

describe('motionOf', () => {
  const base = { speed: 0, gpsTime: ago(60 * MIN), heartTime: ago(MIN) };
  it('accStatus=0 → acc_off (kể cả heartTime cũ)', () => {
    expect(
      motionOf({ ...base, accStatus: 0, heartTime: ago(120 * MIN) }, NOW),
    ).toBe('acc_off');
  });
  it('ACC on mà heartTime cũ > 15 phút → offline', () => {
    expect(
      motionOf({ ...base, accStatus: 1, heartTime: ago(16 * MIN) }, NOW),
    ).toBe('offline');
  });
  it('ACC không rõ: dùng heartTime, thiếu thì gpsTime', () => {
    expect(motionOf({ ...base, accStatus: null, heartTime: null }, NOW)).toBe(
      'offline',
    );
    expect(motionOf({ ...base, accStatus: null }, NOW)).toBe('stopped');
  });
  it('speed ≥ 5 → moving, dưới 5 → stopped', () => {
    expect(motionOf({ ...base, accStatus: 1, speed: 5 }, NOW)).toBe('moving');
    expect(motionOf({ ...base, accStatus: 1, speed: 4.9 }, NOW)).toBe(
      'stopped',
    );
  });
});

describe('login: cooldown 10 phút + giới hạn / ngày (giờ VN)', () => {
  const fresh = { lastLoginAt: null, loginsDay: null, loginsToday: 0 };

  it('chưa login lần nào → được', () => {
    expect(loginDecision(fresh, NOW, 12)).toEqual({ allowed: true });
  });

  it('trong cooldown → chờ, hết cooldown → được', () => {
    const c = countLogin(fresh, ago(9 * MIN));
    const d = loginDecision(c, NOW, 12);
    expect(d.allowed).toBe(false);
    expect(!d.allowed && d.reason).toContain('1 phút');
    expect(loginDecision(countLogin(fresh, ago(10 * MIN)), NOW, 12)).toEqual({
      allowed: true,
    });
  });

  it('đủ N lần hôm nay → dừng; sang ngày mới (giờ VN) → đếm lại', () => {
    const c = {
      lastLoginAt: ago(60 * MIN),
      loginsDay: vnDay(NOW),
      loginsToday: 12,
    };
    const d = loginDecision(c, NOW, 12);
    expect(d.allowed).toBe(false);
    expect(!d.allowed && d.reason).toContain('12 lần');
    // 00:30 giờ VN hôm sau = 17:30 UTC
    const tomorrow = new Date('2026-11-29T17:30:00Z');
    expect(vnDay(tomorrow)).toBe('2026-11-30');
    expect(loginsTodayOf(c, tomorrow)).toBe(0);
    expect(loginDecision(c, tomorrow, 12)).toEqual({ allowed: true });
  });

  it('countLogin tăng trong ngày, reset khi qua ngày', () => {
    const c1 = countLogin(fresh, NOW);
    expect(c1).toEqual({
      lastLoginAt: NOW,
      loginsDay: '2026-11-29',
      loginsToday: 1,
    });
    expect(countLogin(c1, NOW).loginsToday).toBe(2);
    expect(countLogin(c1, new Date('2026-11-29T17:30:00Z')).loginsToday).toBe(
      1,
    );
  });

  it('max = 0 → không bao giờ login', () => {
    expect(loginDecision(fresh, NOW, 0).allowed).toBe(false);
  });
});

describe('customersToPoll (§2.4)', () => {
  const tree = readStoredTree([
    {
      customerId: 905991,
      name: 'Gốc',
      deviceCount: 5,
      devices: [{ imei: 'A1', deviceName: 'x' }],
    },
    {
      customerId: 1247909,
      name: 'a phương',
      deviceCount: 6,
      devices: [{ imei: 'B1', deviceName: 'y' }],
    },
    { customerId: 1248586, name: 'Anh.Toàn', deviceCount: 1 },
  ]);

  it('chỉ nhánh có thiết bị đã gán; nhánh không gán xe không bị poll', () => {
    expect(customersToPoll(['A1', 'B1'], tree, new Map())).toEqual({
      customerIds: [905991, 1247909],
      unlocated: [],
    });
    expect(customersToPoll(['A1'], tree, new Map()).customerIds).toEqual([
      905991,
    ]);
  });

  it('IMEI không có trong cây → dùng vntrack_customer_id trong state', () => {
    expect(
      customersToPoll(['C9'], tree, new Map([['C9', 1247909]])).customerIds,
    ).toEqual([1247909]);
  });

  it('thiết bị đã chuyển nhánh trên VN Track: cây (danh sách thiết bị mới tải) thắng nhánh cũ trong state', () => {
    // B1 nay nằm ở 1247909 theo cây, state còn ghi nhánh cũ 905991 → phải poll 1247909
    expect(
      customersToPoll(['B1'], tree, new Map([['B1', 905991]])).customerIds,
    ).toEqual([1247909]);
  });

  it('IMEI chưa rõ nhánh → poll mọi nhánh', () => {
    expect(customersToPoll(['A1', 'Z9'], tree, new Map())).toEqual({
      customerIds: [905991, 1247909, 1248586],
      unlocated: ['Z9'],
    });
  });

  it('không có xe gán → không poll', () => {
    expect(customersToPoll([], tree, new Map()).customerIds).toEqual([]);
  });
});

describe('mergeByImei', () => {
  const rec = (imei: string, customerId: number, t: number) =>
    ({ imei, customerId, gpsTime: new Date(t) }) as VntrackDeviceRecord;

  it('gộp theo imei giữ gpsTime mới nhất, bỏ IMEI chưa gán', () => {
    const out = mergeByImei(
      [rec('A', 1, 100), rec('A', 2, 200), rec('B', 1, 50), rec('X', 1, 1)],
      new Set(['A', 'B']),
    );
    expect(out.map((r) => [r.imei, r.customerId])).toEqual([
      ['A', 2],
      ['B', 1],
    ]);
  });
});

describe('pollBackoffMs', () => {
  it('tăng dần, trần 5 phút', () => {
    const mid = () => 0.5;
    expect(pollBackoffMs(1, null, mid)).toBe(22_500);
    expect(pollBackoffMs(3, null, mid)).toBe(90_000);
    expect(pollBackoffMs(20, null, mid)).toBe(5 * MIN);
    expect(pollBackoffMs(1, 60_000, mid)).toBe(60_000);
  });
});

describe('readStoredTree', () => {
  it('bỏ dữ liệu hỏng', () => {
    expect(readStoredTree(null)).toEqual([]);
    expect(
      readStoredTree([{ customerId: 'x' }, { customerId: 5, name: 'N' }]),
    ).toEqual([
      { customerId: 5, name: 'N', deviceCount: 0, devices: undefined },
    ]);
  });
});

describe('làm mới token định kỳ (06:00 / 20:00 giờ VN)', () => {
  it('mốc gần nhất / kế tiếp, kể cả qua nửa đêm', () => {
    const morning = new Date('2026-12-01T00:30:00Z'); // 07:30 giờ VN 01/12
    expect(lastRefreshSlot(morning).toISOString()).toBe(
      '2026-11-30T23:00:00.000Z', // 06:00 giờ VN 01/12
    );
    expect(nextRefreshSlot(morning).toISOString()).toBe(
      '2026-12-01T13:00:00.000Z', // 20:00 giờ VN 01/12
    );
    const night = new Date('2026-12-01T22:00:00Z'); // 05:00 giờ VN 02/12
    expect(lastRefreshSlot(night).toISOString()).toBe(
      '2026-12-01T13:00:00.000Z',
    );
    expect(nextRefreshSlot(night).toISOString()).toBe(
      '2026-12-01T23:00:00.000Z',
    );
  });

  it('tới hạn khi token lấy trước mốc gần nhất và chưa thử đăng nhập từ mốc đó', () => {
    // NOW = 12:00 giờ VN → mốc gần nhất 06:00 (= 2026-11-28T23:00Z)
    const before = new Date('2026-11-28T22:00:00Z');
    const after = new Date('2026-11-29T00:00:00Z');
    expect(refreshDue({ tokenAt: before, lastLoginAt: null }, NOW)).toBe(true);
    expect(refreshDue({ tokenAt: null, lastLoginAt: null }, NOW)).toBe(true);
    // Token lấy sau mốc (dán tay / đã làm mới)
    expect(refreshDue({ tokenAt: after, lastLoginAt: null }, NOW)).toBe(false);
    // Đã thử đăng nhập từ mốc (lỗi) → chờ mốc sau
    expect(refreshDue({ tokenAt: before, lastLoginAt: after }, NOW)).toBe(
      false,
    );
  });
});

describe('bù đoạn GPS thiếu', () => {
  const p = (min: number, lat: number) => ({
    lat,
    lng: 106.7,
    gpsTime: new Date(NOW.getTime() + min * MIN),
  });

  it("isBackfillGap: cách ≥ 3' và dời ≥ 300 m; đứng yên / sát nhau / quá dài thì không", () => {
    expect(isBackfillGap(p(0, 10.8), p(5, 10.81))).toBe(true); // ~1,1 km
    expect(isBackfillGap(p(0, 10.8), p(60, 10.801))).toBe(false); // ~110 m — đứng yên
    expect(isBackfillGap(p(0, 10.8), p(2, 10.81))).toBe(false); // < 3'
    expect(isBackfillGap(p(0, 10.8), p(400, 10.81), 6 * 60 * MIN)).toBe(false);
  });

  it('findBackfillGaps: liệt kê đoạn thiếu trong chuỗi tick', () => {
    expect(
      findBackfillGaps([p(0, 10.8), p(1, 10.801), p(30, 10.83), p(31, 10.831)]),
    ).toEqual([{ from: p(1, 0).gpsTime, to: p(30, 0).gpsTime }]);
  });

  it('backfillTrackerCalls: mỗi điểm 1 lượt; đứng lâu tới điểm sau → thêm 1 lượt ngay trước điểm sau', () => {
    const pts = [p(0, 10.8), p(0.1, 10.801), p(10, 10.81)]; // 0s, 6s, 10'
    const calls = backfillTrackerCalls(pts, p(12, 10.82).gpsTime);
    expect(calls.map((c) => [pts.indexOf(c.point), c.now.getTime()])).toEqual([
      [0, pts[0].gpsTime.getTime()],
      [1, pts[1].gpsTime.getTime()],
      [1, pts[2].gpsTime.getTime() - 10_000],
      [2, pts[2].gpsTime.getTime()],
      [2, NOW.getTime() + 12 * MIN - 10_000],
    ]);
  });
});
