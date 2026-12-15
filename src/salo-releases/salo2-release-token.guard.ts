import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import {
  SALO2_RELEASE_TOKEN_ENV,
  SALO2_RELEASE_TOKEN_HEADER,
} from './salo2-releases.util';

/** Khoá CI đúng không. Không bao giờ log khoá; so sánh thời gian hằng để không dò được từng ký tự. */
export function isValidSalo2ReleaseToken(
  provided: unknown,
  expected: string | undefined,
): boolean {
  if (!expected || typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * CI (GitHub Actions của Salo2) đăng bản bằng header `X-Salo2-Release-Token` == env `SALO2_RELEASE_TOKEN`.
 * Route dùng guard này phải @Public (không có JWT). Env chưa đặt → đường CI tắt hẳn.
 */
@Injectable()
export class Salo2ReleaseTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const expected = process.env[SALO2_RELEASE_TOKEN_ENV]?.trim();
    if (!expected) {
      throw new ForbiddenException('Chưa bật đăng bản Salo2 từ CI');
    }
    const req = context.switchToHttp().getRequest<Request>();
    if (
      !isValidSalo2ReleaseToken(
        req.headers[SALO2_RELEASE_TOKEN_HEADER],
        expected,
      )
    ) {
      throw new ForbiddenException('Khoá đăng bản Salo2 không đúng');
    }
    return true;
  }
}
