import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Put,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { ReportPermission } from '../../auth/decorators/report-permission.decorator';
import { ReportsPermissionGuard } from '../reports-permission.guard';
import { AnalyticsDinhKiService } from './analytics-dinh-ki.service';
import { DkWeeklySellerDto, HangTuanQueryDto } from './analytics-dinh-ki.dto';
import { AnalyticsCacheInterceptor } from './analytics-cache';

// Phân tích › Hằng Tuần + cấu hình người bán Hằng Tuần (các trang Định Kì đã gộp vào Kinh
// Doanh › BC Định Kì / Tổng Quan / Đối Thủ; chỉ tiêu nhóm hàng / vị mứt riêng của Định Kì đã
// bỏ, bảng DB giữ nguyên). Quyền mặc định của cả controller: reports:analytics_periodic
// (endpoint cấu hình riêng thì gắn @ReportPermission({ key: 'reports:analytics_config' })).
@ApiTags('Reports - Phân tích')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ReportsPermissionGuard)
@UseInterceptors(AnalyticsCacheInterceptor)
@ReportPermission({ key: 'reports:analytics_periodic' })
@Controller('reports/analytics/dinh-ki')
export class AnalyticsDinhKiController {
  constructor(private readonly service: AnalyticsDinhKiService) {}

  // ── Hằng Tuần ───────────────────────────────────────────────────────────
  @Get('hang-tuan')
  hangTuan(@Query() q: HangTuanQueryDto) {
    return this.service.getHangTuan(q);
  }

  // ── Cấu hình: người bán Hằng Tuần ───────────────────────────────────────
  @Get('config/weekly-sellers')
  @ReportPermission({ key: 'reports:analytics_config' })
  listWeeklySellers() {
    return this.service.listWeeklySellers();
  }

  @Put('config/weekly-sellers/:userId')
  @ReportPermission({ key: 'reports:analytics_config' })
  setWeeklySeller(
    @Param('userId', ParseIntPipe) userId: number,
    @Body() dto: DkWeeklySellerDto,
  ) {
    return this.service.setWeeklySeller(userId, dto);
  }

  @Delete('config/weekly-sellers/:userId')
  @ReportPermission({ key: 'reports:analytics_config' })
  removeWeeklySeller(@Param('userId', ParseIntPipe) userId: number) {
    return this.service.removeWeeklySeller(userId);
  }
}
