import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreatePackingLoadingDto,
  UpdatePackingLoadingDto,
  PackingLoadingQueryDto,
  LoadingDocPackagesDto,
} from './dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  renderAuditMessage,
  getCategoryFromActionCode,
  getSeverityFromActionCode,
} from '../audit-logs/audit-templates';
import { INVOICE_STATUS, getStatusLabel } from 'src/invoices/dto';
import {
  assertCanCancelPacking,
  recalcInvoiceStatusAfterPackingCancel,
} from '../common/packing-status.util';
import { LarkLoadingNotificationService } from '../lark-sync/services/lark-loading-notification.service';
import { LarkProductSyncService } from '../lark-sync/services/lark-product-sync.service';
import {
  applyPackingToConsignments,
  recalcConsignmentStatusAfterPackingCancel,
} from '../common/consignment-packing.util';
import {
  buildInventoryLogActor,
  InventoryLogActor,
} from '../common/inventory-log.util';
import { assertCanDeliverForCustomers } from '../common/debt-delivery.util';
import { resolveActivePackingInvoiceTargets } from '../common/packing-invoice-target.util';
import { buildColdCargoWarning } from '../common/cold-cargo.util';
import { USER_PUBLIC_SELECT } from '../common/user-select.util';
import { CARRIER_BRIEF_SELECT } from '../carriers/delivery-choice';
import { TripPlannerService } from '../vehicle-tracking/planning/trip-planner.service';

/** Xe hiển thị trên danh sách / chi tiết phiếu loading */
export const LOADING_VEHICLE_SELECT = {
  id: true,
  plate: true,
  vehicleType: true,
} as const;

/**
 * Số kiện từng chứng từ gửi lên theo id dòng sẽ ghi: hoá đơn đã huỷ → cộng vào bản còn hiệu lực (targetOf).
 * Không gửi `packages` → null (giữ cách cũ: chỉ có tổng số kiện).
 */
export function docPackages(
  packages: LoadingDocPackagesDto[] | undefined,
  targetOf: Map<number, number>,
): { invoice: Map<number, number>; consignment: Map<number, number> } | null {
  if (!packages) return null;
  const invoice = new Map<number, number>();
  const consignment = new Map<number, number>();
  for (const p of packages) {
    if (p.invoiceId != null) {
      const target = targetOf.get(p.invoiceId) ?? p.invoiceId;
      invoice.set(target, (invoice.get(target) ?? 0) + p.numberOfPackages);
    } else if (p.consignmentId != null)
      consignment.set(p.consignmentId, p.numberOfPackages);
  }
  return { invoice, consignment };
}

/** Tổng số kiện phiếu = cộng số kiện từng chứng từ; chứng từ nào thiếu → lỗi */
export function packagesTotal(
  rows: { numberOfPackages: number | null }[],
): number {
  if (rows.some((r) => r.numberOfPackages == null || r.numberOfPackages < 1))
    throw new BadRequestException(
      'Nhập số kiện cho từng hoá đơn / phiếu ký gửi',
    );
  return rows.reduce((sum, r) => sum + r.numberOfPackages!, 0);
}

/**
 * Chứng từ (khoá `invoice:id` / `consignment:id`) đã có báo đơn giao hàng còn hiệu lực —
 * số kiện của chứng từ đó trên phiếu loading không được sửa nữa.
 */
export async function deliveredDocKeys(
  db: any,
  rows: { invoiceId: number | null; consignmentId: number | null }[],
): Promise<Set<string>> {
  const invoiceIds = rows
    .map((r) => r.invoiceId)
    .filter((x): x is number => x != null);
  const consignmentIds = rows
    .map((r) => r.consignmentId)
    .filter((x): x is number => x != null);
  if (!invoiceIds.length && !consignmentIds.length) return new Set();
  const slips: { invoiceId: number | null; consignmentId: number | null }[] =
    await db.packingSlipInvoice.findMany({
      where: {
        packingSlip: { cancelledAt: null },
        OR: [
          { invoiceId: { in: invoiceIds } },
          { consignmentId: { in: consignmentIds } },
        ],
      },
      select: { invoiceId: true, consignmentId: true },
    });
  return new Set(slips.map(docKeyOf));
}

