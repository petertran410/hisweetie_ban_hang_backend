import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  FUEL_ADVANCE_BRANCH_ID,
  changeFuelAdvanceConfig,
  fuelAdvanceEnabled,
  lockFuelAdvanceConfig,
  resolveFuelAdvanceConfig,
  serializeFuelAdvanceConfig,
} from '../internal-finance/fuel-advance';
import { UpdateSettingsDto } from './dto';
import { AuditLogsService } from 'src/audit-logs/audit-logs.service';
import {
  getCategoryFromActionCode,
  getSeverityFromActionCode,
  renderAuditMessage,
} from 'src/audit-logs/audit-templates';

@Injectable()
export class SettingsService {
  constructor(
    private prisma: PrismaService,
    private auditLogsService: AuditLogsService,
  ) {}

  async getSettings() {
    let settings = await this.prisma.settings.findFirst();

    if (!settings) {
      settings = await this.prisma.settings.create({
        data: {
          managerCustomerByBranch: false,
          allowOrderWhenOutStock: true,
          allowSellWhenOrderOutStock: true,
          allowSellWhenOutStock: true,
          syncKiotEnabled: true,
          larkProductRetryCronEnabled: true,
          misaDictionaryCronEnabled: false,
          misaTransferAutoPushEnabled: false,
          contractDocumensoSyncCronEnabled: true,
        },
      });
    }

    return this.withFuelAdvancePeriods(settings);
  }

  /**
   * Trả cấu hình tiền ứng xăng đã resolve (null = mặc định từ 14/11/2026, mọi
   * xe Kho HN): các khoảng bật và danh sách xe đang chọn.
   */
  private withFuelAdvancePeriods<
    T extends { fuelAdvancePeriods: Prisma.JsonValue | null },
  >(settings: T) {
    const config = resolveFuelAdvanceConfig(settings.fuelAdvancePeriods);
    return {
      ...settings,
      fuelAdvancePeriods: config.periods,
      fuelAdvanceVehicleIds: config.vehicleIds,
    };
  }

  async updateSettings(dto: UpdateSettingsDto, userId?: number) {
    const settings = await this.getSettings();

    const before = {
      managerCustomerByBranch: settings.managerCustomerByBranch,
      allowOrderWhenOutStock: settings.allowOrderWhenOutStock,
      allowSellWhenOrderOutStock: settings.allowSellWhenOrderOutStock,
      allowSellWhenOutStock: settings.allowSellWhenOutStock,
      syncKiotEnabled: settings.syncKiotEnabled,
      sepayFilterByAccount: settings.sepayFilterByAccount,
      larkProductRetryCronEnabled: settings.larkProductRetryCronEnabled,
      misaDictionaryCronEnabled: settings.misaDictionaryCronEnabled,
      misaTransferAutoPushEnabled: settings.misaTransferAutoPushEnabled,
      contractDocumensoSyncCronEnabled:
        settings.contractDocumensoSyncCronEnabled,
      larkTaxCodeNotifyUserIds: settings.larkTaxCodeNotifyUserIds,
      larkNewCustomerTaskUserIds: settings.larkNewCustomerTaskUserIds,
      larkNewCustomerTaskDueDays: settings.larkNewCustomerTaskDueDays,
      fuelAdvanceEnabled: fuelAdvanceEnabled(settings.fuelAdvancePeriods),
      fuelAdvanceVehicleIds: settings.fuelAdvanceVehicleIds,
    };

    const fuelAdvanceVehicleIds = await this.normalizeFuelAdvanceVehicles(
      dto.fuelAdvanceVehicleIds,
    );

    const larkTaxCodeNotifyUserIds = await this.normalizeLarkRecipients(
      dto.larkTaxCodeNotifyUserIds,
    );
    const larkNewCustomerTaskUserIds = await this.normalizeLarkRecipients(
      dto.larkNewCustomerTaskUserIds,
    );

    const updated = await this.prisma.$transaction(async (tx) => {
      // Bật/tắt / đổi xe trừ tiền ứng xăng: đóng / mở khoảng tại lúc lưu; không
      // đổi thì giữ nguyên. Đọc lại sau khi khóa để giữ phiếu vừa được tách.
      let fuelAdvancePeriods: Prisma.InputJsonValue | undefined;
      if (
        dto.fuelAdvanceEnabled !== undefined ||
        fuelAdvanceVehicleIds !== undefined
      ) {
        const locked = await lockFuelAdvanceConfig(tx);
        if (locked) {
          const next = changeFuelAdvanceConfig(
            locked.config,
            {
              enabled: dto.fuelAdvanceEnabled,
              vehicleIds: fuelAdvanceVehicleIds,
            },
            new Date(),
          );
          if (next !== locked.config)
            fuelAdvancePeriods = serializeFuelAdvanceConfig(next);
        }
      }
      return tx.settings.update({
        where: { id: settings.id },
        data: {
          managerCustomerByBranch: dto.managerCustomerByBranch,
          allowOrderWhenOutStock: dto.allowOrderWhenOutStock,
          allowSellWhenOrderOutStock: dto.allowSellWhenOrderOutStock,
          allowSellWhenOutStock: dto.allowSellWhenOutStock,
          syncKiotEnabled: dto.syncKiotEnabled,
          sepayFilterByAccount: dto.sepayFilterByAccount,
          larkProductRetryCronEnabled: dto.larkProductRetryCronEnabled,
          misaDictionaryCronEnabled: dto.misaDictionaryCronEnabled,
          misaTransferAutoPushEnabled: dto.misaTransferAutoPushEnabled,
          contractDocumensoSyncCronEnabled:
            dto.contractDocumensoSyncCronEnabled,
          larkTaxCodeNotifyUserIds,
          larkNewCustomerTaskUserIds,
          larkNewCustomerTaskDueDays: dto.larkNewCustomerTaskDueDays,
          fuelAdvancePeriods,
        },
      });
    });

    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      await this.auditLogsService.create({
        actionType: 'PUT',
        actionCode: 'SETTINGS_UPDATE',
        entityType: 'settings',
        entityId: updated.id.toString(),
        entityCode: 'system_settings',
        category: getCategoryFromActionCode('SETTINGS_UPDATE'),
        severity: getSeverityFromActionCode('SETTINGS_UPDATE'),
        snapshot: { before, after: dto },
        message: renderAuditMessage('SETTINGS_UPDATE', {}),
        messageTemplate: 'SETTINGS_UPDATE',
        userId,
        userName: user?.name || user?.email || 'System',
      });
    }

