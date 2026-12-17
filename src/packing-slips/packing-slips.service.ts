import {
  Injectable,
  NotFoundException,
  BadRequestException,
  BadGatewayException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreatePackingSlipDto,
  UpdatePackingSlipDto,
  PackingSlipQueryDto,
} from './dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  renderAuditMessage,
  getCategoryFromActionCode,
  getSeverityFromActionCode,
} from '../audit-logs/audit-templates';
import { INVOICE_STATUS, getStatusLabel } from 'src/invoices/dto';
import { N8nNotifyService } from '../n8n-notify/n8n-notify.service';
import { CARRIER_NOTIFY_SELECT } from '../carriers/carrier-line';
import { LarkProductSyncService } from '../lark-sync/services/lark-product-sync.service';
import {
  applyPackingToConsignments,
  recalcConsignmentStatusAfterPackingCancel,
} from '../common/consignment-packing.util';
import {
  buildInventoryLogActor,
  InventoryLogActor,
} from '../common/inventory-log.util';
import {
  assertCanCancelPacking,
  recalcInvoiceStatusAfterPackingCancel,
} from '../common/packing-status.util';
import { assertCanDeliverForCustomers } from '../common/debt-delivery.util';
import { resolveActivePackingInvoiceTargets } from '../common/packing-invoice-target.util';
import {
  docPackages,
  packagesTotal,
} from '../common/packing-doc-packages.util';
import { InternalFinanceService } from '../internal-finance/internal-finance.service';
import { INTERNAL_FINANCE_STATUS } from '../internal-finance/internal-finance.constants';
import { buildColdCargoWarning } from '../common/cold-cargo.util';
import {
  LATEST_PAYMENT_NOTE,
  packingCashWarning,
  withInvoicePaymentNote,
} from '../common/payment-note.util';
import { USER_PUBLIC_SELECT } from '../common/user-select.util';
import { PushService } from '../push/push.service';
import { buildDeliveryPushes } from '../push/delivery-push.util';
import { LarkLoadingPackagesNotificationService } from '../lark-sync/services/lark-loading-packages-notification.service';
import { TripTrackerService } from '../vehicle-tracking/tracker/trip-tracker.service';
import type { PackingSlipForNotify } from '../n8n-notify/n8n-notify.service';
import {
  CODE_LOCK_TX_OPTIONS,
  lockDocumentCode,
} from '../common/document-code-lock.util';

/**
 * Dòng chứng từ của báo đơn (hoá đơn + phiếu ký gửi) kèm số kiện từng chứng từ.
 * Không gửi số kiện → giữ số kiện cũ của dòng (sửa phiếu), không có → null.
 */
function slipDocRows(
  invoiceIds: number[],
  consignmentIds: number[],
  pkg: ReturnType<typeof docPackages>,
  oldRows: {
    invoiceId: number | null;
    consignmentId?: number | null;
    numberOfPackages?: number | null;
  }[] = [],
) {
  const old = (pick: (r: (typeof oldRows)[number]) => boolean) =>
    oldRows.find(pick)?.numberOfPackages ?? null;
  return [
    ...invoiceIds.map((invoiceId) => ({
      invoiceId,
      numberOfPackages: pkg
        ? (pkg.invoice.get(invoiceId) ?? null)
        : old((r) => r.invoiceId === invoiceId),
    })),
    ...consignmentIds.map((consignmentId) => ({
      consignmentId,
      numberOfPackages: pkg
        ? (pkg.consignment.get(consignmentId) ?? null)
        : old((r) => r.consignmentId === consignmentId),
    })),
  ];
}

@Injectable()
export class PackingSlipsService {
  constructor(
    private prisma: PrismaService,
    private auditLogsService: AuditLogsService,
    private n8nNotifyService: N8nNotifyService,
    private larkProductSync: LarkProductSyncService,
    private internalFinanceService: InternalFinanceService,
    private pushService: PushService,
    private tripTracker: TripTrackerService,
    private larkLoadingPackages: LarkLoadingPackagesNotificationService,
  ) {}

  async findAll(query: PackingSlipQueryDto) {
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
      this.prisma.packingSlip.findMany({
        where,
        include: {
          branch: { select: { id: true, name: true } },
          creator: { select: { id: true, name: true } },
          expensePayer: { select: { id: true, name: true, larkUserId: true } },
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
          expenseFiles: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: currentItem,
        take: take,
      }),
      this.prisma.packingSlip.count({ where }),
    ]);

