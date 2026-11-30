import { Module } from '@nestjs/common';
import { VehicleGpsModule } from './gps/vehicle-gps.module';
import { TripPlanningModule } from './planning/trip-planning.module';
import { TripTrackerModule } from './tracker/trip-tracker.module';

/** Module Tracking — giám sát hành trình xe (plan v3.1, /don-hang/tracking) */
@Module({
  imports: [VehicleGpsModule, TripPlanningModule, TripTrackerModule],
})
export class VehicleTrackingModule {}
