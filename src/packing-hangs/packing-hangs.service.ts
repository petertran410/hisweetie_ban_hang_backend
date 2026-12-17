import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreatePackingHangDto,
  UpdatePackingHangDto,
  PackingHangQueryDto,
} from './dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  renderAuditMessage,
  getCategoryFromActionCode,
  getSeverityFromActionCode,
} from '../audit-logs/audit-templates';
import { INVOICE_STATUS, getStatusLabel } from 'src/invoices/dto';
import { LarkProductSyncService } from '../lark-sync/services/lark-product-sync.service';
import {
  assertCanCancelPacking,
  recalcInvoiceStatusAfterPackingCancel,
} from '../common/packing-status.util';
import {
  applyPackingToConsignments,
  recalcConsignmentStatusAfterPackingCancel,
} from '../common/consignment-packing.util';
import {
  buildInventoryLogActor,
  InventoryLogActor,
} from '../common/inventory-log.util';
import { assertCanDeliverForCustomers } from '../common/debt-delivery.util';
import { resolveActivePackingInvoiceIds } from '../common/packing-invoice-target.util';
import { buildColdCargoWarning } from '../common/cold-cargo.util';
import { USER_PUBLIC_SELECT } from '../common/user-select.util';
import {
  CODE_LOCK_TX_OPTIONS,
  lockDocumentCode,
} from '../common/document-code-lock.util';

@Injectable()
export class PackingHangsService {
  constructor(
    private prisma: PrismaService,
    private auditLogsService: AuditLogsService,
    private larkProductSync: LarkProductSyncService,
  ) {}

