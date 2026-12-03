import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, Interval } from '@nestjs/schedule';
import { Prisma, VehicleTrackingRuntime } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeService } from '../../realtime/realtime.service';
import { TripTrackerService } from '../tracker/trip-tracker.service';
import {
  GPS_BACKFILL_LIVE_MAX_DEVICES,
  GPS_BACKFILL_LIVE_MAX_GAP_MS,
  GPS_BACKFILL_LOOKBACK_DAYS,
  GPS_BACKFILL_NIGHTLY_MAX_GAPS,
  GPS_POLL_INTERVAL_MS,
  GPS_TREE_REFRESH_MS,
} from '../vehicle-tracking.constants';
import {
  GpsPosition,
  VEHICLE_POSITIONS_EVENT,
} from '../vehicle-tracking.types';
import {
  backfillTrackerCalls,
  countLogin,
  customersToPoll,
  findBackfillGaps,
  gpsConfig,
  isBackfillGap,
  loginDecision,
  refreshDue,
  mergeByImei,
  pollBackoffMs,
  readStoredTree,
  StoredCustomerNode,
} from './gps-policy';
import { GpsPositionsService } from './gps-positions.service';
import { GpsRuntimeService } from './gps-runtime.service';
import {
  VNTRACK_LOGIN_CLIENT,
  VntrackLoginClient,
} from './vntrack-login.client';
import {
  VEHICLE_POSITION_SOURCE,
  VehiclePositionSource,
  VntrackDeviceRecord,
  VntrackError,
  VntrackPlaybackPoint,
} from './vntrack.types';

type GpsConfig = ReturnType<typeof gpsConfig>;
export const RETENTION_BATCH = 5_000;
/** Chặn vòng xoá vô hạn (5.000 × 2.000 = 10 triệu dòng / lần chạy) */
const RETENTION_MAX_BATCHES = 2_000;
const TREE_RETRY_MS = 5 * 60_000;

/**
 * Xoá vehicle_gps_ticks cũ hơn `cutoff` theo lô (tránh khoá bảng / transaction lớn). Trả số dòng đã xoá.
 */
export async function deleteTicksBefore(
  prisma: Pick<PrismaService, '$executeRaw'>,
  cutoff: Date,
  batch = RETENTION_BATCH,
  maxBatches = RETENTION_MAX_BATCHES,
) {
  let total = 0;
  for (let i = 0; i < maxBatches; i++) {
    const n = await prisma.$executeRaw`
      DELETE FROM vehicle_gps_ticks
      WHERE id IN (
        SELECT id FROM vehicle_gps_ticks
        WHERE gps_time < ${cutoff}::timestamptz
        LIMIT ${batch}
      )`;
    total += n;
    if (n < batch) break;
  }
  return total;
}

/**
 * Vòng lặp leader (plan v3.1 §2): poll VN Track 10s → vehicle_gps_states / vehicle_gps_ticks →
 * TripTrackerService.onPositions → emit 'vehicle.positions' theo chi nhánh. Chỉ chạy khi
 * VEHICLE_TRACKING_ENABLED=true, runtime không paused và giữ được lease. Không chứa nghiệp vụ chuyến.
 */
