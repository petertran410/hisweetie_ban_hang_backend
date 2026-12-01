import { createHash } from 'crypto';

/**
 * Đăng nhập lại VN Track lấy token mới (plan v3.1 §2.2). Tài khoản / mật khẩu đọc env VNTRACK_ACCOUNT /
 * VNTRACK_PASSWORD (đọc mỗi lần — đổi env không cần build lại); thiếu → "chưa cấu hình", chờ dán token tay.
 */
export interface VntrackLoginClient {
  readonly configured: boolean;
  /** Trả token mới; lỗi → ném Error (không chứa mật khẩu) */
  login(): Promise<string>;
}

export const VNTRACK_LOGIN_CLIENT = Symbol('VNTRACK_LOGIN_CLIENT');

const LOGIN_URL = 'https://www.vntrackgps.com/LoginService';
const DATA_URL = 'https://real.gpscenter.xyz/SystemService';
const TIMEOUT_MS = 10_000;
const HEADERS = {
  Accept: 'application/json, text/javascript, */*; q=0.01',
  Referer: 'https://www.vntrackgps.com/',
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};
/** Múi giờ VN (giây) — tham số tzOffset của trang đăng nhập: -getTimezoneOffset() × 60 ở trình duyệt UTC+7 */
const TZ_OFFSET = 7 * 3600;

/** hex_md5 của trang đăng nhập: md5 trên byte thấp của từng ký tự (= UTF-8 với mật khẩu ASCII) */
export const vntrackPasswordHash = (password: string) =>
  createHash('md5').update(Buffer.from(password, 'latin1')).digest('hex');

/** Token trong Set-Cookie `token=...` của LoginService (trang gốc đọc lại bằng GetCookie("token")) */
export function tokenFromSetCookie(cookies: string[]): string | null {
  for (const c of cookies) {
    const m = /(?:^|[;,]\s*)token=([^;,\s]+)/.exec(c);
    if (m && m[1] && m[1] !== 'deleted') return decodeURIComponent(m[1]);
  }
  return null;
}

/**
 * Luồng của trang www.vntrackgps.com (page/js/login.js, đọc 01/12):
 *   1. POST /LoginService?method=login&username=&passwd=md5(mật khẩu)&logintype=webcustomer&_t=&tzOffset=
 *      → JSON {errorcode:0,…}, token trong cookie `token`.
 *   2. GET real.gpscenter.xyz/SystemService?method=wc&token= (JSONP) — trang gốc gọi trước khi vào app.
 * Captcha trượt chỉ hiện ở trình duyệt sau ≥5 lần sai (đếm bằng cookie) → server đăng nhập không qua captcha.
 * Lỗi không bao giờ chứa mật khẩu / token. Đăng ký bằng useFactory (constructor nhận env cho test).
 */
export class HttpVntrackLoginClient implements VntrackLoginClient {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  get configured() {
    return !!this.env.VNTRACK_ACCOUNT?.trim() && !!this.env.VNTRACK_PASSWORD;
  }

  async login(): Promise<string> {
    if (!this.configured)
      throw new Error(
        'Chưa cấu hình VNTRACK_ACCOUNT / VNTRACK_PASSWORD trên server',
      );
    const qs = new URLSearchParams({
      method: 'login',
      username: this.env.VNTRACK_ACCOUNT!.trim(),
      passwd: vntrackPasswordHash(this.env.VNTRACK_PASSWORD!),
      logintype: 'webcustomer',
      _t: String(Date.now()),
      tzOffset: String(TZ_OFFSET),
    });
    const res = await this.fetch(`${LOGIN_URL}?${qs.toString()}`, {
      method: 'POST',
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
    });
    if (!res.ok) throw new Error(`VN Track đăng nhập lỗi HTTP ${res.status}`);
    let body: Record<string, unknown>;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      throw new Error('VN Track đăng nhập trả dữ liệu không đúng dạng');
    }
    if (Number(body.errorcode) !== 0)
      throw new Error(
        `VN Track từ chối đăng nhập (mã ${String(body.errorcode)}) — kiểm tra VNTRACK_ACCOUNT / VNTRACK_PASSWORD`,
      );
    const token =
      tokenFromSetCookie(res.headers.getSetCookie()) ??
      (typeof body.token === 'string' && body.token ? body.token : null);
    if (!token)
      throw new Error('VN Track đăng nhập thành công nhưng không trả token');

    // Bước 2 như trang gốc; lỗi thì bỏ qua — lượt poll kế tiếp sẽ kiểm tra token thật
    const wc = new URLSearchParams({
      method: 'wc',
      token,
      _t: String(Date.now()),
      callback: `jQuery${Date.now()}`,
    });
    await this.fetch(`${DATA_URL}?${wc.toString()}`, {
      headers: HEADERS,
    }).catch(() => undefined);
    return token;
  }

  private async fetch(url: string, init: RequestInit) {
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      const name = (error as Error)?.name;
      throw new Error(
        name === 'TimeoutError' || name === 'AbortError'
          ? `VN Track không phản hồi sau ${TIMEOUT_MS / 1000}s`
          : `Không kết nối được VN Track (${name || 'lỗi mạng'})`,
      );
    }
  }
}
