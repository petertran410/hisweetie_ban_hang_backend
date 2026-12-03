import { VEHICLE_POSITIONS_EVENT } from '../vehicle-tracking.types';
import { deleteTicksBefore, GpsIngestorService } from './gps-ingestor.service';
import { gpsConfig } from './gps-policy';
import {
  VntrackDeviceRecord,
  VntrackError,
  VntrackPlaybackPoint,
} from './vntrack.types';

const NOW = new Date('2026-11-29T05:00:00Z');
const ROOT = 905991;
const CHILD = 1247909;
const cfg = {
  ...gpsConfig({}),
  enabled: true,
  rootCustomerId: ROOT,
};

const rec = (
  imei: string,
  customerId: number,
  gpsMs: number,
): VntrackDeviceRecord => ({
  deviceId: Number(imei.replace(/\D/g, '')) || 1,
  imei,
  deviceName: `Xe ${imei}`,
  customerId,
  lat: 10.77,
  lng: 106.62,
  speed: 30,
  course: 90,
  accStatus: 1,
  gpsTime: new Date(gpsMs),
  heartTime: new Date(gpsMs),
  odometer: 1,
  raw: { imei },
});

function setup(opts: { leader?: boolean; paused?: boolean } = {}) {
  const rt: Record<string, any> = {
    id: 1,
    paused: opts.paused ?? false,
    tokenEnc: 'enc',
    tokenSource: 'manual',
    tokenAt: new Date('2026-11-29T00:00:00Z'),
    customerTree: [
      {
        customerId: ROOT,
        name: 'Gốc',
        deviceCount: 5,
        devices: [{ imei: 'A1', deviceName: 'A' }],
      },
      {
        customerId: CHILD,
        name: 'a phương',
        deviceCount: 6,
        devices: [{ imei: 'B1', deviceName: 'B' }],
      },
      { customerId: 1248586, name: 'Anh.Toàn', deviceCount: 1 },
    ],
    customerTreeAt: new Date(NOW.getTime() - 60_000),
    consecutiveFailures: 0,
    lastError: null,
    lastLoginAt: null,
    loginsDay: null,
    loginsToday: 0,
  };
  const runtime = {
    runtime: jest.fn(() => Promise.resolve(rt)),
    acquireLease: jest.fn(() => Promise.resolve(opts.leader ?? true)),
    tokenOf: jest.fn((r: { tokenEnc: string | null }) =>
      r.tokenEnc ? 'tok' : null,
    ),
    update: jest.fn((d: object) => Promise.resolve(Object.assign(rt, d))),
    saveTree: jest.fn(() => Promise.resolve(rt)),
    saveToken: jest.fn(() => Promise.resolve(rt)),
  };
  const source = {
    fetchCustomerTree: jest.fn(),
    fetchDevices: jest.fn(),
    fetchPositions: jest.fn<Promise<VntrackDeviceRecord[]>, [string, number]>(),
    fetchPlayback: jest.fn<
      Promise<VntrackPlaybackPoint[]>,
      [string, number, Date, Date]
    >(() => Promise.resolve([])),
  };
  const prisma = {
    vehicle: {
      findMany: jest.fn(() =>
        Promise.resolve([
          { id: 11, branchId: 1, gpsImei: 'A1' },
          { id: 12, branchId: 2, gpsImei: 'B1' },
        ]),
      ),
    },
    vehicleGpsState: {
      findMany: jest.fn(() => Promise.resolve([] as any[])),
      upsert: jest.fn((a: { where: { imei: string } }) => a),
    },
    vehicleGpsTick: {
      createMany: jest.fn((_a: { data: unknown[] }) =>
        Promise.resolve({ count: 0 }),
      ),
      findMany: jest.fn(() => Promise.resolve([] as any[])),
    },
    $transaction: jest.fn((ops: unknown[]) => Promise.resolve(ops)),
    $executeRaw: jest.fn<
      Promise<number>,
      [TemplateStringsArray, ...unknown[]]
    >(),
  };
  const login = { configured: false, login: jest.fn() };
  const tracker = { onPositions: jest.fn(() => Promise.resolve()) };
  const positions = {
    listPositions: jest.fn(() =>
      Promise.resolve([
        { vehicleId: 11, branchId: 1 },
        { vehicleId: 12, branchId: 2 },
      ]),
    ),
  };
  const realtime = { emitVehicleTracking: jest.fn() };
  const svc = new GpsIngestorService(
    prisma as any,
    runtime as any,
    source as any,
    login as any,
    tracker as any,
    positions as any,
    realtime as any,
  );
  return { svc, rt, runtime, source, prisma, login, tracker, realtime };
}

