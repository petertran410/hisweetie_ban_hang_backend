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
  Req,
} from '@nestjs/common';
import {
  RequireAnyPermission,
  RequirePermissions,
} from '../auth/decorators/permissions.decorator';
import { CarriersService } from './carriers.service';
import { CarrierDto, CarrierQueryDto } from './dto/carrier.dto';

type AuthedRequest = { user?: { id?: number } };

/**
 * Chành xe (menu Khách hàng): quyền riêng `carriers:*`. Xem danh sách / chi tiết thì `customers:view` cũng được —
 * ô chọn chành ở form khách, hoá đơn, đơn hàng, ký gửi, loading dùng chung API này.
 */
@Controller('carriers')
export class CarriersController {
  constructor(private readonly carriers: CarriersService) {}

  @Get()
  @RequireAnyPermission('carriers:view', 'customers:view')
  findAll(@Query() q: CarrierQueryDto) {
    return this.carriers.findAll(q);
  }

  @Post('geocode-missing')
  @RequirePermissions('carriers:update')
  geocodeMissing() {
    return this.carriers.geocodeMissing();
  }

  @Get(':id')
  @RequireAnyPermission('carriers:view', 'customers:view')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.carriers.findOne(id);
  }

  @Post()
  @RequirePermissions('carriers:create')
  create(@Body() dto: CarrierDto, @Req() req: AuthedRequest) {
    return this.carriers.create(dto, req.user?.id);
  }

  @Put(':id')
  @RequirePermissions('carriers:update')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CarrierDto,
    @Req() req: AuthedRequest,
  ) {
    return this.carriers.update(id, dto, req.user?.id);
  }

  @Delete(':id')
  @RequirePermissions('carriers:delete')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.carriers.remove(id);
  }
}
