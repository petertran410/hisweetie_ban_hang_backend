import { readFileSync } from 'fs';
import { join } from 'path';
import {
  normalizeDeviceRecord,
  parseCustomerChildren,
  parseCustomerDetail,
  parseDeviceRecords,
  parsePlaybackRecord,
  parseVntrackBody,
  requireData,
} from './vntrack-parse';
import { VntrackError } from './vntrack.types';

/** Bắt thật 29/11 (đã bỏ token / sđt / email / account / simcard) */
const fixture = JSON.parse(
  readFileSync(join(__dirname, '__fixtures__', 'vntrack-sample.json'), 'utf8'),
) as {
  customerDeviceAndGpsoneJsonp: string;
  monitorJsonp: string;
  treecustomer: Record<string, unknown>;
  emptyWithoutBrowserHeaders: string;
  treeCustomerDetail: Record<string, unknown>;
};

const ROOT = 905991;

describe('parseVntrackBody', () => {
  it('bóc JSONP jsonp123({...})', () => {
    const body = parseVntrackBody(fixture.monitorJsonp);
    expect(body.limitnum).toBe(800);
    expect(Array.isArray(body.records)).toBe(true);
  });

  it('nhận JSON thuần và JSONP có dấu ; cuối', () => {
    expect(parseVntrackBody('{"records":[],"errorcode":0}').records).toEqual(
      [],
    );
    expect(parseVntrackBody(' jsonp9({"errorcode":"0"}); ').errorcode).toBe(
      '0',
    );
  });

  it.each(['10002', '10003', '10015'])(
    'errorcode %s → lỗi kiểu auth',
    (code) => {
      try {
        parseVntrackBody(`jsonp1({"errorcode":${code}})`);
        throw new Error('không ném');
      } catch (e) {
        expect(e).toBeInstanceOf(VntrackError);
        expect((e as VntrackError).kind).toBe('auth');
        expect((e as VntrackError).code).toBe(code);
      }
    },
  );

  it('errorcode khác → api; body hỏng → parse', () => {
    expect(() => parseVntrackBody('{"errorcode":20018}')).toThrow(
      expect.objectContaining({ kind: 'api', code: '20018' }),
    );
    expect(() => parseVntrackBody('<html>502</html>')).toThrow(
      expect.objectContaining({ kind: 'parse' }),
    );
    expect(() => parseVntrackBody('[1,2]')).toThrow(
      expect.objectContaining({ kind: 'parse' }),
    );
  });
});

describe('requireData', () => {
  it('body rỗng {"errorcode":0} (thiếu header trình duyệt) → lỗi api, không phải 0 thiết bị', () => {
    const body = parseVntrackBody(fixture.emptyWithoutBrowserHeaders);
    expect(() => requireData(body, 'records')).toThrow(
      expect.objectContaining({ kind: 'api' }),
    );
    expect(() => requireData(body, 'record')).toThrow(VntrackError);
  });

  it('có records (kể cả rỗng) → qua', () => {
    expect(requireData({ records: [] }, 'records')).toEqual({ records: [] });
    expect(
      requireData(parseVntrackBody(fixture.monitorJsonp), 'records').limitnum,
    ).toBe(800);
  });
});

