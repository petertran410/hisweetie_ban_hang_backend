import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SaloLinksController } from './salo-links.controller';
import { SaloLinksService } from './salo-links.service';
import { Salo2ReleaseTokenGuard } from './salo2-release-token.guard';
import { Salo2ReleasesController } from './salo2-releases.controller';
import { Salo2ReleasesService } from './salo2-releases.service';

/**
 * App Salo2 (Rust, đa nền tảng): bản phát hành cho cập nhật trong app + bộ cài lần đầu (/salo2-releases, quyền
 * `salo:*`, CI đăng bằng khoá riêng); lịch sử liên kết tài khoản Zalo trên Salo ↔ tài khoản POS (/salo/links).
 * Bản Salo Mac cũ (Sparkle, /salo-releases) đã bỏ.
 */
@Module({
  imports: [PrismaModule],
  controllers: [Salo2ReleasesController, SaloLinksController],
  providers: [Salo2ReleasesService, Salo2ReleaseTokenGuard, SaloLinksService],
})
export class SaloReleasesModule {}
