import {
  Controller,
  Get,
  Post,
  Put,
  Body,
  Param,
  Query,
  UseGuards,
  ParseIntPipe,
  Res,
  Req,
  BadRequestException,
} from '@nestjs/common';
import { InvoicesService } from './invoices.service';
import {
  CreateInvoiceDto,
  UpdateInvoiceDto,
  InvoiceQueryDto,
  CreateInvoiceFromOrderDto,
  MergeInvoicesDto,
  CancelInvoiceDto,
  INVOICE_STATUS,
} from './dto';
import { ResolveBookingScanDto, ResolveScanDto } from './dto/resolve-scan.dto';
import { CreateInvoiceFromConsignmentDto } from '../consignments/dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { requestHasPermission } from '../auth/request-permissions';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  RequirePermissions,
  RequireAnyPermission,
} from '../auth/decorators/permissions.decorator';
import { Response } from 'express';

@ApiTags('Invoices')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('invoices')
export class InvoicesController {
  constructor(private invoicesService: InvoicesService) {}

  @Get()
  @RequirePermissions('invoices:view')
  findAll(@Query() query: InvoiceQueryDto, @CurrentUser() user: any) {
    return this.invoicesService.findAll(query, user);
  }

  @Get('unpaid-by-partner')
  @RequirePermissions('invoices:view')
  @ApiOperation({ summary: 'Lấy hóa đơn chưa thanh toán đầy đủ theo đối tác' })
  getUnpaidByPartner(
    @Query('partnerId') partnerId: string,
    @Query('partnerType') partnerType: string,
  ) {
    return this.invoicesService.findUnpaidByPartner(+partnerId, partnerType);
  }

  @Get('for-return-order')
  @RequirePermissions('invoices:view')
  @ApiOperation({ summary: 'Lấy hóa đơn khả dụng để tạo phiếu trả hàng' })
  findForReturnOrder(
    @Query('search') search?: string,
    @Query('branchId') branchId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.invoicesService.findForReturnOrder({
      search,
      branchId: branchId ? +branchId : undefined,
      limit: limit ? +limit : 20,
    });
  }

  @Post('scan-resolve')
  @RequireAnyPermission(
    'packing_slips:create',
    'packing_hangs:create',
    'packing_loadings:create',
  )
  @ApiOperation({ summary: 'Tra cứu hóa đơn hoặc phiếu ký gửi từ QR' })
  resolveScan(@Body() dto: ResolveScanDto, @CurrentUser() user: any) {
    return this.invoicesService.resolveScan(dto.payload, dto.packingType, user);
  }

  // Đặt xe giao hàng: mọi người dùng đã đăng nhập, chỉ hóa đơn thuộc chi nhánh được phép
  @Get('delivery-booking/candidates')
  @ApiOperation({ summary: 'Hóa đơn, phiếu ký gửi còn cần giao để chọn đặt xe' })
  deliveryBookingCandidates(
    @Query('branchId') branchId: string,
    @Query('search') search: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @CurrentUser() user: any,
  ) {
    return this.invoicesService.findDeliveryBookingCandidates(
      { branchId, search, from, to },
      user,
    );
  }

