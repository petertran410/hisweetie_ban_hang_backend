import { Inject, Injectable } from '@nestjs/common';
import { Prisma, VehicleTrackingRuntime } from '@prisma/client';
import { hostname } from 'os';
import { PrismaService } from '../../prisma/prisma.service';
import { GPS_LEASE_MS } from '../vehicle-tracking.constants';
import {
  gpsConfig,
  loginsTodayOf,
  nextRefreshSlot,
  readStoredTree,
  StoredCustomerNode,
} from './gps-policy';
import {
  VNTRACK_LOGIN_CLIENT,
  VntrackLoginClient,
} from './vntrack-login.client';
import {
  decryptVntrackToken,
  encryptVntrackToken,
} from './vntrack-secret.util';

export type TokenSource = 'manual' | 'login';

const RUNTIME_ID = 1;

/**
 * Dòng điều khiển vehicle_tracking_runtime (id=1): leader lease, token VN Track (mã hoá vntrack-secret.util),
 * bộ đếm login, trạng thái poll. Dùng chung mọi instance.
 */
@Injectable()
export class GpsRuntimeService {
  /** Định danh instance cho leader lease */
  readonly instanceId = `${hostname()}:${process.pid}`.slice(0, 128);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(VNTRACK_LOGIN_CLIENT) private readonly login: VntrackLoginClient,
  ) {}

  /** Đọc dòng runtime, thiếu thì tạo */
  async runtime(): Promise<VehicleTrackingRuntime> {
    return this.prisma.vehicleTrackingRuntime.upsert({
      where: { id: RUNTIME_ID },
      create: { id: RUNTIME_ID },
      update: {},
    });
  }

  /**
   * Giành / gia hạn lease leader bằng UPDATE có điều kiện (không dùng advisory lock — Prisma pool):
   * chỉ thành công khi lease đã hết hạn hoặc chính mình đang giữ.
   */
  async acquireLease(now = new Date()): Promise<boolean> {
    const until = new Date(now.getTime() + GPS_LEASE_MS);
    const count = await this.prisma.$executeRaw`
      UPDATE vehicle_tracking_runtime
      SET leader = ${this.instanceId}, lease_until = ${until}::timestamptz
      WHERE id = ${RUNTIME_ID}
        AND (lease_until IS NULL OR lease_until < ${now}::timestamptz OR leader = ${this.instanceId})`;
    return count > 0;
  }

  /** Token đang dùng (đã giải mã); không có / không giải mã được → null */
  tokenOf(rt: Pick<VehicleTrackingRuntime, 'tokenEnc'>): string | null {
    if (!rt.tokenEnc) return null;
    return decryptVntrackToken(rt.tokenEnc) || null;
  }

  /** Lưu token mới (mã hoá); thiếu khoá mã hoá → ném lỗi */
  async saveToken(token: string, source: TokenSource, userId?: number) {
    const tokenEnc = encryptVntrackToken(token);
    await this.runtime();
    return this.prisma.vehicleTrackingRuntime.update({
      where: { id: RUNTIME_ID },
      data: {
        tokenEnc,
        tokenSource: source,
        tokenAt: new Date(),
        consecutiveFailures: 0,
        lastError: null,
        // Làm mới cây tài khoản ở lượt poll kế tiếp
        customerTreeAt: null,
        ...(userId ? { updatedBy: userId } : {}),
      },
    });
  }

  async update(data: Prisma.VehicleTrackingRuntimeUpdateInput) {
    await this.runtime();
    return this.prisma.vehicleTrackingRuntime.update({
      where: { id: RUNTIME_ID },
      data,
    });
  }

  async saveTree(nodes: StoredCustomerNode[], at = new Date()) {
    return this.update({
      customerTree: nodes as unknown as Prisma.InputJsonValue,
      customerTreeAt: at,
    });
  }

  get loginConfigured() {
    return this.login.configured;
  }

  /** TrackingRuntimeStatus (hợp đồng FE lib/types/vehicleTracking.ts) */
  async status(now = new Date()) {
    const [rt, trackedVehicles] = await Promise.all([
      this.runtime(),
      this.prisma.vehicle.count({
        where: { gpsImei: { not: null }, isActive: true },
      }),
    ]);
    const cfg = gpsConfig();
    return {
      enabled: cfg.enabled,
      paused: rt.paused,
      leader: rt.leader,
      leaderAlive: !!rt.leaseUntil && rt.leaseUntil > now,
      tokenSource: (rt.tokenEnc ? rt.tokenSource : null) as TokenSource | null,
      tokenAt: rt.tokenEnc && rt.tokenAt ? rt.tokenAt.toISOString() : null,
      loginConfigured: this.login.configured,
      /** Mốc làm mới token định kỳ kế tiếp (06:00 / 20:00 giờ VN); null khi chưa cấu hình đăng nhập */
      nextRefreshAt: this.login.configured
        ? nextRefreshSlot(now).toISOString()
        : null,
      lastPollAt: rt.lastPollAt?.toISOString() ?? null,
      lastOkAt: rt.lastOkAt?.toISOString() ?? null,
      consecutiveFailures: rt.consecutiveFailures,
      lastError: rt.lastError,
      lastLoginAt: rt.lastLoginAt?.toISOString() ?? null,
      loginsToday: loginsTodayOf(rt, now),
      maxLoginsPerDay: cfg.maxLoginsPerDay,
      trackedVehicles,
      customerTree: readStoredTree(rt.customerTree).map((n) => ({
        customerId: n.customerId,
        name: n.name,
        deviceCount: n.deviceCount,
      })),
    };
  }
}
