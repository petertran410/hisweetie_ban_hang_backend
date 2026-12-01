import { ExecutionContext, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException } from '@nestjs/throttler';
import { FixedWindowThrottlerStorage } from '../common/guards/fixed-window-throttler.storage';
import { ipCeilingThrottler } from '../common/guards/ip-ceiling.throttler';
import { UserThrottlerGuard } from '../common/guards/user-throttler.guard';
import { AuthController } from './auth.controller';
import { DEVICE_COOKIE } from './auth-cookie.util';

const device = (n: number) => `device${String(n).padStart(16, '0')}`;

/** Guard + storage thật, decorator thật trên AuthController. */
const setup = async () => {
  const storage = new FixedWindowThrottlerStorage();
  const guard = new UserThrottlerGuard(
    {
      throttlers: [
        ipCeilingThrottler,
        { name: 'default', ttl: 60_000, limit: 300 },
      ],
    },
    storage,
    new Reflector(),
  );
  jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  await guard.onModuleInit();

  const headers: Record<string, unknown> = {};
  const call = async (
    handler: 'refresh' | 'login',
    opts: { ip?: string; did?: string } = {},
  ) => {
    const req = {
      ip: opts.ip ?? '1.1.1.1',
      headers: {},
      cookies: opts.did ? { [DEVICE_COOKIE]: opts.did } : {},
      method: 'POST',
      originalUrl: `/api/auth/${handler}`,
    };
    const res = { header: (k: string, v: unknown) => (headers[k] = v) };
    const context = {
      // eslint-disable-next-line @typescript-eslint/unbound-method
      getHandler: () => AuthController.prototype[handler],
      getClass: () => AuthController,
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    } as unknown as ExecutionContext;
    try {
      return await guard.canActivate(context);
    } catch (error) {
      if (error instanceof ThrottlerException) return false;
      throw error;
    }
  };
  const times = async (n: number, fn: (i: number) => Promise<boolean>) => {
    let passed = 0;
    for (let i = 0; i < n; i++) if (await fn(i)) passed++;
    return passed;
  };
  return { call, times, headers, storage };
};

describe('POST /auth/refresh rate-limit', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => (ctx = await setup()));
  afterEach(() => {
    ctx.storage.dispose();
    jest.restoreAllMocks();
  });

  it('1 trình duyệt tối đa 60 lần/phút, kèm Retry-After chuẩn', async () => {
    const { call, times, headers } = ctx;
    expect(await times(80, () => call('refresh', { did: device(1) }))).toBe(60);
    expect(Number(headers['Retry-After'])).toBeGreaterThan(0);
    expect(Number(headers['Retry-After'])).toBeLessThanOrEqual(60);
  });

  it('1 trình duyệt bị chặn KHÔNG khóa máy khác cùng IP', async () => {
    const { call, times } = ctx;
    await times(80, () => call('refresh', { did: device(1) }));
    expect(await call('refresh', { did: device(2) })).toBe(true);
  });

  it('đổi mã thiết bị liên tục vẫn bị chặn ở trần 600/phút theo IP', async () => {
    const { call, times, headers } = ctx;
    const passed = await times(700, (i) => call('refresh', { did: device(i) }));
    expect(passed).toBe(600);
    expect(Number(headers['Retry-After'])).toBeGreaterThan(0);
    expect(await call('refresh', { did: device(1), ip: '2.2.2.2' })).toBe(true);
  });

  it('IP đã chạm trần → không tạo thêm bucket theo mã thiết bị', async () => {
    const { call, times, storage } = ctx;
    await times(600, (i) => call('refresh', { did: device(i) }));
    const { records } = storage as unknown as { records: Map<string, unknown> };
    const before = records.size;
    await times(50, (i) => call('refresh', { did: device(10_000 + i) }));
    expect(records.size).toBe(before);
  });

  it('không có / sai định dạng mã thiết bị → đếm chung theo IP', async () => {
    const { call, times } = ctx;
    const passed = await times(80, (i) =>
      call('refresh', { did: i % 2 ? undefined : `x${i}` }),
    );
    expect(passed).toBe(60);
  });

  it('endpoint không gắn @IpCeiling giữ nguyên hạn mức cũ (login 5/phút/IP)', async () => {
    const { call, times } = ctx;
    const passed = await times(20, (i) => call('login', { did: device(i) }));
    expect(passed).toBe(5);
  });
});
