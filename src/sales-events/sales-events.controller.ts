import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  RequireAnyPermission,
  RequirePermissions,
} from '../auth/decorators/permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { SalesEventsService } from './sales-events.service';
import {
  ActiveSalesEventQueryDto,
  CreateSalesEventDto,
  SalesEventStockQueryDto,
  InvoiceOptionsQueryDto,
  TransferOptionsQueryDto,
  UpdateSalesEventDto,
} from './dto';

@ApiTags('Sales Events')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('sales-events')
export class SalesEventsController {
  constructor(private service: SalesEventsService) {}

  @Get()
  @RequirePermissions('settings:update')
  findAll() {
    return this.service.findAll();
  }

  @Get('transfer-options')
  @RequirePermissions('settings:update')
  transferOptions(@Query() query: TransferOptionsQueryDto) {
    return this.service.transferOptions(query.branchId);
  }

  /** Tìm hóa đơn chưa hủy theo mã để làm hàng nguồn của sự kiện. */
  @Get('invoice-options')
  @RequirePermissions('settings:update')
  invoiceOptions(@Query() query: InvoiceOptionsQueryDto) {
    return this.service.invoiceOptions(query.search);
  }

  /** Trang bán hàng: sự kiện đang bật của (khách, chi nhánh). */
  @Get('active')
  @RequireAnyPermission('orders:view', 'invoices:view', 'settings:update')
  findActive(@Query() query: ActiveSalesEventQueryDto) {
    return this.service.findActive(query.customerId, query.branchId);
  }

  @Get(':id/stock')
  @RequireAnyPermission('orders:view', 'invoices:view', 'settings:update')
  getStock(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: SalesEventStockQueryDto,
  ) {
    return this.service.getStock(id, query);
  }

  @Post()
  @RequirePermissions('settings:update')
  create(
    @Body() dto: CreateSalesEventDto,
    @CurrentUser() user: { id: number },
  ) {
    return this.service.create(dto, user.id);
  }

  @Put(':id')
  @RequirePermissions('settings:update')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSalesEventDto,
  ) {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  @RequirePermissions('settings:update')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.service.remove(id);
  }
}
