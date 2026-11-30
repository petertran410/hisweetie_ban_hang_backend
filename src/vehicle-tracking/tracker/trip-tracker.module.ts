import { Module } from '@nestjs/common';
import { TripPlanningModule } from '../planning/trip-planning.module';
import { PeakCalibrationService } from './peak-calibration.service';
import { TripTrackerService } from './trip-tracker.service';

/** Theo dõi chuyến theo GPS, sự kiện dashboard, hiệu chỉnh hệ số giờ (plan v3.1 §5, §4.6) */
@Module({
  imports: [TripPlanningModule],
  providers: [TripTrackerService, PeakCalibrationService],
  exports: [TripTrackerService],
})
export class TripTrackerModule {}