const docKeyOf = (r: { invoiceId: number | null; consignmentId: number | null }) =>
  r.invoiceId != null ? `invoice:${r.invoiceId}` : `consignment:${r.consignmentId}`;

@Injectable()
export class PackingLoadingsService {
  constructor(
    private prisma: PrismaService,
    private auditLogsService: AuditLogsService,
    private larkLoadingNotification: LarkLoadingNotificationService,
    private larkProductSync: LarkProductSyncService,
    private tripPlanner: TripPlannerService,
  ) {}

  async findAll(query: PackingLoadingQueryDto) {
    const {
      branchId,
      invoiceId,
      search,
      limit,
      pageSize,
      currentItem = 0,
    } = query;
    const take = limit || pageSize || 15;

    const where: any = {};

    if (branchId) {
      where.branchId = branchId;
    }

    if (invoiceId) {
      where.invoices = {
        some: {
          invoiceId: invoiceId,
        },
      };
    }

    if (search) {
      where.OR = [
        { code: { contains: search, mode: 'insensitive' } },
        { note: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.packingLoading.findMany({
        where,
        include: {
          branch: { select: { id: true, name: true } },
          creator: { select: { id: true, name: true } },
          loadingBy: { select: { id: true, name: true } },
          vehicle: { select: LOADING_VEHICLE_SELECT },
          invoices: {
            include: {
              invoice: {
                select: {
                  id: true,
                  code: true,
                  customerId: true,
                  purchaseDate: true,
                  grandTotal: true,
                  customer: {
                    select: {
                      id: true,
                      name: true,
                      contactNumber: true,
                    },
                  },
                },
              },
              consignment: {
                select: {
                  id: true,
                  code: true,
                  customerId: true,
                  consignDate: true,
                  grandTotal: true,
                  customer: {
                    select: { id: true, name: true, contactNumber: true },
                  },
                },
              },
            },
          },
          images: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: currentItem,
        take: take,
      }),
      this.prisma.packingLoading.count({ where }),
    ]);

    return { data, total };
  }

  async findOne(id: number) {
    const packingLoading = await this.prisma.packingLoading.findUnique({
      where: { id },
      include: {
        branch: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true } },
        loadingBy: { select: { id: true, name: true } },
        vehicle: { select: LOADING_VEHICLE_SELECT },
        invoices: {
          include: {
            invoice: {
              select: {
                id: true,
                code: true,
                customerId: true,
                purchaseDate: true,
                grandTotal: true,
                deliveryMode: true,
                deliveryCarrier: { select: CARRIER_BRIEF_SELECT },
                customer: {
                  select: {
                    id: true,
                    name: true,
                    contactNumber: true,
                  },
                },
                details: {
                  where: { product: { cargoType: 'COLD' } },
                  select: {
                    productId: true,
                    productCode: true,
                    productName: true,
                    product: {
                      select: {
                        id: true,
                        code: true,
                        name: true,
                        cargoType: true,
                      },
                    },
                  },
                },
              },
            },
            consignment: {
              select: {
                id: true,
                code: true,
                customerId: true,
                consignDate: true,
                grandTotal: true,
                deliveryMode: true,
                deliveryCarrier: { select: CARRIER_BRIEF_SELECT },
                customer: {
                  select: { id: true, name: true, contactNumber: true },
                },
              },
            },
          },
        },
        images: true,
      },
    });

    if (!packingLoading) {
      throw new NotFoundException(`Packing loading with ID ${id} not found`);
    }

    // Chứng từ đã có báo đơn giao hàng → form khoá ô số kiện
    const delivered = await deliveredDocKeys(
      this.prisma,
      packingLoading.invoices,
    );
    return {
      ...packingLoading,
      invoices: packingLoading.invoices.map((r) => ({
        ...r,
        hasDeliverySlip: delivered.has(docKeyOf(r)),
      })),
      ...buildColdCargoWarning(packingLoading.invoices),
    };
  }

