import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { Public } from '../auth/decorators/public.decorator';
import {
  CommitSalo2ReleaseDto,
  UploadSalo2ChunkDto,
} from './dto/salo2-release.dto';
import { Salo2ReleaseTokenGuard } from './salo2-release-token.guard';
import { Salo2ReleasesService, Salo2Uploader } from './salo2-releases.service';
import {
  CI_UPLOADER,
  MAX_CHUNK_BYTES,
  salo2FilesBase,
  salo2ReleasePage,
  withoutSignatures,
} from './salo2-releases.util';

/** Đã đăng nhập không có nghĩa là được lưu lại: Cloudflare / trình duyệt không được cache file của người có quyền. */
const NO_STORE = 'private, no-store';

/** Một đoạn trong RAM (multer memory storage), tối đa 8 MB. */
const chunkInterceptor = () =>
  FileInterceptor('chunk', { limits: { fileSize: MAX_CHUNK_BYTES, files: 1 } });

@ApiTags('Salo2 releases')
@ApiBearerAuth()
@Controller('salo2-releases')
export class Salo2ReleasesController {
  constructor(private readonly releases: Salo2ReleasesService) {}

  @Get()
  @RequirePermissions('salo:update')
  @ApiOperation({ summary: 'Các phiên bản Salo2 (mới nhất trước)' })
  async list() {
    return (await this.releases.list()).map(withoutSignatures);
  }

  /** Updater của Salo2 đọc địa chỉ này, gửi kèm token POS của máy. */
  @Get('latest.json')
  @RequirePermissions('salo:update')
  @Header('Cache-Control', NO_STORE)
  @ApiOperation({ summary: 'Manifest cập nhật cho Salo2' })
  latest(@Req() req: Request) {
    // URL tải tuyệt đối: Salo2 1.0.1 chỉ nhận URL tuyệt đối (bản mới nhận cả tương đối)
    return this.releases.latestManifest(salo2FilesBase(req.get('host')), salo2ReleasePage());
  }

  @Get('files/:version/:file')
  @RequirePermissions('salo:update')
  @ApiOperation({ summary: 'Tải file Salo2 (gói cập nhật hoặc bộ cài)' })
  async file(
    @Param('version') version: string,
    @Param('file') file: string,
    @Res() res: Response,
  ) {
    const relative = await this.releases.fileRelativePath(version, file);
    // sendFile tự xử lý Range (tải tiếp) và stream, không đọc cả file vào RAM.
    res.download(relative, file, {
      root: this.releases.dir,
      dotfiles: 'deny',
      headers: { 'Cache-Control': NO_STORE },
    });
  }

  /**
   * Tải lên từng đoạn: mỗi request vài MB nên xong trong vài giây kể cả mạng chậm, thay vì một request vài trăm MB
   * bị proxy cắt. Gửi đủ các file thì gọi `commit`.
   */
  @Post('chunks')
  @HttpCode(200)
  @RequirePermissions('salo:manage')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Tải lên một đoạn file Salo2' })
  @UseInterceptors(chunkInterceptor())
  chunk(
    @UploadedFile() chunk: Express.Multer.File | undefined,
    @Body() body: UploadSalo2ChunkDto,
  ) {
    return this.writeChunk(chunk, body);
  }

  @Post('commit')
  @RequirePermissions('salo:manage')
  @ApiOperation({ summary: 'Hoàn tất bản Salo2 đã tải lên từng đoạn' })
  commit(
    @Body() body: CommitSalo2ReleaseDto,
    @CurrentUser() user: Salo2Uploader,
  ) {
    return this.doCommit(body, user);
  }

  @Delete(':version')
  @RequirePermissions('salo:manage')
  @ApiOperation({ summary: 'Gỡ một bản Salo2' })
  remove(@Param('version') version: string) {
    return this.releases.remove(version);
  }

  // MARK: CI (GitHub Actions) — không JWT, dùng khoá riêng

  @Post('ci/chunks')
  @Public()
  @UseGuards(Salo2ReleaseTokenGuard)
  @HttpCode(200)
  @ApiHeader({ name: 'X-Salo2-Release-Token', required: true })
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'CI: tải lên một đoạn file Salo2' })
  @UseInterceptors(chunkInterceptor())
  ciChunk(
    @UploadedFile() chunk: Express.Multer.File | undefined,
    @Body() body: UploadSalo2ChunkDto,
  ) {
    return this.writeChunk(chunk, body);
  }

  @Post('ci/commit')
  @Public()
  @UseGuards(Salo2ReleaseTokenGuard)
  @ApiHeader({ name: 'X-Salo2-Release-Token', required: true })
  @ApiOperation({ summary: 'CI: hoàn tất bản Salo2 đã tải lên từng đoạn' })
  ciCommit(@Body() body: CommitSalo2ReleaseDto) {
    return this.doCommit(body, CI_UPLOADER);
  }

  private writeChunk(
    chunk: Express.Multer.File | undefined,
    body: UploadSalo2ChunkDto,
  ) {
    if (!chunk?.buffer?.length) {
      throw new BadRequestException('Thiếu dữ liệu của đoạn (field "chunk")');
    }
    return this.releases.writeChunk(
      body.version,
      body.file,
      body.offset,
      chunk.buffer,
    );
  }

  private async doCommit(body: CommitSalo2ReleaseDto, user: Salo2Uploader) {
    const release = await this.releases.commit(body, user);
    return { version: release.version, publishedAt: release.publishedAt };
  }
}