describe('chuẩn hoá record thiết bị (§3.1)', () => {
  const devices = parseDeviceRecords(
    parseVntrackBody(fixture.customerDeviceAndGpsoneJsonp),
    ROOT,
  );

  it('customerDeviceAndGpsone: 5 xe tài khoản gốc, đủ imei / tên / toạ độ', () => {
    expect(devices).toHaveLength(5);
    const d = devices.find((x) => x.imei === '860000000000017')!;
    expect(d).toMatchObject({
      deviceId: 2411776,
      deviceName: '16H5-2366 (TX)',
      customerId: ROOT,
      lat: 10.771108,
      lng: 106.622602,
      speed: 0,
      course: 224,
      accStatus: 0,
      odometer: 9400944,
    });
    expect(d.gpsTime).toEqual(new Date(1795856129000));
    expect(d.heartTime).toEqual(new Date(1795944974000));
    expect(d.raw.deviceid).toBe(2411776);
  });

  it('accstatus -1 (thiết bị không báo ACC) → null', () => {
    const d = devices.find((x) => x.imei === '355468590639167')!;
    expect(d.accStatus).toBeNull();
  });

  it('monitor không có imei → tra theo deviceid', () => {
    const body = parseVntrackBody(fixture.monitorJsonp);
    expect(parseDeviceRecords(body, ROOT)).toHaveLength(0);
    const info = new Map(
      devices.map((d) => [
        d.deviceId,
        { imei: d.imei, deviceName: d.deviceName },
      ]),
    );
    const recs = parseDeviceRecords(body, ROOT, info);
    expect(recs.map((r) => r.imei).sort()).toEqual(
      devices.map((d) => d.imei).sort(),
    );
    expect(recs[0].deviceName).toBe(info.get(recs[0].deviceId)!.deviceName);
  });

  it('bỏ record thiếu toạ độ / gpstime / toạ độ 0,0', () => {
    const base = { deviceid: 1, imei: '1', lat: 10, lng: 106, gpstime: 1 };
    expect(normalizeDeviceRecord(base, ROOT)).not.toBeNull();
    expect(normalizeDeviceRecord({ ...base, lat: null }, ROOT)).toBeNull();
    expect(normalizeDeviceRecord({ ...base, gpstime: 0 }, ROOT)).toBeNull();
    expect(normalizeDeviceRecord({ ...base, lat: 0, lng: 0 }, ROOT)).toBeNull();
    expect(normalizeDeviceRecord({ ...base, imei: '' }, ROOT)).toBeNull();
    expect(
      normalizeDeviceRecord({ ...base, hearttime: 0 }, ROOT)!.heartTime,
    ).toBeNull();
  });
});

describe('cây tài khoản', () => {
  it('treeCustomerDetail → nút gốc', () => {
    expect(
      parseCustomerDetail(
        parseVntrackBody(JSON.stringify(fixture.treeCustomerDetail)),
        ROOT,
      ),
    ).toEqual({
      customerId: ROOT,
      name: 'Anh Toàn',
      deviceCount: 5,
      parentId: null,
      hasChild: true,
    });
  });

  it('treecustomer → 2 nhánh con', () => {
    const children = parseCustomerChildren(
      parseVntrackBody(JSON.stringify(fixture.treecustomer)),
      ROOT,
    );
    expect(children).toEqual([
      {
        customerId: 1247909,
        name: 'a phương',
        deviceCount: 6,
        parentId: ROOT,
        hasChild: false,
      },
      {
        customerId: 1248586,
        name: 'Anh.Toàn',
        deviceCount: 1,
        parentId: ROOT,
        hasChild: false,
      },
    ]);
  });
});

describe('parsePlaybackRecord', () => {
  const T = Date.parse('2026-12-03T06:27:49Z');

  it('"lng,lat,gpstime(ms),speed,course;…" → điểm; bỏ mục hỏng nhưng vẫn đếm', () => {
    const r = parsePlaybackRecord(
      `106.62266,10.77125,${T},32,90;106.63,10.78,${T + 10_000},0,0;bad;106.6,,${T},1,1;`,
    );
    expect(r.count).toBe(4);
    expect(r.points).toEqual([
      {
        lng: 106.62266,
        lat: 10.77125,
        gpsTime: new Date(T),
        speed: 32,
        course: 90,
      },
      {
        lng: 106.63,
        lat: 10.78,
        gpsTime: new Date(T + 10_000),
        speed: 0,
        course: 0,
      },
    ]);
  });

  it('gpstime dạng giây / chuỗi UTC; lat-lng ngược thì đảo lại; toạ độ 0,0 bỏ', () => {
    const r = parsePlaybackRecord(
      `106.6,10.7,${T / 1000},5,5;10.7,106.6,2026-12-03 06:27:49,5,5;0,0,${T},0,0`,
    );
    expect(r.points.map((p) => [p.lat, p.lng, p.gpsTime.getTime()])).toEqual([
      [10.7, 106.6, T],
      [10.7, 106.6, T],
    ]);
  });

  it('rỗng / không phải chuỗi → không có điểm', () => {
    expect(parsePlaybackRecord('')).toEqual({ points: [], count: 0 });
    expect(parsePlaybackRecord(undefined)).toEqual({ points: [], count: 0 });
  });
});
