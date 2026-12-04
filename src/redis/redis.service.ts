import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';

/**
 * Redis dùng chung giữa app-blue và app-green.
 *
 * - Chưa đặt REDIS_URL (máy dev, hoặc server chưa dựng Redis): chạy chế độ 1 instance
 *   như trước — job định kỳ chạy thẳng, socket.io không chia sẻ.
 * - Có REDIS_URL: job định kỳ phải giành khoá `pos:lock:<tên>` trước khi chạy, để lúc
 *   deploy (hai slot cùng sống) chỉ một slot chạy. Redis không trả lời thì BỎ LƯỢT
 *   (thà chậm một nhịp còn hơn gửi trùng Meta/TikTok/Lark); outbox vẫn nằm trong Postgres.
 *
 * Mọi key/kênh đều có tiền tố `pos:` — khớp quyền `~pos:* &pos:*` của user ACL.
 */

// Chỉ xoá / gia hạn khoá khi nó vẫn mang token của mình (không xoá nhầm khoá slot khác).
const RELEASE_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;
const EXTEND_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;

export const REDIS_KEY_PREFIX = 'pos:';

/** Ghi log lỗi kết nối tối đa 1 lần / phút (ioredis thử lại mỗi ~2s khi Redis sập). */
export function throttledRedisErrorLogger(logger: Logger, label: string) {
  let last = 0;
  return (err: Error) => {
    const now = Date.now();
    if (now - last < 60_000) return;
    last = now;
    logger.warn(`${label}: ${err.message}`);
  };
}

@Injectable()
export class RedisService implements OnModuleDestroy {
  /** Dùng cho runExclusive() trong các job định kỳ, không phải tiêm qua constructor. */
  static instance: RedisService | null = null;

  private readonly logger = new Logger(RedisService.name);
  readonly client: Redis | null;

  constructor() {
    const url = process.env.REDIS_URL?.trim();
    if (!url) {
      this.client = null;
      this.logger.warn(
        'REDIS_URL chưa đặt: chạy chế độ 1 instance (job định kỳ không khoá, socket không chia sẻ)',
      );
    } else {
      this.client = new Redis(url, {
        maxRetriesPerRequest: 2,
        // Mất kết nối thì lệnh lỗi ngay (để job bỏ lượt), không xếp hàng chờ trong RAM.
        enableOfflineQueue: false,
        // Redis treo (TCP còn mở nhưng không trả lời) thì sau 2s coi như lỗi, không chờ mãi.
        commandTimeout: 2_000,
      });
      this.client.on('ready', () => this.logger.log('Redis: đã kết nối'));
      this.client.on(
        'error',
        throttledRedisErrorLogger(this.logger, 'Redis lỗi'),
      );
    }
    RedisService.instance = this;
  }

  /** off = chưa cấu hình; ok = đang kết nối; down = cấu hình rồi nhưng không kết nối được. */
  status(): 'ok' | 'down' | 'off' {
    if (!this.client) return 'off';
    return this.client.status === 'ready' ? 'ok' : 'down';
  }

  /**
   * Chạy fn nếu giành được khoá `pos:lock:<name>`; slot khác đang giữ thì bỏ lượt (trả undefined).
   * Khoá tự gia hạn mỗi ttlMs/3 khi fn còn chạy; tiến trình chết thì khoá hết hạn sau ttlMs.
   */
  async withLock<T>(
    name: string,
    ttlMs: number,
    fn: () => T | Promise<T>,
  ): Promise<T | undefined> {
    if (!this.client) return fn();

    const key = `${REDIS_KEY_PREFIX}lock:${name}`;
    const token = randomUUID();
    let acquired: string | null = null;
    try {
      acquired = await this.client.set(key, token, 'PX', ttlMs, 'NX');
    } catch (err) {
      this.logger.warn(
        `Bỏ lượt "${name}": Redis không trả lời (${(err as Error).message})`,
      );
      return undefined;
    }
    if (acquired !== 'OK') {
      this.logger.debug(`Bỏ lượt "${name}": slot khác đang chạy`);
      return undefined;
    }

    const client = this.client;
    const renew = setInterval(
      () => {
        client
          .eval(EXTEND_LUA, 1, key, token, String(ttlMs))
          .catch(() => undefined);
      },
      Math.max(1_000, Math.floor(ttlMs / 3)),
    );
    renew.unref();

    try {
      return await fn();
    } finally {
      clearInterval(renew);
      await client.eval(RELEASE_LUA, 1, key, token).catch(() => undefined);
    }
  }

  async onModuleDestroy() {
    await this.client?.quit().catch(() => undefined);
  }
}

/**
 * Bọc thân job định kỳ: chỉ một slot (blue/green) chạy mỗi lượt.
 * Dùng hàm này thay vì tiêm RedisService để không phải sửa constructor của từng job.
 */
export function runExclusive<T>(
  name: string,
  ttlMs: number,
  fn: () => T | Promise<T>,
): Promise<T | undefined> {
  const redis = RedisService.instance;
  return redis ? redis.withLock(name, ttlMs, fn) : Promise.resolve(fn());
}

/** TTL khoá gợi ý: job chạy dày (≤ 15 phút/lần) và job theo giờ / hằng ngày. */
export const LOCK_TTL_SHORT = 2 * 60_000;
export const LOCK_TTL_LONG = 10 * 60_000;