describe('GpsIngestorService.runOnce', () => {
  it('không giữ lease → không poll', async () => {
    const t = setup({ leader: false });
    expect(await t.svc.runOnce(cfg, NOW)).toBe('not_leader');
    expect(t.source.fetchPositions).not.toHaveBeenCalled();
  });

  it('paused → không poll', async () => {
    const t = setup({ paused: true });
    expect(await t.svc.runOnce(cfg, NOW)).toBe('paused');
    expect(t.source.fetchPositions).not.toHaveBeenCalled();
  });

  it('chỉ poll nhánh có xe gán; ghi state + tick, gọi tracker, emit theo chi nhánh', async () => {
    const t = setup();
    t.source.fetchPositions.mockImplementation((_tok: string, id: number) =>
      Promise.resolve(
        id === ROOT ? [rec('A1', ROOT, 1000)] : [rec('B1', CHILD, 2000)],
      ),
    );
    expect(await t.svc.runOnce(cfg, NOW)).toBe('ok');
    expect(t.source.fetchPositions.mock.calls.map((c) => c[1])).toEqual([
      ROOT,
      CHILD,
    ]);
    expect(t.prisma.vehicleGpsState.upsert).toHaveBeenCalledTimes(2);
    expect(t.prisma.vehicleGpsTick.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ imei: 'A1' }),
        expect.objectContaining({ imei: 'B1' }),
      ]),
      skipDuplicates: true,
    });
    expect(t.tracker.onPositions).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ imei: 'A1', vehicleId: 11 }),
        expect.objectContaining({ imei: 'B1', vehicleId: 12 }),
      ]),
      NOW,
    );
    expect(t.realtime.emitVehicleTracking).toHaveBeenCalledWith(
      1,
      VEHICLE_POSITIONS_EVENT,
      { branchId: 1, positions: [{ vehicleId: 11, branchId: 1 }] },
    );
    expect(t.realtime.emitVehicleTracking).toHaveBeenCalledWith(
      2,
      VEHICLE_POSITIONS_EVENT,
      { branchId: 2, positions: [{ vehicleId: 12, branchId: 2 }] },
    );
    expect(t.rt).toMatchObject({
      lastOkAt: NOW,
      consecutiveFailures: 0,
      lastError: null,
    });
  });

  it('1 nhánh lỗi không làm mất nhánh khác', async () => {
    const t = setup();
    t.source.fetchPositions.mockImplementation((_tok: string, id: number) =>
      id === ROOT
        ? Promise.reject(new VntrackError('network', 'timeout'))
        : Promise.resolve([rec('B1', CHILD, 2000)]),
    );
    expect(await t.svc.runOnce(cfg, NOW)).toBe('ok');
    expect(t.prisma.vehicleGpsState.upsert).toHaveBeenCalledTimes(1);
    expect(t.prisma.vehicleGpsState.upsert.mock.calls[0][0].where).toEqual({
      imei: 'B1',
    });
    expect(t.rt.lastError).toContain('Lỗi 1 nhánh');
    expect(t.rt.consecutiveFailures).toBe(0);
  });

  it('gpsTime không đổi → không ghi tick; tracker lỗi không chặn vòng lặp', async () => {
    const t = setup();
    t.prisma.vehicleGpsState.findMany.mockResolvedValue([
      { imei: 'A1', vntrackCustomerId: ROOT, gpsTime: new Date(1000) },
      { imei: 'B1', vntrackCustomerId: CHILD, gpsTime: new Date(2000) },
    ]);
    t.source.fetchPositions.mockImplementation((_tok: string, id: number) =>
      Promise.resolve(
        id === ROOT ? [rec('A1', ROOT, 1000)] : [rec('B1', CHILD, 2000)],
      ),
    );
    t.tracker.onPositions.mockRejectedValue(new Error('bug tracker'));
    expect(await t.svc.runOnce(cfg, NOW)).toBe('ok');
    expect(t.prisma.vehicleGpsTick.createMany).not.toHaveBeenCalled();
    expect(t.realtime.emitVehicleTracking).toHaveBeenCalledTimes(2);
  });

  it('mọi nhánh lỗi mạng → tăng bộ đếm + backoff', async () => {
    const t = setup();
    t.source.fetchPositions.mockRejectedValue(
      new VntrackError('http', 'VN Track lỗi HTTP 502', '502'),
    );
    expect(await t.svc.runOnce(cfg, NOW)).toBe('error');
    expect(t.rt).toMatchObject({
      consecutiveFailures: 1,
      lastError: 'VN Track lỗi HTTP 502',
    });
    expect(await t.svc.runOnce(cfg, new Date(NOW.getTime() + 5_000))).toBe(
      'backoff',
    );
  });

  it('token chết, chưa cấu hình login → ghi lỗi, không poll tiếp bằng token đó; dán token mới → chạy lại', async () => {
    const t = setup();
    t.source.fetchPositions.mockRejectedValue(
      new VntrackError(
        'auth',
        'Token VN Track hết hạn (errorcode 10003)',
        '10003',
      ),
    );
    expect(await t.svc.runOnce(cfg, NOW)).toBe('auth');
    expect(t.rt.consecutiveFailures).toBe(1);
    expect(t.rt.lastError).toContain('dán token mới');
    expect(t.login.login).not.toHaveBeenCalled();

    t.source.fetchPositions.mockClear();
    expect(await t.svc.runOnce(cfg, new Date(NOW.getTime() + 10_000))).toBe(
      'no_token',
    );
    expect(t.source.fetchPositions).not.toHaveBeenCalled();

    // Dán token mới (tokenAt đổi)
    t.rt.tokenAt = new Date(NOW.getTime() + 15_000);
    t.source.fetchPositions.mockResolvedValue([]);
    expect(await t.svc.runOnce(cfg, new Date(NOW.getTime() + 20_000))).toBe(
      'ok',
    );
  });

  it('token chết, có login → login 1 lần rồi cooldown', async () => {
    const t = setup();
    t.login.configured = true;
    t.login.login.mockResolvedValue('new-token');
    t.source.fetchPositions.mockRejectedValue(
      new VntrackError('auth', 'hết hạn', '10003'),
    );
    expect(await t.svc.runOnce(cfg, NOW)).toBe('auth');
    expect(t.login.login).toHaveBeenCalledTimes(1);
    expect(t.runtime.saveToken).toHaveBeenCalledWith('new-token', 'login');
    expect(t.rt.loginsToday).toBe(1);
    // Token mới cũng bị từ chối → thử 1 lần, trong cooldown nên không login lại
    t.rt.tokenAt = new Date(NOW.getTime() + 1_000);
    expect(await t.svc.runOnce(cfg, new Date(NOW.getTime() + 60_000))).toBe(
      'auth',
    );
    expect(await t.svc.runOnce(cfg, new Date(NOW.getTime() + 70_000))).toBe(
      'no_token',
    );
    expect(t.source.fetchPositions).toHaveBeenCalledTimes(2);
    expect(t.login.login).toHaveBeenCalledTimes(1);
    expect(t.rt.lastError).toContain('phút nữa');
  });

  it('làm mới định kỳ: token lấy trước mốc 06:00 → đăng nhập lại dù token còn sống, poll bằng token mới', async () => {
    const t = setup();
    t.login.configured = true;
    t.login.login.mockResolvedValue('new-token');
    // 19:00 giờ VN hôm trước; NOW = 12:00 giờ VN → mốc gần nhất 06:00 hôm nay
    t.rt.tokenAt = new Date('2026-11-28T12:00:00Z');
    t.source.fetchPositions.mockResolvedValue([]);
    expect(await t.svc.runOnce(cfg, NOW)).toBe('ok');
    expect(t.login.login).toHaveBeenCalledTimes(1);
    expect(t.runtime.saveToken).toHaveBeenCalledWith('new-token', 'login');
    expect(t.source.fetchPositions.mock.calls[0][0]).toBe('new-token');
  });

  it('làm mới định kỳ lỗi → poll tiếp bằng token cũ, giữ lỗi trong last_error, không thử lại trong cùng mốc', async () => {
    const t = setup();
    t.login.configured = true;
    t.login.login.mockRejectedValue(
      new Error('VN Track từ chối đăng nhập (mã 20001)'),
    );
    t.rt.tokenAt = new Date('2026-11-28T12:00:00Z');
    t.source.fetchPositions.mockResolvedValue([]);
    expect(await t.svc.runOnce(cfg, NOW)).toBe('ok');
    expect(t.source.fetchPositions.mock.calls[0][0]).toBe('tok');
    expect(t.rt.lastError).toContain('Đăng nhập VN Track lỗi');
    // 15 phút sau (qua cooldown 10') vẫn cùng mốc 06:00 → không đăng nhập lại
    expect(
      await t.svc.runOnce(cfg, new Date(NOW.getTime() + 15 * 60_000)),
    ).toBe('ok');
    expect(t.login.login).toHaveBeenCalledTimes(1);
  });

  it('chưa cấu hình đăng nhập → không làm mới định kỳ', async () => {
    const t = setup();
    t.rt.tokenAt = new Date('2026-11-28T12:00:00Z');
    t.source.fetchPositions.mockResolvedValue([]);
    expect(await t.svc.runOnce(cfg, NOW)).toBe('ok');
    expect(t.login.login).not.toHaveBeenCalled();
  });

  it('cây cũ hơn 1 giờ → làm mới cả danh sách thiết bị từng nhánh; nhánh tải lỗi giữ danh sách cũ', async () => {
    const t = setup();
    t.rt.customerTreeAt = new Date(NOW.getTime() - 2 * 3_600_000);
    t.source.fetchCustomerTree.mockResolvedValue([
      {
        customerId: ROOT,
        name: 'Gốc',
        deviceCount: 5,
        parentId: null,
        hasChild: true,
      },
      {
        customerId: CHILD,
        name: 'a phương',
        deviceCount: 6,
        parentId: ROOT,
        hasChild: false,
      },
    ]);
    // Gốc tải lỗi → giữ danh sách cũ; nhánh con: thiết bị B1 đã chuyển đi, có C1 mới
    t.source.fetchDevices.mockImplementation((_token: string, id: number) =>
      id === ROOT
        ? Promise.reject(new VntrackError('network', 'timeout'))
        : Promise.resolve([{ ...rec('C1', CHILD, 1000), deviceName: 'C' }]),
    );
    t.source.fetchPositions.mockResolvedValue([]);
    expect(await t.svc.runOnce(cfg, NOW)).toBe('ok');
    expect(t.source.fetchDevices).toHaveBeenNthCalledWith(1, 'tok', ROOT);
    expect(t.source.fetchDevices).toHaveBeenNthCalledWith(2, 'tok', CHILD);
    expect(t.runtime.saveTree).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          customerId: ROOT,
          devices: [{ imei: 'A1', deviceName: 'A' }],
        }),
        expect.objectContaining({
          customerId: CHILD,
          devices: [{ imei: 'C1', deviceName: 'C' }],
        }),
      ],
      NOW,
    );
  });
});

