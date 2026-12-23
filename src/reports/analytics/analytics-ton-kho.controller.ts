import {
  Controller,
  Get,
  Query,
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { ReportPermission } from '../../auth/decorators/report-permission.decorator';
import { ReportsPermissionGuard } from '../reports-permission.guard';
import { AnalyticsCacheInterceptor } from './analytics-cache';
import { buildTonKhoWorkbook } from './analytics-ton-kho-excel';
import { TonKhoQueryDto } from './analytics-ton-kho.dto';
import { AnalyticsTonKhoService } from './analytics-ton-kho.service';

// Phân tích › Tồn Kho Theo Ngày — quyền riêng reports:analytics_inventory (xem + xuất file).
// Cache gắn theo từng route: interceptor đổi kết quả thành JSON nên không dùng được cho file Excel.
@ApiTags('Reports - Phân tích')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ReportsPermissionGuard)
@ReportPermission({ key: 'reports:analytics_inventory' })
@Controller('reports/analytics/ton-kho')
export class AnalyticsTonKhoController {
  constructor(private readonly service: AnalyticsTonKhoService) {}

  @Get('filter-options')
  @UseInterceptors(AnalyticsCacheInterceptor)
  @ApiOperation({ summary: 'Tồn Kho Theo Ngày: danh sách cho bộ lọc' })
  getFilterOptions() {
    return this.service.getFilterOptions();
  }

  @Get('export')
  @ApiOperation({ summary: 'Tồn Kho Theo Ngày: xuất Excel theo bộ lọc' })
  async export(@Query() q: TonKhoQueryDto, @Res() res: Response) {
    const report = await this.service.getReport(q);
    const buffer = await buildTonKhoWorkbook(report, q).xlsx.writeBuffer();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=ton-kho-den-het-ngay-${report.date}.xlsx`,
    );
    res.end(Buffer.from(buffer));
  }

  @Get()
  @UseInterceptors(AnalyticsCacheInterceptor)
  @ApiOperation({
    summary: 'Tồn Kho Theo Ngày: tồn từng chi nhánh đến hết ngày được chọn',
  })
  getReport(@Query() q: TonKhoQueryDto) {
    return this.service.getReport(q);
  }
}
