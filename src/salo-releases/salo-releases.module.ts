import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SaloLinksController } from './salo-links.controller';
import { SaloLinksService } from './salo-links.service';
import { SaloReleasesController } from './salo-releases.controller';
import { SaloReleasesService } from './salo-releases.service';

/**
 * Bản phát hành app Salo (Mac): tải app và cập nhật trong app, chỉ cho người có quyền `salo:*`; lịch sử liên kết
 * tài khoản Zalo trên Salo ↔ tài khoản POS.
 */
@Module({
  imports: [PrismaModule],
  controllers: [SaloReleasesController, SaloLinksController],
  providers: [SaloReleasesService, SaloLinksService],
})
export class SaloReleasesModule {}
