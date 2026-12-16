import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { Salo2TasksDueCron } from './salo2-tasks-due.cron';
import { Salo2TasksController } from './salo2-tasks.controller';
import { Salo2TasksService } from './salo2-tasks.service';

/** Salo2 — Giao việc từ hội thoại Zalo (RealtimeModule là @Global). */
@Module({
  imports: [PrismaModule],
  controllers: [Salo2TasksController],
  providers: [Salo2TasksService, Salo2TasksDueCron],
})
export class Salo2TasksModule {}
