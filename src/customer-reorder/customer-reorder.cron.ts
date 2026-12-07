import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { LOCK_TTL_LONG, runExclusive } from '../redis/redis.service';
import { CustomerReorderService } from './customer-reorder.service';

/** 06:30 mỗi sáng: chụp danh sách nhắc khách đặt hàng. Tắt bằng CUSTOMER_REORDER_CRON_ENABLED=false. */
@Injectable()
export class CustomerReorderCron {
  private readonly logger = new Logger(CustomerReorderCron.name);

  constructor(private readonly service: CustomerReorderService) {}

  @Cron('30 6 * * *', {
    name: 'customer-reorder-snapshot',
    timeZone: 'Asia/Ho_Chi_Minh',
  })
  async scheduled() {
    if (process.env.CUSTOMER_REORDER_CRON_ENABLED === 'false') return;
    try {
      await runExclusive('customer-reorder-snapshot', LOCK_TTL_LONG, () =>
        this.service.buildSnapshot(),
      );
    } catch (error) {
      this.logger.error(`Chụp danh sách nhắc đặt hàng lỗi: ${String(error)}`);
    }
  }
}