  @Get('delivery-booking/docs')
  @ApiOperation({ summary: 'Dữ liệu soạn tin đặt xe của hóa đơn / phiếu ký gửi' })
  deliveryBookingDocs(
    @Query('ids') ids: string,
    @Query('consignmentIds') consignmentIds: string,
    @CurrentUser() user: any,
  ) {
    const parse = (v: string) =>
      String(v || '')
        .split(',')
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);
    const list = parse(ids);
    const consignments = parse(consignmentIds);
    const total = list.length + consignments.length;
    if (!total || total > 30) {
      throw new BadRequestException('Chọn từ 1 đến 30 hóa đơn / phiếu ký gửi');
    }
    return this.invoicesService.findDeliveryBookingDocs(list, user, consignments);
  }

  @Post('delivery-booking/scan-resolve')
  @ApiOperation({ summary: 'Tra cứu hóa đơn / phiếu ký gửi từ QR để đặt xe' })
  resolveBookingScan(
    @Body() dto: ResolveBookingScanDto,
    @CurrentUser() user: any,
  ) {
    return this.invoicesService.resolveScan(
      dto.payload,
      'delivery-booking',
      user,
    );
  }

  @Get('for-packing')
  @RequireAnyPermission(
    'packing_slips:create',
    'packing_hangs:create',
    'packing_loadings:create',
    'invoices:view',
  )
  @ApiOperation({ summary: 'Lấy hóa đơn cho luồng báo đơn (minimal fields)' })
  findForPacking(
    @Query('branchId') branchId?: string,
    @Query('pageSize') pageSize?: string,
    @Query('search') search?: string,
    @Query('excludeDelivered') excludeDelivered?: string,
    @Query('packingType')
    packingType?: 'giao-hang' | 'dong-hang' | 'loading',
  ) {
    return this.invoicesService.findForPacking({
      branchId: branchId ? +branchId : undefined,
      pageSize: pageSize ? +pageSize : 100,
      search,
      excludeDelivered: excludeDelivered === 'true' || excludeDelivered === '1',
      packingType,
    });
  }

  @Get('pickup-details')
  @RequirePermissions('invoices:view')
  @ApiOperation({
    summary: 'Lấy chi tiết sản phẩm của nhiều hóa đơn cho phiếu pick-up',
  })
  findPickupDetails(@Query('ids') ids?: string) {
    const parsedIds = (ids || '')
      .split(',')
      .map((value) => Number(value.trim()))
      .filter((value) => Number.isInteger(value) && value > 0);
    return this.invoicesService.findPickupDetails(parsedIds);
  }

  @Get('delivery-overview')
  @RequireAnyPermission('packing_slips:view', 'invoices:view')
  @ApiOperation({
    summary:
      'Tổng quan giao hàng trong ngày (3 ô thống kê + danh sách đơn chưa giao)',
  })
  findDeliveryOverview(
    @CurrentUser() user: any,
    @Query('branchId') branchId?: string,
    @Query('date') date?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('search') search?: string,
    @Query('pageSize') pageSize?: string,
    @Query('currentItem') currentItem?: string,
  ) {
    return this.invoicesService.findDeliveryOverview({
      branchId: branchId ? +branchId : undefined,
      date,
      fromDate,
      toDate,
      search,
      pageSize: pageSize ? +pageSize : 20,
      currentItem: currentItem ? +currentItem : 0,
      currentUser: user,
    });
  }

  @Get('export-detail/columns')
  @RequirePermissions('invoices:export')
  @ApiOperation({ summary: 'Lấy catalog cột export chi tiết' })
  getDetailColumns() {
    return this.invoicesService.getDetailColumns();
  }

  @Get('totals')
  @RequirePermissions('invoices:view')
  @ApiOperation({
    summary: 'Tổng các cột tiền của TOÀN BỘ hóa đơn match filter',
  })
  getTotals(@Query() query: InvoiceQueryDto, @CurrentUser() user: any) {
    return this.invoicesService.getTotals(query, user);
  }

  @Get('vat')
  @RequirePermissions('vat_invoices:view')
  @ApiOperation({ summary: 'Danh sách hóa đơn VAT (dữ liệu Misa)' })
  findAllVat(@Query() query: InvoiceQueryDto, @CurrentUser() user: any) {
    return this.invoicesService.findAllVat(query, user);
  }

  @Get('vat/totals')
  @RequirePermissions('vat_invoices:view')
  @ApiOperation({
    summary: 'Tổng các cột VAT của TOÀN BỘ hóa đơn match filter',
  })
  getVatTotals(@Query() query: InvoiceQueryDto, @CurrentUser() user: any) {
    return this.invoicesService.getVatTotals(query, user);
  }

  @Get('vat/push-candidates')
  @RequirePermissions('vat_invoices:push')
  @ApiOperation({
    summary:
      'Mã các hóa đơn VAT match filter cần đẩy Misa (bỏ hóa đơn đã đồng bộ / đã hủy)',
  })
  getVatPushCandidates(
    @Query() query: InvoiceQueryDto,
    @CurrentUser() user: any,
  ) {
    return this.invoicesService.getVatPushCandidates(query, user);
  }

  @Get('vat/export-detail/columns')
  @RequirePermissions('vat_invoices:export')
  @ApiOperation({ summary: 'Catalog cột export chi tiết hóa đơn VAT' })
  getVatDetailColumns() {
    return this.invoicesService.getVatDetailColumns();
  }

  @Get('vat/export')
  @RequirePermissions('vat_invoices:export')
  @ApiOperation({ summary: 'Xuất Excel hóa đơn VAT tổng quan' })
  async exportVatOverview(
    @Query() query: InvoiceQueryDto,
    @CurrentUser() user: any,
    @Res() res: Response,
  ) {
    const ts = Date.now();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=HoaDonVAT_TongQuan_${ts}.xlsx`,
    );
    await this.invoicesService.exportVatOverview(query, res, user);
  }

  @Get('vat/export-detail')
  @RequirePermissions('vat_invoices:export')
  @ApiOperation({ summary: 'Xuất Excel hóa đơn VAT chi tiết' })
  async exportVatDetail(
    @Query() query: InvoiceQueryDto,
    @Query('columns') columnsParam: string,
    @CurrentUser() user: any,
    @Res() res: Response,
  ) {
    const selectedColumns = columnsParam
      ? columnsParam
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const ts = Date.now();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=HoaDonVAT_ChiTiet_${ts}.xlsx`,
    );
    await this.invoicesService.exportVatDetail(
      query,
      selectedColumns,
      res,
      user,
    );
  }

  @Get('export')
  @RequirePermissions('invoices:export')
  @ApiOperation({ summary: 'Xuất Excel hóa đơn tổng quan' })
  async exportOverview(
    @Query() query: InvoiceQueryDto,
    @CurrentUser() user: any,
    @Res() res: Response,
  ) {
    const ts = Date.now();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=HoaDon_TongQuan_${ts}.xlsx`,
    );
    await this.invoicesService.exportOverview(query, res, user);
  }

  @Get('export-detail')
  @RequirePermissions('invoices:export')
  @ApiOperation({ summary: 'Xuất Excel hóa đơn chi tiết' })
  async exportDetail(
    @Query() query: InvoiceQueryDto,
    @Query('columns') columnsParam: string,
    @CurrentUser() user: any,
    @Res() res: Response,
    @Req() req: any,
  ) {
    const selectedColumns = columnsParam
      ? columnsParam
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const ts = Date.now();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=HoaDon_ChiTiet_${ts}.xlsx`,
    );
    // Thiếu quyền xem giá vốn (tính theo chi nhánh X-Branch-Id) → file không có cột "Giá vốn".
    await this.invoicesService.exportDetail(
      query,
      selectedColumns,
      res,
      user,
      requestHasPermission(req, 'invoices:view_cost_price'),
    );
  }

  @Get(':id')
  @RequirePermissions('invoices:view')
  findOne(@Param('id') id: string) {
    return this.invoicesService.findOne(+id);
  }

  /**
   * Hóa đơn có phiếu giao hàng thu tiền mặt chưa hủy → web/app khóa "Xử lý hóa
   * đơn" / đổi trạng thái / hủy (trừ Admin). Chỉ cần quyền xem hóa đơn: người
   * không có quyền Giao hàng vẫn biết hóa đơn có bị khóa hay không.
   */
  @Get(':id/cash-packing-lock')
  @RequirePermissions('invoices:view')
  getCashPackingLock(@Param('id', ParseIntPipe) id: number) {
    return this.invoicesService.getCashPackingLock(id);
  }

  @Get(':id/payment-history')
  @RequirePermissions('invoices:view')
  async getPaymentHistory(@Param('id', ParseIntPipe) id: number) {
    return this.invoicesService.getPaymentHistory(id);
  }

  @Post()
  @RequirePermissions('invoices:create')
  create(@Body() dto: CreateInvoiceDto, @CurrentUser() user: any) {
    return this.invoicesService.create(dto, user.id);
  }

  /**
   * Tuyến tạo hóa đơn dành riêng cho POS. Chỉ tuyến này áp quy tắc khách
   * Chính sách yêu cầu thanh toán đủ phải thanh toán đủ trước khi tạo.
   * Public API/tích hợp tiếp tục dùng POST /invoices không bị thay đổi.
   */
  @Post('pos')
  @RequirePermissions('invoices:create')
  createFromPos(@Body() dto: CreateInvoiceDto, @CurrentUser() user: any) {
    return this.invoicesService.create(dto, user.id, true);
  }

  @Post('merge')
  @RequirePermissions('invoices:merge')
  @ApiOperation({ summary: 'Gộp nhiều hóa đơn thành một hóa đơn mới' })
  merge(@Body() dto: MergeInvoicesDto, @CurrentUser() user: any) {
    return this.invoicesService.merge(dto, user.id);
  }

  @Post('merge/validate')
  @RequirePermissions('invoices:merge')
  @ApiOperation({
    summary: 'Kiểm tra điều kiện gộp hóa đơn trước khi mở modal',
  })
  validateMerge(@Body() body: { sourceInvoiceIds: number[] }) {
    return this.invoicesService.validateMerge(body.sourceInvoiceIds);
  }

  @Put(':id')
  @RequirePermissions('invoices:update')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateInvoiceDto,
    @CurrentUser() user: any,
    @Req() req: any,
  ) {
    return this.invoicesService.update(+id, dto, user.id, {
      finalizedEditAuthorized: requestHasPermission(
        req,
        'invoices:update_finalized',
      ),
    });
  }

  @Put(':id/cancel')
  @RequirePermissions('invoices:cancel')
  @ApiOperation({ summary: 'Hủy hóa đơn ở mọi trạng thái chưa hủy' })
  cancel(
    @Param('id') id: string,
    @Body() dto: CancelInvoiceDto,
    @CurrentUser() user: any,
  ) {
    return this.invoicesService.update(
      +id,
      {
        status: INVOICE_STATUS.CANCELLED,
        cancelPayments: dto.cancelPayments,
      },
      user.id,
      { cancellationAuthorized: true },
    );
  }

  @Post('from-order/:orderId')
  @RequirePermissions('invoices:create')
  createFromOrder(
    @Param('orderId') orderId: string,
    @Body() dto: CreateInvoiceFromOrderDto,
    @CurrentUser() user: any,
  ) {
    return this.invoicesService.createFromOrder(+orderId, dto, user.id);
  }

  /** Xem ghi chú ở POST /invoices/pos. */
  @Post('pos/from-order/:orderId')
  @RequirePermissions('invoices:create')
  createFromOrderFromPos(
    @Param('orderId') orderId: string,
    @Body() dto: CreateInvoiceFromOrderDto,
    @CurrentUser() user: any,
  ) {
    return this.invoicesService.createFromOrder(+orderId, dto, user.id, true);
  }

  @Post('from-consignment/:consignmentId')
  @RequirePermissions('invoices:create')
  createFromConsignment(
    @Param('consignmentId') consignmentId: string,
    @Body() dto: CreateInvoiceFromConsignmentDto,
    @CurrentUser() user: any,
  ) {
    return this.invoicesService.createFromConsignment(
      +consignmentId,
      dto,
      user.id,
    );
  }
}
