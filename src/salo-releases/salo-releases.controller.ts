import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Res,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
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
import {
  CommitSaloReleaseDto,
  UploadSaloChunkDto,
} from './dto/upload-salo-chunk.dto';
import {
  MAX_CHUNK_BYTES,
  SALO_EVENTS_HEARTBEAT_MS,
  SALO_EVENTS_LIFETIME_MS,
  saloReleaseEvent,
} from './salo-releases.util';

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

  /**
   * Salo giữ kết nối này (server-sent events): vừa mở là nhận bản mới nhất, sau đó mỗi lần có bản mới được phát
   * hành. Máy nào cũ hơn thì hiện cửa sổ cập nhật ngay, không chờ lần kiểm tra 6 giờ.
   */
  @Get('events')
  @RequirePermissions('salo:update')
  @ApiOperation({ summary: 'Báo bản Salo mới (server-sent events)' })
  events(@Res() res: Response) {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    // no-transform: compression() và Cloudflare không nén / gom sự kiện lại.
    res.setHeader('Cache-Control', 'private, no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const write = (chunk: string) => {
      if (!res.writableEnded) res.write(chunk);
    };
    const stop = this.releases.watchLatest((notice) =>
      write(saloReleaseEvent(notice)),
    );
    const heartbeat = setInterval(
      () => write(': heartbeat\n\n'),
      SALO_EVENTS_HEARTBEAT_MS,
    );
    const lifetime = setTimeout(() => res.end(), SALO_EVENTS_LIFETIME_MS);
    res.on('close', () => {
      stop();
      clearInterval(heartbeat);
      clearTimeout(lifetime);
    });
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

  /**
   * Tải lên từng đoạn (POS web dùng cách này): mỗi request vài MB nên xong trong vài giây kể cả trên mạng chậm,
   * thay vì một request ~50 MB bị proxy cắt sau ~2 phút. Sau khi gửi đủ zip + dmg thì gọi `commit`.
   */
  @Post('chunks')
  @HttpCode(200)
  @RequirePermissions('salo:manage')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Tải lên một đoạn file app Salo (.zip / .dmg)' })
  @UseInterceptors(
    FileInterceptor('chunk', {
      limits: { fileSize: MAX_CHUNK_BYTES, files: 1 },
    }),
  )
  async chunk(
    @UploadedFile() chunk: Express.Multer.File | undefined,
    @Body() body: UploadSaloChunkDto,
  ) {
    if (!chunk?.buffer?.length) {
      throw new BadRequestException('Thiếu dữ liệu của đoạn (field "chunk")');
    }
    return this.releases.writeChunk(body.file, body.offset, chunk.buffer);
  }

  @Post('commit')
  @RequirePermissions('salo:manage')
  @ApiOperation({ summary: 'Hoàn tất bản Salo đã tải lên từng đoạn' })
  async commit(
    @Body() body: CommitSaloReleaseDto,
    @CurrentUser()
    user: { id: number; name?: string | null; email?: string | null },
  ) {
    const release = await this.releases.publishUploaded({
      release: body.release,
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
