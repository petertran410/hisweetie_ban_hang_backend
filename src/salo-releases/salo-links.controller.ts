import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { mobileSessionContext } from '../auth/mobile/mobile-session.util';
import { ReportSaloLinkDto, SaloLinksQueryDto } from './dto/salo-link.dto';
import { SaloLinksService } from './salo-links.service';

@ApiTags('Salo releases')
@ApiBearerAuth()
@Controller('salo/links')
export class SaloLinksController {
  constructor(private readonly links: SaloLinksService) {}

  /** Salo đã kết nối POS báo tài khoản Zalo đang đăng nhập (người dùng POS = người gọi, máy = X-Device-Id). */
  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Salo: báo tài khoản Zalo đang đăng nhập' })
  report(
    @Body() dto: ReportSaloLinkDto,
    @Req() req: Request & { user?: { id?: number } },
  ) {
    const { deviceId } = mobileSessionContext(req);
    return this.links.report(req.user!.id!, deviceId!, dto);
  }

  /** Lịch sử liên kết của mọi tài khoản (Cài đặt → Ứng dụng Salo, người tải được bản mới lên). */
  @Get()
  @RequirePermissions('salo:manage')
  @ApiOperation({ summary: 'Lịch sử liên kết Salo ↔ POS' })
  list(@Query() q: SaloLinksQueryDto) {
    return this.links.list(q);
  }
}
