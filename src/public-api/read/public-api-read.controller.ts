import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { PUBLIC_READ_RESOURCES } from '../core/public-api-scopes';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../../auth/decorators/public.decorator';
import { PublicApiAuthGuard } from '../core/public-api-auth.guard';
import {
  PublicApiClient,
  PublicApiClientContext,
  RequireScope,
} from '../core/public-api-context';
import { PublicApiExceptionFilter } from '../core/public-api-exception.filter';
import { PublicApiRateLimitGuard } from '../core/public-api-rate-limit.guard';
import { PublicApiListQueryDto } from '../dto/public-api-list-query.dto';
import { PublicCustomerLedgerQueryDto } from '../dto/public-customer-ledger-query.dto';
import { PublicPriceQueryDto } from '../dto/public-price-query.dto';
import { PublicApiReadService } from './public-api-read.service';

/**
 * Đọc dữ liệu. Route cố định khai báo trước route động `:resource`; controller
 * này phải đăng ký SAU controller ghi/webhook trong module để `GET /webhooks`
 * không bị `:resource` bắt mất.
 */
@Public()
// Hạn mức đếm theo client ở PublicApiRateLimitGuard; bucket IP của throttler
// toàn cục không nhận ra token Public API nên bỏ qua ở đây.
@SkipThrottle({ default: true })
@UseFilters(PublicApiExceptionFilter)
@UseGuards(PublicApiAuthGuard, PublicApiRateLimitGuard)
@ApiTags('Đọc dữ liệu')
@ApiBearerAuth()
@Controller('public/v1')
export class PublicApiReadController {
  constructor(private readonly read: PublicApiReadService) {}

  @ApiOperation({ summary: 'Giá bán đã áp bảng giá theo chi nhánh/khách (products:read)' })
  @Get('prices')
  @RequireScope('products:read')
  prices(
    @Query() query: PublicPriceQueryDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.read.getPrices(query, client);
  }

  @ApiOperation({ summary: 'Địa chỉ giao hàng của khách (customers:read)' })
  @Get('customers/:id/addresses')
  @RequireScope('customers:read')
  customerAddresses(
    @Param('id', ParseIntPipe) id: number,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.read.listCustomerAddresses(id, client);
  }

  @ApiOperation({ summary: 'Nhóm khách hàng của khách (customers:read)' })
  @Get('customers/:id/groups')
  @RequireScope('customers:read')
  customerGroups(
    @Param('id', ParseIntPipe) id: number,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.read.listCustomerGroupMemberships(id, client);
  }

  @ApiOperation({ summary: 'Sổ công nợ khách hàng (customer-ledger:read)' })
  @Get('customers/:id/ledger')
  @RequireScope('customer-ledger:read')
  customerLedger(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: PublicCustomerLedgerQueryDto,
  ) {
    return this.read.getCustomerLedger(id, query);
  }

  @ApiOperation({ summary: 'Thanh toán của đơn đặt hàng (orders:read)' })
  @Get('orders/:id/payments')
  @RequireScope('orders:read')
  orderPayments(
    @Param('id', ParseIntPipe) id: number,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.read.listPayments('orders', id, client);
  }

  @ApiOperation({ summary: 'Thanh toán của hóa đơn (invoices:read)' })
  @Get('invoices/:id/payments')
  @RequireScope('invoices:read')
  invoicePayments(
    @Param('id', ParseIntPipe) id: number,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.read.listPayments('invoices', id, client);
  }

  @ApiOperation({ summary: 'Thông tin giao hàng của đơn (orders:read)' })
  @Get('orders/:id/delivery')
  @RequireScope('orders:read')
  orderDelivery(
    @Param('id', ParseIntPipe) id: number,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.read.getDelivery('orders', id, client);
  }

  @ApiOperation({ summary: 'Thông tin giao hàng của hóa đơn (invoices:read)' })
  @Get('invoices/:id/delivery')
  @RequireScope('invoices:read')
  invoiceDelivery(
    @Param('id', ParseIntPipe) id: number,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.read.getDelivery('invoices', id, client);
  }

  // ── Route động: mọi resource trong registry ───────────────────────────────

  @ApiOperation({ summary: 'Danh sách theo resource — phân trang offset hoặc cursor (<resource>:read)' })
  @Get(':resource')
  @ApiParam({ name: 'resource', enum: PUBLIC_READ_RESOURCES })
  @RequireScope({ resourceParam: 'resource' })
  list(
    @Param('resource') resource: string,
    @Query() query: PublicApiListQueryDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.read.list(resource, query, client);
  }

  @ApiOperation({ summary: 'Chi tiết theo mã chứng từ/sản phẩm/khách (<resource>:read)' })
  @Get(':resource/code/:code')
  @ApiParam({ name: 'resource', enum: PUBLIC_READ_RESOURCES })
  @RequireScope({ resourceParam: 'resource' })
  getByCode(
    @Param('resource') resource: string,
    @Param('code') code: string,
    @Query('include') include: string | undefined,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.read.getByCode(resource, code, include, client);
  }

  @ApiOperation({ summary: 'Chi tiết theo id (<resource>:read)' })
  @Get(':resource/:id')
  @ApiParam({ name: 'resource', enum: PUBLIC_READ_RESOURCES })
  @RequireScope({ resourceParam: 'resource' })
  get(
    @Param('resource') resource: string,
    @Param('id', ParseIntPipe) id: number,
    @Query('include') include: string | undefined,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.read.get(resource, id, include, client);
  }
}
