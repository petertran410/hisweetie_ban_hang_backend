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
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { CarriersService } from './carriers.service';
import { CarrierDto, CarrierQueryDto } from './dto/carrier.dto';

type AuthedRequest = { user?: { id?: number } };

/** Chành xe (menu Khách hàng): dùng chung quyền khách hàng. */
@Controller('carriers')
export class CarriersController {
  constructor(private readonly carriers: CarriersService) {}

  @Get()
  @RequirePermissions('customers:view')
  findAll(@Query() q: CarrierQueryDto) {
    return this.carriers.findAll(q);
  }

  @Post('geocode-missing')
  @RequirePermissions('customers:update')
  geocodeMissing() {
    return this.carriers.geocodeMissing();
  }

  @Get(':id')
  @RequirePermissions('customers:view')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.carriers.findOne(id);
  }

  @Post()
  @RequirePermissions('customers:create')
  create(@Body() dto: CarrierDto, @Req() req: AuthedRequest) {
    return this.carriers.create(dto, req.user?.id);
  }

  @Put(':id')
  @RequirePermissions('customers:update')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CarrierDto,
    @Req() req: AuthedRequest,
  ) {
    return this.carriers.update(id, dto, req.user?.id);
  }

  @Delete(':id')
  @RequirePermissions('customers:delete')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.carriers.remove(id);
  }
}
