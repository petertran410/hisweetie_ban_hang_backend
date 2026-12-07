import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomUUID, timingSafeEqual } from 'crypto';
import { AuthService } from '../auth.service';
import { deriveJwtSecret, JWT_ALGORITHM, JWT_ISSUER } from '../jwt-secret.util';
import type { SessionContext } from '../session/session.service';

const HANDOFF_TYP = 'mobile_handoff_code';
const HANDOFF_AUDIENCE = 'hisweetie-mobile-handoff';
const HANDOFF_TTL_SECONDS = 120;
/** PKCE S256: base64url(sha256(verifier)) luôn dài 43 ký tự. */
const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** RFC 7636: 43–128 ký tự không dấu. */
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
/**
 * Chỉ app chạy trên chính máy đó nhận mã (RFC 8252 §7.3): app mở một cổng
 * tạm trên 127.0.0.1 rồi mở trình duyệt, trình duyệt chuyển mã về cổng đó.
 */
const LOOPBACK_REDIRECT = /^http:\/\/127\.0\.0\.1:(\d{4,5})\/callback$/;

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('base64url');

/**
 * "Kết nối qua trình duyệt" cho app desktop (Olaz): trình duyệt đang đăng nhập
 * POS xin một mã dùng một lần, app đổi mã đó (kèm code_verifier PKCE) lấy
 * phiên riêng của app. App không bao giờ cầm phiên/cookie của trình duyệt.
 */
@Injectable()
export class MobileHandoffService {
  private codeSecret?: string;
  /**
   * jti của mã đã đổi → hết hạn lúc nào. Chỉ trong bộ nhớ (backend chạy 1
   * instance); mất khi deploy cũng không sao vì mã sống 120s và đổi mã vẫn
   * bắt buộc có code_verifier.
   */
  private readonly usedCodes = new Map<string, number>();

  constructor(
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    private readonly authService: AuthService,
  ) {}

  isLoopbackRedirect(uri?: string): boolean {
    const port = Number(LOOPBACK_REDIRECT.exec((uri || '').trim())?.[1]);
    return Number.isInteger(port) && port >= 1024 && port <= 65535;
  }

  /** Trình duyệt (đã đăng nhập) xin mã cho app trên cùng máy. */
  start(
    userId: number,
    input: {
      codeChallenge?: string;
      codeChallengeMethod?: string;
      redirectUri?: string;
    },
  ) {
    const redirectUri = (input.redirectUri || '').trim();
    if (!this.isLoopbackRedirect(redirectUri)) {
      throw new BadRequestException('redirect_uri không được phép');
    }
    const cc = (input.codeChallenge || '').trim();
    if (
      (input.codeChallengeMethod || 'S256') !== 'S256' ||
      !CODE_CHALLENGE_PATTERN.test(cc)
    ) {
      throw new BadRequestException('code_challenge không hợp lệ');
    }
    const code = this.jwtService.sign(
      { typ: HANDOFF_TYP, uid: userId, cc, jti: randomUUID() },
      {
        secret: this.secret(),
        algorithm: JWT_ALGORITHM,
        issuer: JWT_ISSUER,
        audience: HANDOFF_AUDIENCE,
        expiresIn: HANDOFF_TTL_SECONDS,
      },
    );
    return { code, redirectUri, expiresIn: HANDOFF_TTL_SECONDS };
  }

  /** App đổi mã + code_verifier lấy phiên đăng nhập của riêng app. */
  async exchange(code: string, codeVerifier: string, ctx: SessionContext) {
    let payload: {
      typ?: string;
      uid?: number;
      cc?: string;
      jti?: string;
      exp?: number;
    };
    try {
      payload = this.jwtService.verify(code, {
        secret: this.secret(),
        algorithms: [JWT_ALGORITHM],
        issuer: JWT_ISSUER,
        audience: HANDOFF_AUDIENCE,
      });
    } catch {
      throw new UnauthorizedException(
        'Mã kết nối đã hết hạn. Vui lòng thử lại',
      );
    }
    if (
      payload.typ !== HANDOFF_TYP ||
      !Number.isInteger(payload.uid) ||
      !payload.jti ||
      !CODE_VERIFIER_PATTERN.test(codeVerifier || '') ||
      !this.matchesChallenge(payload.cc, codeVerifier)
    ) {
      throw new UnauthorizedException('Mã kết nối không hợp lệ');
    }
    // Chỉ "đốt" mã sau khi PKCE đúng: người không có verifier không làm hỏng
    // được lượt kết nối của app.
    this.consume(payload.jti, payload.exp);
    const session = await this.authService.issueAuthResponse(
      payload.uid as number,
      undefined,
      ctx,
    );
    this.authService.recordLogin?.(
      payload.uid as number,
      'Kết nối qua trình duyệt',
      ctx,
    );
    return session;
  }

  private matchesChallenge(challenge?: string, verifier?: string): boolean {
    if (!challenge || !verifier) return false;
    const a = Buffer.from(challenge);
    const b = Buffer.from(sha256(verifier));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private consume(jti: string, exp?: number) {
    const now = Date.now();
    for (const [key, until] of this.usedCodes) {
      if (until < now) this.usedCodes.delete(key);
    }
    if (this.usedCodes.has(jti)) {
      throw new UnauthorizedException('Mã kết nối đã được sử dụng');
    }
    const until = exp ? exp * 1000 : now + HANDOFF_TTL_SECONDS * 1000;
    this.usedCodes.set(jti, until + 1000);
  }

  private secret(): string {
    this.codeSecret ??= deriveJwtSecret('mobile-handoff-code', this.config);
    return this.codeSecret;
  }
}