  async create(dto: CreatePackingLoadingDto, userId: number) {
    // 1 phiếu loading chứa được cả hóa đơn lẫn phiếu ký gửi (cùng chi nhánh)
    const consignmentIds = [...new Set(dto.consignmentIds ?? [])];
    const hasInvoices = (dto.invoiceIds?.length ?? 0) > 0;
    if (!hasInvoices && consignmentIds.length === 0) {
      throw new BadRequestException('Chọn ít nhất 1 hóa đơn hoặc phiếu ký gửi');
    }
    const touchedProductIds = new Set<number>();

    const packingLoading = await this.prisma.$transaction(async (tx) => {
      await this.assertVehicle(tx, dto.vehicleId, dto.branchId);

      const { ids: invoiceIds, targetOf } = hasInvoices
        ? await resolveActivePackingInvoiceTargets(tx, dto.invoiceIds!)
        : { ids: [] as number[], targetOf: new Map<number, number>() };
      let invoiceBranchId: number | null | undefined;
      if (hasInvoices) {
        const invoices = await tx.invoice.findMany({
          where: { id: { in: invoiceIds } },
          select: {
            id: true,
            code: true,
            status: true,
            branchId: true,
            customerId: true,
            orderId: true,
          },
        });

        if (invoices.length === 0) {
          throw new BadRequestException('Không tìm thấy hóa đơn');
        }

        await assertCanDeliverForCustomers(
          tx,
          invoices.map((invoice) => invoice.customerId),
        );

        // Chặn loading cho hóa đơn đã giao hàng thành công (DELIVERED)
        // hoặc đã hoàn thành (COMPLETED).
        const delivered = invoices.find(
          (inv) =>
            inv.status === INVOICE_STATUS.DELIVERED ||
            inv.status === INVOICE_STATUS.COMPLETED,
        );
        if (delivered) {
          throw new BadRequestException(
            `Hóa đơn ${delivered.code} đã giao hàng, không thể loading`,
          );
        }

        invoiceBranchId = invoices[0].branchId;
        const hasDifferentBranch = invoices.some(
          (inv) => inv.branchId !== invoiceBranchId,
        );

        if (hasDifferentBranch) {
          throw new BadRequestException('Các hóa đơn phải cùng chi nhánh');
        }
      }

      if (consignmentIds.length > 0) {
        const consignments = await tx.consignment.findMany({
          where: { id: { in: consignmentIds } },
          select: { id: true, branchId: true },
        });
        if (consignments.length !== consignmentIds.length) {
          throw new BadRequestException('Không tìm thấy phiếu ký gửi');
        }
        const branchOf =
          invoiceBranchId !== undefined
            ? invoiceBranchId
            : consignments[0].branchId;
        if (consignments.some((c) => c.branchId !== branchOf)) {
          throw new BadRequestException(
            hasInvoices
              ? 'Hóa đơn và phiếu ký gửi phải cùng chi nhánh'
              : 'Các phiếu ký gửi phải cùng chi nhánh',
          );
        }
      }

      const code = await this.generateCode(tx);

      // Số kiện từng chứng từ (có `packages`) → tổng số kiện phiếu = cộng các dòng
      const pk = docPackages(dto.packages, targetOf);
      const docRows = [
        ...invoiceIds.map((invoiceId) => ({
          invoiceId,
          numberOfPackages: pk?.invoice.get(invoiceId) ?? null,
        })),
        ...consignmentIds.map((consignmentId) => ({
          consignmentId,
          numberOfPackages: pk?.consignment.get(consignmentId) ?? null,
        })),
      ];

      const created = await tx.packingLoading.create({
        data: {
          code,
          branchId: dto.branchId,
          loadingById: dto.loadingById,
          vehicleId: dto.vehicleId,
          numberOfPackages: pk
            ? packagesTotal(docRows)
            : dto.numberOfPackages,
          note: dto.note,
          createdBy: userId,
          invoices: { create: docRows },
          images: dto.imageUrls
            ? { create: dto.imageUrls.map((url) => ({ imageUrl: url })) }
            : undefined,
        },
        include: {
          branch: true,
          creator: { select: USER_PUBLIC_SELECT },
          loadingBy: { select: USER_PUBLIC_SELECT },
          invoices: { include: { invoice: true, consignment: true } },
          images: true,
        },
      });

      if (consignmentIds.length > 0) {
        // Fetch người thực hiện trong tx để ghi userId/createdByName vào
        // InventoryLog CONSIGNMENT_OUT (truy vết ai xuất kho ký gửi).
        const consignActorUser = await tx.user.findUnique({
          where: { id: userId },
          select: { name: true, email: true },
        });
        const consignActor: InventoryLogActor = buildInventoryLogActor(
          userId,
          consignActorUser?.name || consignActorUser?.email,
        );
        const touched = await applyPackingToConsignments(
          tx,
          consignmentIds,
          'loading',
          consignActor,
        );
        for (const productId of touched) touchedProductIds.add(productId);

        // Ghi audit log cho action xuất kho ký gửi (truy vết ai trừ kho ký gửi).
        await this.auditLogsService.create({
          actionType: 'POST',
          actionCode: 'CONSIGNMENT_STOCK_OUT',
          entityType: 'consignments',
          entityCode: created.code,
          category: getCategoryFromActionCode('CONSIGNMENT_STOCK_OUT'),
          severity: getSeverityFromActionCode('CONSIGNMENT_STOCK_OUT'),
          snapshot: {
            packingCode: created.code,
            packingType: 'loading',
            consignmentIds,
            productCount: touched.size,
          },
          message: renderAuditMessage('CONSIGNMENT_STOCK_OUT', {
            consignmentCode: created.code,
            productCount: touched.size,
          }),
          messageTemplate: 'CONSIGNMENT_STOCK_OUT',
          userId,
          userName:
            consignActorUser?.name || consignActorUser?.email || 'System',
          branchId: created.branchId || undefined,
        });
      }

      if (invoiceIds.length > 0) {
        await tx.invoice.updateMany({
          where: {
            id: { in: invoiceIds },
            status: {
              notIn: [
                INVOICE_STATUS.CANCELLED,
                INVOICE_STATUS.COMPLETED,
                INVOICE_STATUS.DELIVERED,
              ],
            },
          },
          data: {
            status: INVOICE_STATUS.LOADING,
            statusValue: getStatusLabel(INVOICE_STATUS.LOADING),
          },
        });
      }

      return created;
    });

    for (const productId of touchedProductIds) {
      this.larkProductSync.enqueueSync(productId);
    }

    // Audit log ngoài transaction
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, email: true },
    });

    await this.auditLogsService.create({
      actionType: 'POST',
      actionCode: 'PACKING_LOADING_CREATE',
      entityType: 'packing_loadings',
      entityId: packingLoading.id.toString(),
      entityCode: packingLoading.code,
      category: getCategoryFromActionCode('PACKING_LOADING_CREATE'),
      severity: getSeverityFromActionCode('PACKING_LOADING_CREATE'),
      snapshot: this.buildPackingLoadingSnapshot(packingLoading),
      message: renderAuditMessage('PACKING_LOADING_CREATE', {
        packingCode: packingLoading.code,
      }),
      messageTemplate: 'PACKING_LOADING_CREATE',
      userId,
      userName: user?.name || user?.email || 'System',
      branchId: packingLoading.branchId || undefined,
    });

    // Gửi card thông báo loading vào Lark group theo chi nhánh
    // (fire-and-forget — lỗi gửi không làm fail việc tạo phiếu)
    // (phiếu chỉ có ký gửi: không gửi, như trước)
    if (hasInvoices) {
      this.larkLoadingNotification.notifyLoadingCreatedAsync(packingLoading.id);
    }
    // Lập chuyến giao hàng theo xe của phiếu (chạy nền, lỗi không chặn tạo phiếu)
    this.tripPlanner.onLoadingCreated(packingLoading.id);

    return packingLoading;
  }

  /**
   * Gửi lại thủ công card loading lên Lark group.
   * CHỜ kết quả để báo lỗi rõ ràng cho người dùng.
   */
  async resendLarkNotification(id: number) {
    await this.findOne(id); // đảm bảo tồn tại → 404 nếu không có
    await this.larkLoadingNotification.resendLoadingNotification(id);
    return { message: 'Đã gửi lại thông báo loading lên Lark' };
  }

  async update(id: number, dto: UpdatePackingLoadingDto, userId?: number) {
    const packingLoading = await this.findOne(id);

    const updated = await this.prisma.$transaction(async (tx) => {
      // Đổi xe hoặc đổi chi nhánh → xe (mới hoặc đang gán) phải thuộc chi nhánh của phiếu
      const vehicleId = dto.vehicleId ?? packingLoading.vehicleId;
      if (
        vehicleId &&
        (dto.vehicleId !== undefined || dto.branchId !== undefined)
      )
        await this.assertVehicle(
          tx,
          vehicleId,
          dto.branchId ?? packingLoading.branchId,
        );
      // Phiếu ký gửi đã xuất kho lúc tạo loading → không thêm / bớt khi sửa
      const consignmentIds = (packingLoading.invoices || [])
        .map((i) => i.consignmentId)
        .filter((cid): cid is number => cid != null);
      if (
        dto.consignmentIds &&
        (dto.consignmentIds.length !== consignmentIds.length ||
          dto.consignmentIds.some((cid) => !consignmentIds.includes(cid)))
      ) {
        throw new BadRequestException(
          'Không thêm / bớt phiếu ký gửi khi sửa loading (đã xuất kho lúc tạo phiếu)',
        );
      }
      const resolved = dto.invoiceIds
        ? await resolveActivePackingInvoiceTargets(tx, dto.invoiceIds)
        : undefined;
      const invoiceIds = resolved?.ids;
      if (invoiceIds && invoiceIds.length === 0 && !consignmentIds.length) {
        throw new BadRequestException(
          'Chọn ít nhất 1 hóa đơn hoặc phiếu ký gửi',
        );
      }
      if (invoiceIds?.length) {
        const invoices = await tx.invoice.findMany({
          where: { id: { in: invoiceIds } },
          select: { id: true, branchId: true, customerId: true },
        });

        await assertCanDeliverForCustomers(
          tx,
          invoices.map((invoice) => invoice.customerId),
        );

        const firstBranchId = invoices[0].branchId;
        const hasDifferentBranch = invoices.some(
          (inv) => inv.branchId !== firstBranchId,
        );

        if (hasDifferentBranch) {
          throw new BadRequestException('Các hóa đơn phải cùng chi nhánh');
        }
      }

      // Số kiện từng chứng từ (có `packages`): dòng hoá đơn (gửi lại / giữ nguyên) + dòng ký gửi (giữ nguyên)
      const pk = docPackages(dto.packages, resolved?.targetOf ?? new Map());
      const oldRows = packingLoading.invoices || [];
      const invoiceRows = invoiceIds
        ? invoiceIds.map((invoiceId) => ({
            invoiceId,
            numberOfPackages:
              pk?.invoice.get(invoiceId) ??
              oldRows.find((r) => r.invoiceId === invoiceId)
                ?.numberOfPackages ??
              null,
          }))
        : oldRows
            .filter((r) => r.invoiceId != null)
            .map((r) => ({
              invoiceId: r.invoiceId!,
              numberOfPackages:
                pk?.invoice.get(r.invoiceId!) ?? r.numberOfPackages,
            }));
      const consignmentRows = oldRows
        .filter((r) => r.consignmentId != null)
        .map((r) => ({
          consignmentId: r.consignmentId!,
          numberOfPackages:
            pk?.consignment.get(r.consignmentId!) ?? r.numberOfPackages,
        }));

      // Chứng từ đã có báo đơn giao hàng: không sửa số kiện (phiếu cũ chưa có số kiện từng chứng từ thì được điền)
      const delivered = await deliveredDocKeys(tx, oldRows);
      if (delivered.size) {
        const changed = [...invoiceRows, ...consignmentRows].filter((r) => {
          const key = docKeyOf({
            invoiceId: 'invoiceId' in r ? r.invoiceId : null,
            consignmentId: 'consignmentId' in r ? r.consignmentId : null,
          });
          const old = oldRows.find((o) => docKeyOf(o) === key);
          return (
            delivered.has(key) &&
            old?.numberOfPackages != null &&
            old.numberOfPackages !== r.numberOfPackages
          );
        });
        if (changed.length) {
          const codes = changed.map((r) => {
            const old = oldRows.find((o) =>
              'invoiceId' in r
                ? o.invoiceId === r.invoiceId
                : o.consignmentId === r.consignmentId,
            );
            return old?.invoice?.code ?? old?.consignment?.code ?? '';
          });
          throw new BadRequestException(
            `Không sửa được số kiện ${codes.join(', ')}: đã có báo đơn giao hàng`,
          );
        }
        if (
          !pk &&
          dto.numberOfPackages !== undefined &&
          dto.numberOfPackages !== packingLoading.numberOfPackages
        )
          throw new BadRequestException(
            'Không sửa được số kiện: chứng từ trong phiếu đã có báo đơn giao hàng',
          );
      }

      const updateData: any = {
        branchId: dto.branchId,
        loadingById: dto.loadingById,
        vehicleId: dto.vehicleId,
        numberOfPackages: pk
          ? packagesTotal([...invoiceRows, ...consignmentRows])
          : dto.numberOfPackages,
        note: dto.note,
      };

      if (invoiceIds) {
        // Chỉ thay dòng hóa đơn, giữ dòng phiếu ký gửi
        await tx.packingLoadingInvoice.deleteMany({
          where: { packingLoadingId: id, invoiceId: { not: null } },
        });
        updateData.invoices = { create: invoiceRows };
      }
      if (pk) {
        const keep = invoiceIds ? consignmentRows : [...invoiceRows, ...consignmentRows];
        for (const r of keep)
          await tx.packingLoadingInvoice.updateMany({
            where: {
              packingLoadingId: id,
              ...('invoiceId' in r
                ? { invoiceId: r.invoiceId }
                : { consignmentId: r.consignmentId }),
            },
            data: { numberOfPackages: r.numberOfPackages },
          });
      }

      if (dto.imageUrls) {
        await tx.packingLoadingImage.deleteMany({
          where: { packingLoadingId: id },
        });
        updateData.images = {
          create: dto.imageUrls.map((url) => ({ imageUrl: url })),
        };
      }

      return tx.packingLoading.update({
        where: { id },
        data: updateData,
        include: {
          branch: true,
          creator: { select: USER_PUBLIC_SELECT },
          loadingBy: { select: USER_PUBLIC_SELECT },
          invoices: { include: { invoice: true } },
          images: true,
        },
      });
    });

    // Audit log ngoài transaction
    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      await this.auditLogsService.create({
        actionType: 'PUT',
        actionCode: 'PACKING_LOADING_UPDATE',
        entityType: 'packing_loadings',
        entityId: id.toString(),
        entityCode: packingLoading.code,
        category: getCategoryFromActionCode('PACKING_LOADING_CREATE'),
        severity: getSeverityFromActionCode('PACKING_LOADING_CREATE'),
        snapshot: this.buildPackingLoadingSnapshot(updated),
        message: `Cập nhật phiếu xếp hàng lên xe ${packingLoading.code}`,
        messageTemplate: 'PACKING_LOADING_UPDATE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: packingLoading.branchId || undefined,
      });
    }
    this.tripPlanner.onLoadingUpdated(id);

    return updated;
  }

  async remove(id: number, userId?: number) {
    const packingLoading = await this.findOne(id);

    const invoiceIds: number[] = (packingLoading.invoices || [])
      .map((i: any) => i.invoiceId)
      .filter((v: any) => v != null);
    const consignmentIds: number[] = (packingLoading.invoices || [])
      .map((i: any) => i.consignmentId)
      .filter((v: any) => v != null);

    const touchedProductIds = new Set<number>();

    await this.prisma.$transaction(async (tx) => {
      if (invoiceIds.length > 0) {
        await assertCanCancelPacking(tx, invoiceIds, 'loading', id);
      }

      await tx.packingLoading.update({
        where: { id },
        data: { cancelledAt: new Date(), cancelledById: userId ?? null },
      });

      if (invoiceIds.length > 0) {
        await recalcInvoiceStatusAfterPackingCancel(tx, invoiceIds);
      }
      if (consignmentIds.length > 0) {
        const touched = await recalcConsignmentStatusAfterPackingCancel(
          tx,
          consignmentIds,
        );
        for (const productId of touched) touchedProductIds.add(productId);
      }
    });

    for (const productId of touchedProductIds) {
      this.larkProductSync.enqueueSync(productId);
    }
    this.tripPlanner.onLoadingCancelled(id);

    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      await this.auditLogsService.create({
        actionType: 'DELETE',
        actionCode: 'PACKING_LOADING_DELETE',
        entityType: 'packing_loadings',
        entityId: id.toString(),
        entityCode: packingLoading.code,
        category: getCategoryFromActionCode('PACKING_LOADING_DELETE'),
        severity: getSeverityFromActionCode('PACKING_LOADING_DELETE'),
        snapshot: this.buildPackingLoadingSnapshot(packingLoading),
        message: renderAuditMessage('PACKING_LOADING_DELETE', {
          packingCode: packingLoading.code,
        }),
        messageTemplate: 'PACKING_LOADING_DELETE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: packingLoading.branchId || undefined,
      });
    }

    return { message: 'Hủy phiếu xếp hàng lên xe thành công' };
  }

  /** Xe chọn được cho phiếu loading: xe đang dùng của chi nhánh, sắp theo biển số */
  vehicleOptions(branchId: number) {
    return this.prisma.vehicle.findMany({
      where: { branchId, isActive: true },
      select: { id: true, plate: true, label: true, vehicleType: true },
      orderBy: { plate: 'asc' },
    });
  }

  /** Xe phải tồn tại, đang dùng và cùng chi nhánh với phiếu loading */
  private async assertVehicle(
    tx: Prisma.TransactionClient,
    vehicleId: number,
    branchId: number,
  ) {
    const vehicle = await tx.vehicle.findUnique({
      where: { id: vehicleId },
      select: { branchId: true, isActive: true, plate: true },
    });
    if (!vehicle || !vehicle.isActive)
      throw new BadRequestException('Xe không tồn tại hoặc đã ngừng dùng');
    if (vehicle.branchId !== branchId)
      throw new BadRequestException(
        `Xe ${vehicle.plate} không thuộc chi nhánh của phiếu loading`,
      );
  }

  private async generateCode(tx: any): Promise<string> {
    const lastPackingLoading = await tx.packingLoading.findFirst({
      orderBy: { id: 'desc' },
      select: { code: true },
    });

    let nextNumber = 1;
    if (lastPackingLoading) {
      const match = lastPackingLoading.code.match(/DLD(\d+)/);
      if (match) {
        nextNumber = parseInt(match[1]) + 1;
      }
    }

    return `DLD${nextNumber.toString().padStart(6, '0')}`;
  }

  private buildPackingLoadingSnapshot(pl: any) {
    return {
      code: pl.code,
      branchId: pl.branchId,
      branchName: pl.branch?.name,
      loadingByName: pl.loadingBy?.name,
      numberOfPackages: pl.numberOfPackages,
      note: pl.note,
      invoices: (pl.invoices || []).map((i: any) => ({
        invoiceId: i.invoiceId,
        invoiceCode: i.invoice?.code,
      })),
    };
  }
}
