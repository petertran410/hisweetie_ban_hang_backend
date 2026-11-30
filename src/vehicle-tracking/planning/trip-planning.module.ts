import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../../audit-logs/audit-logs.module';
import { AuthModule } from '../../auth/auth.module';
import { TrackingBranchAccess } from '../tracking-branch-access.service';
import { CustomerGeocoder } from './customer-geocoder';
import { DeliveryTripsController } from './delivery-trips.controller';
import { DeliveryTripsService } from './delivery-trips.service';
import { TrackAsiaRoutingClient } from './trackasia-routing.client';
import { TripPlannerService } from './trip-planner.service';

/** Lập chuyến từ phiếu loading, routing TrackAsia, ETA (plan v3.1 §4) */
@Module({
  imports: [AuditLogsModule, AuthModule],
  controllers: [DeliveryTripsController],
  providers: [
    TripPlannerService,
    TrackAsiaRoutingClient,
    CustomerGeocoder,
    DeliveryTripsService,
    TrackingBranchAccess,
  ],
  exports: [TripPlannerService],
})
export class TripPlanningModule {}
