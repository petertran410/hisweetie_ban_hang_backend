import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { VehicleMotion } from '../vehicle-tracking.types';
import {
  gpsConfig,
  motionOf,
  readStoredTree,
  StoredCustomerNode,
} from './gps-policy';
import { GpsRuntimeService } from './gps-runtime.service';
import { VntrackSessionSource } from './vntrack-session.source';
import { VntrackError } from './vntrack.types';

/** Trail tối đa (hợp đồng GET /vehicle-tracking/trail) */
export const TRAIL_MAX_POINTS = 5_000;
const TRAIL_DEFAULT_MS = 24 * 3_600_000;
const ACTIVE_TRIP_STATUSES = ['planned', 'running'];

export interface VehiclePositionDto {
  vehicleId: number;
  branchId: number;
  plate: string;
  label: string;
  vehicleType: string;
  /** Màu xe trên bản đồ (#rrggbb); null = frontend dùng màu mặc định */
  color: string | null;
  driverName: string | null;
  imei: string;
  lat: number;
  lng: number;
  speed: number;
  course: number;
  accStatus: number | null;
  gpsTime: string;
  heartTime: string | null;
  motion: VehicleMotion;
  activeTripId: number | null;
}

export interface GpsDeviceDto {
  imei: string;
  deviceName: string;
  vntrackCustomerId: number;
  vntrackCustomerName: string;
  vehicleId: number | null;
  vehiclePlate: string | null;
  vehicleColor: string | null;
  lastGpsTime: string | null;
}

