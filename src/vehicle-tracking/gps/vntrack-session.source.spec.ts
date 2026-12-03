import { readFileSync } from 'fs';
import { join } from 'path';
import { VntrackSessionSource } from './vntrack-session.source';

const fixture = JSON.parse(
  readFileSync(join(__dirname, '__fixtures__', 'vntrack-sample.json'), 'utf8'),
) as {
  customerDeviceAndGpsoneJsonp: string;
  monitorJsonp: string;
  treecustomer: Record<string, unknown>;
  treeCustomerDetail: Record<string, unknown>;
  emptyWithoutBrowserHeaders: string;
};

const ROOT = 905991;
type Call = { url: URL; headers: Record<string, string> };

/** fetch giả: trả body theo method, ghi lại URL + header đã gửi */
function mockFetch(bodies: Record<string, string>) {
  const calls: Call[] = [];
  const spy = jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
    const url = new URL(String(input as string));
    calls.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    const body = bodies[url.searchParams.get('method') ?? ''] ?? '';
    return Promise.resolve(new Response(body, { status: 200 }));
  });
  return { calls, spy };
}

describe('VntrackSessionSource', () => {
  afterEach(() => jest.restoreAllMocks());

  it('LocationService: tham số như app gốc + header trình duyệt; monitor tra imei theo deviceid', async () => {
    const { calls } = mockFetch({
      customerDeviceAndGpsone: fixture.customerDeviceAndGpsoneJsonp,
      monitor: fixture.monitorJsonp,
    });
    const src = new VntrackSessionSource();
    const first = await src.fetchPositions('tok', ROOT);
    const second = await src.fetchPositions('tok', ROOT);
    expect(calls.map((c) => c.url.searchParams.get('method'))).toEqual([
      'customerDeviceAndGpsone',
      'monitor',
    ]);
    expect(first).toHaveLength(5);
    expect(second.map((r) => r.imei).sort()).toEqual(
      first.map((r) => r.imei).sort(),
    );
    const q = calls[1].url.searchParams;
    expect(calls[1].url.pathname).toBe('/LocationService');
    expect({
      maptype: q.get('maptype'),
      customerid: q.get('customerid'),
      version: q.get('version'),
      lang: q.get('lang'),
      fromweb: q.get('fromweb'),
      timezone: q.get('timezone'),
      token: q.get('token'),
    }).toEqual({
      maptype: 'google',
      customerid: String(ROOT),
      version: '2',
      lang: 'vi-vn',
      fromweb: '1',
      timezone: '0',
      token: 'tok',
    });
    // uuid cố định trong phiên token
    expect(q.get('uuid')).toBe(calls[0].url.searchParams.get('uuid'));
    expect(calls[1].headers.Referer).toContain('real.gpscenter.xyz');
    expect(calls[1].headers['User-Agent']).toContain('Mozilla');
  });

  it('body rỗng {"errorcode":0} → lỗi api (không trả 0 thiết bị)', async () => {
    mockFetch({ customerDeviceAndGpsone: fixture.emptyWithoutBrowserHeaders });
    await expect(
      new VntrackSessionSource().fetchPositions('tok', ROOT),
    ).rejects.toMatchObject({ kind: 'api' });
  });

  it('DataService treecustomer gửi header version/lang/fromweb/timezone; cây = gốc + nhánh con', async () => {
    const { calls } = mockFetch({
      treeCustomerDetail: JSON.stringify(fixture.treeCustomerDetail),
      treecustomer: JSON.stringify(fixture.treecustomer),
    });
    const tree = await new VntrackSessionSource().fetchCustomerTree(
      'tok',
      ROOT,
    );
    expect(tree.map((n) => n.customerId)).toEqual([ROOT, 1247909, 1248586]);
    expect(tree[0]).toMatchObject({ name: 'Anh Toàn', deviceCount: 5 });
    expect(calls.map((c) => c.url.searchParams.get('method'))).toEqual([
      'treeCustomerDetail',
      'treecustomer',
    ]);
    expect(calls[1].url.searchParams.get('puretree')).toBe('1');
    expect(calls[1].headers).toMatchObject({
      version: '2',
      lang: 'vi-vn',
      fromweb: '1',
      timezone: '0',
    });
  });

  it('errorcode token hết hạn → auth', async () => {
    mockFetch({ monitor: 'jsonp1({"errorcode":10003})' });
    const src = new VntrackSessionSource();
    (
      src as unknown as { infoByCustomer: Map<number, Map<number, unknown>> }
    ).infoByCustomer.set(ROOT, new Map());
    await expect(src.fetchPositions('tok', ROOT)).rejects.toMatchObject({
      kind: 'auth',
      code: '10003',
    });
  });

  it('playback: phân trang bằng gpstime điểm cuối, bỏ điểm biên trùng, dừng khi trang < 1000 điểm', async () => {
    const B = Date.parse('2026-12-03T06:00:00Z');
    const pt = (i: number) => `106.6,10.7,${B + i * 1000},10,0`;
    const page1 = Array.from({ length: 1000 }, (_, i) => pt(i)).join(';');
    const page2 = Array.from({ length: 5 }, (_, i) => pt(999 + i)).join(';');
    const calls: URL[] = [];
    jest.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = new URL(String(input as string));
      calls.push(url);
      const record = calls.length === 1 ? page1 : page2;
      return Promise.resolve(
        new Response(`jsonp1(${JSON.stringify({ record })})`, { status: 200 }),
      );
    });
    const src = new VntrackSessionSource();
    const pts = await src.fetchPlayback(
      'tok',
      2213061,
      new Date(B),
      new Date(B + 3_600_000),
    );
    expect(pts).toHaveLength(1004);
    expect(pts[1003].gpsTime.getTime()).toBe(B + 1003 * 1000);
    const q = calls.map((u) => ({
      method: u.searchParams.get('method'),
      deviceid: u.searchParams.get('deviceid'),
      begintime: u.searchParams.get('begintime'),
      count: u.searchParams.get('count'),
    }));
    expect(q).toEqual([
      {
        method: 'playback',
        deviceid: '2213061',
        begintime: String(B),
        count: '1000',
      },
      {
        method: 'playback',
        deviceid: '2213061',
        begintime: String(B + 999 * 1000),
        count: '1000',
      },
    ]);
    expect(calls[0].pathname).toBe('/LocationService');
    expect(calls[0].searchParams.get('endtime')).toBe(String(B + 3_600_000));
  });

  it('playback: thiếu record (request bị từ chối ngầm) → lỗi api', async () => {
    mockFetch({ playback: 'jsonp1({"errorcode":0})' });
    await expect(
      new VntrackSessionSource().fetchPlayback(
        'tok',
        1,
        new Date(0),
        new Date(1000),
      ),
    ).rejects.toMatchObject({ kind: 'api' });
  });

  it('playback: có dữ liệu nhưng không đọc được điểm nào → lỗi parse (không im lặng)', async () => {
    mockFetch({ playback: 'jsonp1({"record":"abc;def"})' });
    await expect(
      new VntrackSessionSource().fetchPlayback(
        'tok',
        1,
        new Date(0),
        new Date(1000),
      ),
    ).rejects.toMatchObject({ kind: 'parse' });
  });
});
