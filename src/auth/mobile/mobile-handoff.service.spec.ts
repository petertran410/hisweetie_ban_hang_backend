import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'crypto';
import { MobileHandoffService } from './mobile-handoff.service';

const VERIFIER = 'v'.repeat(20) + 'erifier-0123456789_abcdefghij'; // 49 ký tự
const challengeOf = (verifier: string) =>
  createHash('sha256').update(verifier).digest('base64url');
const REDIRECT = 'http://127.0.0.1:53111/callback';
const ctx = {
  userAgent: 'Olaz/1.0',
  ip: '127.0.0.1',
  deviceId: 'AbCdEfGhIjKlMnOpQrStUv',
};

describe('MobileHandoffService', () => {
  const setup = () => {
    const config = new ConfigService({ JWT_SECRET: 's'.repeat(64) });
    const jwt = new JwtService({});
    const authService = {
      issueAuthResponse: jest.fn().mockResolvedValue({
        accessToken: 'at',
        expiresIn: 900,
        refresh: { sessionId: 1, token: 'rt', expiresAt: new Date() },
        user: { id: 7 },
      }),
      recordLogin: jest.fn(),
    };
    const service = new MobileHandoffService(jwt, config, authService as any);
    return { service, jwt, config, authService };
  };

  it('accepts only the loopback callback of the app', () => {
    const { service } = setup();
    expect(service.isLoopbackRedirect(REDIRECT)).toBe(true);
    for (const uri of [
      'http://localhost:53111/callback',
      'https://127.0.0.1:53111/callback',
      'http://127.0.0.1:80/callback',
      'http://127.0.0.1:53111/other',
      'http://127.0.0.1:53111/callback?x=1',
      'http://evil.com/callback',
      '',
    ]) {
      expect(service.isLoopbackRedirect(uri)).toBe(false);
    }
  });

  it('refuses a non-loopback redirect or a malformed challenge', () => {
    const { service } = setup();
    expect(() =>
      service.start(7, {
        codeChallenge: challengeOf(VERIFIER),
        redirectUri: 'https://evil.com/cb',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      service.start(7, { codeChallenge: 'short', redirectUri: REDIRECT }),
    ).toThrow(BadRequestException);
    expect(() =>
      service.start(7, {
        codeChallenge: challengeOf(VERIFIER),
        codeChallengeMethod: 'plain',
        redirectUri: REDIRECT,
      }),
    ).toThrow(BadRequestException);
  });

  it('exchanges a code once, for the user who started it', async () => {
    const { service, authService } = setup();
    const { code, redirectUri } = service.start(7, {
      codeChallenge: challengeOf(VERIFIER),
      redirectUri: REDIRECT,
    });
    expect(redirectUri).toBe(REDIRECT);

    await expect(service.exchange(code, VERIFIER, ctx)).resolves.toMatchObject({
      accessToken: 'at',
    });
    expect(authService.issueAuthResponse).toHaveBeenCalledWith(
      7,
      undefined,
      ctx,
    );
    expect(authService.recordLogin).toHaveBeenCalledWith(
      7,
      'Kết nối qua trình duyệt',
      ctx,
    );

    await expect(service.exchange(code, VERIFIER, ctx)).rejects.toThrow(
      'Mã kết nối đã được sử dụng',
    );
    expect(authService.issueAuthResponse).toHaveBeenCalledTimes(1);
  });

  it('a wrong verifier neither signs in nor burns the code', async () => {
    const { service, authService } = setup();
    const { code } = service.start(7, {
      codeChallenge: challengeOf(VERIFIER),
      redirectUri: REDIRECT,
    });
    await expect(
      service.exchange(code, 'w'.repeat(43), ctx),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(authService.issueAuthResponse).not.toHaveBeenCalled();
    await expect(service.exchange(code, VERIFIER, ctx)).resolves.toMatchObject({
      accessToken: 'at',
    });
  });

  it('refuses expired codes and tokens of another kind', async () => {
    const { service, jwt, authService } = setup();
    const { code } = service.start(7, {
      codeChallenge: challengeOf(VERIFIER),
      redirectUri: REDIRECT,
    });
    jest.useFakeTimers({ now: Date.now() + 121_000 });
    try {
      await expect(service.exchange(code, VERIFIER, ctx)).rejects.toThrow(
        'Mã kết nối đã hết hạn',
      );
    } finally {
      jest.useRealTimers();
    }
    // Ký bằng khoá khác (vd access token) → không đổi được.
    const forged = jwt.sign(
      {
        typ: 'mobile_handoff_code',
        uid: 1,
        cc: challengeOf(VERIFIER),
        jti: 'x',
      },
      { secret: 'other-secret', expiresIn: 60 },
    );
    await expect(
      service.exchange(forged, VERIFIER, ctx),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(authService.issueAuthResponse).not.toHaveBeenCalled();
  });
});
