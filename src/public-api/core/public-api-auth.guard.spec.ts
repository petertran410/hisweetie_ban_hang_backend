import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PublicApiAuthGuard } from './public-api-auth.guard';
import { RequireScope } from './public-api-context';
import { PublicApiRateLimitGuard } from './public-api-rate-limit.guard';
import {
  PUBLIC_API_TOKEN_AUDIENCE,
  PUBLIC_API_TOKEN_ISSUER,
} from './public-api-token';

class Routes {
  @RequireScope('orders:read') orders() {}
  @RequireScope({ resourceParam: 'resource' }) dynamic() {}
  noScope() {}
}

const SECRET = 'public-api-test-secret';
const jwt = new JwtService({});
const sign = (payload: Record<string, unknown>, secret = SECRET) =>
  jwt.signAsync(payload, { secret, algorithm: 'HS256', expiresIn: 600 });

const baseClaims = {
  sub: 'client-uuid',
  clientId: 'hpa_x',
  tokenVersion: 1,
  typ: 'public_api',
};

function setup(clientOverrides: Record<string, unknown> = {}) {
  const client = {
    id: 'client-uuid',
    clientId: 'hpa_x',
    name: 'Website',
    isActive: true,
    tokenVersion: 1,
    scopes: ['orders:read', 'products:read', 'surcharges:read'],
    allowedBranchIds: [2],
    ipAllowlist: [],
    rateLimitPerHour: 5000,
    actingUserId: null,
    ...clientOverrides,
  };
  const prisma: any = {
    publicApiClient: { findUnique: jest.fn().mockResolvedValue(client) },
  };
  const audit: any = { track: jest.fn() };
  const guard = new PublicApiAuthGuard(jwt, prisma, new Reflector(), audit);
  const request: Record<string, any> = { headers: {}, params: {}, ip: '203.0.113.7' };
  const response = { setHeader: jest.fn() };
  const context = (handler: keyof Routes) =>
    ({
      getHandler: () => Routes.prototype[handler],
      getClass: () => Routes,
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    }) as any;
  return { guard, prisma, audit, request, response, context };
}

