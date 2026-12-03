import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { parseRetryAfter } from '../../message-intel/providers/backoff';
import {
  PLAYBACK_MAX_PAGES,
  PLAYBACK_PAGE_SIZE,
} from '../vehicle-tracking.constants';
import {
  DeviceInfo,
  parseCustomerChildren,
  parseCustomerDetail,
  parseDeviceRecords,
  parsePlaybackRecord,
  parseVntrackBody,
  requireData,
} from './vntrack-parse';
import {
  VehiclePositionSource,
  VntrackCustomerNode,
  VntrackDeviceRecord,
  VntrackError,
  VntrackPlaybackPoint,
} from './vntrack.types';

const BASE_URL = 'https://real.gpscenter.xyz';
const TIMEOUT_MS = 8_000;
/**
 * Header như trình duyệt mở app Giám sát V2: thiếu Referer / User-Agent thì VN Track trả `{"errorcode":0}` rỗng
 * (bắt thật 29/11), không báo lỗi.
 */
const BROWSER_HEADERS = {
  Accept: '*/*',
  Referer: `${BASE_URL}/V2/dist/index.html`,
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};
/**
 * DataService (XHR trong app gốc, hàm E() của app.js) gửi thêm header version / lang / fromweb / timezone; thiếu
 * thì server trả body rỗng / không đúng dạng (bắt thật 29/11 — treecustomer, treeCustomerDetail; có đủ header thì trả dữ liệu).
 */
const DATA_SERVICE_HEADERS = {
  version: '2',
  lang: 'vi-vn',
  fromweb: '1',
  timezone: '0',
};
/** Chặn cây lạ (vòng lặp / quá lớn) */
const MAX_TREE_NODES = 50;
const MAX_TREE_DEPTH = 3;

/**
 * Gọi VN Track (real.gpscenter.xyz) server-side bằng session token của tài khoản đại lý, tham số giữ như app
 * web gốc (maptype=google, version=2, lang=vi-vn, fromweb=1, uuid cố định mỗi phiên, timezone=0, _t).
 * Không log URL (chứa token). `monitor` chỉ trả deviceid → giữ bảng deviceid → imei / tên theo nhánh,
 * lấy bằng customerDeviceAndGpsone (lần đầu / khi gặp thiết bị lạ), giống app gốc khi mở màn Giám sát.
 */
@Injectable()
export class VntrackSessionSource implements VehiclePositionSource {
  private session = { token: '', uuid: '' };
  private readonly infoByCustomer = new Map<number, Map<number, DeviceInfo>>();

  async fetchCustomerTree(
    token: string,
    rootCustomerId: number,
  ): Promise<VntrackCustomerNode[]> {
    const root = parseCustomerDetail(
      await this.get(
        '/DataService',
        { method: 'treeCustomerDetail', customerid: rootCustomerId },
        token,
      ),
      rootCustomerId,
    );
    const nodes: VntrackCustomerNode[] = [root];
    const seen = new Set([root.customerId]);
    let level = root.hasChild ? [root] : [];
    for (let depth = 0; depth < MAX_TREE_DEPTH && level.length; depth++) {
      const next: VntrackCustomerNode[] = [];
      for (const parent of level) {
        const children = parseCustomerChildren(
          await this.get(
            '/DataService',
            {
              method: 'treecustomer',
              customerid: parent.customerId,
              puretree: 1,
            },
            token,
          ),
          parent.customerId,
        );
        for (const c of children) {
          if (seen.has(c.customerId) || nodes.length >= MAX_TREE_NODES)
            continue;
          seen.add(c.customerId);
          nodes.push(c);
          if (c.hasChild) next.push(c);
        }
      }
      level = next;
    }
    return nodes;
  }

  /** Chỉ gọi treecustomer của gốc — dùng để kiểm tra token trước khi lưu */
  async verifyToken(token: string, rootCustomerId: number) {
    await this.get(
      '/DataService',
      { method: 'treecustomer', customerid: rootCustomerId, puretree: 1 },
      token,
    );
  }

  async fetchDevices(
    token: string,
    customerId: number,
  ): Promise<VntrackDeviceRecord[]> {
    const body = await this.location(
      'customerDeviceAndGpsone',
      customerId,
      token,
    );
    const records = parseDeviceRecords(body, customerId);
    const info = new Map<number, DeviceInfo>();
    for (const r of records)
      info.set(r.deviceId, { imei: r.imei, deviceName: r.deviceName });
    this.infoByCustomer.set(customerId, info);
    return records;
  }