  async findAll(query: PackingHangQueryDto) {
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
      this.prisma.packingHang.findMany({
        where,
        include: {
          branch: { select: { id: true, name: true } },
          creator: { select: { id: true, name: true } },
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
      this.prisma.packingHang.count({ where }),
    ]);

    return { data, total };
  }

  async findOne(id: number) {
    const packingHang = await this.prisma.packingHang.findUnique({
      where: { id },
      include: {
        branch: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true } },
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
          },
        },
        images: true,
      },
    });

    if (!packingHang) {
      throw new NotFoundException(`Packing hang with ID ${id} not found`);
    }

    return {
      ...packingHang,
      ...buildColdCargoWarning(packingHang.invoices),
    };
  }

  async create(dto: CreatePackingHangDto, userId: number) {
    const isConsignment = !!dto.consignmentIds && dto.consignmentIds.length > 0;
    const touchedProductIds = new Set<number>();

    const packingHang = await this.prisma.$transaction(async (tx) => {
      if (isConsignment) {
        const code = await this.generateCode(tx);
        const created = await tx.packingHang.create({
          data: {
            code,
            branchId: dto.branchId,
            numberOfPackages: dto.numberOfPackages,
            note: dto.note,
            createdBy: userId,
            invoices: {
              create: dto.consignmentIds!.map((consignmentId) => ({
                consignmentId,
              })),
            },
            images: dto.imageUrls
              ? { create: dto.imageUrls.map((url) => ({ imageUrl: url })) }
              : undefined,
          },
          include: {
            branch: true,
            creator: { select: USER_PUBLIC_SELECT },
            invoices: { include: { invoice: true, consignment: true } },
            images: true,
          },
        });

        // Đóng hàng → PACKED (+ trừ kho lần đầu rời CONFIRMED)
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
          dto.consignmentIds!,
          'dong-hang',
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
            packingType: 'dong-hang',
            consignmentIds: dto.consignmentIds,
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

        return created;
      }

      const invoiceIds = await resolveActivePackingInvoiceIds(
        tx,
        dto.invoiceIds ?? [],
      );
      const invoices = await tx.invoice.findMany({
        where: {
          id: { in: invoiceIds },
        },
        select: {
          id: true,
          code: true,
          status: true,
          branchId: true,
          customerId: true,
        },
      });

      if (invoices.length === 0) {
        throw new BadRequestException('Không tìm thấy hóa đơn');
      }

      await assertCanDeliverForCustomers(
        tx,
        invoices.map((invoice) => invoice.customerId),
      );

      // Chặn đóng hàng cho hóa đơn đã giao hàng thành công (DELIVERED)
      // hoặc đã hoàn thành (COMPLETED).
      const delivered = invoices.find(
        (inv) =>
          inv.status === INVOICE_STATUS.DELIVERED ||
          inv.status === INVOICE_STATUS.COMPLETED,
      );
      if (delivered) {
        throw new BadRequestException(
          `Hóa đơn ${delivered.code} đã giao hàng, không thể đóng hàng`,
        );
      }

      const firstBranchId = invoices[0].branchId;
      const hasDifferentBranch = invoices.some(
        (inv) => inv.branchId !== firstBranchId,
      );

      if (hasDifferentBranch) {
        throw new BadRequestException('Các hóa đơn phải cùng chi nhánh');
      }

      const code = await this.generateCode(tx);

      const created = await tx.packingHang.create({
        data: {
          code,
          branchId: dto.branchId,
          numberOfPackages: dto.numberOfPackages,
          note: dto.note,
          createdBy: userId,
          invoices: {
            create: invoiceIds.map((invoiceId) => ({
              invoiceId,
            })),
          },
          images: dto.imageUrls
            ? {
                create: dto.imageUrls.map((url) => ({
                  imageUrl: url,
                })),
              }
            : undefined,
        },
        include: {
          branch: true,
          creator: { select: USER_PUBLIC_SELECT },
          invoices: {
            include: {
              invoice: true,
            },
          },
          images: true,
        },
      });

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
          status: INVOICE_STATUS.PACKED,
          statusValue: getStatusLabel(INVOICE_STATUS.PACKED),
        },
      });

      return created;
    }, CODE_LOCK_TX_OPTIONS);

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
      actionCode: 'PACKING_HANG_CREATE',
      entityType: 'packing_hangs',
      entityId: packingHang.id.toString(),
      entityCode: packingHang.code,
      category: getCategoryFromActionCode('PACKING_HANG_CREATE'),
      severity: getSeverityFromActionCode('PACKING_HANG_CREATE'),
      snapshot: this.buildPackingHangSnapshot(packingHang),
      message: renderAuditMessage('PACKING_HANG_CREATE', {
        packingCode: packingHang.code,
      }),
      messageTemplate: 'PACKING_HANG_CREATE',
      userId,
      userName: user?.name || user?.email || 'System',
      branchId: packingHang.branchId || undefined,
    });

    return packingHang;
  }

  async update(id: number, dto: UpdatePackingHangDto, userId?: number) {
    const packingHang = await this.findOne(id);

    const updated = await this.prisma.$transaction(async (tx) => {
      const invoiceIds = dto.invoiceIds
        ? await resolveActivePackingInvoiceIds(tx, dto.invoiceIds)
        : undefined;
      if (invoiceIds) {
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

      const updateData: any = {
        branchId: dto.branchId,
        numberOfPackages: dto.numberOfPackages,
        note: dto.note,
      };

      if (invoiceIds) {
        await tx.packingHangInvoice.deleteMany({
          where: { packingHangId: id },
        });
        updateData.invoices = {
          create: invoiceIds.map((invoiceId) => ({ invoiceId })),
        };
      }

      if (dto.imageUrls) {
        await tx.packingHangImage.deleteMany({ where: { packingHangId: id } });
        updateData.images = {
          create: dto.imageUrls.map((url) => ({ imageUrl: url })),
        };
      }

      return tx.packingHang.update({
        where: { id },
        data: updateData,
        include: {
          branch: true,
          creator: { select: USER_PUBLIC_SELECT },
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
        actionCode: 'PACKING_HANG_UPDATE',
        entityType: 'packing_hangs',
        entityId: id.toString(),
        entityCode: packingHang.code,
        category: getCategoryFromActionCode('PACKING_HANG_CREATE'),
        severity: getSeverityFromActionCode('PACKING_HANG_CREATE'),
        snapshot: this.buildPackingHangSnapshot(updated),
        message: `Cập nhật phiếu treo hàng ${packingHang.code}`,
        messageTemplate: 'PACKING_HANG_UPDATE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: packingHang.branchId || undefined,
      });
    }

    return updated;
  }

  async remove(id: number, userId?: number) {
    const packingHang = await this.findOne(id);

    const invoiceIds: number[] = (packingHang.invoices || [])
      .map((i: any) => i.invoiceId)
      .filter((v: any) => v != null);
    const consignmentIds: number[] = (packingHang.invoices || [])
      .map((i: any) => i.consignmentId)
      .filter((v: any) => v != null);

    const touchedProductIds = new Set<number>();

    await this.prisma.$transaction(async (tx) => {
      if (invoiceIds.length > 0) {
        await assertCanCancelPacking(tx, invoiceIds, 'dong-hang', id);
      }

      await tx.packingHang.update({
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

    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      await this.auditLogsService.create({
        actionType: 'DELETE',
        actionCode: 'PACKING_HANG_DELETE',
        entityType: 'packing_hangs',
        entityId: id.toString(),
        entityCode: packingHang.code,
        category: getCategoryFromActionCode('PACKING_HANG_DELETE'),
        severity: getSeverityFromActionCode('PACKING_HANG_DELETE'),
        snapshot: this.buildPackingHangSnapshot(packingHang),
        message: renderAuditMessage('PACKING_HANG_DELETE', {
          packingCode: packingHang.code,
        }),
        messageTemplate: 'PACKING_HANG_DELETE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: packingHang.branchId || undefined,
      });
    }

    return { message: 'Hủy phiếu treo hàng thành công' };
  }

  private async generateCode(tx: any): Promise<string> {
    // Mã = số của phiếu mới nhất + 1 → 2 người tạo phiếu cùng lúc sẽ ra trùng
    // mã (code @unique → 1 bên lỗi). Khóa theo transaction để sinh mã lần
    // lượt (xem document-code-lock.util); khóa tự nhả khi commit/rollback.
    await lockDocumentCode(tx, 'packingHangs.generateCode');
    const lastPackingHang = await tx.packingHang.findFirst({
      orderBy: { id: 'desc' },
      select: { code: true },
    });

    let nextNumber = 1;
    if (lastPackingHang) {
      const match = lastPackingHang.code.match(/DDH(\d+)/);
      if (match) {
        nextNumber = parseInt(match[1]) + 1;
      }
    }

    return `DDH${nextNumber.toString().padStart(6, '0')}`;
  }

  private buildPackingHangSnapshot(ph: any) {
    return {
      code: ph.code,
      branchId: ph.branchId,
      branchName: ph.branch?.name,
      numberOfPackages: ph.numberOfPackages,
      note: ph.note,
      invoices: (ph.invoices || []).map((i: any) => ({
        invoiceId: i.invoiceId,
        invoiceCode: i.invoice?.code,
      })),
    };
  }
}