    return { data, total };
  }

  async findOne(id: number) {
    const packingSlip = await this.prisma.packingSlip.findUnique({
      where: { id },
      include: {
        branch: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true } },
        expensePayer: { select: { id: true, name: true, larkUserId: true } },
        invoices: {
          include: {
            invoice: {
              select: {
                id: true,
                code: true,
                customerId: true,
                purchaseDate: true,
                grandTotal: true,
                // Chành xe → kèm vào tin Zalo báo giao hàng (n8n)
                deliveryMode: true,
                deliveryCarrier: { select: CARRIER_NOTIFY_SELECT },
                // Ghi chú thanh toán mới nhất → cảnh báo lệch tiền mặt cần thu.
                paymentNotes: LATEST_PAYMENT_NOTE,
                customer: {
                  select: {
                    id: true,
                    code: true,
                    name: true,
                    contactNumber: true,
                  },
                },
                soldBy: {
                  select: {
                    id: true,
                    name: true,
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
                deliveryCarrier: { select: CARRIER_NOTIFY_SELECT },
                customer: {
                  select: {
                    id: true,
                    code: true,
                    name: true,
                    contactNumber: true,
                  },
                },
                soldBy: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
              },
            },
          },
        },
        images: true,
        expenseFiles: true,
      },
    });

    if (!packingSlip) {
      throw new NotFoundException(`Packing slip with ID ${id} not found`);
    }

    const invoices = withInvoicePaymentNote(packingSlip.invoices);
    return {
      ...packingSlip,
      invoices,
      ...buildColdCargoWarning(packingSlip.invoices),
      cashWarning: packingCashWarning(packingSlip, invoices),
    };
  }

  async create(dto: CreatePackingSlipDto, userId: number) {
    // Báo đơn gộp được hoá đơn và phiếu ký gửi (như phiếu loading)
    const consignmentIds = dto.consignmentIds ?? [];
    const touchedProductIds = new Set<number>();

    const packingSlip = await this.prisma.$transaction(async (tx) => {
      const code = await this.generateCode(tx);
      const { ids: invoiceIds, targetOf } =
        await resolveActivePackingInvoiceTargets(tx, dto.invoiceIds ?? []);
      if (!invoiceIds.length && !consignmentIds.length)
        throw new BadRequestException(
          'Chọn ít nhất 1 hóa đơn hoặc phiếu ký gửi',
        );
      const docRows = slipDocRows(
        invoiceIds,
        consignmentIds,
        docPackages(dto.packages, targetOf),
      );

      const [consignments, invoices] = await Promise.all([
        tx.consignment.findMany({
          where: { id: { in: consignmentIds } },
          select: { customerId: true },
        }),
        tx.invoice.findMany({
          where: { id: { in: invoiceIds } },
          select: { customerId: true },
        }),
      ]);
      await assertCanDeliverForCustomers(tx, [
        ...consignments.map((consignment) => consignment.customerId),
        ...invoices.map((invoice) => invoice.customerId),
      ]);

      const created = await tx.packingSlip.create({
        data: {
          code,
          branchId: dto.branchId,
          numberOfPackages: dto.packages
            ? packagesTotal(docRows)
            : dto.numberOfPackages,
          paymentMethod: dto.paymentMethod,
          cashAmount: dto.cashAmount || 0,
          hasFeeGuiBen: dto.hasFeeGuiBen,
          feeGuiBen: dto.feeGuiBen || 0,
          hasFeeGrab: dto.hasFeeGrab,
          feeGrab: dto.feeGrab || 0,
          hasCuocGuiHang: dto.hasCuocGuiHang,
          cuocGuiHang: dto.cuocGuiHang || 0,
          hasCuocNhanHang: dto.hasCuocNhanHang,
          cuocNhanHang: dto.cuocNhanHang || 0,
          expensePayerId: dto.expensePayerId ?? null,
          note: dto.note,
          createdBy: userId,
          invoices: { create: docRows },
          images: dto.imageUrls
            ? { create: dto.imageUrls.map((url) => ({ imageUrl: url })) }
            : undefined,
          expenseFiles:
            dto.expenseFiles && dto.expenseFiles.length > 0
              ? {
                  create: dto.expenseFiles.map((f) => ({
                    fileUrl: f.fileUrl,
                    fileName: f.fileName,
                    fileType: f.fileType,
                    fileSize: f.fileSize,
                  })),
                }
              : undefined,
        },
        include: {
          branch: true,
          creator: { select: USER_PUBLIC_SELECT },
          expensePayer: { select: USER_PUBLIC_SELECT },
          invoices: { include: { invoice: true, consignment: true } },
          images: true,
          expenseFiles: true,
        },
      });

      if (consignmentIds.length) {
        // Giao hàng → DELIVERED (+ trừ kho lần đầu rời CONFIRMED)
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
          'giao-hang',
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
            packingType: 'giao-hang',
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
      if (invoiceIds.length) {
        await tx.invoice.updateMany({
          where: {
            id: { in: invoiceIds },
            status: {
              notIn: [INVOICE_STATUS.CANCELLED, INVOICE_STATUS.COMPLETED],
            },
          },
          data: {
            status: INVOICE_STATUS.DELIVERED,
            statusValue: getStatusLabel(INVOICE_STATUS.DELIVERED),
          },
        });

        // Mốc GIAO HÀNG ĐẦU TIÊN — gốc tính hạn công nợ.
        // Điều kiện `deliveredAt: null` là CỐ Ý: một hóa đơn có thể được giao
        // làm nhiều đợt (nhiều phiếu giao chưa hủy). Nếu ghi đè mỗi lần tạo
        // phiếu thì lần giao sau sẽ đẩy lùi hạn nợ, khách được nợ lâu hơn
        // thực tế. Luôn giữ lần giao sớm nhất.
        //
        // CHỈ loại CANCELLED (khác với updateMany status ở trên còn loại
        // COMPLETED). Hóa đơn ở trạng thái COMPLETED vẫn phải mang mốc báo
        // đơn: trạng thái xử lý hóa đơn không thay đổi sự thật là hàng đã được
        // giao. Thiếu mốc này thì ageing coi là "chưa báo đơn" và không đếm hạn.
        // Khi hủy phiếu, giá trị này được tính lại ở
        // recalcInvoiceStatusAfterPackingCancel (common/packing-status.util.ts).
        await tx.invoice.updateMany({
          where: {
            id: { in: invoiceIds },
            deliveredAt: null,
            status: { notIn: [INVOICE_STATUS.CANCELLED] },
          },
          data: { deliveredAt: created.createdAt },
        });
      }

      await this.internalFinanceService.syncPackingSlipEntriesInTransaction(
        tx,
        created,
        userId,
      );

      return created;
    }, CODE_LOCK_TX_OPTIONS);

    // Tracking: đánh dấu điểm dừng của chuyến đã giao (không chờ, không ném lỗi)
    void this.tripTracker.onDelivered(
      packingSlip.invoices
        .map((i) => i.invoiceId)
        .filter((id): id is number => id != null),
      packingSlip.invoices
        .map((i) => i.consignmentId)
        .filter((id): id is number => id != null),
      packingSlip.createdAt,
    );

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
      actionCode: 'PACKING_SLIP_CREATE',
      entityType: 'packing_slips',
      entityId: packingSlip.id.toString(),
      entityCode: packingSlip.code,
      category: getCategoryFromActionCode('PACKING_SLIP_CREATE'),
      severity: getSeverityFromActionCode('PACKING_SLIP_CREATE'),
      snapshot: this.buildPackingSlipSnapshot(packingSlip),
      message: renderAuditMessage('PACKING_SLIP_CREATE', {
        packingCode: packingSlip.code,
      }),
      messageTemplate: 'PACKING_SLIP_CREATE',
      userId,
      userName: user?.name || user?.email || 'System',
      branchId: packingSlip.branchId || undefined,
    });

    // Zalo/Lark chỉ cần bản đầy đủ sau khi phiếu đã ghi xong. Không chờ
    // findOne này trong response, để màn hình lưu không bị đứng.
    void this.dispatchDeliveryNotifications(packingSlip.id);
    // Báo người bán của từng hóa đơn: hàng đã giao (thông báo đẩy về điện thoại).
    void this.pushSellersDelivered(packingSlip.id, userId);
    // Số kiện giao hàng khác số kiện đã loading → cảnh báo nhóm Lark
    this.larkLoadingPackages.notifyAsync(packingSlip.id, {
      action: 'create',
      actorId: userId,
    });

    return packingSlip;
  }

  /**
   * Thông báo đẩy "đã giao hàng thành công" tới người bán (soldBy) của các hóa
   * đơn trong báo đơn, trừ người vừa báo đơn. `skipInvoiceIds`: hóa đơn đã có
   * trong phiếu từ trước (đã báo rồi) khi sửa báo đơn. Không bao giờ throw.
   */
  private async pushSellersDelivered(
    id: number,
    actorId: number | undefined,
    skipInvoiceIds?: number[],
  ) {
    try {
      const slip = await this.prisma.packingSlip.findUnique({
        where: { id },
        select: {
          code: true,
          invoices: {
            select: {
              invoice: {
                select: {
                  id: true,
                  code: true,
                  soldById: true,
                  customer: { select: { name: true } },
                },
              },
            },
          },
        },
      });
      if (!slip) return;
      const skip = new Set(skipInvoiceIds ?? []);
      const only = skipInvoiceIds
        ? slip.invoices
            .map((row) => row.invoice?.id)
            .filter((invId): invId is number => !!invId && !skip.has(invId))
        : undefined;
      await this.pushService.sendToUsers(
        buildDeliveryPushes(slip, actorId, only),
      );
    } catch (err) {
      console.error('pushSellersDelivered error:', (err as Error).message);
    }
  }

  /**
   * Thông báo giao hàng (n8n → Zalo) theo từng phần của báo đơn: phần ký gửi gửi webhook ký gửi,
   * phần hoá đơn gửi webhook giao hàng (đơn Bibi → webhook Bibi). Báo đơn gộp → gửi cả hai.
   */
  private deliveryNotifyParts(slip: PackingSlipForNotify) {
    const rows = slip.invoices || [];
    const part = (picked: typeof rows): PackingSlipForNotify =>
      picked.length === rows.length
        ? slip
        : {
            ...slip,
            invoices: picked,
            // Số kiện của phần = cộng số kiện từng chứng từ (báo đơn gộp luôn có)
            numberOfPackages: picked.every((r) => r.numberOfPackages != null)
              ? picked.reduce((sum, r) => sum + (r.numberOfPackages ?? 0), 0)
              : slip.numberOfPackages,
          };
    const consignmentRows = rows.filter((r) => r.consignmentId != null);
    const invoiceRows = rows.filter((r) => r.consignmentId == null);
    const parts: {
      kind: 'consignment' | 'bibi' | 'delivery';
      run: () => Promise<{ ok: boolean; skipped?: boolean; error?: string }>;
    }[] = [];
    if (consignmentRows.length) {
      const s = part(consignmentRows);
      parts.push({
        kind: 'consignment',
        run: () => this.n8nNotifyService.notifyConsignmentDelivery(s),
      });
    }
    if (invoiceRows.length) {
      const s = part(invoiceRows);
      const bibi = this.n8nNotifyService.isBibiPackingSlip(s);
      parts.push({
        kind: bibi ? 'bibi' : 'delivery',
        run: () =>
          bibi
            ? this.n8nNotifyService.notifyBibiDelivery(s)
            : this.n8nNotifyService.notifyDelivery(s),
      });
    }
    return parts;
  }

  private async dispatchDeliveryNotifications(id: number) {
    try {
      const fullPackingSlip = await this.findOne(id);
      for (const p of this.deliveryNotifyParts(fullPackingSlip as any)) {
        void p.run().catch((err) => {
          console.error(`notify ${p.kind} delivery unexpected error:`, err);
        });
      }
    } catch (err) {
      console.error(
        'Failed to load packing slip for n8n notify:',
        (err as Error).message,
      );
    }
  }

  async update(id: number, dto: UpdatePackingSlipDto, userId?: number) {
    const packingSlip = await this.findOne(id);
    // Lệch số kiện so với loading trước khi sửa: sửa mà lệch y như cũ thì không báo lại
    const loadingPkgSignature = await this.larkLoadingPackages.signatureOf(id);
    // Hóa đơn đã có trong phiếu trước khi sửa: người bán đã được báo rồi.
    const invoiceIdsBefore = (packingSlip.invoices || [])
      .map((row) => row.invoiceId)
      .filter((invId): invId is number => invId != null);

    const updated = await this.prisma.$transaction(async (tx) => {
      const updateData: any = {
        branchId: dto.branchId,
        numberOfPackages: dto.numberOfPackages,
        paymentMethod: dto.paymentMethod,
        cashAmount: dto.cashAmount || 0,
        hasFeeGuiBen: dto.hasFeeGuiBen,
        feeGuiBen: dto.feeGuiBen || 0,
        hasFeeGrab: dto.hasFeeGrab,
        feeGrab: dto.feeGrab || 0,
        hasCuocGuiHang: dto.hasCuocGuiHang,
        cuocGuiHang: dto.cuocGuiHang || 0,
        hasCuocNhanHang: dto.hasCuocNhanHang,
        cuocNhanHang: dto.cuocNhanHang || 0,
        note: dto.note,
      };

      if ('expensePayerId' in dto) {
        updateData.expensePayerId = dto.expensePayerId ?? null;
      }

      if (dto.invoiceIds || dto.consignmentIds) {
        const oldRows = packingSlip.invoices || [];
        // Hóa đơn có trước khi sửa (giữ nguyên nếu payload không gửi invoiceIds)
        const previousInvoiceIds = oldRows
          .map((row) => row.invoiceId)
          .filter((invoiceId): invoiceId is number => !!invoiceId);
        // Phiếu ký gửi đã xuất kho lúc tạo báo đơn → không thêm / bớt khi sửa (như loading)
        const consignmentIds = oldRows
          .map((row) => row.consignmentId)
          .filter((cid): cid is number => cid != null);
        if (
          dto.consignmentIds &&
          (dto.consignmentIds.length !== consignmentIds.length ||
            dto.consignmentIds.some((cid) => !consignmentIds.includes(cid)))
        )
          throw new BadRequestException(
            'Không thêm / bớt phiếu ký gửi khi sửa báo đơn giao hàng (đã xuất kho lúc tạo phiếu)',
          );
        const { ids: invoiceIds, targetOf } = dto.invoiceIds
          ? await resolveActivePackingInvoiceTargets(tx, dto.invoiceIds)
          : { ids: previousInvoiceIds, targetOf: new Map<number, number>() };
        if (!invoiceIds.length && !consignmentIds.length)
          throw new BadRequestException(
            'Chọn ít nhất 1 hóa đơn hoặc phiếu ký gửi',
          );
        const docRows = slipDocRows(
          invoiceIds,
          consignmentIds,
          docPackages(dto.packages, targetOf),
          oldRows,
        );
        if (dto.packages) updateData.numberOfPackages = packagesTotal(docRows);
        // Hóa đơn bị BỎ khỏi phiếu (có trước, không còn trong payload).
        const nextInvoiceIds = new Set(invoiceIds);
        const removedInvoiceIds = previousInvoiceIds.filter(
          (invoiceId) => !nextInvoiceIds.has(invoiceId),
        );

        if (invoiceIds.length > 0) {
          const invoices = await tx.invoice.findMany({
            where: { id: { in: invoiceIds } },
            select: { customerId: true },
          });
          await assertCanDeliverForCustomers(
            tx,
            invoices.map((invoice) => invoice.customerId),
          );
        }
        await tx.packingSlipInvoice.deleteMany({
          where: { packingSlipId: id },
        });
        updateData.invoices = { create: docRows };

        // Hóa đơn mới được THÊM vào phiếu giao hàng qua bước sửa cũng là "báo
        // đơn thành công" → phải set DELIVERED và stamp mốc công nợ giống lúc
        // tạo phiếu, nếu không thì hạn nợ không bao giờ khởi động cho các hóa
        // đơn này. Chỉ áp dụng cho hoá đơn (ký gửi không thêm được khi sửa).
        if (invoiceIds.length > 0) {
          await tx.invoice.updateMany({
            where: {
              id: { in: invoiceIds },
              status: {
                notIn: [INVOICE_STATUS.CANCELLED, INVOICE_STATUS.COMPLETED],
              },
            },
            data: {
              status: INVOICE_STATUS.DELIVERED,
              statusValue: getStatusLabel(INVOICE_STATUS.DELIVERED),
            },
          });
          await tx.invoice.updateMany({
            where: {
              id: { in: invoiceIds },
              deliveredAt: null,
              status: { notIn: [INVOICE_STATUS.CANCELLED] },
            },
            data: { deliveredAt: packingSlip.createdAt },
          });
        }

        // Hóa đơn bị bỏ khỏi phiếu: tính lại trạng thái + mốc công nợ theo các
        // phiếu còn hiệu lực (dùng chung helper với luồng hủy phiếu). Không làm
        // bước này thì hóa đơn vẫn mang mốc giao hàng của phiếu đã rời ⇒ bị
        // tính hạn nợ oan.
        if (removedInvoiceIds.length > 0) {
          await recalcInvoiceStatusAfterPackingCancel(tx, removedInvoiceIds);
        }
      } else if (dto.packages) {
        // Chỉ sửa số kiện, giữ nguyên chứng từ
        const pkg = docPackages(dto.packages, new Map())!;
        const rows = (packingSlip.invoices || []).map((r) => ({
          id: r.id,
          numberOfPackages:
            r.invoiceId != null
              ? (pkg.invoice.get(r.invoiceId) ?? null)
              : (pkg.consignment.get(r.consignmentId!) ?? null),
        }));
        updateData.numberOfPackages = packagesTotal(rows);
        for (const r of rows)
          await tx.packingSlipInvoice.update({
            where: { id: r.id },
            data: { numberOfPackages: r.numberOfPackages },
          });
      }

      if (dto.imageUrls) {
        await tx.packingSlipImage.deleteMany({ where: { packingSlipId: id } });
        updateData.images = {
          create: dto.imageUrls.map((url) => ({ imageUrl: url })),
        };
      }

      if (dto.expenseFiles) {
        await tx.packingSlipExpenseFile.deleteMany({
          where: { packingSlipId: id },
        });
        if (dto.expenseFiles.length > 0) {
          updateData.expenseFiles = {
            create: dto.expenseFiles.map((f) => ({
              fileUrl: f.fileUrl,
              fileName: f.fileName,
              fileType: f.fileType,
              fileSize: f.fileSize,
            })),
          };
        }
      }

      const updatedSlip = await tx.packingSlip.update({
        where: { id },
        data: updateData,
        include: {
          branch: true,
          creator: { select: USER_PUBLIC_SELECT },
          expensePayer: { select: USER_PUBLIC_SELECT },
          invoices: { include: { invoice: true, consignment: true } },
          images: true,
          expenseFiles: true,
        },
      });

      const finance =
        await this.internalFinanceService.syncPackingSlipEntriesInTransaction(
          tx,
          updatedSlip,
          userId || 1,
        );

      // Phiếu chi đang khóa (vào Approval tuần / đã chi) không theo báo đơn:
      // trả về để giao diện báo cho người sửa.
      return { ...updatedSlip, financeLocked: finance?.locked || [] };
    });

    // Audit log ngoài transaction
    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      await this.auditLogsService.create({
        actionType: 'PUT',
        actionCode: 'PACKING_SLIP_UPDATE',
        entityType: 'packing_slips',
        entityId: id.toString(),
        entityCode: packingSlip.code,
        category: getCategoryFromActionCode('PACKING_SLIP_CREATE'),
        severity: getSeverityFromActionCode('PACKING_SLIP_CREATE'),
        snapshot: this.buildPackingSlipSnapshot(updated),
        message: `Cập nhật phiếu đóng hàng ${packingSlip.code}`,
        messageTemplate: 'PACKING_SLIP_UPDATE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: packingSlip.branchId || undefined,
      });
    }

    // Nếu một trong các trường quan trọng (hóa đơn, số kiện, hình ảnh,
    // hình thức thanh toán, ghi chú) thay đổi → gửi lại thông báo Zalo qua n8n.
    if (this.hasNotifiableChange(packingSlip, dto)) {
      await this.dispatchDeliveryNotifications(id);
    }

    // Thêm hóa đơn mới vào báo đơn: báo người bán của các hóa đơn đó.
    if (dto.invoiceIds) {
      void this.pushSellersDelivered(id, userId, invoiceIdsBefore);
    }

    // Tracking: sửa danh sách hoá đơn / ký gửi → đánh dấu điểm dừng đã giao như lúc tạo (không chờ, không ném lỗi)
    if (dto.invoiceIds || dto.consignmentIds) {
      void this.tripTracker.onDelivered(
        updated.invoices
          .map((i) => i.invoiceId)
          .filter((invId): invId is number => invId != null),
        updated.invoices
          .map((i) => i.consignmentId)
          .filter((conId): conId is number => conId != null),
        new Date(),
      );
    }

    this.larkLoadingPackages.notifyAsync(id, {
      action: 'update',
      actorId: userId,
      previousSignature: loadingPkgSignature,
    });

    return updated;
  }

  /**
   * Gửi lại thông báo giao hàng vào Zalo (n8n) một cách thủ công.
   * Khác với auto-trigger: ở đây CHỜ kết quả để báo lỗi rõ ràng cho người dùng.
   */
  async resendDeliveryNotification(id: number) {
    const fullPackingSlip = await this.findOne(id);
    const parts = this.deliveryNotifyParts(fullPackingSlip as any);
    const results = await Promise.all(parts.map((p) => p.run()));

    const skipped = parts.find((_, i) => results[i].skipped);
    if (skipped) {
      throw new ServiceUnavailableException(
        skipped.kind === 'consignment'
          ? 'Webhook ký gửi chưa được cấu hình (N8N_DEPOSIT_WEBHOOK_URL)'
          : skipped.kind === 'bibi'
            ? 'Webhook Bibi chưa được cấu hình (N8N_BIBI_WEBHOOK_URL)'
            : 'Webhook Zalo chưa được cấu hình (N8N_DELIVERY_WEBHOOK_URL)',
      );
    }

    const failed = results.find((r) => !r.ok);
    if (failed) {
      throw new BadGatewayException(
        `Gửi tin nhắn thất bại${failed.error ? `: ${failed.error}` : ''}`,
      );
    }

    return {
      message: parts
        .map((p) =>
          p.kind === 'consignment'
            ? 'Đã gửi lại thông báo ký gửi vào Zalo'
            : p.kind === 'bibi'
              ? 'Đã gửi lại thông báo giao hàng (Bibi)'
              : 'Đã gửi lại thông báo giao hàng vào Zalo',
        )
        .join('; '),
    };
  }

  /**
   * Gửi lại thông báo giao hàng Zalo nhưng KHÔNG throw (fire-and-forget).
   * Dùng khi gọi tự động từ flow khác (vd: versioning hóa đơn) để không làm
   * fail nghiệp vụ gốc. Tự nuốt + log mọi lỗi.
   */
  async resendDeliverySafe(id: number): Promise<void> {
    try {
      const fullPackingSlip = await this.findOne(id);
      for (const p of this.deliveryNotifyParts(fullPackingSlip as any)) {
        const result = await p.run();
        if (!result.ok && !result.skipped) {
          console.error(
            `resendDeliverySafe: gửi thông báo ${p.kind} thất bại cho packing slip id=${id}: ${result.error ?? ''}`,
          );
        }
      }
    } catch (err) {
      console.error(
        `resendDeliverySafe: lỗi khi gửi lại Zalo cho packing slip id=${id}:`,
        (err as Error).message,
      );
    }
  }

  /**
   * So sánh bản cũ (đã include relations) với dto cập nhật để xác định
   * có cần gửi lại Zalo hay không. Chỉ xét các field có mặt trong dto.
   * Các trường được theo dõi: hóa đơn (invoiceIds), số kiện (numberOfPackages),
   * hình ảnh (imageUrls), hình thức thanh toán (paymentMethod + cashAmount),
   * ghi chú (note).
   */
  private hasNotifiableChange(
    oldSlip: any,
    dto: UpdatePackingSlipDto,
  ): boolean {
    if (
      dto.numberOfPackages !== undefined &&
      dto.numberOfPackages !== oldSlip.numberOfPackages
    ) {
      return true;
    }

    if (
      dto.paymentMethod !== undefined &&
      dto.paymentMethod !== oldSlip.paymentMethod
    ) {
      return true;
    }

    if (
      dto.cashAmount !== undefined &&
      Number(dto.cashAmount) !== Number(oldSlip.cashAmount ?? 0)
    ) {
      return true;
    }

    if (dto.note !== undefined && (dto.note ?? '') !== (oldSlip.note ?? '')) {
      return true;
    }

    if (
      dto.imageUrls !== undefined &&
      this.hasArrayChanged(
        dto.imageUrls,
        (oldSlip.images || []).map((img: any) => img.imageUrl),
      )
    ) {
      return true;
    }

    if (
      dto.invoiceIds !== undefined &&
      this.hasArrayChanged(
        dto.invoiceIds,
        (oldSlip.invoices || []).map((inv: any) => inv.invoiceId),
      )
    ) {
      return true;
    }

    if (
      dto.consignmentIds !== undefined &&
      this.hasArrayChanged(
        dto.consignmentIds,
        (oldSlip.invoices || []).map((inv: any) => inv.consignmentId),
      )
    ) {
      return true;
    }

    return false;
  }

  /** So sánh 2 mảng dạng tập hợp (không quan tâm thứ tự, loại trùng). */
  private hasArrayChanged(next: any[], prev: any[]): boolean {
    const a = new Set((next || []).map((v) => String(v)));
    const b = new Set((prev || []).map((v) => String(v)));
    if (a.size !== b.size) return true;
    for (const v of a) {
      if (!b.has(v)) return true;
    }
    return false;
  }

  cancelCheck(id: number) {
    return this.internalFinanceService.packingSlipCancelCheck(id);
  }

  async remove(id: number, userId?: number, cancelCashFlows?: boolean) {
    const packingSlip = await this.findOne(id);
    const cancelledCashFlows: Array<{ cashFlow: any; updated: any }> = [];

    const invoiceIds: number[] = (packingSlip.invoices || [])
      .map((i: any) => i.invoiceId)
      .filter((v: any) => v != null);
    const consignmentIds: number[] = (packingSlip.invoices || [])
      .map((i: any) => i.consignmentId)
      .filter((v: any) => v != null);

    const touchedProductIds = new Set<number>();

    await this.prisma.$transaction(async (tx) => {
      // Chặn hủy nếu có hóa đơn đã hủy / sai thứ tự bậc
      if (invoiceIds.length > 0) {
        await assertCanCancelPacking(tx, invoiceIds, 'giao-hang', id);
      }

      // Soft-cancel: giữ dữ liệu, đánh dấu đã hủy + ai hủy
      await tx.packingSlip.update({
        where: { id },
        data: { cancelledAt: new Date(), cancelledById: userId ?? null },
      });

      cancelledCashFlows.push(
        ...(await this.internalFinanceService.cancelPackingSlipEntriesInTransaction(
          tx,
          { id, branchId: packingSlip.branchId },
          userId ?? packingSlip.createdBy,
          cancelCashFlows,
        )),
      );

      // Hoàn (lùi) trạng thái hóa đơn về bậc cao nhất còn lại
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

    await this.internalFinanceService.logCancelledCashFlows(
      cancelledCashFlows,
      userId ?? packingSlip.createdBy,
    );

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
        actionCode: 'PACKING_SLIP_DELETE',
        entityType: 'packing_slips',
        entityId: id.toString(),
        entityCode: packingSlip.code,
        category: getCategoryFromActionCode('PACKING_SLIP_DELETE'),
        severity: getSeverityFromActionCode('PACKING_SLIP_DELETE'),
        snapshot: this.buildPackingSlipSnapshot(packingSlip),
        message: renderAuditMessage('PACKING_SLIP_DELETE', {
          packingCode: packingSlip.code,
        }),
        messageTemplate: 'PACKING_SLIP_DELETE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: packingSlip.branchId || undefined,
      });
    }

    return { message: 'Hủy phiếu giao hàng thành công' };
  }

  private async generateCode(tx: any): Promise<string> {
    // Mã = số của phiếu mới nhất + 1 → 2 người tạo phiếu cùng lúc sẽ ra trùng
    // mã (code @unique → 1 bên lỗi). Khóa theo transaction để sinh mã lần
    // lượt (xem document-code-lock.util); khóa tự nhả khi commit/rollback.
    await lockDocumentCode(tx, 'packingSlips.generateCode');
    const lastPackingSlip = await tx.packingSlip.findFirst({
      orderBy: { id: 'desc' },
      select: { code: true },
    });

    let nextNumber = 1;
    if (lastPackingSlip) {
      const match = lastPackingSlip.code.match(/BD(\d+)/);
      if (match) {
        nextNumber = parseInt(match[1]) + 1;
      }
    }

    return `BD${nextNumber.toString().padStart(6, '0')}`;
  }

  private buildPackingSlipSnapshot(ps: any) {
    return {
      code: ps.code,
      branchId: ps.branchId,
      branchName: ps.branch?.name,
      numberOfPackages: ps.numberOfPackages,
      paymentMethod: ps.paymentMethod,
      cashAmount: Number(ps.cashAmount || 0),
      feeGuiBen: Number(ps.feeGuiBen || 0),
      feeGrab: Number(ps.feeGrab || 0),
      cuocGuiHang: Number(ps.cuocGuiHang || 0),
      cuocNhanHang: Number(ps.cuocNhanHang || 0),
      note: ps.note,
      invoices: (ps.invoices || []).map((i: any) => ({
        invoiceId: i.invoiceId,
        invoiceCode: i.invoice?.code,
      })),
    };
  }
}
