import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { RequirePermissions } from '../../auth/decorators/permissions.decorator';
import { TrackingBranchAccess } from '../tracking-branch-access.service';
import {
  AssignDeviceDto,
  PositionsQueryDto,
  RuntimeActionDto,
  TrailQueryDto,
  VehicleColorDto,
} from './dto/vehicle-gps.dto';
import { countLogin, gpsConfig, loginDecision } from './gps-policy';
import { GpsPositionsService } from './gps-positions.service';
import { GpsRuntimeService } from './gps-runtime.service';
import {
  VNTRACK_LOGIN_CLIENT,
  VntrackLoginClient,
} from './vntrack-login.client';
import { VntrackSessionSource } from './vntrack-session.source';

type AuthedRequest = {
  user: { id: number; name?: string; roles?: string[]; branchIds?: number[] };
};
const SUPER_ADMIN_ROLE = 'Super Admin';
const VIEW = 'vehicle_tracking:view';
const MANAGE = 'vehicle_tracking:manage';
const AUDIT_CATEGORY = 'vehicle_tracking';

/**
 * Nguồn GPS (hợp đồng pos-hisweetie/lib/types/vehicleTracking.ts): vị trí, trail — vehicle_tracking:view;
 * runtime, thiết bị, gán thiết bị — vehicle_tracking:manage. Chi nhánh lấy từ `branchId` / xe, kiểm tra
 * quyền tại đúng chi nhánh đó (guard chỉ xét header x-branch-id).
 */
@Controller('vehicle-tracking')
export class VehicleTrackingController {
  constructor(
    private readonly positions: GpsPositionsService,
    private readonly runtime: GpsRuntimeService,
    private readonly source: VntrackSessionSource,
    private readonly auditLogs: AuditLogsService,
    private readonly access: TrackingBranchAccess,
    @Inject(VNTRACK_LOGIN_CLIENT) private readonly login: VntrackLoginClient,
  ) {}

  @Get('positions')
  @RequirePermissions(VIEW)
  async listPositions(
    @Query() q: PositionsQueryDto,
    @Req() req: AuthedRequest,
  ) {
    if (q.branchId) {
      await this.access.assert(req.user, q.branchId, VIEW);
      return this.positions.listPositions([q.branchId]);
    }
    return this.positions.listPositions(await this.allowedBranches(req, VIEW));
  }

  @Get('trail')
  @RequirePermissions(VIEW)
  async trail(@Query() q: TrailQueryDto, @Req() req: AuthedRequest) {
    const v = await this.positions.vehicleBranch(q.vehicleId);
    await this.access.assert(req.user, v.branchId, VIEW);
    return this.positions.trail(v.gpsImei, q.from, q.to);
  }

  @Get('runtime')
  @RequirePermissions(MANAGE)
  status() {
    return this.runtime.status();
  }

  @Post('runtime')
  @RequirePermissions(MANAGE)
  async control(@Body() dto: RuntimeActionDto, @Req() req: AuthedRequest) {
    const actor = req.user;
    if (dto.action === 'pause' || dto.action === 'resume') {
      const paused = dto.action === 'pause';
      await this.runtime.update({ paused, updatedBy: actor.id });
      await this.audit(
        actor,
        paused ? 'VEHICLE_TRACKING_PAUSE' : 'VEHICLE_TRACKING_RESUME',
        paused ? 'Tạm dừng nguồn GPS VN Track' : 'Tiếp tục nguồn GPS VN Track',
      );
      return this.runtime.status();
    }

    const root = gpsConfig().rootCustomerId;
    if (!root)
      throw new BadRequestException(
        'Chưa cấu hình VNTRACK_CUSTOMER_ID (customerid tài khoản VN Track gốc) trên server',
      );
    if (dto.action === 'refresh_token') {
      await this.refreshToken(root, actor);
      return this.runtime.status();
    }

    const token = (dto.token ?? '').trim();
    if (!token) throw new BadRequestException('Thiếu token');
    // Kiểm tra token bằng 1 call treecustomer trước khi lưu
    try {
      await this.source.verifyToken(token, root);
    } catch (error) {
      throw this.positions.vntrackFailure(error);
    }
    try {
      await this.runtime.saveToken(token, 'manual', actor.id);
    } catch {
      throw new BadRequestException(
        'Server chưa cấu hình khoá mã hoá (VNTRACK_TOKEN_ENCRYPTION_KEY / JWT_SECRET) — không lưu được token',
      );
    }
    await this.audit(
      actor,
      'VEHICLE_TRACKING_SET_TOKEN',
      'Cập nhật token VN Track (dán tay)',
    );
    return this.runtime.status();
  }

