import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { isCoreArea } from '../planning/area';
import { loadPeakFactors } from '../planning/travel-time.provider';
import type { StopKind, StopStatus } from '../vehicle-tracking.types';
import {
  buildLegSamples,
  calibratePeakFactors,
  PEAK_CALIBRATION_DAYS,
  type LegSample,
  type LegStop,
  type PeakArea,
} from './peak-calibration';
import { runExclusive, LOCK_TTL_LONG } from '../../redis/redis.service';

/** Khu vực chặng theo điểm đi — cùng cách planner tính ETA (isCoreArea theo toạ độ) */
export const legAreaOf = (from: LegStop): PeakArea =>
  isCoreArea({ lat: from.lat, lng: from.lng }) ? 'core' : 'outer';

/**
 * Hiệu chỉnh hệ số giờ cao điểm hằng tuần từ chặng thực tế 4 tuần gần nhất (plan v3.1 §4.6)
 * → vehicle_tracking_runtime.peak_factors (cùng shape DEFAULT_PEAK_FACTORS). Chỉ chạy khi
 * VEHICLE_TRACKING_ENABLED=true.
 */
@Injectable()
export class PeakCalibrationService {
  private readonly logger = new Logger(PeakCalibrationService.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron('0 3 * * 1', { timeZone: 'Asia/Ho_Chi_Minh' })
  weeklyScheduled() {
    return runExclusive('vehicle-peak-calibration', LOCK_TTL_LONG, () =>
      this.weekly(),
    );
  }

  async weekly() {
    if (process.env.VEHICLE_TRACKING_ENABLED !== 'true') return;
    try {
      await this.calibrate(new Date());
    } catch (error) {
      this.logger.warn(
        `Hiệu chỉnh hệ số giờ lỗi: ${(error as Error).message ?? error}`,
      );
    }
  }

  async calibrate(now: Date) {
    const since = new Date(now.getTime() - PEAK_CALIBRATION_DAYS * 86_400_000);
    const [runtime, trips] = await Promise.all([
      this.prisma.vehicleTrackingRuntime.findUnique({
        where: { id: 1 },
        select: { peakFactors: true },
      }),
      this.prisma.deliveryTrip.findMany({
        where: {
          status: { in: ['running', 'done'] },
          actualDepartAt: { gte: since },
        },
        select: {
          stops: {
            select: {
              seq: true,
              kind: true,
              status: true,
              flag: true,
              lat: true,
              lng: true,
              legDurationS: true,
              actualArriveAt: true,
              actualDepartAt: true,
            },
          },
        },
      }),
    ]);
    const current = loadPeakFactors(runtime?.peakFactors);
    const samples: LegSample[] = trips.flatMap((t) =>
      buildLegSamples(
        t.stops.map((s) => ({
          ...s,
          kind: s.kind as StopKind,
          status: s.status as StopStatus,
        })),
        legAreaOf,
      ),
    );
    const { factors, cells } = calibratePeakFactors(samples, current);
    const peakFactors = factors as unknown as Prisma.InputJsonValue;
    await this.prisma.vehicleTrackingRuntime.upsert({
      where: { id: 1 },
      create: { id: 1, peakFactors },
      update: { peakFactors },
    });
    this.logger.log(
      `Hệ số giờ: ${samples.length} chặng; ` +
        cells
          .map(
            (c) =>
              `${c.from}-${c.to} ${c.area} n=${c.samples}${c.applied ? ` → ${c.ratio?.toFixed(2)}` : ''}`,
          )
          .join(', '),
    );
    return { factors, cells, samples: samples.length };
  }
}
