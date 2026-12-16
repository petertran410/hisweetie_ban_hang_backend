import {
  Controller,
  Get,
  Put,
  Param,
  Body,
  Query,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { InventoriesService } from './inventories.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import { UpdateInventoryDto } from './dto';
import { RequirePermissions } from 'src/auth/decorators/permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

@ApiTags('Inventories')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('inventories')
export class InventoriesController {
  constructor(private inventoriesService: InventoriesService) {}

  @Get('by-branch')
  @RequirePermissions('inventory:view')
  @ApiOperation({ summary: 'Get inventory by branch' })
  getInventoryByBranch(
    @Query('branchId') branchId: string,
    @Query('productIds') productIds?: string,
  ) {
    const productIdArray = productIds
      ? productIds.split(',').map((id) => parseInt(id))
      : undefined;
    return this.inventoriesService.getInventoryByBranch(
      parseInt(branchId),
      productIdArray,
    );
  }

  /**
   * Tồn kho cho giỏ hàng màn Bán hàng (dòng "Tồn | … | Tồn KM").
   * Chỉ cần đăng nhập, KHÔNG đòi inventory:view: đây là số để xem khi bán;
   * quyền Kho chỉ chặn vào trang Kho. Chỉ trả số lượng (không giá vốn).
   * Cùng cách với products/pos-condition-summary-batch.
   */
  @Get('pos-by-branch')
  @ApiOperation({ summary: 'POS cart: on-hand quantities by branch (no cost)' })
  getPosInventoryByBranch(
    @Query('branchId') branchId: string,
    @Query('productIds') productIds?: string,
  ) {
    const branch = Number(branchId);
    if (!Number.isInteger(branch) || branch <= 0) {
      throw new BadRequestException('branchId không hợp lệ');
    }
    const ids = (productIds || '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    return this.inventoriesService.getPosInventoryByBranch(branch, ids);
  }

  @Get('product/:productId/branches')
  @RequirePermissions('inventory:view')
  @ApiOperation({ summary: 'Get product inventory across all branches' })
  getProductInventoryAcrossBranches(@Query('productId') productId: string) {
    return this.inventoriesService.getProductInventoryAcrossBranches(
      parseInt(productId),
    );
  }

  @Put(':productId/:branchId/condition')
  @RequirePermissions('inventory:update')
  @ApiOperation({
    summary: 'Update damaged/near-expiry quantity for a product at a branch',
  })
  async updateProductCondition(
    @Param('productId') productId: string,
    @Param('branchId') branchId: string,
    @Body() dto: UpdateInventoryDto,
    @CurrentUser() user: any,
  ) {
    try {
      return await this.inventoriesService.updateProductCondition(
        parseInt(productId),
        parseInt(branchId),
        {
          damagedQuantity: dto.damagedQuantity,
          nearExpiryQuantity: dto.nearExpiryQuantity,
        },
        user?.id,
      );
    } catch (error: any) {
      throw new BadRequestException(error.message);
    }
  }
}
