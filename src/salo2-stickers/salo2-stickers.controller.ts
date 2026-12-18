import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { memoryStorage } from 'multer';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import {
  StickerOrderDto,
  StickerPackNameDto,
  StickerPackOrderDto,
} from './dto/salo2-sticker.dto';
import { Salo2StickersService } from './salo2-stickers.service';
import { MAX_UPLOAD_BYTES } from './salo2-stickers.util';

type AuthedRequest = Request & { user?: { id?: number } };

/**
 * Salo2 — Bộ sticker dùng chung của công ty. Mọi tài khoản POS đăng nhập Salo2 đọc được danh sách; tạo, sửa, xoá,
 * sắp xếp và thêm ảnh cần quyền `salo:manage`. Salo2 gửi ảnh dạng sticker Zalo, máy chủ không gửi tin.
 */
@ApiTags('Salo2 stickers')
@ApiBearerAuth()
@Controller('salo2-stickers')
export class Salo2StickersController {
  constructor(private readonly stickers: Salo2StickersService) {}

  @Get()
  @ApiOperation({
    summary: 'Các bộ sticker công ty kèm ảnh, theo thứ tự hiển thị',
  })
  list() {
    return this.stickers.list();
  }

  @Post('packs')
  @RequirePermissions('salo:manage')
  createPack(@Body() dto: StickerPackNameDto, @Req() req: AuthedRequest) {
    return this.stickers.createPack(dto.name, req.user?.id);
  }

  @Post('packs/order')
  @RequirePermissions('salo:manage')
  orderPacks(@Body() dto: StickerPackOrderDto) {
    return this.stickers.orderPacks(dto.ids);
  }

  @Patch('packs/:id')
  @RequirePermissions('salo:manage')
  renamePack(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: StickerPackNameDto,
  ) {
    return this.stickers.renamePack(id, dto.name);
  }

  @Delete('packs/:id')
  @RequirePermissions('salo:manage')
  deletePack(@Param('id', ParseIntPipe) id: number) {
    return this.stickers.deletePack(id);
  }

  @Post('packs/:id/stickers')
  @RequirePermissions('salo:manage')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
    }),
  )
  addSticker(
    @Param('id', ParseIntPipe) id: number,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.stickers.addSticker(id, file);
  }

  @Post('packs/:id/stickers/order')
  @RequirePermissions('salo:manage')
  orderStickers(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: StickerOrderDto,
  ) {
    return this.stickers.orderStickers(id, dto.ids);
  }

  @Delete('stickers/:id')
  @RequirePermissions('salo:manage')
  deleteSticker(@Param('id', ParseIntPipe) id: number) {
    return this.stickers.deleteSticker(id);
  }
}
