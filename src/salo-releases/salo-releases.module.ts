import { Module } from '@nestjs/common';
import { SaloReleasesController } from './salo-releases.controller';
import { SaloReleasesService } from './salo-releases.service';

/** Bản phát hành app Salo (Mac): tải app và cập nhật trong app, chỉ cho người có quyền `salo:*`. */
@Module({
  controllers: [SaloReleasesController],
  providers: [SaloReleasesService],
})
export class SaloReleasesModule {}
