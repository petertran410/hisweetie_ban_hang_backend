import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { ReportPermission } from '../../auth/decorators/report-permission.decorator';
import { ReportsPermissionGuard } from '../reports-permission.guard';
import { AnalyticsKinhDoanhService } from './analytics-kinh-doanh.service';
import { AnalyticsBcDinhKiService } from './analytics-bc-dinh-ki.service';
import { AnalyticsBcDinhKiFinanceService } from './analytics-bc-dinh-ki-tai-chinh.service';
import { AnalyticsBcDinhKiStockService } from './analytics-bc-dinh-ki-kho.service';
import {
  BcDinhKiQueryDto,
  KdChurnQueryDto,
  KdCustomerOptionQueryDto,
  KdCustomerQueryDto,
  KdExpenseGroupDto,
  KdJamFlavorDto,
  KdJamFlavorUpdateDto,
  KdVisualTargetDto,
  KdVisualTargetUpdateDto,
  KdPivotQueryDto,
  KdQueryDto,
} from './analytics-kinh-doanh.dto';
import { AnalyticsCacheInterceptor } from './analytics-cache';

// Phân tích › Kinh Doanh (các trang ngoài Tổng Quan). Quyền mặc định của cả controller: reports:analytics_business
// (endpoint cấu hình riêng thì gắn @ReportPermission({ key: 'reports:analytics_config' })).
@ApiTags('Reports - Phân tích')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ReportsPermissionGuard)
@UseInterceptors(AnalyticsCacheInterceptor)
@ReportPermission({ key: 'reports:analytics_business' })
@Controller('reports/analytics/kinh-doanh')
export class AnalyticsKinhDoanhController {
  constructor(
    private readonly service: AnalyticsKinhDoanhService,
    private readonly dinhKi: AnalyticsBcDinhKiService,
    private readonly dinhKiFinance: AnalyticsBcDinhKiFinanceService,
    private readonly dinhKiStock: AnalyticsBcDinhKiStockService,
  ) {}

  /** Danh sách cho các bộ lọc riêng (loại hàng, thương hiệu, danh mục, sản phẩm, khách cha…). */
  @Get('options')
  options() {
    return this.service.getOptions();
  }

  /** Ô lọc Khách hàng: tìm khách theo tên / mã / SĐT để chọn đích danh. */
  @Get('tim-khach')
  searchCustomers(@Query() q: KdCustomerOptionQueryDto) {
    return this.service.searchCustomers(q);
  }

  /** BC Định Kì › Tóm tắt + Kinh doanh: số bán hàng theo kỳ (tuần / tháng / quý / năm chứa refDate). */
  @Get('bc-dinh-ki/kinh-doanh')
  periodicSales(@Query() q: BcDinhKiQueryDto) {
    return this.dinhKi.getSales(q);
  }

  /** BC Định Kì: doanh thu thuần / giá vốn / lợi nhuận gộp theo kỳ — số giá vốn cần quyền Quản Trị. */
  @Get('bc-dinh-ki/loi-nhuan')
  @ReportPermission({ key: 'reports:analytics_management' })
  periodicProfit(@Query() q: BcDinhKiQueryDto) {
    return this.dinhKi.getProfit(q);
  }

  /** BC Định Kì: số khách key có mua trong kỳ (tuần / tháng / quý / năm). */
  @Get('bc-dinh-ki/khach-key')
  periodicKeyCustomers(@Query() q: BcDinhKiQueryDto) {
    return this.dinhKi.getKeyCustomers(q);
  }

  /** BC Định Kì › Tài chính: lãi thuần (doanh thu, giá vốn, chi phí theo nhóm) — cần quyền Quản Trị. */
  @Get('bc-dinh-ki/tai-chinh')
  @ReportPermission({ key: 'reports:analytics_management' })
  periodicFinance(@Query() q: BcDinhKiQueryDto) {
    return this.dinhKi.getFinance(q);
  }

  // BC Định Kì › Tài chính: mỗi phần giữ quyền của báo cáo gốc tương ứng.

  /** Tiền: sổ quỹ (tồn đầu / thu / chi / tồn cuối) + quỹ tiền mặt nội bộ. */
  @Get('bc-dinh-ki/tai-chinh/tien')
  @ReportPermission({ key: 'reports:financial' })
  periodicCash(@Query() q: BcDinhKiQueryDto) {
    return this.dinhKiFinance.getCash(q);
  }

  /** Công nợ phải thu khách: đầu kỳ / bán ghi nợ / thu / cuối kỳ, DSO, top khách nợ. */
  @Get('bc-dinh-ki/tai-chinh/phai-thu')
  @ReportPermission({ key: 'reports:customer_debt' })
  periodicReceivables(@Query() q: BcDinhKiQueryDto) {
    return this.dinhKiFinance.getReceivables(q);
  }

  /** Công nợ phải trả NCC + nhà sản xuất: đầu kỳ / mua + gia công / đã trả / cuối kỳ, DPO. */
  @Get('bc-dinh-ki/tai-chinh/phai-tra')
  @ReportPermission({ key: 'reports:supplier_debt' })
  periodicPayables(@Query() q: BcDinhKiQueryDto) {
    return this.dinhKiFinance.getPayables(q);
  }

  // BC Định Kì › Kho: mỗi phần giữ quyền của báo cáo gốc tương ứng.

  /** Tồn kho & xuất nhập: giá trị tồn đầu / cuối kỳ, theo kho / loại hàng, xuất nhập theo loại, hàng chậm bán. */
  @Get('bc-dinh-ki/kho/ton')
  @ReportPermission({ key: 'reports:product_inoutstock' })
  periodicStock(@Query() q: BcDinhKiQueryDto) {
    return this.dinhKiStock.getStock(q);
  }

