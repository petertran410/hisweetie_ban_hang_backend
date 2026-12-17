import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { PublicApiOAuthService } from './public-api-oauth.service';
import { parseBasicAuth } from './public-api-oauth.controller';

describe('PublicApiOAuthService', () => {
  const originalPublicSecret = process.env.PUBLIC_API_JWT_SECRET;

  const baseClient = {
    id: 'client-uuid',
    clientId: 'partner',
    clientSecret: 'hash',
    isActive: true,
    accessTokenTtl: 3600,
    tokenVersion: 3,
    scopes: ['products:read', 'price-books:read', 'orders:write'],
  };

  const createService = (client: any = null) => {
    const prisma = {
      publicApiClient: { findUnique: jest.fn().mockResolvedValue(client) },
    };
    const jwtService = {
      signAsync: jest.fn().mockResolvedValue('access-token'),
    };
    return {
      prisma,
      jwtService,
      service: new PublicApiOAuthService(prisma as any, jwtService as any),
    };
  };

  beforeEach(() => {
    process.env.PUBLIC_API_JWT_SECRET = 'public-api-test-secret';
    jest.restoreAllMocks();
  });

  afterAll(() => {
    if (originalPublicSecret === undefined)
      delete process.env.PUBLIC_API_JWT_SECRET;
    else process.env.PUBLIC_API_JWT_SECRET = originalPublicSecret;
  });

  it('rejects unsupported grant types before accessing storage', async () => {
    const { service, prisma } = createService();
    await expect(
      service.issueToken({ grantType: 'authorization_code' }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'unsupported_grant_type' }),
    });
    expect(prisma.publicApiClient.findUnique).not.toHaveBeenCalled();
  });

  it('rejects missing credentials before accessing storage', async () => {
    const { service, prisma } = createService();
    await expect(
      service.issueToken({ grantType: 'client_credentials' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.publicApiClient.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown client', null, false],
    ['inactive client', { ...baseClient, isActive: false }, true],
    ['wrong secret', baseClient, false],
  ])('rejects %s with invalid_client', async (_name, client, matches) => {
    const { service, jwtService } = createService(client);
    const compare = jest
      .spyOn(bcrypt, 'compare')
      .mockResolvedValue(matches as never);

    await expect(
      service.issueToken({
        grantType: 'client_credentials',
        clientId: 'partner',
        clientSecret: 'wrong',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    // Luôn so bcrypt (kể cả client không tồn tại) để không lộ client_id qua thời gian phản hồi.
    expect(compare).toHaveBeenCalledTimes(1);
    expect(jwtService.signAsync).not.toHaveBeenCalled();
  });

  it('issues a pinned HS256 token carrying all granted scopes when none requested', async () => {
    const { service, jwtService } = createService(baseClient);
    jest.spyOn(bcrypt, 'compare').mockResolvedValue(true as never);

    await expect(
      service.issueToken({
        grantType: 'client_credentials',
        clientId: 'partner',
        clientSecret: 'secret',
      }),
    ).resolves.toEqual({
      access_token: 'access-token',
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'products:read price-books:read orders:write',
    });
    expect(jwtService.signAsync).toHaveBeenCalledWith(
      {
        sub: 'client-uuid',
        clientId: 'partner',
        tokenVersion: 3,
        typ: 'public_api',
      },
      {
        secret: 'public-api-test-secret',
        algorithm: 'HS256',
        issuer: 'hisweetie-pos',
        audience: 'public-api',
        expiresIn: 3600,
      },
    );
  });

  it('ignores legacy scope strings so existing partners keep full access', async () => {
    const { service, jwtService } = createService(baseClient);
    jest.spyOn(bcrypt, 'compare').mockResolvedValue(true as never);

    const result = await service.issueToken({
      grantType: 'client_credentials',
      clientId: 'partner',
      clientSecret: 'secret',
      scope: 'public_api.read PublicApi.Access',
    });

    expect(result.scope).toBe('products:read price-books:read orders:write');
    expect(jwtService.signAsync.mock.calls[0][0]).not.toHaveProperty('scp');
  });

  it('narrows the token to requested scopes', async () => {
    const { service, jwtService } = createService(baseClient);
    jest.spyOn(bcrypt, 'compare').mockResolvedValue(true as never);

    const result = await service.issueToken({
      grantType: 'client_credentials',
      clientId: 'partner',
      clientSecret: 'secret',
      scope: 'products:read',
    });

    expect(result.scope).toBe('products:read');
    expect(jwtService.signAsync.mock.calls[0][0]).toMatchObject({
      scp: ['products:read'],
    });
  });

  it('rejects scopes the client was not granted', async () => {
    const { service } = createService(baseClient);
    jest.spyOn(bcrypt, 'compare').mockResolvedValue(true as never);

    await expect(
      service.issueToken({
        grantType: 'client_credentials',
        clientId: 'partner',
        clientSecret: 'secret',
        scope: 'products:read invoices:write',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'invalid_scope' }),
    });
    await expect(
      service.issueToken({
        grantType: 'client_credentials',
        clientId: 'partner',
        clientSecret: 'secret',
        scope: 'invoices:write',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    [1, 300],
    [999999, 86400],
  ])('clamps a stored TTL of %i seconds to %i', async (stored, expected) => {
    const { service, jwtService } = createService({
      ...baseClient,
      accessTokenTtl: stored,
    });
    jest.spyOn(bcrypt, 'compare').mockResolvedValue(true as never);

    await service.issueToken({
      grantType: 'client_credentials',
      clientId: 'partner',
      clientSecret: 'secret',
    });
    expect(jwtService.signAsync.mock.calls[0][1].expiresIn).toBe(expected);
  });
});

describe('parseBasicAuth', () => {
  it('decodes RFC 6749 client credentials', () => {
    const header = `Basic ${Buffer.from('hpa_abc:s3cr%3At').toString('base64')}`;
    expect(parseBasicAuth(header)).toEqual({
      clientId: 'hpa_abc',
      clientSecret: 's3cr:t',
    });
  });

  it('returns null for missing or malformed headers', () => {
    expect(parseBasicAuth(undefined)).toBeNull();
    expect(parseBasicAuth('Bearer abc')).toBeNull();
    expect(
      parseBasicAuth(`Basic ${Buffer.from('nocolon').toString('base64')}`),
    ).toBeNull();
  });
});