describe('PublicApiAuthGuard', () => {
  const original = process.env.PUBLIC_API_JWT_SECRET;
  beforeAll(() => (process.env.PUBLIC_API_JWT_SECRET = SECRET));
  afterAll(() => {
    if (original === undefined) delete process.env.PUBLIC_API_JWT_SECRET;
    else process.env.PUBLIC_API_JWT_SECRET = original;
  });

  it.each([undefined, 'Basic abc', 'bearer abc'])('thiếu Bearer (%p) → 401', async (authorization) => {
    const { guard, request, context } = setup();
    request.headers.authorization = authorization;
    await expect(guard.canActivate(context('orders'))).rejects.toMatchObject({
      status: 401,
      message: 'Missing public API bearer token',
    });
  });

  it('token mới (iss/aud): gắn client, scope, chi nhánh, user mặc định; có X-Request-Id', async () => {
    const { guard, request, response, audit, context } = setup();
    request.headers.authorization = `Bearer ${await sign({ ...baseClaims, iss: PUBLIC_API_TOKEN_ISSUER, aud: PUBLIC_API_TOKEN_AUDIENCE })}`;
    await expect(guard.canActivate(context('orders'))).resolves.toBe(true);
    expect(request.publicApiClient).toMatchObject({ id: 'client-uuid', allowedBranchIds: [2] });
    expect(request.publicApiClient.scopes.has('orders:read')).toBe(true);
    expect(response.setHeader).toHaveBeenCalledWith('X-Request-Id', expect.stringMatching(/^req_/));
    expect(audit.track).toHaveBeenCalledTimes(1);
  });

  it('token kiểu cũ (không iss/aud) vẫn được nhận tới khi hết hạn', async () => {
    const { guard, request, context } = setup();
    request.headers.authorization = `Bearer ${await sign(baseClaims)}`;
    await expect(guard.canActivate(context('orders'))).resolves.toBe(true);
  });

  it('sai audience / ký bằng secret khác (token nhân viên POS) → 401', async () => {
    const { guard, request, context } = setup();
    request.headers.authorization = `Bearer ${await sign({ ...baseClaims, iss: PUBLIC_API_TOKEN_ISSUER, aud: 'pos' })}`;
    await expect(guard.canActivate(context('orders'))).rejects.toMatchObject({ status: 401 });
    request.headers.authorization = `Bearer ${await sign(baseClaims, 'internal-secret')}`;
    await expect(guard.canActivate(context('orders'))).rejects.toMatchObject({
      status: 401,
      message: 'Invalid or expired public API bearer token',
    });
  });

  it('client tắt hoặc đã xoay secret (tokenVersion tăng) → 401', async () => {
    const inactive = setup({ isActive: false });
    inactive.request.headers.authorization = `Bearer ${await sign(baseClaims)}`;
    await expect(inactive.guard.canActivate(inactive.context('orders'))).rejects.toMatchObject({ status: 401 });

    const rotated = setup({ tokenVersion: 2 });
    rotated.request.headers.authorization = `Bearer ${await sign(baseClaims)}`;
    await expect(rotated.guard.canActivate(rotated.context('orders'))).rejects.toMatchObject({
      message: 'Public API token has been revoked',
    });
  });

  it('scope trong token thu hẹp quyền; scope bị gỡ trong DB mất hiệu lực ngay', async () => {
    const narrowed = setup();
    narrowed.request.headers.authorization = `Bearer ${await sign({ ...baseClaims, scp: ['products:read'] })}`;
    await expect(narrowed.guard.canActivate(narrowed.context('orders'))).rejects.toMatchObject({
      status: 403,
      code: 'insufficient_scope',
    });

    const revoked = setup({ scopes: ['products:read'] });
    revoked.request.headers.authorization = `Bearer ${await sign(baseClaims)}`;
    await expect(revoked.guard.canActivate(revoked.context('orders'))).rejects.toMatchObject({ status: 403 });
    expect(revoked.audit.track).toHaveBeenCalled(); // 403 vẫn vào nhật ký
  });

  it('route động: `surchages` (tên cũ) cần surcharges:read; resource lạ → 400; thiếu khai báo scope → 403', async () => {
    const { guard, request, context } = setup();
    request.headers.authorization = `Bearer ${await sign(baseClaims)}`;
    request.params.resource = 'surchages';
    await expect(guard.canActivate(context('dynamic'))).resolves.toBe(true);
    request.params.resource = 'settings';
    await expect(guard.canActivate(context('dynamic'))).rejects.toMatchObject({ status: 400 });
    await expect(guard.canActivate(context('noScope'))).rejects.toMatchObject({ status: 403, code: 'forbidden' });
  });

  it('IP allowlist: ngoài danh sách → 403; khớp CIDR (kể cả dạng ::ffff:) → qua', async () => {
    const { guard, request, context } = setup({ ipAllowlist: ['198.51.100.0/24'] });
    request.headers.authorization = `Bearer ${await sign(baseClaims)}`;
    await expect(guard.canActivate(context('orders'))).rejects.toMatchObject({ status: 403, code: 'ip_not_allowed' });
    request.ip = '::ffff:198.51.100.20';
    await expect(guard.canActivate(context('orders'))).resolves.toBe(true);
  });
});

describe('PublicApiRateLimitGuard (không Redis → đếm trong RAM)', () => {
  it('đặt header X-RateLimit-*, vượt hạn mức → 429 + Retry-After', async () => {
    const guard = new PublicApiRateLimitGuard();
    const response = { setHeader: jest.fn() };
    const request = { publicApiClient: { id: 'c-rl', rateLimitPerHour: 2 } };
    const context = {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    } as any;

    await guard.canActivate(context);
    await guard.canActivate(context);
    expect(response.setHeader).toHaveBeenCalledWith('X-RateLimit-Remaining', '0');
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', expect.stringMatching(/^\d+$/));
  });
});
