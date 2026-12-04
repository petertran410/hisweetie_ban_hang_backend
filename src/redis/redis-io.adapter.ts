import { INestApplicationContext, Logger } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';
import { REDIS_KEY_PREFIX, throttledRedisErrorLogger } from './redis.service';

/**
 * Socket.io chia sẻ phòng/sự kiện giữa các slot qua Redis pub/sub.
 * Lúc deploy, app-blue và app-green cùng sống: sự kiện phát ở slot này vẫn tới người
 * đang nối vào slot kia. Redis sập thì mỗi slot vẫn phát cho người nối vào chính nó.
 */
export class RedisIoAdapter extends IoAdapter {
  private readonly logger = new Logger(RedisIoAdapter.name);
  private readonly adapterFactory: ReturnType<typeof createAdapter>;

  constructor(app: INestApplicationContext, redisUrl: string) {
    super(app);
    const pub = new Redis(redisUrl);
    const sub = pub.duplicate();
    const onError = throttledRedisErrorLogger(
      this.logger,
      'Redis (socket.io) lỗi',
    );
    pub.on('error', onError);
    sub.on('error', onError);
    // Kênh thành `pos:socket.io#/#…`: SUBSCRIBE/PUBLISH nằm trong quyền `&pos:*`; riêng
    // PSUBSCRIBE `pos:socket.io#/#*` cần quyền ghi nguyên văn trong users.acl (ACL so mẫu nguyên văn).
    this.adapterFactory = createAdapter(pub, sub, {
      key: `${REDIS_KEY_PREFIX}socket.io`,
    });
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, options) as Server;
    server.adapter(this.adapterFactory);
    return server;
  }
}
