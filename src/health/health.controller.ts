import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from 'src/auth/decorators/public.decorator';
import { RedisService } from 'src/redis/redis.service';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

@Controller('health')
export class HealthController {
  constructor(private readonly redis: RedisService) {}

  @Public()
  @Get()
  check(@Req() req: Request) {
    // Trạng thái Redis chỉ trả cho lệnh gọi từ bên trong container (deploy-app.sh dùng
    // `docker exec … wget localhost`). Dùng địa chỉ socket thật, không qua X-Forwarded-For,
    // nên request từ Internet (qua nginx) không thể giả làm localhost.
    if (LOOPBACK.has(req.socket.remoteAddress ?? '')) {
      return { status: 'ok', redis: this.redis.status() };
    }
    return { status: 'ok' };
  }
}
