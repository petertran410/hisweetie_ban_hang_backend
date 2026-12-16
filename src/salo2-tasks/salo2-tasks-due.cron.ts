import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { LOCK_TTL_SHORT, runExclusive } from '../redis/redis.service';
import { Salo2TasksService } from './salo2-tasks.service';

/** Mỗi phút: nhắc "sắp đến hạn" (24 giờ, 1 giờ) cho việc chưa xong. Khoá Redis: nhiều máy chủ chỉ 1 máy chạy. */
@Injectable()
export class Salo2TasksDueCron {
  private readonly logger = new Logger(Salo2TasksDueCron.name);

  constructor(private readonly tasks: Salo2TasksService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  run() {
    return runExclusive('salo2-tasks-due', LOCK_TTL_SHORT, async () => {
      try {
        const r = await this.tasks.runDueReminders();
        if (r.sent) this.logger.log(`nhắc sắp đến hạn: ${r.sent}/${r.checked}`);
      } catch (error) {
        this.logger.error(
          `nhắc sắp đến hạn lỗi: ${(error as Error)?.message ?? error}`,
        );
      }
    });
  }
}