describe('cây tài khoản lỗi', () => {
  it('chưa có cây → vẫn poll nhánh gốc, ghi cảnh báo, 5 phút sau mới thử lại', async () => {
    const t = setup();
    t.rt.customerTree = null;
    t.rt.customerTreeAt = null;
    t.source.fetchCustomerTree.mockRejectedValue(
      new VntrackError('parse', 'VN Track trả dữ liệu không đúng dạng (null)'),
    );
    t.source.fetchPositions.mockResolvedValue([rec('A1', ROOT, 1000)]);
    expect(await t.svc.runOnce(cfg, NOW)).toBe('ok');
    expect(t.source.fetchPositions.mock.calls.map((c) => c[1])).toEqual([ROOT]);
    expect(t.rt.lastError).toContain('Không lấy được cây tài khoản');
    await t.svc.runOnce(cfg, new Date(NOW.getTime() + 10_000));
    expect(t.source.fetchCustomerTree).toHaveBeenCalledTimes(1);
  });
});

describe('retention', () => {
  it('xoá theo lô 5.000 tới khi lô cuối < 5.000', async () => {
    const prisma = {
      $executeRaw: jest
        .fn<Promise<number>, [TemplateStringsArray, ...unknown[]]>()
        .mockResolvedValueOnce(5000)
        .mockResolvedValueOnce(5000)
        .mockResolvedValueOnce(12),
    };
    const cutoff = new Date('2026-06-01T00:00:00Z');
    expect(await deleteTicksBefore(prisma as any, cutoff)).toBe(10012);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
    const [strings, ...values] = prisma.$executeRaw.mock.calls[0];
    expect(strings.join('?').replace(/\s+/g, ' ')).toContain(
      'DELETE FROM vehicle_gps_ticks WHERE id IN ( SELECT id FROM vehicle_gps_ticks WHERE gps_time < ',
    );
    expect(values).toEqual([cutoff, 5000]);
  });

  it('dừng ở số lô tối đa', async () => {
    const prisma = {
      $executeRaw: jest
        .fn<Promise<number>, [TemplateStringsArray, ...unknown[]]>()
        .mockResolvedValue(5000),
    };
    expect(await deleteTicksBefore(prisma as any, new Date(), 5000, 3)).toBe(
      15000,
    );
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
  });

  it('chỉ leader mới xoá; cutoff theo VEHICLE_GPS_RETENTION_DAYS', async () => {
    const prev = { ...process.env };
    process.env.VEHICLE_TRACKING_ENABLED = 'true';
    process.env.VEHICLE_GPS_RETENTION_DAYS = '30';
    try {
      const t = setup({ leader: false });
      expect(await t.svc.runRetention(NOW)).toBe(0);
      expect(t.prisma.$executeRaw).not.toHaveBeenCalled();

      const l = setup();
      l.prisma.$executeRaw.mockResolvedValue(7);
      expect(await l.svc.runRetention(NOW)).toBe(7);
      expect(l.prisma.$executeRaw.mock.calls[0][1]).toEqual(
        new Date(NOW.getTime() - 30 * 86_400_000),
      );
    } finally {
      process.env = prev;
    }
  });
});

