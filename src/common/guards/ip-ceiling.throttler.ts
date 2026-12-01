import { applyDecorators, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Throttle, ThrottlerOptions } from '@nestjs/throttler';

const IP_THROTTLER = 'ip';
const IP_CEILING = 'throttler:ip-ceiling';
const TTL_MS = 60_000;

/**
 * Trần request / phút / IP cho 1 endpoint, cộng thêm vào hạn mức `default`.
 * Dùng khi `default` đếm theo thứ client tự khai (vd mã thiết bị): kẻ xấu đổi
 * mã liên tục để có bucket mới vẫn bị trần này chặn.
 */
export const IpCeiling = (limit: number) =>
  applyDecorators(
    SetMetadata(IP_CEILING, true),
    Throttle({ [IP_THROTTLER]: { limit, ttl: TTL_MS } }),
  );

/**
 * Chỉ áp dụng cho endpoint gắn `@IpCeiling`. Phải đứng TRƯỚC `default` trong
 * `ThrottlerModule`: IP đã chạm trần thì không tạo thêm bucket theo mã thiết bị.
 */
export const ipCeilingThrottler: ThrottlerOptions = {
  name: IP_THROTTLER,
  ttl: TTL_MS,
  limit: 600,
  getTracker: (req) => `ip:${req.ip as string}`,
  skipIf: (context: ExecutionContext) =>
    !Reflect.getMetadata(IP_CEILING, context.getHandler()),
};
