import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../../auth/decorators/permissions.decorator';
import {
  type BranchUser,
  TrackingBranchAccess,
} from '../tracking-branch-access.service';
import { type Actor, DeliveryTripsService } from './delivery-trips.service';
import {
  DeliveryTripQueryDto,
  ForceCompleteTripDto,
  MissingCarriersQueryDto,
  ReorderStopsDto,
  SkipStopDto,
  StopCarrierDto,
  StopLocationDto,
} from './dto/delivery-trip.dto';

const VIEW = 'vehicle_tracking:view';
const MANAGE = 'vehicle_tracking:manage';
const FORCE_COMPLETE = 'vehicle_tracking:force_complete';
type User = NonNullable<Actor> & BranchUser;

/**
 * Chuyến giao hàng (trang /don-hang/tracking → tab Chuyến), plan v3.1 §4. Quyền kiểm tra tại chi nhánh của
 * dữ liệu (query branchId / chuyến), không chỉ header x-branch-id.
 */
@Controller('delivery-trips')
export class DeliveryTripsController {
  constructor(
    private readonly trips: DeliveryTripsService,
    private readonly access: TrackingBranchAccess,
  ) {}

  @Get()
  @RequirePermissions(VIEW)
  async list(@Query() q: DeliveryTripQueryDto, @CurrentUser() user: User) {
    await this.access.assert(user, q.branchId, VIEW);
    return this.trips.list(q);
  }

  @Get('missing-carriers')
  @RequirePermissions(VIEW)
  async missingCarriers(
    @Query() q: MissingCarriersQueryDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assert(user, q.branchId, VIEW);
    return this.trips.missingCarriers(q.branchId);
  }

  @Get(':id')
  @RequirePermissions(VIEW)
  async detail(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: User,
  ) {
    await this.access.assert(user, await this.trips.tripBranch(id), VIEW);
    return this.trips.detail(id);
  }

  @Post(':id/replan')
  @RequirePermissions(MANAGE)
  async replan(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: User,
  ) {
    await this.access.assert(user, await this.trips.tripBranch(id), MANAGE);
    return this.trips.replan(id, user);
  }

  @Post(':id/force-complete')
  @RequirePermissions(FORCE_COMPLETE)
  async forceComplete(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ForceCompleteTripDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assert(
      user,
      await this.trips.tripBranch(id),
      FORCE_COMPLETE,
    );
    return this.trips.forceComplete(id, dto.note?.trim(), user);
  }

  @Post(':id/reorder')
  @RequirePermissions(MANAGE)
  async reorder(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReorderStopsDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assert(user, await this.trips.tripBranch(id), MANAGE);
    return this.trips.reorder(id, dto.stopIds, user);
  }

  @Patch('stops/:stopId/location')
  @RequirePermissions(MANAGE)
  async updateStopLocation(
    @Param('stopId', ParseIntPipe) stopId: number,
    @Body() dto: StopLocationDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assert(user, await this.trips.stopBranch(stopId), MANAGE);
    return this.trips.updateStopLocation(stopId, dto, user);
  }

  @Post('stops/:stopId/skip')
  @RequirePermissions(MANAGE)
  async skipStop(
    @Param('stopId', ParseIntPipe) stopId: number,
    @Body() dto: SkipStopDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assert(user, await this.trips.stopBranch(stopId), MANAGE);
    return this.trips.skipStop(stopId, dto.skipped, user);
  }

  @Post('stops/:stopId/carrier')
  @RequirePermissions(MANAGE)
  async assignStopCarrier(
    @Param('stopId', ParseIntPipe) stopId: number,
    @Body() dto: StopCarrierDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assert(user, await this.trips.stopBranch(stopId), MANAGE);
    return this.trips.assignStopCarrier(stopId, dto.carrierId, user);
  }
}
