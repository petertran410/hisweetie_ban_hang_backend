import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Req,
  Res,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { Response } from 'express';
import { CustomersService } from './customers.service';
import {
  CreateCustomerDto,
  UpdateCustomerDto,
  UpdateCustomerCommentsDto,
  UpdateCustomerStatusDto,
  CustomerQueryDto,
  BulkCreateCustomerDto,
  BulkUpdateCustomerDto,
  ImportCustomersDto,
} from './dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import {
  RequirePermissions,
  RequireAnyPermission,
} from '../auth/decorators/permissions.decorator';
import { ImportBalanceAdjustmentsDto } from './dto/import-balance-adjustment.dto';
import { AuthService } from '../auth/auth.service';
import { requestHasPermission } from '../auth/request-permissions';

@ApiTags('Customers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('customers')
export class CustomersController {
  constructor(
    private customersService: CustomersService,
    private authService: AuthService,
  ) {}

  /** Quyền gắn/bỏ Sale PIC, có xét quyền theo chi nhánh. */
  private async canAssignSalePic(req: any): Promise<boolean> {
    const user = req?.user;
    if (!user?.id) return false;
    if (user.roles?.includes('Super Admin')) return true;

    const branchIdRaw =
      req.headers?.['x-branch-id'] ?? req.body?.branchId ?? req.query?.branchId;
    const branchId = branchIdRaw ? parseInt(String(branchIdRaw)) : undefined;

    const permissions =
      branchId && !Number.isNaN(branchId)
        ? await this.authService.getPermissionsForBranch(user.id, branchId)
        : user.permissions || [];

    return permissions.includes('customers:assign_sale_pic');
  }

  /**
   * Chỉ chặn theo quyền Sale PIC khi payload thực sự đụng tới field này, để
   * người có quyền sửa khách hàng vẫn cập nhật được các thông tin khác.
   */
  private async assertSalePicAccess(
    req: any,
    salePicId?: number | null,
    opts: { requiredWhenAllowed?: boolean } = {},
  ): Promise<void> {
    const canAssign = await this.canAssignSalePic(req);

    if (salePicId === undefined || salePicId === null) {
      if (opts.requiredWhenAllowed && canAssign) {
        throw new BadRequestException('Vui lòng chọn Sale PIC');
      }
      return;
    }

    if (!canAssign) {
      throw new ForbiddenException(
        'Bạn không có quyền gắn Sale PIC cho khách hàng. Cần quyền: customers:assign_sale_pic',
      );
    }
  }

  @Get()
  @RequirePermissions('customers:view')
  @ApiOperation({ summary: 'Lấy danh sách khách hàng' })
  findAll(@Query() query: CustomerQueryDto, @Req() req: any) {
    return this.customersService.findAll(query, req.user.id);
  }

  @Get('search')
  @RequirePermissions('customers:view')
  @ApiOperation({ summary: 'Tìm kiếm khách hàng (dùng cho dropdown POS)' })
  search(
    @Req() req: { user?: { id?: number } },
    @Query('search') search?: string,
    @Query('priceBookId') priceBookId?: string,
    @Query('branchId') branchId?: string,
  ) {
    // Có priceBookId (kể cả 0) → lọc khách theo bảng giá (POS). Không có → giữ
    // nguyên hành vi cũ cho các màn khác.
    const pbId =
      priceBookId !== undefined && priceBookId !== ''
        ? parseInt(priceBookId, 10)
        : NaN;
    const brId = branchId ? parseInt(branchId, 10) : NaN;
    return this.customersService.searchCustomers(
      search,
      Number.isNaN(pbId)
        ? undefined
        : {
            priceBookId: pbId,
            branchId: Number.isNaN(brId) ? undefined : brId,
            userId: req.user?.id,
          },
    );
  }

  @Get('totals')
  @RequirePermissions('customers:view')
  @ApiOperation({
    summary: 'Tổng các cột tiền của TOÀN BỘ khách hàng match filter',
  })
  getTotals(@Query() query: CustomerQueryDto) {
    return this.customersService.getTotals(query);
  }

  @Get('code/:code')
  @RequirePermissions('customers:view')
  @ApiOperation({ summary: 'Lấy chi tiết khách hàng theo Code' })
  findByCode(@Param('code') code: string) {
    return this.customersService.findByCode(code);
  }

  @Get('export')
  @RequirePermissions('customers:export')
  @ApiOperation({ summary: 'Xuất danh sách khách hàng' })
  async exportCustomers(
    @Query() query: CustomerQueryDto,
    @Req() req: any,
    @Res() res: Response,
  ) {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=DanhSachKhachHang_${timestamp}.xlsx`,
    );

    await this.customersService.exportCustomers(query, req.user?.id, res);
  }

  @Get(':id/export-debt-timeline')
  @RequirePermissions('customers:view')
  @ApiOperation({ summary: 'Xuất lịch sử giao dịch khách hàng' })
  async exportDebtTimeline(
    @Param('id') id: string,
    @Query('includeChildren') includeChildren: string,
    @Res() res: Response,
  ) {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=LichSuThanhToan_KH${id}_KV${ts}.xlsx`,
    );

    await this.customersService.exportDebtTimeline(
      +id,
      includeChildren === 'true',
      res,
    );
  }

  // Controller export-debt — bỏ 2 dòng setHeader, chỉ giữ lại việc gọi service
  @Get(':id/export-debt')
  @RequirePermissions('customers:view')
  @ApiOperation({ summary: 'Xuất công nợ chi tiết khách hàng' })
  async exportCustomerDebt(
    @Param('id') id: string,
    @Query('fromDate') fromDate: string,
    @Query('toDate') toDate: string,
    @Query('branchId') branchId: string,
    @Query('includeDetails') includeDetails: string,
    @Query('showUnit') showUnit: string,
    @Query('showQty') showQty: string,
    @Query('showPrice') showPrice: string,
    @Query('showDiscount') showDiscount: string,
    @Query('showTotal') showTotal: string,
    @Query('showNote') showNote: string,
    @Query('showCost') showCost: string,
    @Req() req: any,
    @Res() res: Response,
  ) {
    const toBool = (v?: string) => v === 'true';

    await this.customersService.exportCustomerDebt(
      +id,
      {
        fromDate,
        toDate,
        branchId: branchId ? +branchId : undefined,
        includeDetails: toBool(includeDetails),
        showUnit: toBool(showUnit),
        showQty: toBool(showQty),
        showPrice: toBool(showPrice),
        showDiscount: toBool(showDiscount),
        showTotal: toBool(showTotal),
        showNote: toBool(showNote),
        // Thiếu quyền xem giá vốn → file không có cột, dù request có gửi showCost.
        showCost:
          toBool(showCost) &&
          requestHasPermission(req, 'products:view_cost_price'),
      },
      res,
    );
  }

  @Get(':id/shipping-fee-history')
  @RequirePermissions('customers:view')
  @ApiOperation({ summary: 'Lịch sử phí ship 5 lần gần nhất của khách hàng' })
  getShippingFeeHistory(@Param('id') id: string) {
    return this.customersService.getShippingFeeHistory(+id);
  }

  @Get(':id/sale-pic')
  @RequirePermissions('customers:view')
  @ApiOperation({ summary: 'Sale PIC đang gắn cho khách hàng' })
  getSalePic(@Param('id') id: string) {
    return this.customersService.getSalePic(+id);
  }

  @Get(':id/carriers')
  @RequirePermissions('customers:view')
  @ApiOperation({
    summary: 'Chành xe khách gắn (★ mặc định trước) — POS chọn điểm giao',
  })
  getCarriers(@Param('id') id: string) {
    return this.customersService.getCarriers(+id);
  }

  @Get(':id/debt-policy')
  @RequirePermissions('customers:view')
  @ApiOperation({ summary: 'Hình thức + quy tắc công nợ của khách (POS)' })
  getDebtPolicySummary(@Param('id') id: string) {
    return this.customersService.getDebtPolicySummary(+id);
  }

  @Get(':id')
  @RequirePermissions('customers:view')
  @ApiOperation({ summary: 'Lấy chi tiết khách hàng theo ID' })
  findOne(@Param('id') id: string) {
    return this.customersService.findOne(+id);
  }

  @Get(':id/debt-timeline')
  @RequirePermissions('customers:view')
  @ApiOperation({ summary: 'Get customer debt timeline' })
  getDebtTimeline(
    @Param('id') id: string,
    @Query('includeChildren') includeChildren?: string,
  ) {
    return this.customersService.getDebtTimeline(
      +id,
      includeChildren === 'true',
    );
  }

  @Post()
  @RequirePermissions('customers:create')
  @ApiOperation({ summary: 'Thêm mới khách hàng' })
  async create(@Body() dto: CreateCustomerDto, @Req() req: any) {
    await this.assertSalePicAccess(req, dto.salePicId, {
      requiredWhenAllowed: true,
    });
    const userId = req.user?.id;
    return this.customersService.create(dto, userId);
  }

  @Post('listaddcutomers')
  @RequirePermissions('customers:create')
  @ApiOperation({ summary: 'Thêm mới danh sách khách hàng' })
  async bulkCreate(@Body() dto: BulkCreateCustomerDto, @Req() req: any) {
    for (const item of dto.listCustomers ?? []) {
      await this.assertSalePicAccess(req, item.salePicId);
    }
    return this.customersService.bulkCreate(dto);
  }

  @Post('import')
  @RequirePermissions('customers:import')
  @ApiOperation({ summary: 'Import khách hàng từ file Excel' })
  importCustomers(@Body() dto: ImportCustomersDto, @Req() req: any) {
    const userId = req.user?.id;
    return this.customersService.importCustomers(dto, userId);
  }

  @Post('import-balance-adjustments')
  @RequirePermissions('customers:import')
  @ApiOperation({ summary: 'Import phiếu cân bằng nợ từ Excel' })
  importBalanceAdjustments(@Body() dto: ImportBalanceAdjustmentsDto) {
    return this.customersService.importBalanceAdjustments(dto);
  }

  @Put('listupdatecustomers')
  @RequirePermissions('customers:update')
  @ApiOperation({ summary: 'Cập nhật danh sách khách hàng' })
  async bulkUpdate(@Body() dto: BulkUpdateCustomerDto, @Req() req: any) {
    for (const item of dto.listCustomers ?? []) {
      await this.assertSalePicAccess(
        req,
        (item as { salePicId?: number }).salePicId,
      );
    }
    return this.customersService.bulkUpdate(dto);
  }

  @Put(':id')
  @RequirePermissions('customers:update')
  @ApiOperation({ summary: 'Cập nhật khách hàng' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateCustomerDto,
    @Req() req: any,
  ) {
    await this.assertSalePicAccess(req, dto.salePicId);
    const userId = req.user?.id;
    return this.customersService.update(+id, dto, userId);
  }

  // Chỉ sửa ghi chú: người có quyền sửa khách hàng HOẶC quyền riêng sửa ghi chú.
  @Patch(':id/comments')
  @RequireAnyPermission('customers:update', 'customers:update_comments')
  @ApiOperation({ summary: 'Sửa ghi chú khách hàng' })
  async updateComments(
    @Param('id') id: string,
    @Body() dto: UpdateCustomerCommentsDto,
    @Req() req: any,
  ) {
    return this.customersService.updateComments(
      +id,
      dto.comments,
      req.user?.id,
    );
  }

  // Ngừng hoạt động / kích hoạt. Quyền customers:delete hiển thị là
  // "Ngừng hoạt động" (khách hàng không bao giờ bị xóa thật).
  @Patch(':id/status')
  @RequirePermissions('customers:delete')
  @ApiOperation({ summary: 'Ngừng hoạt động / kích hoạt khách hàng' })
  async updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateCustomerStatusDto,
    @Req() req: any,
  ) {
    return this.customersService.updateStatus(+id, dto.isActive, req.user?.id);
  }

  @Delete(':id')
  @RequirePermissions('customers:delete')
  @ApiOperation({ summary: 'Xóa khách hàng' })
  remove(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.id;
    return this.customersService.remove(+id, userId);
  }
}
