import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { REDIS_KEY_PREFIX, RedisService } from '../../redis/redis.service';
import { PublicApiRequest } from './public-api-context';
import { PublicApiException } from './public-api-errors';

const WINDOW_MS = 60 * 60 * 1000;

/**
 * Hạn mức theo client, cửa sổ cố định 1 giờ (theo giờ đồng hồ UTC).
 *
 * Đếm trong Redis (`pos:papi:rl:<clientId>:<giờ>`) để hai slot blue/green dùng
 * chung một bộ đếm. Redis chưa cấu hình hoặc không trả lời thì đếm trong RAM
 * của từng tiến trình — thà cho qua hơi rộng còn hơn chặn nhầm đối tác.
 */
@Injectable()
export class PublicApiRateLimitGuard implements CanActivate {
  private readonly logger = new Logger(PublicApiRateLimitGuard.name);
  private readonly memory = new Map<string, number>();

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<PublicApiRequest>();
    const response = context.switchToHttp().getResponse();
    const client = request.publicApiClient;
    if (!client) return true;

    const limit = Math.max(1, client.rateLimitPerHour || 5000);
    const now = Date.now();
    const window = Math.floor(now / WINDOW_MS);
    const resetSeconds = Math.ceil(((window + 1) * WINDOW_MS - now) / 1000);
    const count = await this.increment(`${client.id}:${window}`, now);

    response?.setHeader?.('X-RateLimit-Limit', String(limit));
    response?.setHeader?.(
      'X-RateLimit-Remaining',
      String(Math.max(0, limit - count)),
    );
    response?.setHeader?.('X-RateLimit-Reset', String(resetSeconds));

    if (count > limit) {
      response?.setHeader?.('Retry-After', String(resetSeconds));
      throw new PublicApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'rate_limited',
        `Vượt hạn mức ${limit} request/giờ của client. Thử lại sau ${resetSeconds} giây`,
        { limit, resetSeconds },
      );
    }
    return true;
  }

  private async increment(bucket: string, now: number): Promise<number> {
    const redis = RedisService.instance?.client;
    if (redis && redis.status === 'ready') {
      try {
        const key = `${REDIS_KEY_PREFIX}papi:rl:${bucket}`;
        const results = await redis
          .multi()
          .incr(key)
          .pexpire(key, WINDOW_MS + 60_000)
          .exec();
        const value = Number(results?.[0]?.[1]);
        if (Number.isFinite(value)) return value;
      } catch (error) {
        this.logger.warn(
          `Redis lỗi khi đếm hạn mức, chuyển sang bộ đếm RAM: ${(error as Error).message}`,
        );
      }
    }
    return this.incrementInMemory(bucket, now);
  }

  private incrementInMemory(bucket: string, now: number): number {
    const currentWindow = Math.floor(now / WINDOW_MS);
    if (currentWindow !== this.memoryWindow) {
      // Sang giờ mới: bỏ toàn bộ bộ đếm cũ, Map không phình theo thời gian.
      this.memory.clear();
      this.memoryWindow = currentWindow;
    }
    const next = (this.memory.get(bucket) ?? 0) + 1;
    this.memory.set(bucket, next);
    return next;
  }

  private memoryWindow = -1;
}