    return this.withFuelAdvancePeriods(updated);
  }

  /** Xe Kho HN chọn được ở /cai-dat/tai-chinh-noi-bo (cả xe ngừng dùng, để xem lịch sử). */
  getFuelAdvanceVehicles() {
    return this.prisma.vehicle.findMany({
      where: { branchId: FUEL_ADVANCE_BRANCH_ID },
      select: { id: true, label: true, plate: true, isActive: true },
      orderBy: [{ isActive: 'desc' }, { label: 'asc' }],
    });
  }

  /** Xe trừ tiền ứng: ít nhất 1 xe, đều thuộc Kho HN; undefined = không đổi. */
  private async normalizeFuelAdvanceVehicles(ids?: number[]) {
    if (ids === undefined) return undefined;
    const unique = [...new Set(ids)];
    if (!unique.length) {
      throw new BadRequestException(
        'Chọn ít nhất 1 xe Kho HN; không xe nào trừ tiền ứng thì tắt công tắc',
      );
    }
    const valid = await this.prisma.vehicle.findMany({
      where: { id: { in: unique }, branchId: FUEL_ADVANCE_BRANCH_ID },
      select: { id: true },
    });
    const validIds = new Set(valid.map((vehicle) => vehicle.id));
    const invalid = unique.filter((id) => !validIds.has(id));
    if (invalid.length) {
      throw new BadRequestException(
        `Xe #${invalid.join(', #')} không thuộc Kho Hà Nội`,
      );
    }
    return unique;
  }

  /** Người dùng chọn được ở /cai-dat/thong-bao-lark: đang hoạt động và đã gắn Lark ID. */
  getLarkRecipients() {
    return this.prisma.user.findMany({
      where: { isActive: true, larkUserId: { not: null } },
      select: { id: true, name: true, email: true },
      orderBy: { name: 'asc' },
    });
  }

  /** Bỏ trùng + chỉ nhận user đang hoạt động đã gắn Lark; undefined = không đổi. */
  private async normalizeLarkRecipients(ids?: number[]) {
    if (ids === undefined) return undefined;
    const unique = [...new Set(ids)];
    if (!unique.length) return unique;

    const valid = await this.prisma.user.findMany({
      where: { id: { in: unique }, isActive: true, larkUserId: { not: null } },
      select: { id: true },
    });
    const validIds = new Set(valid.map((u) => u.id));
    const invalid = unique.filter((id) => !validIds.has(id));
    if (invalid.length) {
      throw new BadRequestException(
        `Người dùng #${invalid.join(', #')} không hoạt động hoặc chưa gắn Lark`,
      );
    }
    return unique;
  }
}
