import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Res,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { basename } from 'path';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { SaloReleasesService } from './salo-releases.service';
import { PublishSaloReleaseDto } from './dto/publish-salo-release.dto';

/** Đã đăng nhập không có nghĩa là được lưu lại: Cloudflare / trình duyệt không được cache file của người có quyền. */
const NO_STORE = 'private, no-store';
/** zip ~25 MB, dmg ~30 MB; chừa chỗ cho app lớn dần (nginx cho tới 300 MB). */
const MAX_FILE_BYTES = 200 * 1024 * 1024;

@ApiTags('Salo releases')
@ApiBearerAuth()
@Controller('salo-releases')
export class SaloReleasesController {
  constructor(private readonly releases: SaloReleasesService) {}

  @Get()
  @RequirePermissions('salo:update')
  @ApiOperation({ summary: 'Các phiên bản Salo (mới nhất trước)' })
  async list() {
    const releases = await this.releases.list();
    // Chữ ký chỉ Salo (qua appcast) cần.
    return releases.map(({ archive, ...rest }) => ({
      ...rest,
      archive: { file: archive.file, length: archive.length },
    }));
  }

  /** Salo (Sparkle) đọc địa chỉ này, gửi kèm token POS của máy. */
  @Get('appcast.xml')
  @RequirePermissions('salo:update')
  @ApiOperation({ summary: 'Appcast cho cập nhật trong app Salo' })
  async appcast(@Res() res: Response) {
    const xml = await this.releases.appcast();
    res.set({
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': NO_STORE,
    });
    res.send(xml);
  }

  @Get('files/:file')
  @RequirePermissions('salo:update')
  @ApiOperation({
    summary: 'Tải file app Salo (.zip cho cập nhật, .dmg để cài lần đầu)',
  })
  async file(@Param('file') file: string, @Res() res: Response) {
    const path = await this.releases.filePath(file);
    res.set({ 'Cache-Control': NO_STORE });
    // sendFile tự xử lý Range (tải tiếp) và stream, không đọc cả file vào RAM.
    res.download(path, basename(path), {
      dotfiles: 'deny',
      headers: { 'Cache-Control': NO_STORE },
    });
  }

  @Post()
  @RequirePermissions('salo:manage')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Tải bản Salo mới lên (release.json + .zip + .dmg do script tạo)',
  })
  @UseInterceptors(
    FilesInterceptor('files', 3, {
      limits: { fileSize: MAX_FILE_BYTES, files: 3 },
    }),
  )
  async publish(
    @UploadedFiles() files: Express.Multer.File[],
    @Body() body: PublishSaloReleaseDto,
    @CurrentUser()
    user: { id: number; name?: string | null; email?: string | null },
  ) {
    const release = await this.releases.publish({
      files,
      notes: body.notes,
      user,
    });
    return {
      version: release.version,
      build: release.build,
      publishedAt: release.publishedAt,
    };
  }
}
