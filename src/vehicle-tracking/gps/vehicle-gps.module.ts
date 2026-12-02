import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../../audit-logs/audit-logs.module';
import { AuthModule } from '../../auth/auth.module';
import { TrackingBranchAccess } from '../tracking-branch-access.service';
import { TripTrackerModule } from '../tracker/trip-tracker.module';
import { GpsIngestorService } from './gps-ingestor.service';
import { GpsPositionsService } from './gps-positions.service';
import { GpsRuntimeService } from './gps-runtime.service';
import { VehicleTrackingController } from './vehicle-tracking.controller';
import {
  HttpVntrackLoginClient,
  VNTRACK_LOGIN_CLIENT,
} from './vntrack-login.client';
import { VntrackSessionSource } from './vntrack-session.source';
import { VEHICLE_POSITION_SOURCE } from './vntrack.types';

/** Nguồn GPS VN Track: poll, token, leader lease, vị trí realtime (plan v3.1 §2) */
@Module({
  imports: [TripTrackerModule, AuditLogsModule, AuthModule],
  controllers: [VehicleTrackingController],
  providers: [
    VntrackSessionSource,
    { provide: VEHICLE_POSITION_SOURCE, useExisting: VntrackSessionSource },
    // Đăng nhập VN Track bằng HTTP; thiếu VNTRACK_ACCOUNT / VNTRACK_PASSWORD → "chưa cấu hình" (dán token tay)
    {
      provide: VNTRACK_LOGIN_CLIENT,
      useFactory: () => new HttpVntrackLoginClient(),
    },
    GpsRuntimeService,
    GpsPositionsService,
    GpsIngestorService,
    TrackingBranchAccess,
  ],
  exports: [GpsPositionsService],
})
export class VehicleGpsModule {}