  async fetchPositions(
    token: string,
    customerId: number,
  ): Promise<VntrackDeviceRecord[]> {
    const info = this.infoByCustomer.get(customerId);
    if (!info) return this.fetchDevices(token, customerId);
    const body = await this.location('monitor', customerId, token);
    const rows = Array.isArray(body.records) ? body.records : [];
    const unknown = rows.some(
      (r) =>
        !!r &&
        typeof r === 'object' &&
        !info.has(Number((r as Record<string, unknown>).deviceid)),
    );
    // Thiết bị mới thêm vào nhánh → làm mới bảng deviceid → imei
    if (unknown) return this.fetchDevices(token, customerId);
    return parseDeviceRecords(body, customerId, info);
  }

  /**
   * Lịch sử hành trình (LocationService?method=playback, như màn Xem lại / hàm getLostData của app gốc):
   * mỗi trang ≤ PLAYBACK_PAGE_SIZE điểm, trang sau bắt đầu từ gpstime điểm cuối trang trước (không có
   * page/offset); trang ít hơn PLAYBACK_PAGE_SIZE là hết. Điểm biên trùng giữa 2 trang được bỏ.
   */
  async fetchPlayback(
    token: string,
    deviceId: number,
    begin: Date,
    end: Date,
  ): Promise<VntrackPlaybackPoint[]> {
    const out: VntrackPlaybackPoint[] = [];
    const seen = new Set<number>();
    let cursor = begin.getTime();
    for (let page = 0; page < PLAYBACK_MAX_PAGES; page++) {
      const body = await this.get(
        '/LocationService',
        {
          method: 'playback',
          deviceid: deviceId,
          begintime: cursor,
          endtime: end.getTime(),
          maptype: 'google',
          count: PLAYBACK_PAGE_SIZE,
          version: 2,
          lang: 'vi-vn',
          fromweb: 1,
          uuid: this.uuidFor(token),
          timezone: 0,
          callback: `jsonp${Math.ceil(Math.random() * 1e6)}`,
        },
        token,
        'record',
      );
      const { points, count } = parsePlaybackRecord(body.record);
      // Có dữ liệu mà không đọc được điểm nào → định dạng đổi; báo lỗi (ghi log) thay vì im lặng bù 0 điểm
      if (count > 0 && !points.length)
        throw new VntrackError(
          'parse',
          'Playback VN Track trả dữ liệu không đọc được (định dạng lạ)',
        );
      for (const p of points) {
        const t = p.gpsTime.getTime();
        if (t < begin.getTime() || t > end.getTime() || seen.has(t)) continue;
        seen.add(t);
        out.push(p);
      }
      if (count < PLAYBACK_PAGE_SIZE || !points.length) break;
      const last = Math.max(...points.map((p) => p.gpsTime.getTime()));
      if (last <= cursor) break;
      cursor = last;
    }
    return out.sort((a, b) => a.gpsTime.getTime() - b.gpsTime.getTime());
  }

  private location(method: string, customerId: number, token: string) {
    const params: Record<string, string | number> = {
      method,
      maptype: 'google',
      customerid: customerId,
      version: 2,
      lang: 'vi-vn',
      fromweb: 1,
      uuid: this.uuidFor(token),
    };
    if (method === 'monitor') params.timezone = 0;
    params.callback = `jsonp${Math.ceil(Math.random() * 1e6)}`;
    return this.get('/LocationService', params, token);
  }

  /** uuid giữ cố định trong 1 phiên token (như app gốc sinh 1 lần khi mở trang) */
  private uuidFor(token: string) {
    if (this.session.token !== token)
      this.session = { token, uuid: randomUUID() };
    return this.session.uuid;
  }

  private async get(
    path: string,
    params: Record<string, string | number>,
    token: string,
    dataKey: 'record' | 'records' = path === '/LocationService'
      ? 'records'
      : 'record',
  ): Promise<Record<string, unknown>> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v));
    qs.set('token', token);
    qs.set('_t', String(Date.now()));
    let res: Response;
    try {
      res = await fetch(`${BASE_URL}${path}?${qs.toString()}`, {
        headers:
          path === '/DataService'
            ? { ...BROWSER_HEADERS, ...DATA_SERVICE_HEADERS }
            : BROWSER_HEADERS,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      const name = (error as Error)?.name;
      throw new VntrackError(
        'network',
        name === 'TimeoutError' || name === 'AbortError'
          ? `VN Track không phản hồi sau ${TIMEOUT_MS / 1000}s`
          : `Không kết nối được VN Track (${name || 'lỗi mạng'})`,
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw new VntrackError(
        'auth',
        `VN Track từ chối token (HTTP ${res.status})`,
        String(res.status),
      );
    }
    if (!res.ok) {
      const retryAfter = parseRetryAfter({
        'retry-after': res.headers.get('retry-after') ?? undefined,
      });
      throw new VntrackError(
        'http',
        `VN Track lỗi HTTP ${res.status}`,
        String(res.status),
        retryAfter,
      );
    }
    return requireData(parseVntrackBody(await res.text()), dataKey);
  }
}