describe('GpsIngestorService — bù đoạn GPS thiếu (playback)', () => {
  const T = NOW.getTime();
  const pb = (sec: number, lat: number): VntrackPlaybackPoint => ({
    lat,
    lng: 106.62,
    gpsTime: new Date(T - 600_000 + sec * 1000),
    speed: 20,
    course: 0,
  });

  /** A1: điểm trước 10' trước ở ~2,2 km → điểm mới tại 10.77 → đoạn thiếu */
  function gapSetup() {
    const t = setup();
    t.prisma.vehicleGpsState.findMany.mockResolvedValue([
      {
        imei: 'A1',
        vntrackCustomerId: ROOT,
        gpsTime: new Date(T - 600_000),
        lat: 10.79,
        lng: 106.62,
      },
    ]);
    t.source.fetchPositions.mockImplementation((_tok: string, id: number) =>
      Promise.resolve(id === ROOT ? [rec('A1', ROOT, T)] : []),
    );
    return t;
  }

  it('lúc poll: lấy playback giữa 2 điểm, lưu tick, cho tracker chạy qua điểm bù trước vị trí hiện tại', async () => {
    const t = gapSetup();
    const points = [pb(120, 10.785), pb(300, 10.78)];
    t.source.fetchPlayback.mockResolvedValue(points);
    expect(await t.svc.runOnce(cfg, NOW)).toBe('ok');

    expect(t.source.fetchPlayback).toHaveBeenCalledWith(
      'tok',
      1,
      new Date(T - 600_000 + 1),
      new Date(T - 1),
    );
    expect(t.prisma.vehicleGpsTick.createMany).toHaveBeenCalledWith({
      data: points.map((p) => ({
        imei: 'A1',
        gpsTime: p.gpsTime,
        lat: p.lat,
        lng: p.lng,
        speed: 20,
        course: 0,
        accStatus: null,
      })),
      skipDuplicates: true,
    });
    const calls = t.tracker.onPositions.mock.calls as unknown as [
      { lat: number }[],
      Date,
    ][];
    // 2 điểm bù (mỗi điểm thêm 1 lượt vì điểm sau cách ≥ 20s) rồi mới tới vị trí hiện tại
    expect(calls.map(([ps, now]) => [ps[0].lat, now.getTime()])).toEqual([
      [10.785, points[0].gpsTime.getTime()],
      [10.785, points[1].gpsTime.getTime() - 10_000],
      [10.78, points[1].gpsTime.getTime()],
      [10.78, T - 10_000],
      [10.77, T],
    ]);
  });

  it('playback lỗi → vẫn poll bình thường, tracker nhận vị trí hiện tại', async () => {
    const t = gapSetup();
    t.source.fetchPlayback.mockRejectedValue(
      new VntrackError('network', 'timeout'),
    );
    expect(await t.svc.runOnce(cfg, NOW)).toBe('ok');
    expect(t.tracker.onPositions).toHaveBeenCalledTimes(1);
    expect(t.tracker.onPositions).toHaveBeenCalledWith(
      [expect.objectContaining({ imei: 'A1' })],
      NOW,
    );
  });

  it('xe đứng yên (điểm mới gần điểm cũ) → không gọi playback', async () => {
    const t = gapSetup();
    t.prisma.vehicleGpsState.findMany.mockResolvedValue([
      {
        imei: 'A1',
        vntrackCustomerId: ROOT,
        gpsTime: new Date(T - 3_600_000),
        lat: 10.7701,
        lng: 106.62,
      },
    ]);
    await t.svc.runOnce(cfg, NOW);
    expect(t.source.fetchPlayback).not.toHaveBeenCalled();
  });

  it('job đêm: quét tick 7 ngày, bù từng đoạn thiếu theo deviceid trong raw', async () => {
    const t = setup();
    t.prisma.vehicle.findMany.mockResolvedValue([
      { id: 11, branchId: 1, gpsImei: 'A1' },
    ]);
    t.prisma.vehicleGpsState.findMany.mockResolvedValue([
      { imei: 'A1', raw: { deviceid: 2213061 } },
    ]);
    t.prisma.vehicleGpsTick.findMany.mockResolvedValue([
      { lat: 10.77, lng: 106.62, gpsTime: new Date(T - 7_200_000) },
      { lat: 10.81, lng: 106.62, gpsTime: new Date(T - 3_600_000) },
    ]);
    t.source.fetchPlayback.mockResolvedValue([pb(0, 10.79)]);
    expect(await t.svc.backfillHistory(NOW)).toEqual({
      gaps: 1,
      points: 1,
      failed: 0,
    });
    expect(t.source.fetchPlayback).toHaveBeenCalledWith(
      'tok',
      2213061,
      new Date(T - 7_200_000 + 1),
      new Date(T - 3_600_000 - 1),
    );
    // không chạy lại tracker cho dữ liệu cũ
    expect(t.tracker.onPositions).not.toHaveBeenCalled();
  });

  it('job đêm: không giữ lease → bỏ qua', async () => {
    const t = setup({ leader: false });
    expect(await t.svc.backfillHistory(NOW)).toBe('not_leader');
    expect(t.source.fetchPlayback).not.toHaveBeenCalled();
  });
});