@Injectable()
export class GpsIngestorService {
  private readonly logger = new Logger(GpsIngestorService.name);
  private running = false;
  /** Backoff khi lỗi mạng / 5xx (ms epoch) */
  private nextAttemptAt = 0;
  /** tokenAt (ms) của token VN Track đã từ chối → không poll tiếp bằng token đó */
  private deadTokenAt: number | null = null;
  /** Lỗi làm mới cây tài khoản gần nhất (hiện trong last_error) + lúc được thử lại */
  private treeWarning: string | null = null;
  /** Lỗi đăng nhập VN Track gần nhất (giữ trong last_error khi vẫn poll được bằng token cũ) */
  private loginWarning: string | null = null;
  private treeRetryAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly runtime: GpsRuntimeService,
    @Inject(VEHICLE_POSITION_SOURCE)
    private readonly source: VehiclePositionSource,
    @Inject(VNTRACK_LOGIN_CLIENT) private readonly login: VntrackLoginClient,
    private readonly tracker: TripTrackerService,
    private readonly positions: GpsPositionsService,
    private readonly realtime: RealtimeService,
  ) {}

  @Interval(GPS_POLL_INTERVAL_MS)
  async tick() {
    const cfg = gpsConfig();
    if (!cfg.enabled || this.running) return;
    this.running = true;
    try {
      await this.runOnce(cfg);
    } catch (error) {
      this.logger.error(
        `GPS ingest lỗi: ${(error as Error)?.message ?? error}`,
      );
    } finally {
      this.running = false;
    }
  }

  /** 1 lượt; trả lý do bỏ qua / kết quả (cho test) */
  async runOnce(cfg: GpsConfig = gpsConfig(), now = new Date()) {
    const rt = await this.runtime.runtime();
    if (!(await this.runtime.acquireLease(now))) return 'not_leader';
    if (rt.paused) return 'paused';
    if (now.getTime() < this.nextAttemptAt) return 'backoff';
    if (!cfg.rootCustomerId) {
      await this.setError(
        rt,
        'Chưa cấu hình VNTRACK_CUSTOMER_ID trên server',
        now,
      );
      return 'no_config';
    }

    const tokenKey = rt.tokenAt?.getTime() ?? 0;
    let token = this.runtime.tokenOf(rt);
    if (token && this.deadTokenAt !== null && this.deadTokenAt !== tokenKey)
      this.deadTokenAt = null; // đã có token mới
    if (!token || this.deadTokenAt === tokenKey) {
      token = await this.tryLogin(rt, cfg, now);
      if (!token) return 'no_token';
    } else if (this.login.configured && refreshDue(rt, now)) {
      // Làm mới định kỳ (06:00 / 20:00 giờ VN) dù token còn sống; lỗi thì dùng tiếp token cũ
      token = (await this.tryLogin(rt, cfg, now)) ?? token;
    }

    try {
      const tree = await this.ensureTree(rt, token, cfg.rootCustomerId, now);
      return await this.poll(token, tree, now);
    } catch (error) {
      if (error instanceof VntrackError && error.kind === 'auth') {
        await this.onAuthFailure(error, now);
        return 'auth';
      }
      await this.onFailure(rt, error, now);
      return 'error';
    }
  }

  /** Cây tài khoản: làm mới mỗi GPS_TREE_REFRESH_MS, giữ danh sách thiết bị đã biết của từng nhánh */
  private async ensureTree(
    rt: VehicleTrackingRuntime,
    token: string,
    rootCustomerId: number,
    now: Date,
  ): Promise<StoredCustomerNode[]> {
    const stored = readStoredTree(rt.customerTree);
    const fresh =
      stored.length > 0 &&
      !!rt.customerTreeAt &&
      now.getTime() - rt.customerTreeAt.getTime() < GPS_TREE_REFRESH_MS;
    if (fresh) return stored;
    // Cây lỗi gần đây → dùng cây cũ (hoặc chỉ gốc), 5 phút sau mới thử lại
    if (now.getTime() < this.treeRetryAt)
      return stored.length ? stored : [this.rootNode(rootCustomerId)];
    try {
      const nodes = await this.source.fetchCustomerTree(token, rootCustomerId);
      const old = new Map(stored.map((n) => [n.customerId, n]));
      // Tải lại danh sách thiết bị từng nhánh (thiết bị bị chuyển nhánh trên VN Track → poll đúng nhánh mới,
      // không chờ ai mở tab Cấu hình); nhánh tải lỗi giữ danh sách cũ
      const tree: StoredCustomerNode[] = [];
      for (const n of nodes) {
        let devices = old.get(n.customerId)?.devices;
        try {
          devices = (await this.source.fetchDevices(token, n.customerId)).map(
            (d) => ({ imei: d.imei, deviceName: d.deviceName }),
          );
        } catch (error) {
          if (error instanceof VntrackError && error.kind === 'auth')
            throw error;
          this.logger.warn(
            `Không tải được thiết bị nhánh ${n.customerId}: ${(error as Error).message}`,
          );
        }
        tree.push({
          customerId: n.customerId,
          name: n.name,
          deviceCount: n.deviceCount,
          devices,
        });
      }
      await this.runtime.saveTree(tree, now);
      this.treeWarning = null;
      return tree;
    } catch (error) {
      if (error instanceof VntrackError && error.kind === 'auth') throw error;
      // Không chặn poll: dùng cây cũ, chưa có thì chỉ nhánh gốc
      this.treeWarning = `Không lấy được cây tài khoản VN Track: ${(error as Error).message}`;
      this.treeRetryAt = now.getTime() + TREE_RETRY_MS;
      this.logger.warn(this.treeWarning);
      return stored.length ? stored : [this.rootNode(rootCustomerId)];
    }
  }

  private rootNode(customerId: number): StoredCustomerNode {
    return { customerId, name: 'Tài khoản gốc', deviceCount: 0 };
  }

  private async poll(token: string, tree: StoredCustomerNode[], now: Date) {
    const vehicles = await this.prisma.vehicle.findMany({
      where: { gpsImei: { not: null }, isActive: true },
      select: { id: true, branchId: true, gpsImei: true },
    });
    const vehicleByImei = new Map(
      vehicles.map((v) => [v.gpsImei as string, v]),
    );
    if (vehicles.length === 0) {
      await this.markOk(now, null);
      return 'no_vehicles';
    }
    const states = await this.prisma.vehicleGpsState.findMany({
      where: { imei: { in: [...vehicleByImei.keys()] } },
      select: {
        imei: true,
        vntrackCustomerId: true,
        gpsTime: true,
        lat: true,
        lng: true,
      },
    });
    const stateCustomer = new Map<string, number>();
    for (const s of states)
      if (s.vntrackCustomerId) stateCustomer.set(s.imei, s.vntrackCustomerId);
    const { customerIds } = customersToPoll(
      [...vehicleByImei.keys()],
      tree,
      stateCustomer,
    );

    // Từng nhánh riêng: 1 nhánh lỗi không làm mất dữ liệu nhánh khác; token chết thì dừng cả lượt
    const records: VntrackDeviceRecord[] = [];
    const errors: Error[] = [];
    for (const customerId of customerIds) {
      try {
        records.push(...(await this.source.fetchPositions(token, customerId)));
      } catch (error) {
        if (error instanceof VntrackError && error.kind === 'auth') throw error;
        errors.push(error as Error);
      }
    }
    if (customerIds.length > 0 && errors.length === customerIds.length)
      throw errors[0];

    const merged = mergeByImei(records, new Set(vehicleByImei.keys()));
    const prevGps = new Map(states.map((s) => [s.imei, s.gpsTime.getTime()]));
    const positions: GpsPosition[] = [];
    const ticks: Prisma.VehicleGpsTickCreateManyInput[] = [];
    const upserts: Prisma.PrismaPromise<unknown>[] = [];
    for (const r of merged) {
      const vehicle = vehicleByImei.get(r.imei)!;
      positions.push({
        imei: r.imei,
        vehicleId: vehicle.id,
        lat: r.lat,
        lng: r.lng,
        speed: r.speed,
        course: r.course,
        accStatus: r.accStatus,
        gpsTime: r.gpsTime,
        heartTime: r.heartTime,
      });
      if (prevGps.get(r.imei) !== r.gpsTime.getTime()) {
        ticks.push({
          imei: r.imei,
          gpsTime: r.gpsTime,
          lat: r.lat,
          lng: r.lng,
          speed: r.speed,
          course: r.course,
          accStatus: r.accStatus,
        });
      }
      const data = {
        vehicleId: vehicle.id,
        vntrackCustomerId: r.customerId,
        deviceName: r.deviceName.slice(0, 128) || null,
        lat: r.lat,
        lng: r.lng,
        speed: r.speed,
        course: r.course,
        accStatus: r.accStatus,
        gpsTime: r.gpsTime,
        heartTime: r.heartTime,
        odometer: r.odometer,
        raw: r.raw as Prisma.InputJsonValue,
      };
      upserts.push(
        this.prisma.vehicleGpsState.upsert({
          where: { imei: r.imei },
          create: { imei: r.imei, ...data },
          update: data,
        }),
      );
    }
    if (upserts.length) await this.prisma.$transaction(upserts);
    // unique (imei, gps_time) → ON CONFLICT DO NOTHING khi 2 instance chồng lease
    if (ticks.length)
      await this.prisma.vehicleGpsTick.createMany({
        data: ticks,
        skipDuplicates: true,
      });

    try {
      // Đoạn thiếu (mất kết nối / hệ thống ngừng poll) → bù từ playback, cho tracker chạy qua theo thứ tự giờ
      // trước vị trí hiện tại (bắt được điểm đã tới / rời trong lúc mất)
      const filled = await this.backfillLive(
        token,
        merged,
        new Map(states.map((st) => [st.imei, st])),
        vehicleByImei,
      );
      for (const c of filled)
        await this.tracker.onPositions([c.position], c.now);
      await this.tracker.onPositions(positions, now);
    } catch (error) {
      this.logger.error(
        `TripTracker lỗi: ${(error as Error)?.message ?? error}`,
      );
    }

    await this.emit([...new Set(vehicles.map((v) => v.branchId))], now);
    const warnings = [
      this.loginWarning,
      this.treeWarning,
      errors.length
        ? `Lỗi ${errors.length} nhánh VN Track: ${errors[0].message}`
        : null,
    ].filter(Boolean);
    await this.markOk(now, warnings.length ? warnings.join('; ') : null);
    return 'ok';
  }

  /**
   * Bù ngay lúc poll: thiết bị có điểm mới cách điểm trước ≥ 3' và đã dời ≥ 300 m (đoạn ≤ 6h, tối đa 5 thiết bị
   * / lượt) → lấy playback, lưu tick. Trả các lượt gọi tracker (vị trí bù + now) theo thứ tự giờ.
   */
  private async backfillLive(
    token: string,
    merged: VntrackDeviceRecord[],
    prev: Map<string, { gpsTime: Date; lat: number; lng: number }>,
    vehicleByImei: Map<string, { id: number }>,
  ): Promise<{ position: GpsPosition; now: Date }[]> {
    const calls: { position: GpsPosition; now: Date }[] = [];
    let devices = 0;
    for (const r of merged) {
      const p = prev.get(r.imei);
      if (!p || !isBackfillGap(p, r, GPS_BACKFILL_LIVE_MAX_GAP_MS)) continue;
      if (devices++ >= GPS_BACKFILL_LIVE_MAX_DEVICES) break;
      const points = await this.fillGap(
        token,
        r.imei,
        r.deviceId,
        p.gpsTime,
        r.gpsTime,
      );
      const vehicleId = vehicleByImei.get(r.imei)!.id;
      for (const c of backfillTrackerCalls(points ?? [], r.gpsTime)) {
        calls.push({
          now: c.now,
          position: {
            imei: r.imei,
            vehicleId,
            lat: c.point.lat,
            lng: c.point.lng,
            speed: c.point.speed,
            course: c.point.course,
            accStatus: null,
            gpsTime: c.point.gpsTime,
            heartTime: c.point.gpsTime,
          },
        });
      }
    }
    return calls.sort((a, b) => a.now.getTime() - b.now.getTime());
  }

  /** Playback trong (from, to) (bỏ 2 đầu mút đã có) → lưu tick (trùng bỏ qua). Lỗi → ghi log, null */
  private async fillGap(
    token: string,
    imei: string,
    deviceId: number,
    from: Date,
    to: Date,
  ): Promise<VntrackPlaybackPoint[] | null> {
    try {
      const points = await this.source.fetchPlayback(
        token,
        deviceId,
        new Date(from.getTime() + 1),
        new Date(to.getTime() - 1),
      );
      if (points.length)
        await this.prisma.vehicleGpsTick.createMany({
          data: points.map((p) => ({
            imei,
            gpsTime: p.gpsTime,
            lat: p.lat,
            lng: p.lng,
            speed: p.speed,
            course: p.course,
            accStatus: null,
          })),
          skipDuplicates: true,
        });
      return points;
    } catch (error) {
      this.logger.warn(
        `Bù GPS ${imei} (${from.toISOString()} → ${to.toISOString()}) lỗi: ${(error as Error)?.message ?? error}`,
      );
      return null;
    }
  }

  /** Job đêm: bù các đoạn còn thiếu trong N ngày gần nhất (lúc poll bù lỗi / đoạn > 6h / trước khi có tính năng) */
  @Cron('40 2 * * *', { timeZone: 'Asia/Ho_Chi_Minh' })
  async nightlyBackfill() {
    if (!gpsConfig().enabled) return;
    try {
      const r = await this.backfillHistory();
      if (typeof r === 'object')
        this.logger.log(
          `Bù GPS đêm: ${r.gaps} đoạn, ${r.points} điểm, ${r.failed} đoạn lỗi`,
        );
    } catch (error) {
      this.logger.warn(`Bù GPS đêm lỗi: ${(error as Error)?.message ?? error}`);
    }
  }

  /** Quét tick N ngày gần nhất từng thiết bị → bù đoạn thiếu (không chạy lại tracker cho dữ liệu cũ) */
  async backfillHistory(now = new Date()) {
    const rt = await this.runtime.runtime();
    if (!(await this.runtime.acquireLease(now))) return 'not_leader';
    const token = this.runtime.tokenOf(rt);
    if (!token) return 'no_token';
    const since = new Date(
      now.getTime() - GPS_BACKFILL_LOOKBACK_DAYS * 86_400_000,
    );
    const vehicles = await this.prisma.vehicle.findMany({
      where: { gpsImei: { not: null }, isActive: true },
      select: { gpsImei: true },
    });
    const states = await this.prisma.vehicleGpsState.findMany({
      where: { imei: { in: vehicles.map((v) => v.gpsImei as string) } },
      select: { imei: true, raw: true },
    });
    let gaps = 0;
    let points = 0;
    let failed = 0;
    for (const st of states) {
      const deviceId = Number(
        (st.raw as Record<string, unknown> | null)?.deviceid,
      );
      if (!Number.isInteger(deviceId) || deviceId <= 0) continue;
      const ticks = await this.prisma.vehicleGpsTick.findMany({
        where: { imei: st.imei, gpsTime: { gte: since, lte: now } },
        orderBy: { gpsTime: 'asc' },
        select: { lat: true, lng: true, gpsTime: true },
      });
      for (const g of findBackfillGaps(ticks, 86_400_000)) {
        if (gaps >= GPS_BACKFILL_NIGHTLY_MAX_GAPS) break;
        gaps++;
        const filled = await this.fillGap(
          token,
          st.imei,
          deviceId,
          g.from,
          g.to,
        );
        if (filled) points += filled.length;
        else failed++;
      }
    }
    return { gaps, points, failed };
  }

  /** Gửi vị trí cả chi nhánh (không gửi raw) tới room vehicles:branch:{id} */
  private async emit(branchIds: number[], now: Date) {
    try {
      const list = await this.positions.listPositions(branchIds, now);
      for (const branchId of branchIds) {
        this.realtime.emitVehicleTracking(branchId, VEHICLE_POSITIONS_EVENT, {
          branchId,
          positions: list.filter((p) => p.branchId === branchId),
        });
      }
    } catch (error) {
      this.logger.warn(`Emit vị trí xe lỗi: ${(error as Error)?.message}`);
    }
  }

  private async markOk(now: Date, partialError: string | null) {
    this.nextAttemptAt = 0;
    await this.runtime.update({
      lastPollAt: now,
      lastOkAt: now,
      consecutiveFailures: 0,
      lastError: partialError,
    });
  }

  private async setError(
    rt: VehicleTrackingRuntime,
    message: string,
    now: Date,
    countFailure = false,
  ) {
    await this.runtime.update({
      lastPollAt: now,
      lastError: message,
      ...(countFailure
        ? { consecutiveFailures: rt.consecutiveFailures + 1 }
        : {}),
    });
  }

  /** Lỗi mạng / 5xx / dữ liệu lạ: ghi lỗi, tăng bộ đếm, chờ backoff */
  private async onFailure(
    rt: VehicleTrackingRuntime,
    error: unknown,
    now: Date,
  ) {
    const failures = rt.consecutiveFailures + 1;
    const retryAfter =
      error instanceof VntrackError ? error.retryAfterMs : null;
    this.nextAttemptAt = now.getTime() + pollBackoffMs(failures, retryAfter);
    await this.runtime.update({
      lastPollAt: now,
      consecutiveFailures: failures,
      lastError: (error as Error)?.message ?? String(error),
    });
  }

  /** Token chết: ghi lỗi, đánh dấu token, thử login (nếu cấu hình) theo cooldown; không thì chờ dán tay */
  private async onAuthFailure(error: VntrackError, now: Date) {
    const rt = await this.runtime.runtime();
    this.deadTokenAt = rt.tokenAt?.getTime() ?? 0;
    this.logger.warn(`VN Track từ chối token: ${error.message}`);
    const updated = await this.runtime.update({
      lastPollAt: now,
      consecutiveFailures: rt.consecutiveFailures + 1,
      lastError: this.login.configured
        ? error.message
        : `${error.message} — dán token mới ở tab Cấu hình`,
    });
    await this.tryLogin(updated, gpsConfig(), now);
  }

  /** Login lại khi không có token / token chết. Trả token mới hoặc null (đã ghi lý do vào last_error) */
  private async tryLogin(
    rt: VehicleTrackingRuntime,
    cfg: GpsConfig,
    now: Date,
  ): Promise<string | null> {
    if (!this.login.configured) {
      // Token chết: last_error đã ghi lúc bị từ chối; chưa có token thì nhắc dán tay
      const msg = 'Chưa có token VN Track — dán token ở tab Cấu hình';
      if (!this.runtime.tokenOf(rt) && rt.lastError !== msg)
        await this.setError(rt, msg, now);
      return null;
    }
    const decision = loginDecision(rt, now, cfg.maxLoginsPerDay);
    if (!decision.allowed) {
      if (rt.lastError !== decision.reason)
        await this.setError(rt, decision.reason, now);
      return null;
    }
    // Ghi bộ đếm TRƯỚC khi login: instance chết giữa chừng vẫn tính 1 lần
    await this.runtime.update(countLogin(rt, now));
    try {
      const token = await this.login.login();
      await this.runtime.saveToken(token, 'login');
      this.deadTokenAt = null;
      this.loginWarning = null;
      this.logger.log('Đã đăng nhập lại VN Track');
      return token;
    } catch (error) {
      this.loginWarning = `Đăng nhập VN Track lỗi: ${(error as Error)?.message ?? error}`;
      this.logger.warn(this.loginWarning);
      await this.setError(rt, this.loginWarning, now);
      return null;
    }
  }

  /** Hằng ngày 03:20 giờ VN: xoá tick cũ hơn VEHICLE_GPS_RETENTION_DAYS (chỉ leader) */
  @Cron('20 3 * * *', { timeZone: 'Asia/Ho_Chi_Minh' })
  async retention() {
    return this.runRetention(new Date());
  }

  async runRetention(now: Date) {
    const cfg = gpsConfig();
    if (!cfg.enabled) return 0;
    try {
      await this.runtime.runtime();
      if (!(await this.runtime.acquireLease(now))) return 0;
      const cutoff = new Date(now.getTime() - cfg.retentionDays * 86_400_000);
      const deleted = await deleteTicksBefore(this.prisma, cutoff);
      if (deleted)
        this.logger.log(
          `Đã xoá ${deleted} điểm GPS cũ hơn ${cfg.retentionDays} ngày`,
        );
      return deleted;
    } catch (error) {
      this.logger.error(`Retention GPS lỗi: ${(error as Error)?.message}`);
      return 0;
    }
  }
}