  /** "Làm mới ngay": đăng nhập lại VN Track (chung giới hạn cooldown / số lần mỗi ngày), kiểm tra rồi lưu token */
  private async refreshToken(root: number, actor: AuthedRequest['user']) {
    if (!this.login.configured)
      throw new BadRequestException(
        'Chưa cấu hình VNTRACK_ACCOUNT / VNTRACK_PASSWORD trên server — dán token tay',
      );
    const now = new Date();
    const rt = await this.runtime.runtime();
    const decision = loginDecision(rt, now, gpsConfig().maxLoginsPerDay);
    if (!decision.allowed) throw new BadRequestException(decision.reason);
    // Ghi bộ đếm trước khi login (như luồng tự động)
    await this.runtime.update(countLogin(rt, now));
    let token: string;
    try {
      token = await this.login.login();
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
    try {
      await this.source.verifyToken(token, root);
    } catch (error) {
      throw this.positions.vntrackFailure(error);
    }
    await this.runtime.saveToken(token, 'login', actor.id);
    await this.audit(
      actor,
      'VEHICLE_TRACKING_REFRESH_TOKEN',
      'Làm mới token VN Track (đăng nhập lại)',
    );
  }

  @Post('vehicles/color')
  @RequirePermissions(MANAGE)
  async setColor(@Body() dto: VehicleColorDto, @Req() req: AuthedRequest) {
    const { branchId } = await this.positions.vehicleBranch(dto.vehicleId);
    await this.access.assert(req.user, branchId, MANAGE);
    const v = await this.positions.setColor(dto.vehicleId, dto.color);
    await this.audit(
      req.user,
      'VEHICLE_MAP_COLOR',
      `Đổi màu bản đồ xe ${v.plate}: ${v.mapColor ?? 'mặc định'}`,
      { vehicleId: v.id, color: v.mapColor },
      v.branchId,
      String(v.id),
    );
    return { vehicleId: v.id, color: v.mapColor };
  }

  @Get('devices')
  @RequirePermissions(MANAGE)
  devices() {
    return this.positions.devices();
  }

  @Post('devices/assign')
  @RequirePermissions(MANAGE)
  async assign(@Body() dto: AssignDeviceDto, @Req() req: AuthedRequest) {
    const branches = await this.positions.assignBranches(
      dto.imei,
      dto.vehicleId,
    );
    for (const b of branches) await this.access.assert(req.user, b, MANAGE);
    const result = await this.positions.assign(dto.imei, dto.vehicleId);
    const prev = result.previous;
    const target = result.target;
    await this.audit(
      req.user,
      target ? 'VEHICLE_GPS_ASSIGN' : 'VEHICLE_GPS_UNASSIGN',
      target
        ? `Gán thiết bị GPS ${dto.imei} cho xe ${target.plate}${prev ? ` (gỡ khỏi xe ${prev.plate})` : ''}`
        : `Bỏ gán thiết bị GPS ${dto.imei}${prev ? ` khỏi xe ${prev.plate}` : ''}`,
      {
        imei: dto.imei,
        vehicleId: target?.id ?? null,
        previousVehicleId: prev?.id ?? null,
      },
      target?.branchId ?? prev?.branchId,
      String(target?.id ?? prev?.id ?? ''),
    );
    return result.device;
  }

  /** Super Admin → null (mọi chi nhánh); còn lại các chi nhánh của user có quyền `perm` */
  private async allowedBranches(req: AuthedRequest, perm: string) {
    if (req.user.roles?.includes(SUPER_ADMIN_ROLE)) return null;
    const out: number[] = [];
    for (const b of req.user.branchIds ?? [])
      if (await this.access.can(req.user, b, perm)) out.push(b);
    return out;
  }

  private audit(
    actor: AuthedRequest['user'],
    actionCode: string,
    message: string,
    metadata?: object,
    branchId?: number,
    entityId?: string,
  ) {
    return this.auditLogs.create({
      actionType: 'POST',
      actionCode,
      entityType: 'vehicle_tracking',
      entityId: entityId || undefined,
      category: AUDIT_CATEGORY,
      message,
      userId: actor.id,
      userName: actor.name || 'Hệ thống',
      branchId,
      metadata,
    });
  }
}
