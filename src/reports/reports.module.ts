import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { SaleReportsService } from './sale-reports.service';
import { ProductReportsService } from './product-reports.service';
import { SupplierReportsService } from './supplier-reports.service';
import { FinancialReportsService } from './financial-reports.service';
import { EodReportsService } from './eod-reports.service';
import { CustomerReportsService } from './customer-reports.service';
import { AnalyticsReportsService } from './analytics-reports.service';
import { AnalyticsConfigService } from './analytics-config.service';
import { AnalyticsKinhDoanhController } from './analytics/analytics-kinh-doanh.controller';
import { AnalyticsKinhDoanhService } from './analytics/analytics-kinh-doanh.service';
import { AnalyticsBcDinhKiService } from './analytics/analytics-bc-dinh-ki.service';
import { AnalyticsBcDinhKiFinanceService } from './analytics/analytics-bc-dinh-ki-tai-chinh.service';
import { AnalyticsBcDinhKiStockService } from './analytics/analytics-bc-dinh-ki-kho.service';
import { AnalyticsQuanTriController } from './analytics/analytics-quan-tri.controller';
import { AnalyticsQuanTriService } from './analytics/analytics-quan-tri.service';
import { AnalyticsKhachHangController } from './analytics/analytics-khach-hang.controller';
import { AnalyticsKhachHangService } from './analytics/analytics-khach-hang.service';
import { AnalyticsKhachHangDlclController } from './analytics/analytics-khach-hang-dlcl.controller';
import { AnalyticsKhachHangDlclService } from './analytics/analytics-khach-hang-dlcl.service';
import { AnalyticsDinhKiController } from './analytics/analytics-dinh-ki.controller';
import { AnalyticsDinhKiService } from './analytics/analytics-dinh-ki.service';
import { AnalyticsKeToanController } from './analytics/analytics-ke-toan.controller';
import { AnalyticsKeToanService } from './analytics/analytics-ke-toan.service';
import { AnalyticsMuaHangController } from './analytics/analytics-mua-hang.controller';
import { AnalyticsMuaHangService } from './analytics/analytics-mua-hang.service';
import { AnalyticsTonKhoController } from './analytics/analytics-ton-kho.controller';
import { AnalyticsTonKhoService } from './analytics/analytics-ton-kho.service';
import { AnalyticsKpiSaleController } from './analytics/analytics-kpi-sale.controller';
import { AnalyticsKpiSaleService } from './analytics/analytics-kpi-sale.service';
import { AnalyticsKpiRulesService } from './analytics/analytics-kpi-rules.service';
import { ReportsPermissionGuard } from './reports-permission.guard';
import {
  AnalyticsCacheInterceptor,
  AnalyticsCacheService,
} from './analytics/analytics-cache';
import { AnalyticsPrismaService } from './analytics/analytics-prisma.service';
import { AnalyticsDebtService } from './analytics/analytics-debt.service';
import { DebtTrackingModule } from '../debt-tracking/debt-tracking.module';
import { MisaSyncModule } from '../misa-sync/misa-sync.module';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';

@Module({
  // DebtTrackingModule: tình trạng nợ của khách (bộ lọc / bảng công nợ của Phân tích › Kinh Doanh).
  // MisaSyncModule: tồn kho trên Misa (Phân tích › Tồn Kho Theo Ngày).
  imports: [PrismaModule, AuthModule, DebtTrackingModule, MisaSyncModule],
  controllers: [
    ReportsController,
    AnalyticsKinhDoanhController,
    AnalyticsQuanTriController,
    AnalyticsKhachHangController,
    AnalyticsKhachHangDlclController,
    AnalyticsDinhKiController,
    AnalyticsKeToanController,
    AnalyticsMuaHangController,
    AnalyticsTonKhoController,
    AnalyticsKpiSaleController,
  ],
  providers: [
    ReportsService,
    SaleReportsService,
    ProductReportsService,
    SupplierReportsService,
    FinancialReportsService,
    EodReportsService,
    CustomerReportsService,
    AnalyticsReportsService,
    AnalyticsConfigService,
    AnalyticsKinhDoanhService,
    AnalyticsBcDinhKiService,
    AnalyticsBcDinhKiFinanceService,
    AnalyticsBcDinhKiStockService,
    AnalyticsQuanTriService,
    AnalyticsKhachHangService,
    AnalyticsKhachHangDlclService,
    AnalyticsDinhKiService,
    AnalyticsKeToanService,
    AnalyticsMuaHangService,
    AnalyticsTonKhoService,
    AnalyticsKpiSaleService,
    AnalyticsKpiRulesService,
    ReportsPermissionGuard,
    AnalyticsCacheService,
    AnalyticsCacheInterceptor,
    AnalyticsPrismaService,
    AnalyticsDebtService,
  ],
})
export class ReportsModule {}
