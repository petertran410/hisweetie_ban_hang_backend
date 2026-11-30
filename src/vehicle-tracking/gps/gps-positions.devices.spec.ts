import { GpsPositionsService } from './gps-positions.service';
import { VntrackError } from './vntrack.types';

const dev = (imei: string, customerId: number) => ({
  imei,
  deviceName: `TB ${imei}`,
  customerId,
  gpsTime: new Date('2026-11-30T08:00:00Z'),
});

function setup() {
  process.env.VNTRACK_CUSTOMER_ID = '905991';
  const stored = [
    {
      customerId: 905991,
      name: 'Gốc cũ',
      deviceCount: 5,
      devices: [{ imei: 'A1', deviceName: 'A' }],
    },
    { customerId: 1777837, name: 'dieptragps', deviceCount: 1, devices: [] },
  ];
  const runtime = {
    runtime: jest.fn(() =>
      Promise.resolve({ tokenEnc: 'enc', customerTree: stored }),
    ),
    tokenOf: jest.fn(() => 'tok'),
    saveTree: jest.fn(() => Promise.resolve()),
  };
  const source = {
    // Token tài khoản mới: không có quyền trên gốc cũ → cây lỗi 20003
    fetchCustomerTree: jest.fn(() =>
      Promise.reject(
        new VntrackError('api', 'VN Track báo lỗi errorcode 20003', '20003'),
      ),
    ),
    fetchDevices: jest.fn((_t: string, id: number) =>
      id === 905991
        ? Promise.reject(
            new VntrackError(
              'api',
              'VN Track báo lỗi errorcode 20003',
              '20003',
            ),
          )
        : Promise.resolve([dev('B1', id)]),
    ),
  };
  const prisma = { vehicle: { findMany: jest.fn(() => Promise.resolve([])) } };
  const svc = new GpsPositionsService(
    prisma as never,
    runtime as never,
    source as never,
  );
  return { svc, runtime, source };
}

describe('GpsPositionsService.devices', () => {
  it('nhánh bị VN Track từ chối (20003) → bỏ qua, vẫn trả thiết bị nhánh khác; giữ danh sách cũ của nhánh lỗi', async () => {
    const t = setup();
    const out = await t.svc.devices();
    expect(out.map((d) => [d.imei, d.vntrackCustomerId])).toEqual([
      ['B1', 1777837],
    ]);
    expect(t.runtime.saveTree).toHaveBeenCalledWith([
      expect.objectContaining({
        customerId: 905991,
        devices: [{ imei: 'A1', deviceName: 'A' }],
      }),
      expect.objectContaining({
        customerId: 1777837,
        devices: [{ imei: 'B1', deviceName: 'TB B1' }],
      }),
    ]);
  });

  it('mọi nhánh lỗi → báo lỗi như cũ', async () => {
    const t = setup();
    t.source.fetchDevices.mockImplementation(() =>
      Promise.reject(
        new VntrackError('api', 'VN Track báo lỗi errorcode 20003', '20003'),
      ),
    );
    await expect(t.svc.devices()).rejects.toThrow('20003');
  });

  it('token hết hạn ở 1 nhánh → báo lỗi ngay', async () => {
    const t = setup();
    t.source.fetchDevices.mockImplementation(() =>
      Promise.reject(
        new VntrackError('auth', 'Token VN Track hết hạn', '10002'),
      ),
    );
    await expect(t.svc.devices()).rejects.toThrow();
  });
});
