import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { AnalyticsCacheService } from '../reports/analytics/analytics-cache';
import { KhoVanController } from './kho-van.controller';
import { KhoVanService } from './kho-van.service';
import { KhoVanPrismaService } from './kho-van-prisma.service';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [KhoVanController],
  // Pool DB riêng + cache riêng của báo cáo Kho vận (cùng cách làm với báo cáo Phân tích).
  providers: [KhoVanService, KhoVanPrismaService, AnalyticsCacheService],
})
export class KhoVanModule {}