  /** Hao hụt: kiểm kho thiếu / thừa + hàng huỷ. */
  @Get('bc-dinh-ki/kho/hao-hut')
  @ReportPermission({ key: 'reports:product_damage' })
  periodicStockLosses(@Query() q: BcDinhKiQueryDto) {
    return this.dinhKiStock.getLosses(q);
  }

  /** Cảnh báo kho: hàng loại B / cận date / khuyến mãi, đang chuyển kho, sắp hết hàng. */
  @Get('bc-dinh-ki/kho/canh-bao')
  @ReportPermission({ key: 'reports:analytics_purchasing' })
  periodicStockAlerts(@Query() q: BcDinhKiQueryDto) {
    return this.dinhKiStock.getAlerts(q);
  }

  /** Số khách key (nhóm KEY / VIP, theo khách cha) có mua trong kỳ, theo mọi bộ lọc của trang. */
  @Get('khach-key')
  keyCustomers(@Query() q: KdQueryDto) {
    return this.service.getKeyCustomers(q);
  }

  // Công nợ theo bộ lọc khách của trang: giữ quyền của báo cáo Công nợ khách hàng.

  /** Thẻ Công nợ khách hàng: tổng nợ hiện tại, quá hạn, đến hạn, chưa đặt hạn nợ. */
  @Get('cong-no')
  @ReportPermission({ key: 'reports:customer_debt' })
  debtSummary(@Query() q: KdQueryDto) {
    return this.service.getDebtSummary(q);
  }

  /** Bảng Chi tiết công nợ theo từng khách. */
  @Get('cong-no/chi-tiet')
  @ReportPermission({ key: 'reports:customer_debt' })
  debtRows(@Query() q: KdQueryDto) {
    return this.service.getDebtRows(q);
  }

  /** Pivot (matrix) chung, tải theo cấp: rows = các cấp dòng, path = giá trị các cấp trên. */
  @Get('pivot')
  pivot(@Query() q: KdPivotQueryDto) {
    return this.service.getPivot(q);
  }

  /** Khách Hàng: số liệu theo bookmark (overview, region, detail, repeat, demand, lermao…). */
  @Get('khach-hang')
  customer(@Query() q: KdCustomerQueryDto) {
    return this.service.getCustomerSection(q);
  }

  /** Khách Hàng › Churn Customer. */
  @Get('khach-hang/churn')
  customerChurn(@Query() q: KdChurnQueryDto) {
    return this.service.getCustomerChurn(q);
  }

  /** Sản Phẩm: xu hướng theo thương hiệu / ngành hàng, tăng trưởng MoM, Lermao + Phượng Hoàng. */
  @Get('san-pham')
  product(@Query() q: KdQueryDto) {
    return this.service.getProductPage(q);
  }

  /** Sản Phẩm › Báo Cáo Tồn Kho Chi Tiết. */
  @Get('san-pham/ton-kho')
  inventory(@Query() q: KdQueryDto) {
    return this.service.getInventory(q);
  }

  /** Đối Thủ: so sánh Lermao vs Boduo, hiệu quả nhân sự theo tháng / tuần, khách mới. */
  @Get('doi-thu')
  competitor(@Query() q: KdQueryDto) {
    return this.service.getCompetitorPage(q);
  }

  // ── Cấu hình (quyền reports:analytics_config) ─────────────────────────────
  @Get('config/visual-targets')
  @ReportPermission({ key: 'reports:analytics_config' })
  listVisualTargets(@Query('year') year?: string) {
    return this.service.listVisualTargets(
      year ? Number(year) || undefined : undefined,
    );
  }

  @Post('config/visual-targets')
  @ReportPermission({ key: 'reports:analytics_config' })
  upsertVisualTarget(@Body() dto: KdVisualTargetDto) {
    return this.service.upsertVisualTarget(dto);
  }

  @Patch('config/visual-targets/:id')
  @ReportPermission({ key: 'reports:analytics_config' })
  updateVisualTarget(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: KdVisualTargetUpdateDto,
  ) {
    return this.service.updateVisualTarget(id, dto);
  }

  @Delete('config/visual-targets/:id')
  @ReportPermission({ key: 'reports:analytics_config' })
  deleteVisualTarget(@Param('id', ParseIntPipe) id: number) {
    return this.service.deleteVisualTarget(id);
  }

  /** Khoản mục chi phí → nhóm của báo cáo Lãi thuần. */
  @Get('config/expense-groups')
  @ReportPermission({ key: 'reports:analytics_config' })
  listExpenseGroups() {
    return this.dinhKi.listExpenseGroups();
  }

  @Put('config/expense-groups')
  @ReportPermission({ key: 'reports:analytics_config' })
  setExpenseGroup(@Body() dto: KdExpenseGroupDto) {
    return this.dinhKi.setExpenseGroup(dto);
  }

  @Get('config/jam-flavors')
  @ReportPermission({ key: 'reports:analytics_config' })
  listJamFlavors() {
    return this.service.listJamFlavors();
  }

  @Post('config/jam-flavors')
  @ReportPermission({ key: 'reports:analytics_config' })
  createJamFlavor(@Body() dto: KdJamFlavorDto) {
    return this.service.createJamFlavor(dto);
  }

  @Patch('config/jam-flavors/:id')
  @ReportPermission({ key: 'reports:analytics_config' })
  updateJamFlavor(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: KdJamFlavorUpdateDto,
  ) {
    return this.service.updateJamFlavor(id, dto);
  }

  @Delete('config/jam-flavors/:id')
  @ReportPermission({ key: 'reports:analytics_config' })
  deleteJamFlavor(@Param('id', ParseIntPipe) id: number) {
    return this.service.deleteJamFlavor(id);
  }
}
