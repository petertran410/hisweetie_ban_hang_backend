import {
  Body,
  Controller,
  Delete,
  Param,
  ParseIntPipe,
  Post,
  Put,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../../auth/decorators/public.decorator';
import { CreateProductDto, UpdateProductDto } from '../../products/dto';
import { PublicApiAuthGuard } from '../core/public-api-auth.guard';
import {
  PublicApiClient,
  PublicApiClientContext,
  RequireScope,
} from '../core/public-api-context';
import { PublicApiExceptionFilter } from '../core/public-api-exception.filter';
import { Idempotent } from '../core/public-api-idempotency.interceptor';
import { PublicApiRateLimitGuard } from '../core/public-api-rate-limit.guard';
import {
  PublicAddressDto,
  PublicCreateCustomerDto,
  PublicCustomerGroupsDto,
  PublicUpdateAddressDto,
  PublicUpdateCustomerDto,
} from './dto/public-customer.dto';
import {
  PublicCancelDto,
  PublicCategoryDto,
  PublicCreateInvoiceDto,
  PublicCreateOrderDto,
  PublicCreatePaymentDto,
  PublicDeliveryUpdateDto,
  PublicUpdateCategoryDto,
  PublicUpdateInvoiceDto,
  PublicUpdateOrderDto,
} from './dto/public-sale.dto';
import { PublicApiWriteService } from './public-api-write.service';

/**
 * Ghi dữ liệu. Mọi route nhận `Idempotency-Key` (khuyến nghị bắt buộc với tạo
 * đơn/hóa đơn/thu tiền): gửi lại cùng khóa + cùng body → nhận lại phản hồi cũ.
 */
@Public()
@SkipThrottle({ default: true })
@UseFilters(PublicApiExceptionFilter)
@UseGuards(PublicApiAuthGuard, PublicApiRateLimitGuard)
@Idempotent()
@ApiTags('Ghi dữ liệu')
@ApiBearerAuth()
@ApiHeader({
  name: 'Idempotency-Key',
  required: false,
  description: 'Khóa duy nhất cho mỗi thao tác (khuyến nghị với tạo đơn/hóa đơn/thu tiền). Gửi lại cùng khóa + cùng body → nhận lại phản hồi cũ, không tạo trùng.',
})
@Controller('public/v1')
export class PublicApiWriteController {
  constructor(private readonly write: PublicApiWriteService) {}

  // ── Khách hàng ──
  @ApiOperation({ summary: 'Tạo khách hàng (customers:write)' })
  @Post('customers')
  @RequireScope('customers:write')
  createCustomer(
    @Body() dto: PublicCreateCustomerDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.createCustomer(dto, client);
  }

  @ApiOperation({ summary: 'Sửa khách hàng (customers:write)' })
  @Put('customers/:id')
  @RequireScope('customers:write')
  updateCustomer(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublicUpdateCustomerDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.updateCustomer(id, dto, client);
  }

  @ApiOperation({ summary: 'Ngừng hoạt động khách hàng (customers:write)' })
  @Post('customers/:id/deactivate')
  @RequireScope('customers:write')
  deactivateCustomer(
    @Param('id', ParseIntPipe) id: number,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.deactivateCustomer(id, client);
  }

  /** Giữ đường cũ `DELETE /customers/:id` (cũng chỉ ngừng hoạt động). */
  @ApiOperation({ summary: '[Cũ] Ngừng hoạt động khách hàng — dùng POST /customers/{id}/deactivate' })
  @Delete('customers/:id')
  @RequireScope('customers:write')
  deleteCustomer(
    @Param('id', ParseIntPipe) id: number,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.deactivateCustomer(id, client);
  }

  @ApiOperation({ summary: 'Đặt lại nhóm khách hàng (customers:write)' })
  @Put('customers/:id/groups')
  @RequireScope('customers:write')
  setCustomerGroups(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublicCustomerGroupsDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.setCustomerGroups(id, dto.groupIds, client);
  }

  @ApiOperation({ summary: 'Thêm địa chỉ giao hàng (customers:write)' })
  @Post('customers/:id/addresses')
  @RequireScope('customers:write')
  addCustomerAddress(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublicAddressDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.addCustomerAddress(id, dto, client);
  }

  @ApiOperation({ summary: 'Sửa địa chỉ giao hàng (customers:write)' })
  @Put('customers/:id/addresses/:addressId')
  @RequireScope('customers:write')
  updateCustomerAddress(
    @Param('id', ParseIntPipe) id: number,
    @Param('addressId', ParseIntPipe) addressId: number,
    @Body() dto: PublicUpdateAddressDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.updateCustomerAddress(id, addressId, dto, client);
  }

  @ApiOperation({ summary: 'Xóa địa chỉ giao hàng (customers:write)' })
  @Delete('customers/:id/addresses/:addressId')
  @RequireScope('customers:write')
  deleteCustomerAddress(
    @Param('id', ParseIntPipe) id: number,
    @Param('addressId', ParseIntPipe) addressId: number,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.deleteCustomerAddress(id, addressId, client);
  }

  // ── Sản phẩm & danh mục ──
  @ApiOperation({ summary: 'Tạo sản phẩm (products:write)' })
  @Post('products')
  @RequireScope('products:write')
  createProduct(
    @Body() dto: CreateProductDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.createProduct(dto, client);
  }

  @ApiOperation({ summary: 'Sửa sản phẩm (products:write)' })
  @Put('products/:id')
  @RequireScope('products:write')
  updateProduct(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateProductDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.updateProduct(id, dto, client);
  }

  @ApiOperation({ summary: 'Ngừng kinh doanh sản phẩm (products:write)' })
  @Post('products/:id/deactivate')
  @RequireScope('products:write')
  deactivateProduct(
    @Param('id', ParseIntPipe) id: number,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.deactivateProduct(id, client);
  }

  @ApiOperation({ summary: 'Tạo nhóm hàng (categories:write)' })
  @Post('categories')
  @RequireScope('categories:write')
  createCategory(
    @Body() dto: PublicCategoryDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.createCategory(dto, client);
  }

  @ApiOperation({ summary: 'Sửa nhóm hàng (categories:write)' })
  @Put('categories/:id')
  @RequireScope('categories:write')
  updateCategory(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublicUpdateCategoryDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.updateCategory(id, dto, client);
  }

  // ── Đơn hàng ──
  @ApiOperation({ summary: 'Tạo đơn đặt hàng — tìm/tạo khách theo SĐT, không áp KM POS (orders:write)' })
  @Post('orders')
  @RequireScope('orders:write')
  createOrder(
    @Body() dto: PublicCreateOrderDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.createOrder(dto, client);
  }

  @ApiOperation({ summary: 'Sửa đơn đặt hàng (orders:write)' })
  @Put('orders/:id')
  @RequireScope('orders:write')
  updateOrder(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublicUpdateOrderDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.updateOrder(id, dto, client);
  }

  @ApiOperation({ summary: 'Hủy đơn đặt hàng (orders:write)' })
  @Put('orders/:id/cancel')
  @RequireScope('orders:write')
  cancelOrder(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublicCancelDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.cancelOrder(id, dto, client);
  }

  @ApiOperation({ summary: 'Ghi nhận thanh toán cho đơn (payments:write)' })
  @Post('orders/:id/payments')
  @RequireScope('payments:write')
  createOrderPayment(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublicCreatePaymentDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.createOrderPayment(id, dto, client);
  }

  // ── Hóa đơn ──
  @ApiOperation({ summary: 'Tạo hóa đơn — trừ kho, ghi công nợ (invoices:write)' })
  @Post('invoices')
  @RequireScope('invoices:write')
  createInvoice(
    @Body() dto: PublicCreateInvoiceDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.createInvoice(dto, client);
  }

  @ApiOperation({ summary: 'Sửa hóa đơn chưa giao (invoices:write)' })
  @Put('invoices/:id')
  @RequireScope('invoices:write')
  updateInvoice(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublicUpdateInvoiceDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.updateInvoice(id, dto, client);
  }

  @ApiOperation({ summary: 'Hủy hóa đơn (invoices:write)' })
  @Put('invoices/:id/cancel')
  @RequireScope('invoices:write')
  cancelInvoice(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublicCancelDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.cancelInvoice(id, dto, client);
  }

  @ApiOperation({ summary: 'Ghi nhận thanh toán cho hóa đơn (payments:write)' })
  @Post('invoices/:id/payments')
  @RequireScope('payments:write')
  createInvoicePayment(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublicCreatePaymentDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.createInvoicePayment(id, dto, client);
  }

  @ApiOperation({ summary: 'Cập nhật giao hàng: trạng thái, mã vận đơn, phí ship (deliveries:write)' })
  @Put('invoices/:id/delivery')
  @RequireScope('deliveries:write')
  updateInvoiceDelivery(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublicDeliveryUpdateDto,
    @PublicApiClient() client: PublicApiClientContext,
  ) {
    return this.write.updateInvoiceDelivery(id, dto, client);
  }
}
