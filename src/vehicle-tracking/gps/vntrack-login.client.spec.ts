import {
  HttpVntrackLoginClient,
  tokenFromSetCookie,
  vntrackPasswordHash,
} from './vntrack-login.client';

const ENV = { VNTRACK_ACCOUNT: 'dieptragps', VNTRACK_PASSWORD: 'p@ss-1' };

const response = (body: unknown, cookies: string[] = [], status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    headers: { getSetCookie: () => cookies },
  }) as unknown as Response;

describe('HttpVntrackLoginClient', () => {
  const fetchMock = jest.fn<Promise<Response>, [string, RequestInit?]>();
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('md5 mật khẩu như hex_md5 của trang đăng nhập', () => {
    expect(vntrackPasswordHash('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
  });

  it('đọc token từ Set-Cookie', () => {
    expect(
      tokenFromSetCookie([
        'lang=vi-vn; Path=/',
        'token=AbC123%3D; Path=/; HttpOnly',
      ]),
    ).toBe('AbC123=');
    expect(tokenFromSetCookie(['token=deleted; Max-Age=0'])).toBeNull();
    expect(tokenFromSetCookie([])).toBeNull();
  });

  it('thiếu tài khoản / mật khẩu → chưa cấu hình, không gọi mạng', async () => {
    const c = new HttpVntrackLoginClient({ VNTRACK_ACCOUNT: 'x' });
    expect(c.configured).toBe(false);
    await expect(c.login()).rejects.toThrow('Chưa cấu hình');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('đăng nhập: POST LoginService với mật khẩu md5, lấy token cookie, gọi SystemService wc', async () => {
    fetchMock
      .mockResolvedValueOnce(
        response({ errorcode: 0, customer_type: 1 }, ['token=tok-new; Path=/']),
      )
      .mockResolvedValueOnce(response({}));
    const c = new HttpVntrackLoginClient(ENV);
    expect(c.configured).toBe(true);
    await expect(c.login()).resolves.toBe('tok-new');

    const [loginUrl, init] = fetchMock.mock.calls[0];
    const u = new URL(loginUrl);
    expect(`${u.origin}${u.pathname}`).toBe(
      'https://www.vntrackgps.com/LoginService',
    );
    expect(init?.method).toBe('POST');
    expect(u.searchParams.get('method')).toBe('login');
    expect(u.searchParams.get('username')).toBe('dieptragps');
    expect(u.searchParams.get('passwd')).toBe(vntrackPasswordHash('p@ss-1'));
    expect(u.searchParams.get('logintype')).toBe('webcustomer');
    expect(loginUrl).not.toContain('p%40ss-1');

    const wc = new URL(fetchMock.mock.calls[1][0]);
    expect(wc.searchParams.get('method')).toBe('wc');
    expect(wc.searchParams.get('token')).toBe('tok-new');
  });

  it('sai tài khoản (errorcode ≠ 0) → lỗi có mã, không lộ mật khẩu', async () => {
    fetchMock.mockResolvedValueOnce(response({ errorcode: 20001 }));
    const err = await new HttpVntrackLoginClient(ENV)
      .login()
      .catch((e: Error) => e);
    expect((err as Error).message).toContain('mã 20001');
    expect((err as Error).message).not.toContain('p@ss-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('thành công nhưng không có token → lỗi', async () => {
    fetchMock.mockResolvedValueOnce(response({ errorcode: 0 }));
    await expect(new HttpVntrackLoginClient(ENV).login()).rejects.toThrow(
      'không trả token',
    );
  });
});
