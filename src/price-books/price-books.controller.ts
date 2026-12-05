import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Header,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { PriceBooksService } from './price-books.service';
import {
  CreatePriceBookDto,
  UpdatePriceBookDto,
  PriceBookQueryDto,
  ApplicablePriceBooksDto,
  ProductPriceDto,
  ProductsWithPricesQueryDto,
  LogCustomerSwitchDto,
} from './dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { requestHasPermission } from '../auth/request-permissions';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';

@ApiTags('Price Books')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('price-books')
export class PriceBooksController {
  constructor(private priceBooksService: PriceBooksService) {}

  @Get()
  @RequirePermissions('price_books:view')
  @ApiOperation({ summary: 'Get all price books' })
  findAll(@Query() query: PriceBookQueryDto) {
    return this.priceBooksService.findAll(query);
  }

  @Get('applicable')
  @RequirePermissions('price_books:view')
  @ApiOperation({ summary: 'Get applicable price books for context' })
  getApplicablePriceBooks(@Query() params: ApplicablePriceBooksDto) {
    return this.priceBooksService.getApplicablePriceBooks(params);
  }

  @Get('product-price')
  @RequirePermissions('price_books:view')
  @ApiOperation({ summary: 'Get price for a product from price books' })
  getPriceForProduct(@Query() params: ProductPriceDto) {
    return this.priceBooksService.getPriceForProduct(params);
  }

  @Get('export')
  @RequirePermissions('price_books:export')
  @ApiOperation({
    summary: 'Export products and selected price books to Excel',
  })
  async exportProductsWithPrices(
    @Query() query: ProductsWithPricesQueryDto,
    @Res() res: Response,
    @Req() req: any,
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
      `attachment; filename=BangGia_${timestamp}.xlsx`,
    );

    // Thiếu quyền xem giá vốn → file không có cột giá vốn.
    await this.priceBooksService.exportProductsWithMultiplePrices(
      query,
      res,
      requestHasPermission(req, 'products:view_cost_price'),
    );
  }

  @Get('products-with-prices')
  @RequirePermissions('price_books:view')
  @ApiOperation({ summary: 'Get all products with multiple price book prices' })
  @Header('Cache-Control', 'no-cache, no-store, must-revalidate')
  @Header('Pragma', 'no-cache')
  @Header('Expires', '0')
  async getProductsWithPrices(
    @Query() query: ProductsWithPricesQueryDto,
    @Req() req: any,
  ) {
    const result = await this.priceBooksService.getProductsWithMultiplePrices(
      query.priceBookIds,
      query.search,
      query.categoryIds,
      query.branchId,
      query.page,
      query.limit,
      {
        parentName: query.parentName,
        middleName: query.middleName,
        childName: query.childName,
        parentNames: query.parentNames,
        middleNames: query.middleNames,
        childNames: query.childNames,
        tradeMarkIds: query.tradeMarkIds,
        stockStatus: query.stockStatus,
      },
    );
    if (requestHasPermission(req, 'products:view_cost_price')) return result;
    // Thiếu quyền xem giá vốn → bỏ cost khỏi inventories (giống stripProduct
    // bên products.controller). Strip ở controller vì export dùng chung
    // service và vẫn cần cost khi user có quyền.
    return {
      ...result,
      data: result.data.map((product) => ({
        ...product,
        inventories: (
          product.inventories as Array<Record<string, unknown>>
        ).map((inv) => ({ ...inv, cost: undefined })),
      })),
    };
  }

  @Get(':id')
  @RequirePermissions('price_books:view')
  @ApiOperation({ summary: 'Get price book by ID' })
  findOne(@Param('id') id: string) {
    return this.priceBooksService.findOne(+id);
  }

  @Get(':id/products')
  @RequirePermissions('price_books:view')
  @ApiOperation({ summary: 'Get products in price book' })
  getProductsByPriceBook(
    @Param('id') id: string,
    @Query('search') search?: string,
  ) {
    return this.priceBooksService.getProductsByPriceBook(+id, search);
  }

  @Post()
  @RequirePermissions('price_books:create')
  @ApiOperation({ summary: 'Create new price book' })
  async create(@Body() dto: CreatePriceBookDto, @Req() req: any) {
    const result = await this.priceBooksService.create(dto, req.user?.id);
    return result;
  }

  // POS: ghi Lịch sử khi người dùng xác nhận chuyển khách sang bảng giá
  // khách không thuộc. Cùng quyền với việc lấy danh sách bảng giá ở POS.
  @Post('customer-switch-log')
  @RequirePermissions('price_books:view')
  @ApiOperation({ summary: 'Log switching a customer to another price book' })
  logCustomerSwitch(
    @Body() dto: LogCustomerSwitchDto,
    @Req() req: { user: { id: number } },
  ) {
    return this.priceBooksService.logCustomerSwitch(dto, req.user.id);
  }

  @Post(':id/products')
  @RequirePermissions('price_books:update')
  @ApiOperation({ summary: 'Add products to price book' })
  addProducts(
    @Param('id') id: string,
    @Body() body: { products: { productId: number; price: number }[] },
    @Req() req: any,
  ) {
    return this.priceBooksService.addProductsToPriceBook(
      +id,
      body.products,
      req.user?.id,
    );
  }

  @Put(':id')
  @RequirePermissions('price_books:update')
  @ApiOperation({ summary: 'Update price book' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdatePriceBookDto,
    @Req() req: any,
  ) {
    return this.priceBooksService.update(+id, dto, req.user?.id);
  }

  @Put(':id/products/:productId')
  @RequirePermissions('price_books:update')
  @ApiOperation({ summary: 'Update product price in price book' })
  updateProductPrice(
    @Param('id') id: string,
    @Param('productId') productId: string,
    @Body() body: { price: number },
    @Req() req: any,
  ) {
    return this.priceBooksService.updateProductPrice(
      +id,
      +productId,
      body.price,
      req.user?.id,
    );
  }

  @Delete(':id')
  @RequirePermissions('price_books:delete')
  @ApiOperation({ summary: 'Delete price book' })
  remove(@Param('id') id: string, @Req() req: any) {
    return this.priceBooksService.remove(+id, req.user?.id);
  }

  @Delete(':id/products')
  @RequirePermissions('price_books:update')
  @ApiOperation({ summary: 'Remove products from price book' })
  removeProducts(
    @Param('id') id: string,
    @Body() body: { productIds: number[] },
    @Req() req: any,
  ) {
    return this.priceBooksService.removeProductsFromPriceBook(
      +id,
      body.productIds,
      req.user?.id,
    );
  }
}