/** Đọc vị trí / trail cho bản đồ, danh sách thiết bị VN Track và gán thiết bị ↔ xe */
@Injectable()
export class GpsPositionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly runtime: GpsRuntimeService,
    private readonly source: VntrackSessionSource,
  ) {}

  /** Xe đang dùng có gán GPS và đã có vị trí; branchIds = null → mọi chi nhánh */
  async listPositions(
    branchIds: number[] | null,
    now = new Date(),
  ): Promise<VehiclePositionDto[]> {
    if (branchIds && branchIds.length === 0) return [];
    const vehicles = await this.prisma.vehicle.findMany({
      where: {
        gpsImei: { not: null },
        isActive: true,
        ...(branchIds ? { branchId: { in: branchIds } } : {}),
      },
      select: {
        id: true,
        branchId: true,
        plate: true,
        label: true,
        vehicleType: true,
        mapColor: true,
        gpsImei: true,
        driver: { select: { name: true } },
      },
      orderBy: { id: 'asc' },
    });
    if (vehicles.length === 0) return [];
    const ids = vehicles.map((v) => v.id);
    const [states, trips] = await Promise.all([
      this.prisma.vehicleGpsState.findMany({
        where: { imei: { in: vehicles.map((v) => v.gpsImei as string) } },
      }),
      this.prisma.deliveryTrip.findMany({
        where: { vehicleId: { in: ids }, status: { in: ACTIVE_TRIP_STATUSES } },
        select: { id: true, vehicleId: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    const stateByImei = new Map(states.map((s) => [s.imei, s]));
    const tripByVehicle = new Map<number, number>();
    for (const t of trips)
      if (!tripByVehicle.has(t.vehicleId)) tripByVehicle.set(t.vehicleId, t.id);

    const out: VehiclePositionDto[] = [];
    for (const v of vehicles) {
      const s = stateByImei.get(v.gpsImei as string);
      if (!s) continue;
      out.push({
        vehicleId: v.id,
        branchId: v.branchId,
        plate: v.plate,
        label: v.label,
        vehicleType: v.vehicleType,
        color: v.mapColor,
        driverName: v.driver?.name ?? null,
        imei: s.imei,
        lat: s.lat,
        lng: s.lng,
        speed: s.speed,
        course: s.course,
        accStatus: s.accStatus,
        gpsTime: s.gpsTime.toISOString(),
        heartTime: s.heartTime?.toISOString() ?? null,
        motion: motionOf(s, now),
        activeTripId: tripByVehicle.get(v.id) ?? null,
      });
    }
    return out;
  }

  /** Chi nhánh của xe (kiểm tra quyền trước khi trả trail) */
  async vehicleBranch(vehicleId: number) {
    const v = await this.prisma.vehicle.findUnique({
      where: { id: vehicleId },
      select: { branchId: true, gpsImei: true },
    });
    if (!v) throw new BadRequestException('Không tìm thấy xe');
    return v;
  }

  /** Đặt màu xe trên bản đồ (null = màu mặc định) */
  async setColor(vehicleId: number, color: string | null) {
    const v = await this.prisma.vehicle.update({
      where: { id: vehicleId },
      data: { mapColor: color ? color.toLowerCase() : null },
      select: { id: true, plate: true, branchId: true, mapColor: true },
    });
    return v;
  }

  /** Điểm GPS của thiết bị đang gán xe trong [from, to] (mặc định 24h gần nhất), gpsTime tăng dần */
  async trail(imei: string | null, from?: Date, to?: Date) {
    if (!imei) return [];
    const end = to ?? new Date();
    const start = from ?? new Date(end.getTime() - TRAIL_DEFAULT_MS);
    if (start > end)
      throw new BadRequestException('Thời gian bắt đầu phải trước kết thúc');
    const ticks = await this.prisma.vehicleGpsTick.findMany({
      where: { imei, gpsTime: { gte: start, lte: end } },
      orderBy: { gpsTime: 'asc' },
      take: TRAIL_MAX_POINTS,
      select: {
        lat: true,
        lng: true,
        speed: true,
        course: true,
        accStatus: true,
        gpsTime: true,
      },
    });
    return ticks.map((t) => ({ ...t, gpsTime: t.gpsTime.toISOString() }));
  }

  /**
   * Thiết bị lấy trực tiếp từ VN Track trên mọi nhánh của cây (customerDeviceAndGpsone), kèm xe POS đang gán.
   * Lưu lại cây + danh sách thiết bị để ingestor biết IMEI nằm ở nhánh nào.
   */
  async devices(): Promise<GpsDeviceDto[]> {
    const { token, rootCustomerId } = await this.requireSession();
    let nodes: StoredCustomerNode[];
    const records: {
      node: StoredCustomerNode;
      list: Awaited<ReturnType<VntrackSessionSource['fetchDevices']>>;
    }[] = [];
    try {
      const tree = await this.source
        .fetchCustomerTree(token, rootCustomerId)
        .catch((error: unknown) => {
          if (error instanceof VntrackError && error.kind === 'auth')
            throw error;
          // Cây lỗi → các nhánh đã biết (cây lưu lần trước), chưa có thì chỉ gốc
          return this.fallbackTree(rootCustomerId);
        });
      nodes = [];
      const old = new Map(
        readStoredTree((await this.runtime.runtime()).customerTree).map((n) => [
          n.customerId,
          n,
        ]),
      );
      let failure: Error | null = null;
      for (const n of tree) {
        let list: Awaited<ReturnType<VntrackSessionSource['fetchDevices']>>;
        try {
          list = await this.source.fetchDevices(token, n.customerId);
        } catch (error) {
          // Nhánh token không có quyền (vd 20003 sau khi đổi sang token tài khoản khác) → bỏ qua, giữ danh sách cũ
          // để ingestor vẫn biết IMEI ở đâu; token hết hạn → dừng
          if (error instanceof VntrackError && error.kind === 'auth')
            throw error;
          failure = error as Error;
          nodes.push({
            customerId: n.customerId,
            name: n.name,
            deviceCount: n.deviceCount,
            devices: old.get(n.customerId)?.devices,
          });
          continue;
        }
        const node: StoredCustomerNode = {
          customerId: n.customerId,
          name: n.name,
          deviceCount: n.deviceCount,
          devices: list.map((d) => ({
            imei: d.imei,
            deviceName: d.deviceName,
          })),
        };
        nodes.push(node);
        records.push({ node, list });
      }
      if (!records.length && failure) throw failure;
    } catch (error) {
      throw this.vntrackFailure(error);
    }
    await this.runtime.saveTree(nodes);

    const imeis = records.flatMap((r) => r.list.map((d) => d.imei));
    const vehicles = await this.prisma.vehicle.findMany({
      where: { gpsImei: { in: imeis } },
      select: { id: true, plate: true, gpsImei: true, mapColor: true },
    });
    const byImei = new Map(vehicles.map((v) => [v.gpsImei as string, v]));
    return records.flatMap(({ node, list }) =>
      list.map((d) => {
        const v = byImei.get(d.imei);
        return {
          imei: d.imei,
          deviceName: d.deviceName,
          vntrackCustomerId: node.customerId,
          vntrackCustomerName: node.name,
          vehicleId: v?.id ?? null,
          vehiclePlate: v?.plate ?? null,
          vehicleColor: v?.mapColor ?? null,
          lastGpsTime: d.gpsTime.toISOString(),
        };
      }),
    );
  }

  /**
   * Gán (vehicleId) / bỏ gán (null) thiết bị cho xe. 1 IMEI chỉ thuộc 1 xe: gán sang xe mới thì gỡ khỏi xe cũ;
   * xe đang có thiết bị khác thì thay. Thiết bị phải có trong danh sách VN Track đã tải (GET devices).
   */
  /** Chi nhánh bị ảnh hưởng khi gán: xe đích + xe đang giữ IMEI (kiểm tra quyền manage trước) */
  async assignBranches(imei: string, vehicleId: number | null) {
    const ids = new Set<number>();
    if (vehicleId !== null)
      ids.add((await this.vehicleBranch(vehicleId)).branchId);
    const holder = await this.prisma.vehicle.findFirst({
      where: { gpsImei: imei },
      select: { branchId: true },
    });
    if (holder) ids.add(holder.branchId);
    return [...ids];
  }

  async assign(imei: string, vehicleId: number | null) {
    const rt = await this.runtime.runtime();
    const tree = readStoredTree(rt.customerTree);
    const node = tree.find((n) => n.devices?.some((d) => d.imei === imei));
    const device = node?.devices?.find((d) => d.imei === imei);
    const previous = await this.prisma.vehicle.findFirst({
      where: { gpsImei: imei },
      select: { id: true, plate: true, branchId: true },
    });

    if (vehicleId === null) {
      if (previous) {
        await this.prisma.vehicle.update({
          where: { id: previous.id },
          data: { gpsImei: null, gpsDeviceName: null },
        });
        await this.prisma.vehicleGpsState.updateMany({
          where: { imei },
          data: { vehicleId: null },
        });
      }
      return {
        device: await this.deviceDto(imei, node, device?.deviceName),
        previous,
        target: null,
      };
    }

    if (!device || !node) {
      throw new BadRequestException(
        'Không thấy thiết bị trong danh sách VN Track — tải lại danh sách thiết bị rồi gán',
      );
    }
    const target = await this.prisma.vehicle.findUnique({
      where: { id: vehicleId },
      select: { id: true, plate: true, branchId: true, isActive: true },
    });
    if (!target) throw new BadRequestException('Không tìm thấy xe');
    if (!target.isActive)
      throw new BadRequestException('Xe đã ngừng sử dụng — không gán GPS');

    await this.prisma.$transaction([
      this.prisma.vehicle.updateMany({
        where: { gpsImei: imei, id: { not: vehicleId } },
        data: { gpsImei: null, gpsDeviceName: null },
      }),
      this.prisma.vehicle.update({
        where: { id: vehicleId },
        data: { gpsImei: imei, gpsDeviceName: device.deviceName || null },
      }),
      this.prisma.vehicleGpsState.updateMany({
        where: { imei },
        data: { vehicleId },
      }),
    ]);
    return {
      device: await this.deviceDto(imei, node, device.deviceName),
      previous: previous && previous.id !== vehicleId ? previous : null,
      target,
    };
  }

  private async deviceDto(
    imei: string,
    node: StoredCustomerNode | undefined,
    deviceName: string | undefined,
  ): Promise<GpsDeviceDto> {
    const [v, s] = await Promise.all([
      this.prisma.vehicle.findFirst({
        where: { gpsImei: imei },
        select: { id: true, plate: true, mapColor: true },
      }),
      this.prisma.vehicleGpsState.findUnique({
        where: { imei },
        select: { gpsTime: true, vntrackCustomerId: true, deviceName: true },
      }),
    ]);
    return {
      imei,
      deviceName: deviceName ?? s?.deviceName ?? '',
      vntrackCustomerId: node?.customerId ?? s?.vntrackCustomerId ?? 0,
      vntrackCustomerName: node?.name ?? '',
      vehicleId: v?.id ?? null,
      vehiclePlate: v?.plate ?? null,
      vehicleColor: v?.mapColor ?? null,
      lastGpsTime: s?.gpsTime.toISOString() ?? null,
    };
  }

  private async fallbackTree(rootCustomerId: number) {
    const stored = readStoredTree((await this.runtime.runtime()).customerTree);
    const nodes = stored.length
      ? stored
      : [{ customerId: rootCustomerId, name: 'Tài khoản gốc', deviceCount: 0 }];
    return nodes.map((n) => ({
      customerId: n.customerId,
      name: n.name,
      deviceCount: n.deviceCount,
      parentId: null,
      hasChild: false,
    }));
  }

  /** Token + customerid gốc; thiếu → 400 với hướng dẫn */
  async requireSession() {
    const cfg = gpsConfig();
    if (!cfg.rootCustomerId)
      throw new BadRequestException(
        'Chưa cấu hình VNTRACK_CUSTOMER_ID (customerid tài khoản VN Track gốc) trên server',
      );
    const token = this.runtime.tokenOf(await this.runtime.runtime());
    if (!token)
      throw new BadRequestException(
        'Chưa có token VN Track — dán token ở tab Cấu hình',
      );
    return { token, rootCustomerId: cfg.rootCustomerId };
  }

  /** Lỗi VN Track → 400 dễ hiểu (không lộ URL / token) */
  vntrackFailure(error: unknown) {
    if (error instanceof VntrackError) {
      return new BadRequestException(
        error.kind === 'auth'
          ? `${error.message} — dán token mới ở tab Cấu hình`
          : error.message,
      );
    }
    return new BadRequestException('Không gọi được VN Track');
  }
}
