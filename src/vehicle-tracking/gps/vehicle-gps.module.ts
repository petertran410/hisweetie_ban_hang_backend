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
  UnconfiguredVntrackLoginClient,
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
    // Luồng đăng nhập VN Track chưa bắt (P0) → luôn "chưa cấu hình"
    { provide: VNTRACK_LOGIN_CLIENT, useClass: UnconfiguredVntrackLoginClient },
    GpsRuntimeService,
    GpsPositionsService,
    GpsIngestorService,
    TrackingBranchAccess,
  ],
  exports: [GpsPositionsService],
})
export class VehicleGpsModule {}
