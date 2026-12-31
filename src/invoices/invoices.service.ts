import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { RealtimeService } from '../realtime/realtime.service';
import { Response } from 'express';
import * as ExcelJS from 'exceljs';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  findInvoiceQuantityMismatches,
  InvoiceQuantityMismatchItem,
} from './invoice-quantity-mismatch';
import {
  findInvoicePriceWarnings,
  findInvoiceQuantityWarningIds,
  findInvoiceWarningIds,
} from './invoice-warnings.query';
import {
  CreateInvoiceDto,
  UpdateInvoiceDto,
  InvoiceQueryDto,
  INVOICE_STATUS,
  getStatusLabel,
  CreateInvoiceFromOrderDto,
  MergeInvoicesDto,
} from './dto';
import {
  ORDER_STATUS,
  getStatusLabel as getOrderStatusLabel,
} from '../orders/dto/order-status.constants';
import { OrdersService } from '../orders/orders.service';
import { ConsignmentsService } from '../consignments/consignments.service';
import {
  CONSIGNMENT_STATUS,
  getStatusLabel as getConsignmentStatusLabel,
} from '../consignments/dto/consignment-status.constants';
import { CreateInvoiceFromConsignmentDto } from '../consignments/dto';
import {
  invoiceVersion,
  pickLivePackingInvoice,
} from '../common/packing-invoice-target.util';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  renderAuditMessage,
  getCategoryFromActionCode,
  getSeverityFromActionCode,
} from '../audit-logs/audit-templates';
import { recalcCustomerDebt } from 'src/common/customer-debt.util';
import { roundMoney } from 'src/common/money.util';
import { recalcOnHandForPairs } from 'src/common/inventory-onhand.util';
import {
  BUCKET_DAMAGED,
  BUCKET_NEAR_EXPIRY,
  BUCKET_PROMO,
  computeBucketTotals,
  computeNearExpiryLots,
  recalcConditionBucketsForPairs,
} from 'src/common/stock-condition-onhand.util';
import { searchCustomerIds } from '../common/customer-search.util';
import {
  fallbackUnitCost,
  loadSaleUnitCosts,
} from '../common/sale-unit-cost.util';
import { parseDocumentQrPayload } from '../common/document-qr.util';
import { resolveDeliveryAddress } from '../common/address-resolver.util';
import {
  buildInventoryLogActor,
  buildInventoryLogBase,
} from '../common/inventory-log.util';
import {
  isMisaPackagingProduct,
  MISA_PACKAGING_PRODUCT_CODES,
  planInvoiceVatFromDetails,
  LINE_VAT_PRODUCT_CODES,
  resolveLineVatRate,
} from '../misa-sync/misa-vat.util';
import { PackingSlipsService } from '../packing-slips/packing-slips.service';
import { mapColdCargoInvoice } from '../common/cold-cargo.util';
import { activeDeliveryBookings } from '../common/delivery-booking-status.util';
import { PromotionsService } from '../promotions/promotions.service';
import { resolveGiftSwapLines } from '../promotions/promotion-engine';
import { LarkProductSyncService } from '../lark-sync/services/lark-product-sync.service';
import {
  LarkInvoiceQuantityNotificationService,
  quantityMismatchSignature,
} from '../lark-sync/services/lark-invoice-quantity-notification.service';
import { MetaPurchaseOutboxService } from '../meta-purchase/meta-purchase-outbox.service';
import { TiktokEventsOutboxService } from '../tiktok-events/tiktok-events-outbox.service';
import { SalesEventsService } from '../sales-events/sales-events.service';
import {
  assertCanCreateInvoiceForCustomer,
  assertCanDeliverForCustomer,
  assertPrepaidPolicySatisfied,
  customerDebtForOrderPrepaidCheck,
  requiresFullPayment,
} from '../common/debt-delivery.util';
import { USER_PUBLIC_SELECT } from '../common/user-select.util';
import { splitItemsByOriginalLots } from './merged-sale-lots.util';
import {
  LATEST_PAYMENT_NOTE,
  latestPaymentNote,
} from '../common/payment-note.util';
import {
  CARRIER_BRIEF_SELECT,
  resolveDeliveryChoice,
  defaultDeliveryChoice,
} from '../carriers/delivery-choice';

const POS_PAYMENT_EPSILON = 1;

// Transaction hóa đơn làm nhiều việc (trừ/hoàn kho, recalc thẻ kho, công nợ)
// → mặc định 5s của Prisma không đủ khi phải chờ khóa dòng tồn kho.
const INVOICE_TX_OPTIONS = { timeout: 30000, maxWait: 10000 };
// Field được phép gửi khi hóa đơn đã Giao thành công / Hoàn thành mà không
// cần quyền invoices:update_finalized.
const FINALIZED_FREE_UPDATE_KEYS = new Set([
  'status',
  'description',
  'cancelPayments',
]);
const POS_PREPAID_ORDER_MESSAGE =
  'Khách hàng không được phép phát sinh công nợ. Đơn hàng chưa được thanh toán đủ nên không thể tạo hóa đơn. Vui lòng thanh toán đủ trước khi tạo hóa đơn.';
const POS_PREPAID_INVOICE_MESSAGE =
  'Khách hàng không được phép phát sinh công nợ. Hóa đơn chưa được thanh toán đủ nên không thể tạo hóa đơn. Vui lòng thanh toán đủ trước khi tạo hóa đơn.';
const POS_PREPAID_ORDER_CASH_SWITCH_MESSAGE =
  'Khách hàng không được phép phát sinh công nợ. Đơn đặt hàng không ghi chú thu tiền mặt nên chọn Tiền mặt ở màn tạo hóa đơn không được miễn kiểm tra. Vui lòng thanh toán đủ trên đơn trước khi tạo hóa đơn.';

const INVOICE_PACKING_CREATOR_PARENT_SELECT = {
  createdAt: true,
  creator: { select: { id: true, name: true } },
} as const;

const INVOICE_PACKING_HANG_CREATOR_SELECT = {
  id: true,
  createdAt: true,
  packingHang: {
    select: INVOICE_PACKING_CREATOR_PARENT_SELECT,
  },
} as const;

const INVOICE_PACKING_LOADING_CREATOR_SELECT = {
  id: true,
  createdAt: true,
  packingLoading: {
    select: INVOICE_PACKING_CREATOR_PARENT_SELECT,
  },
} as const;

const INVOICE_PACKING_SLIP_CREATOR_SELECT = {
  id: true,
  createdAt: true,
  packingSlip: {
    select: INVOICE_PACKING_CREATOR_PARENT_SELECT,
  },
} as const;

const INVOICE_LIST_SELECT = {
  id: true,
  code: true,
  orderId: true,
  customerId: true,
  branchId: true,
  soldById: true,
  saleChannelId: true,
  purchaseDate: true,
  totalAmount: true,
  discount: true,
  discountRatio: true,
  shippingFee: true,
  grandTotal: true,
  paidAmount: true,
  debtAmount: true,
  status: true,
  statusValue: true,
  usingCod: true,
  description: true,
  createdBy: true,
  createdAt: true,
  updatedAt: true,
  priceBookId: true,
  priceBookName: true,
  customer: {
    select: {
      id: true,
      code: true,
      name: true,
      contactNumber: true,
      phone: true,
      debtPolicy: {
        select: { debtRuleType: true, requireFullPaymentForInvoice: true },
      },
      addresses: {
        select: { address: true },
        take: 1,
      },
    },
  },
  branch: { select: { id: true, name: true } },
  soldBy: { select: { id: true, name: true } },
  creator: { select: { id: true, name: true } },
  order: { select: { id: true, code: true } },
  // Giao qua chành (danh sách chọn hóa đơn đặt xe hiện nhãn "Chành")
  deliveryMode: true,
  deliveryCarrier: { select: { id: true, name: true } },
  delivery: {
    select: {
      id: true,
      deliveryCode: true,
      status: true,
      price: true,
      receiver: true,
      contactNumber: true,
      address: true,
      locationName: true,
      wardName: true,
      weight: true,
      noteForDriver: true,
      partnerDelivery: { select: { id: true, name: true } },
    },
  },
  packingHangs: {
    orderBy: { createdAt: 'asc' },
    select: INVOICE_PACKING_HANG_CREATOR_SELECT,
  },
  packingLoadings: {
    orderBy: { createdAt: 'asc' },
    select: INVOICE_PACKING_LOADING_CREATOR_SELECT,
  },
  packingSlips: {
    orderBy: { createdAt: 'asc' },
    select: INVOICE_PACKING_SLIP_CREATOR_SELECT,
  },
} as const;

/** Lý do cảnh báo của một hóa đơn trên danh sách (tooltip icon ⚠). */
export interface InvoiceListWarnings {
  price: {
    productCode: string;
    productName: string;
    price: number;
    listPrice: number;
  }[];
  quantity: InvoiceQuantityMismatchItem[];
  orderCode: string | null;
  previousInvoiceCodes: string[];
}

/** Dữ liệu soạn tin đặt xe chung của hóa đơn và phiếu ký gửi (người nhận, chành, địa chỉ). */
const BOOKING_DOC_SELECT = {
  id: true,
  code: true,
  branchId: true,
  branch: { select: { id: true, name: true } },
  deliveryMode: true,
  deliveryCarrierId: true,
  deliveryCarrier: { select: CARRIER_BRIEF_SELECT },
  customer: {
    select: {
      id: true,
      name: true,
      contactNumber: true,
      phone: true,
      addresses: {
        select: {
          isDefault: true,
          address: true,
          wardName: true,
          newWardName: true,
          districtName: true,
          cityName: true,
          newCityName: true,
        },
      },
    },
  },
  delivery: {
    select: {
      receiver: true,
      contactNumber: true,
      address: true,
      wardName: true,
      newWardName: true,
      locationName: true,
      newCityName: true,
      oldCityName: true,
      weight: true,
      weightUnit: true,
    },
  },
} as const;

/** Dòng hàng để tính khối lượng khi chứng từ chưa lưu khối lượng. */
const BOOKING_DOC_LINES = {
  select: {
    quantity: true,
    product: {
      select: {
        weight: true,
        weightUnit: true,
        shippingWeight: true,
        shippingWeightUnit: true,
      },
    },
  },
} as const;

@Injectable()
export class InvoicesService {
  constructor(
    private prisma: PrismaService,
    private ordersService: OrdersService,
    private consignmentsService: ConsignmentsService,
    private auditLogsService: AuditLogsService,
    private packingSlipsService: PackingSlipsService,
    private promotionsService: PromotionsService,
    private larkProductSync: LarkProductSyncService,
    private metaPurchaseOutbox: MetaPurchaseOutboxService,
    private tiktokOutbox: TiktokEventsOutboxService,
    @Optional() private realtime?: RealtimeService,
    @Optional()
    private invoiceQtyNotifier?: LarkInvoiceQuantityNotificationService,
    @Optional() private salesEvents?: SalesEventsService,
  ) {}

  // ───────── Đặt xe giao hàng (mọi người dùng, chỉ chi nhánh được phép) ─────────

  private assertBookingBranch(branchId: number | null, user: any) {
    const allowed: number[] = user?.branchIds || [];
    const all = user?.roles?.includes('Super Admin') || allowed.length === 0;
    if (branchId == null || (!all && !allowed.includes(branchId))) {
      throw new ForbiddenException('Bạn không có quyền truy cập chi nhánh này');
    }
  }

  /** Hóa đơn còn cần giao (Đang xử lý, Đóng hàng, Đang giao hàng) để chọn đặt xe. */
  async findDeliveryBookingCandidates(
    q: { branchId?: string; search?: string; from?: string; to?: string },
    user: any,
  ) {
    const branchId = Number(q.branchId);
    if (!branchId) throw new BadRequestException('Thiếu chi nhánh');
    this.assertBookingBranch(branchId, user);
    const search = q.search?.trim();
    const date = (v?: string) => {
      const d = v ? new Date(v) : null;
      return d && !Number.isNaN(d.getTime()) ? d : undefined;
    };
    const searchWhere = (dateField: 'purchaseDate' | 'consignDate') =>
      search
        ? {
            OR: [
              { code: { contains: search, mode: 'insensitive' as const } },
              { customer: { name: { contains: search, mode: 'insensitive' as const } } },
            ],
          }
        : { [dateField]: { gte: date(q.from), lte: date(q.to) } };
    const select = {
      id: true,
      code: true,
      status: true,
      customer: { select: { name: true } },
      deliveryMode: true,
      deliveryCarrier: { select: { id: true, name: true } },
      delivery: { select: { address: true, weight: true } },
    };
    const [invoices, consignments] = await Promise.all([
      this.prisma.invoice.findMany({
        where: {
          branchId,
          status: { in: [INVOICE_STATUS.PROCESSING, INVOICE_STATUS.PACKED, INVOICE_STATUS.LOADING] },
          ...searchWhere('purchaseDate'),
        },
        orderBy: { purchaseDate: 'desc' },
        take: 50,
        select: { ...select, purchaseDate: true },
      }),
      // Phiếu ký gửi còn cần giao: Đã xác nhận, Đã đóng hàng, Đang giao
      this.prisma.consignment.findMany({
        where: {
          branchId,
          status: {
            in: [CONSIGNMENT_STATUS.CONFIRMED, CONSIGNMENT_STATUS.PACKED, CONSIGNMENT_STATUS.LOADING],
          },
          ...searchWhere('consignDate'),
        },
        orderBy: { consignDate: 'desc' },
        take: 50,
        select: { ...select, consignDate: true },
      }),
    ]);
    // "Đã đặt xe giao hàng": tin đặt xe đã gửi, chưa thu hồi
    const [bookedInvoices, bookedConsignments] = await Promise.all([
      activeDeliveryBookings(this.prisma, 'invoices', invoices.map((r) => r.id)),
      activeDeliveryBookings(this.prisma, 'consignments', consignments.map((r) => r.id)),
    ]);
    return [
      ...invoices.map(({ purchaseDate, ...r }) => ({
        ...r,
        kind: 'invoice' as const,
        date: purchaseDate,
        deliveryBooking: bookedInvoices.get(r.id) ?? null,
      })),
      ...consignments.map(({ consignDate, ...r }) => ({
        ...r,
        kind: 'consignment' as const,
        date: consignDate,
        deliveryBooking: bookedConsignments.get(r.id) ?? null,
      })),
    ].sort((x, y) => y.date.getTime() - x.date.getTime());
  }

  /** Đủ dữ liệu soạn tin đặt xe (người nhận, chành, khối lượng), giữ thứ tự ids. */
  /**
   * Đủ dữ liệu soạn tin đặt xe (người nhận, chành, khối lượng) của hóa đơn + phiếu ký gửi,
   * giữ thứ tự ids của từng loại (màn soạn sắp lại theo thứ tự chọn).
   */
  async findDeliveryBookingDocs(ids: number[], user: any, consignmentIds: number[] = []) {
    const [docs, consignments] = await Promise.all([
      this.prisma.invoice.findMany({
        where: { id: { in: ids } },
        select: { ...BOOKING_DOC_SELECT, purchaseDate: true, details: BOOKING_DOC_LINES },
      }),
      this.prisma.consignment.findMany({
        where: { id: { in: consignmentIds } },
        select: { ...BOOKING_DOC_SELECT, consignDate: true, items: BOOKING_DOC_LINES },
      }),
    ]);
    if (docs.length !== new Set(ids).size) {
      throw new NotFoundException('Không tìm thấy hóa đơn');
    }
    if (consignments.length !== new Set(consignmentIds).size) {
      throw new NotFoundException('Không tìm thấy phiếu ký gửi');
    }
    for (const d of [...docs, ...consignments]) this.assertBookingBranch(d.branchId, user);
    return [
      ...ids.map((id) => ({ ...docs.find((d) => d.id === id)!, kind: 'invoice' as const })),
      ...consignmentIds.map((id) => ({
        ...consignments.find((d) => d.id === id)!,
        kind: 'consignment' as const,
      })),
    ];
  }

  async resolveScan(
    payload: string,
    packingType:
      | 'packing-slip'
      | 'packing-hang'
      | 'packing-loading'
      | 'delivery-booking',
    user: any,
  ) {
    const parsed = parseDocumentQrPayload(payload);
    // Đặt xe giao hàng: hóa đơn (phiếu giao hàng) và phiếu ký gửi
    const action = packingType === 'delivery-booking' ? 'đặt xe' : 'báo đơn';
    const baseSelect = {
      id: true,
      code: true,
      branchId: true,
      grandTotal: true,
      status: true,
      customer: { select: { id: true, name: true } },
    };
    const invoiceSelect = {
      ...baseSelect,
      paymentNotes: LATEST_PAYMENT_NOTE,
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
    };

    const document =
      parsed.kind === 'invoice'
        ? await this.prisma.invoice.findUnique({
            where: { code: parsed.code },
            select: { ...invoiceSelect, purchaseDate: true },
          })
        : await this.prisma.consignment.findUnique({
            where: { code: parsed.code },
            select: { ...baseSelect, consignDate: true },
          });

    if (!document) throw new NotFoundException('Không tìm thấy chứng từ');

    let resolved = document;
    if (
      parsed.kind === 'invoice' &&
      document.status === INVOICE_STATUS.CANCELLED
    ) {
      const version = invoiceVersion(document.code);
      if (!version) {
        throw new BadRequestException(
          `Hóa đơn ${document.code} đã hủy, không thể ${action}`,
        );
      }
      const family = await this.prisma.invoice.findMany({
        where: {
          OR: [
            { code: version.base },
            { code: { startsWith: `${version.base}.` } },
          ],
        },
        select: { ...invoiceSelect, purchaseDate: true },
      });
      const live = pickLivePackingInvoice(document, family);
      const successor = family.find((item) => item.id === live.id);
      if (!successor) {
        throw new BadRequestException(
          `Hóa đơn ${document.code} đã hủy, không thể ${action}`,
        );
      }
      resolved = successor;
    }

    if (
      parsed.kind === 'invoice' &&
      packingType !== 'packing-slip' &&
      (
        [INVOICE_STATUS.DELIVERED, INVOICE_STATUS.COMPLETED] as number[]
      ).includes(resolved.status)
    ) {
      throw new BadRequestException('Hóa đơn đã giao hoặc đã hoàn thành');
    }
    if (
      parsed.kind === 'consignment' &&
      ![
        CONSIGNMENT_STATUS.CONFIRMED,
        CONSIGNMENT_STATUS.PACKED,
        CONSIGNMENT_STATUS.LOADING,
        // Đặt xe: phiếu đã giao thì không đặt xe nữa
        ...(packingType === 'delivery-booking' ? [] : [CONSIGNMENT_STATUS.DELIVERED]),
      ].includes(document.status as 2 | 3 | 4 | 5)
    ) {
      throw new BadRequestException(`Phiếu ký gửi không khả dụng cho ${action}`);
    }

    const allowedBranchIds: number[] = user?.branchIds || [];
    const canAccessAllBranches =
      user?.roles?.includes('Super Admin') || allowedBranchIds.length === 0;
    if (
      resolved.branchId == null ||
      (!canAccessAllBranches && !allowedBranchIds.includes(resolved.branchId))
    ) {
      throw new ForbiddenException('Bạn không có quyền truy cập chi nhánh này');
    }

    // Quét để đặt xe: kèm tin đặt xe còn hiệu lực (hóa đơn đã đặt xe → mở tin thay vì chọn)
    const deliveryBooking =
      packingType === 'delivery-booking'
        ? ((
            await activeDeliveryBookings(
              this.prisma,
              parsed.kind === 'invoice' ? 'invoices' : 'consignments',
              [resolved.id],
            )
          ).get(resolved.id) ?? null)
        : undefined;

    return {
      kind: parsed.kind,
      id: resolved.id,
      code: resolved.code,
      branchId: resolved.branchId,
      ...(deliveryBooking !== undefined ? { deliveryBooking } : {}),
      grandTotal: Number(resolved.grandTotal),
      purchaseDate:
        parsed.kind === 'invoice'
          ? (resolved as any).purchaseDate
          : (resolved as any).consignDate,
      customer: resolved.customer,
      ...(parsed.kind === 'invoice'
        ? {
            ...mapColdCargoInvoice(resolved as any),
            paymentNote: latestPaymentNote(
              (
                resolved as {
                  paymentNotes?: { paymentType: string; amount: unknown }[];
                }
              ).paymentNotes,
            ),
          }
        : {}),
    };
  }

  /**
   * Hóa đơn hủy còn phiếu GIAO HÀNG chưa sang bản kế tiếp.
   * Không xét đóng hàng hay loading. Hậu tố kế tiếp là số nhỏ nhất lớn hơn
   * hậu tố hiện tại, cùng gốc HD######. Phiếu đã hủy mềm không tính.
   * Không có bản .xx thì không khớp.
   *
   * `among`: chỉ xét các hóa đơn này (icon cảnh báo theo trang) — giới hạn theo
   * mã gốc HD###### của chúng thay vì quét toàn bộ bảng. Bỏ trống = cả bảng
   * (bộ lọc "Chỉ HĐ hủy còn giao hàng").
   */
  private async findOrphanedPackingInvoiceIds(
    among?: { id: number; code: string }[],
  ): Promise<number[]> {
    let parsedScope = Prisma.empty;
    let cancelledScope = Prisma.empty;
    if (among) {
      const baseCodes = [
        ...new Set(
          among
            .map((invoice) => /^(HD\d{6})/.exec(invoice.code)?.[1])
            .filter((code): code is string => !!code),
        ),
      ];
      if (baseCodes.length === 0) return [];
      parsedScope = Prisma.sql`AND substring(code from '^(HD[0-9]{6})') IN (${Prisma.join(baseCodes)})`;
      cancelledScope = Prisma.sql`AND c.id IN (${Prisma.join(
        among.map((invoice) => invoice.id),
      )})`;
    }

    const rows = await this.prisma.$queryRaw<{ id: number }[]>`
      WITH parsed AS (
        SELECT
          id,
          status,
          substring(code from '^(HD[0-9]{6})') AS base_code,
          COALESCE(substring(code from '\\.([0-9]+)$')::int, 0) AS suffix
        FROM invoices
        WHERE code ~ '^HD[0-9]{6}(\\.[0-9]+)?$'
          ${parsedScope}
      ),
      successors AS (
        SELECT DISTINCT ON (c.id)
          c.id AS cancelled_id,
          s.id AS successor_id
        FROM parsed c
        JOIN parsed s
          ON s.base_code = c.base_code
         AND s.suffix > c.suffix
        WHERE c.status = 2
          ${cancelledScope}
        ORDER BY c.id, s.suffix ASC, s.id ASC
      )
      SELECT c.id
      FROM parsed c
      JOIN successors suc ON suc.cancelled_id = c.id
      WHERE c.status = 2
        ${cancelledScope}
        AND EXISTS (
          SELECT 1
          FROM packing_slip_invoices link
          JOIN packing_slips parent
            ON parent.id = link."packingSlipId"
           AND parent."cancelledAt" IS NULL
          WHERE link."invoiceId" = c.id
            AND NOT EXISTS (
              SELECT 1
              FROM packing_slip_invoices moved
              WHERE moved."packingSlipId" = link."packingSlipId"
                AND moved."invoiceId" = suc.successor_id
            )
        )`;
    return rows.map((row) => Number(row.id));
  }

  /**
   * Nhóm "Cảnh báo hóa đơn" (lệch giá, lệch SL, hủy còn giao hàng, có phí ship, hàng lạnh):
   * chọn nhiều ô → hóa đơn thỏa ÍT NHẤT 1 ô (OR); các bộ lọc khác vẫn áp chung (AND).
   */
  private async applyInvoiceAlertFilters(where: any, query: InvoiceQueryDto) {
    const branches: any[] = [];
    if (query.hasShippingFee) branches.push({ shippingFee: { gt: 0 } });
    if (query.hasColdItems) {
      branches.push({ details: { some: { product: { cargoType: 'COLD' } } } });
    }

    // Lệch giá / lệch SL: chỉ kiểm tra hóa đơn đã khớp các bộ lọc khác. hasWarning (cũ) = giá hoặc SL
    const price = !!(query.hasWarning || query.priceWarning);
    const quantity = !!(query.hasWarning || query.quantityWarning);
    if (price || quantity) {
      const candidates = await this.prisma.invoice.findMany({
        where,
        select: { id: true },
      });
      const ids: number[] = [];
      // Giới hạn số tham số SQL
      for (let offset = 0; offset < candidates.length; offset += 2000) {
        const batch = candidates
          .slice(offset, offset + 2000)
          .map((row) => row.id);
        ids.push(
          ...(await (price
            ? findInvoiceWarningIds(this.prisma, batch, quantity)
            : findInvoiceQuantityWarningIds(this.prisma, batch))),
        );
      }
      branches.push({ id: { in: ids.length > 0 ? ids : [-1] } });
    }

    if (query.orphanedPacking) {
      // Hóa đơn hủy còn giao hàng luôn ở trạng thái "Đã hủy" (checklist mặc định đang ẩn) →
      // nhánh này bỏ qua bộ lọc trạng thái; các nhánh khác vẫn theo trạng thái đang lọc.
      const status = where.status;
      delete where.status;
      const others = branches.splice(0);
      if (others.length > 0) {
        branches.push(
          status === undefined
            ? { OR: others }
            : { AND: [{ status }, { OR: others }] },
        );
      }
      const orphanIds = await this.findOrphanedPackingInvoiceIds();
      branches.push({
        status: INVOICE_STATUS.CANCELLED,
        id: { in: orphanIds.length > 0 ? orphanIds : [-1] },
      });
    }

    if (branches.length === 0) return;
    // Quy về danh sách id: đường sort SQL thô (cột tính toán) chỉ hiểu where.id
    const matched = await this.prisma.invoice.findMany({
      where: { ...where, AND: [...(where.AND ?? []), { OR: branches }] },
      select: { id: true },
    });
    const ids = matched.map((row) => row.id);
    where.id = { in: ids.length > 0 ? ids : [-1] };
  }

  /**
   * Tách logic build `where` để dùng chung giữa findAll và getTotals.
   * Mọi filter (status/branch/date/payment/advanced search...) áp lên cả 2.
   */
  private async buildInvoiceListWhere(
    query: InvoiceQueryDto,
    currentUser?: any,
  ): Promise<any> {
    const {
      search,
      customerIds,
      customerGroupIds,
      branchId,
      branchIds,
      statusIds,
      fromDate,
      toDate,
      deliveryStatus,
      paymentMethod,
      bankAccountIds,
      fromPurchaseDate,
      toPurchaseDate,
      fromCreatedDate,
      toCreatedDate,
      fromUpdatedDate,
      toUpdatedDate,
      invoiceCodeSearch,
      productSearch,
      customerSearch,
      deliveryCodeSearch,
      orderCodeSearch,
      descriptionSearch,
      productNoteSearch,
    } = query;

    const where: any = {};

    if (currentUser && !currentUser.canViewOtherStaffData) {
      where.createdBy = currentUser.id;
    }

    if (search) {
      const matchedIds = await searchCustomerIds(this.prisma, search);
      where.OR = [
        { code: { contains: search, mode: 'insensitive' } },
        { customerId: { in: matchedIds.length > 0 ? matchedIds : [-1] } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    // ── Advanced search filters ──
    if (invoiceCodeSearch) {
      where.code = { contains: invoiceCodeSearch, mode: 'insensitive' };
    }

    if (customerSearch) {
      const matchedIds = await searchCustomerIds(this.prisma, customerSearch);
      const ids = matchedIds.length > 0 ? matchedIds : [-1];
      where.customerId = where.customerId?.in
        ? { in: where.customerId.in.filter((id: number) => ids.includes(id)) }
        : { in: ids };
    }

    if (deliveryCodeSearch) {
      where.delivery = {
        ...where.delivery,
        deliveryCode: { contains: deliveryCodeSearch, mode: 'insensitive' },
      };
    }

    if (orderCodeSearch) {
      where.order = {
        code: { contains: orderCodeSearch, mode: 'insensitive' },
      };
    }

    if (descriptionSearch) {
      where.description = { contains: descriptionSearch, mode: 'insensitive' };
    }

    const detailsConditions: any = {};
    if (productSearch) {
      detailsConditions.OR = [
        { productCode: { contains: productSearch, mode: 'insensitive' } },
        { productName: { contains: productSearch, mode: 'insensitive' } },
      ];
    }
    if (productNoteSearch) {
      detailsConditions.note = {
        contains: productNoteSearch,
        mode: 'insensitive',
      };
    }
    if (Object.keys(detailsConditions).length > 0) {
      where.details = { some: detailsConditions };
    }

    if (customerIds && customerIds.length > 0) {
      where.customerId = where.customerId?.in
        ? {
            in: where.customerId.in.filter((id: number) =>
              customerIds.includes(id),
            ),
          }
        : { in: customerIds };
    }

    if (customerGroupIds?.length) {
      where.customer = {
        ...(where.customer || {}),
        customerGroupDetails: {
          some: { customerGroupId: { in: customerGroupIds } },
        },
      };
    }

    if (query.parentCustomerId) {
      where.parentCustomerId = query.parentCustomerId;
    }

    if (branchIds?.length) {
      where.branchId = { in: branchIds };
    } else if (branchId) {
      where.branchId = branchId;
    }

    if (statusIds && statusIds.length > 0) {
      where.status = { in: statusIds };
    }

    if (fromDate || toDate || fromPurchaseDate || toPurchaseDate) {
      where.purchaseDate = {};
      if (fromDate) where.purchaseDate.gte = new Date(fromDate);
      if (toDate) where.purchaseDate.lte = new Date(toDate);
      if (fromPurchaseDate) where.purchaseDate.gte = new Date(fromPurchaseDate);
      if (toPurchaseDate) where.purchaseDate.lte = new Date(toPurchaseDate);
    }

    if (deliveryStatus === 'none') {
      where.delivery = { is: null };
    } else if (deliveryStatus === 'pending') {
      where.delivery = {
        ...where.delivery,
        status: 1,
      };
    } else if (deliveryStatus === 'delivered') {
      where.delivery = {
        ...where.delivery,
        status: { not: 1 },
      };
    }

    if (paymentMethod) {
      const paymentWhere: any = { paymentMethod };
      if (bankAccountIds && bankAccountIds.length > 0) {
        paymentWhere.accountId = { in: bankAccountIds };
      }
      where.payments = { some: paymentWhere };
    }

    if (fromCreatedDate || toCreatedDate) {
      where.createdAt = {};
      if (fromCreatedDate) where.createdAt.gte = new Date(fromCreatedDate);
      if (toCreatedDate) where.createdAt.lte = new Date(toCreatedDate);
    }

    if (fromUpdatedDate || toUpdatedDate) {
      where.updatedAt = {};
      if (fromUpdatedDate) where.updatedAt.gte = new Date(fromUpdatedDate);
      if (toUpdatedDate) where.updatedAt.lte = new Date(toUpdatedDate);
    }

    if (query.fromMisaSyncedDate || query.toMisaSyncedDate) {
      where.misaSyncedAt = {};
      if (query.fromMisaSyncedDate)
        where.misaSyncedAt.gte = new Date(query.fromMisaSyncedDate);
      if (query.toMisaSyncedDate)
        where.misaSyncedAt.lte = new Date(query.toMisaSyncedDate);
    }

    // Filter theo người tạo (chỉ áp dụng khi user có quyền xem data người khác)
    if (query.createdByIds?.length && !where.createdBy) {
      where.createdBy = { in: query.createdByIds };
    }

    if (query.soldByIds?.length) {
      where.soldById = { in: query.soldByIds };
    }

    if (query.saleChannelId) {
      where.saleChannelId = query.saleChannelId;
    }

    if (query.misaSyncStatus?.length) {
      where.misaSyncStatus = { in: query.misaSyncStatus };
    }

    // Lọc theo nhân viên phụ trách (Misa): hóa đơn có khách hàng được map tới
    // nhân viên này qua customer.misaEmployeeCode (cùng nguồn dữ liệu đẩy Misa).
    if (query.misaEmployeeCodes?.length) {
      where.customer = {
        ...(where.customer || {}),
        misaEmployeeCode: { in: query.misaEmployeeCodes },
      };
    }

    // Lọc theo trạng thái mã số thuế khách hàng. Khớp đúng cột "Mã số thuế"
    // hiển thị ở bảng: lấy taxCode, fallback sang identificationNumber.
    // - 'empty': cả hai field đều trống/null.
    // - 'filled': có ít nhất một trong hai field.
    // Gộp vào customer.AND để không ghi đè filter customer khác (search/misa).
    if (query.taxCodeStatus === 'empty' || query.taxCodeStatus === 'filled') {
      const taxCondition =
        query.taxCodeStatus === 'empty'
          ? {
              AND: [
                { OR: [{ taxCode: null }, { taxCode: '' }] },
                {
                  OR: [
                    { identificationNumber: null },
                    { identificationNumber: '' },
                  ],
                },
              ],
            }
          : {
              OR: [
                {
                  AND: [{ taxCode: { not: null } }, { taxCode: { not: '' } }],
                },
                {
                  AND: [
                    { identificationNumber: { not: null } },
                    { identificationNumber: { not: '' } },
                  ],
                },
              ],
            };
      where.customer = {
        ...(where.customer || {}),
        AND: [...(where.customer?.AND || []), taxCondition],
      };
    }

    await this.applyInvoiceAlertFilters(where, query);

    return where;
  }

  /**
   * Tổng các cột tiền của TOÀN BỘ hóa đơn match filter (không phân trang).
   * Dùng cho hàng "tổng" hiển thị ngay dưới header bảng hóa đơn.
   *
   * - totalAmount/grandTotal/paidAmount/debtAmount: aggregate trực tiếp từ DB
   * - returnOrderAmount/cashRefundAmount/debtOffsetAmount/remainingAmount:
   *   dùng `calculateReturnSummary` cho từng invoice rồi cộng dồn — không thể
   *   aggregate sum thuần vì `debtOffsetAmount` phụ thuộc credit per-invoice
   *   (Math.min(totalDebtOffset, credit)) và `remainingAmount` cũng phải tính
   *   theo từng invoice. Cộng tổng raw sẽ sai cho hóa đơn có credit > 0.
   */
  async getTotals(query: InvoiceQueryDto, currentUser?: any) {
    const where = await this.buildInvoiceListWhere(query, currentUser);

    // Aggregate các cột raw từ DB
    const agg = await this.prisma.invoice.aggregate({
      where,
      _sum: {
        totalAmount: true,
        shippingFee: true,
        grandTotal: true,
        paidAmount: true,
        debtAmount: true,
      },
      _count: { _all: true },
    });

    // Các khoản trả hàng/hoàn tiền/cấn trừ phụ thuộc từng invoice (credit),
    // nhưng chỉ cần tổng theo invoice. Group trước để không kéo toàn bộ
    // returnOrders lồng vào từng bản ghi.
    const returnGroups = await this.prisma.returnOrder.groupBy({
      by: ['invoiceId', 'status', 'refundType'],
      where: {
        code: { startsWith: 'TH' },
        status: { gte: 2, not: 5 },
        invoice: where,
      },
      _sum: {
        refundAmount: true,
        refundedAmount: true,
      },
    });

    const returnGroupsByInvoice = new Map<number, any[]>();
    for (const group of returnGroups) {
      if (group.invoiceId == null) continue;
      const current = returnGroupsByInvoice.get(group.invoiceId) || [];
      current.push({
        code: 'TH',
        status: group.status,
        refundType: group.refundType,
        refundAmount: Number(group._sum.refundAmount || 0),
        refundedAmount: Number(group._sum.refundedAmount || 0),
      });
      returnGroupsByInvoice.set(group.invoiceId, current);
    }

    const baseRemainingAmount =
      Number(agg._sum.grandTotal || 0) - Number(agg._sum.paidAmount || 0);
    let returnOrderAmount = 0;
    let cashRefundAmount = 0;
    let debtOffsetAmount = 0;
    let remainingAmount = baseRemainingAmount;

    // Chỉ các invoice có return order mới cần điều chỉnh credit/remaining.
    // Invoice không có trả hàng đã được tính trong aggregate gốc.
    const returnInvoiceIds = [...returnGroupsByInvoice.keys()];
    const BATCH_SIZE = 5000;
    for (
      let offset = 0;
      offset < returnInvoiceIds.length;
      offset += BATCH_SIZE
    ) {
      const batch = await this.prisma.invoice.findMany({
        where: {
          id: { in: returnInvoiceIds.slice(offset, offset + BATCH_SIZE) },
        },
        select: {
          id: true,
          grandTotal: true,
          paidAmount: true,
        },
        orderBy: { id: 'asc' },
      });

      for (const inv of batch) {
        const summary = this.calculateReturnSummary(
          returnGroupsByInvoice.get(inv.id) || [],
          Number(inv.grandTotal),
          Number(inv.paidAmount),
        );
        returnOrderAmount += summary.returnOrderAmount;
        cashRefundAmount += summary.cashRefundAmount;
        debtOffsetAmount += summary.debtOffsetAmount;
        remainingAmount +=
          summary.remainingAmount -
          (Number(inv.grandTotal) - Number(inv.paidAmount));
      }
    }

    const totalAmount = Number(agg._sum.totalAmount || 0);
    const shippingFee = Number(agg._sum.shippingFee || 0);
    const grandTotal = Number(agg._sum.grandTotal || 0);
    const paidAmount = Number(agg._sum.paidAmount || 0);
    const debtAmount = Number(agg._sum.debtAmount || 0);

    return {
      count: agg._count._all,
      totalAmount,
      shippingFee,
      grandTotal,
      // "Khách cần trả" trên FE đang map về grandTotal — giữ nhất quán.
      customerDebt: grandTotal,
      paidAmount,
      debtAmount,
      returnOrderAmount,
      cashRefundAmount,
      debtOffsetAmount,
      remainingAmount,
    };
  }

  async findAll(query: InvoiceQueryDto, currentUser?: any) {
    const {
      page = 1,
      limit = 15,
      pageSize,
      currentItem,
      orderBy: rawOrderBy,
      orderDirection: rawOrderDirection,
      includeStatusCounts,
    } = query;

    const effectiveLimit = pageSize || limit;
    const effectiveSkip =
      currentItem !== undefined ? currentItem : (page - 1) * effectiveLimit;

    const where = await this.buildInvoiceListWhere(query, currentUser);

    // ── Sort logic ──
    const COMPUTED_SORT_FIELDS = [
      'returnOrderAmount',
      'cashRefundAmount',
      'debtOffsetAmount',
      'remainingAmount',
    ];
    const DB_SORT_FIELDS: Record<string, string> = {
      purchaseDate: 'purchase_date',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
      grandTotal: 'grand_total',
      paidAmount: 'paid_amount',
    };

    const sortField =
      rawOrderBy &&
      (COMPUTED_SORT_FIELDS.includes(rawOrderBy) || DB_SORT_FIELDS[rawOrderBy])
        ? rawOrderBy
        : 'createdAt';
    const sortDir = rawOrderDirection === 'asc' ? 'asc' : 'desc';
    const isComputedSort = COMPUTED_SORT_FIELDS.includes(sortField);

    const invoiceListSelect = INVOICE_LIST_SELECT;

    let data: any[];
    let total: number;
    let statusCounts: Record<string, number> | undefined;

    if (isComputedSort) {
      // Sort theo computed field: lọc bằng đúng `where` của danh sách (cùng nguồn
      // với nhánh sort thường), raw SQL chỉ lo sắp xếp. Không dựng lại điều kiện
      // lọc trong SQL vì sẽ thiếu bộ lọc.
      // Công thức phải khớp calculateReturnSummary (số hiển thị trên bảng).
      const sumReturns = (condition: string, column: string) =>
        `COALESCE(SUM(CASE WHEN ro.code LIKE 'TH%' AND ${condition} THEN ro."${column}" ELSE 0 END), 0)`;
      const returned = sumReturns(
        'ro.status >= 2 AND ro.status <> 5',
        'refundAmount',
      );
      const cashRefund = sumReturns(
        `ro.status = 4 AND ro."refundType" = 'cash_refund'`,
        'refundedAmount',
      );
      const debtOffset = sumReturns(
        `ro.status = 4 AND ro."refundType" = 'debt_offset'`,
        'refundAmount',
      );
      const owed = `(i."grandTotal" - i."paidAmount")`;
      const effectiveDebtOffset = `LEAST(${debtOffset}, GREATEST(0, ${returned} - ${owed}))`;
      const aggregateExprs: Record<string, string> = {
        returnOrderAmount: returned,
        cashRefundAmount: cashRefund,
        debtOffsetAmount: effectiveDebtOffset,
        remainingAmount: `(${owed} - ${returned} + ${cashRefund} + ${effectiveDebtOffset})`,
      };
      const aggregateExpr = aggregateExprs[sortField];

      const sortDirSql = sortDir === 'asc' ? 'ASC' : 'DESC';

      // Build WHERE conditions cho raw SQL từ where object
      const sqlConditions: string[] = [];
      const sqlParams: any[] = [];

      if (where.id?.in) {
        sqlParams.push(where.id.in);
        sqlConditions.push(`i.id = ANY($${sqlParams.length})`);
      }
      if (where.createdBy !== undefined) {
        if (where.createdBy?.in) {
          sqlParams.push(where.createdBy.in);
          sqlConditions.push(`i."createdBy" = ANY($${sqlParams.length})`);
        } else {
          sqlParams.push(where.createdBy);
          sqlConditions.push(`i."createdBy" = $${sqlParams.length}`);
        }
      }
      if (where.customerId?.in) {
        sqlParams.push(where.customerId.in);
        sqlConditions.push(`i."customerId" = ANY($${sqlParams.length})`);
      }
      if (where.parentCustomerId !== undefined) {
        sqlParams.push(where.parentCustomerId);
        sqlConditions.push(`i."parentCustomerId" = $${sqlParams.length}`);
      }
      if (where.branchId?.in) {
        sqlParams.push(where.branchId.in);
        sqlConditions.push(`i."branchId" = ANY($${sqlParams.length})`);
      } else if (typeof where.branchId === 'number') {
        sqlParams.push(where.branchId);
        sqlConditions.push(`i."branchId" = $${sqlParams.length}`);
      }
      if (where.status?.in) {
        sqlParams.push(where.status.in);
        sqlConditions.push(`i.status = ANY($${sqlParams.length})`);
      }
      if (where.purchaseDate?.gte) {
        sqlParams.push(where.purchaseDate.gte);
        sqlConditions.push(
          `i."purchaseDate" >= ($${sqlParams.length}::timestamptz AT TIME ZONE 'UTC')`,
        );
      }
      if (where.purchaseDate?.lte) {
        sqlParams.push(where.purchaseDate.lte);
        sqlConditions.push(
          `i."purchaseDate" <= ($${sqlParams.length}::timestamptz AT TIME ZONE 'UTC')`,
        );
      }
      if (where.details?.some?.product?.cargoType === 'COLD') {
        sqlConditions.push(`
          EXISTS (
            SELECT 1
            FROM invoice_details cold_detail
            JOIN products cold_product
              ON cold_product.id = cold_detail."productId"
            WHERE cold_detail."invoiceId" = i.id
              AND cold_product."cargo_type" = 'COLD'
          )
        `);
      }
      if (where.createdAt?.gte) {
        sqlParams.push(where.createdAt.gte);
        sqlConditions.push(
          `i."createdAt" >= ($${sqlParams.length}::timestamptz AT TIME ZONE 'UTC')`,
        );
      }
      if (where.createdAt?.lte) {
        sqlParams.push(where.createdAt.lte);
        sqlConditions.push(
          `i."createdAt" <= ($${sqlParams.length}::timestamptz AT TIME ZONE 'UTC')`,
        );
      }
      if (where.soldById !== undefined) {
        if (where.soldById?.in) {
          sqlParams.push(where.soldById.in);
          sqlConditions.push(`i."soldById" = ANY($${sqlParams.length})`);
        } else {
          sqlParams.push(where.soldById);
          sqlConditions.push(`i."soldById" = $${sqlParams.length}`);
        }
      }
      if (where.saleChannelId !== undefined) {
        sqlParams.push(where.saleChannelId);
        sqlConditions.push(`i."saleChannelId" = $${sqlParams.length}`);
      }

      const whereClause =
        sqlConditions.length > 0 ? `WHERE ${sqlConditions.join(' AND ')}` : '';

      // Count query
      const countResult = await this.prisma.$queryRawUnsafe<
        { count: bigint }[]
      >(
        `SELECT COUNT(DISTINCT i.id) as count FROM invoices i ${whereClause}`,
        ...sqlParams,
      );
      total = Number(countResult[0]?.count ?? 0);

      // Sorted ids query
      sqlParams.push(effectiveLimit);
      sqlParams.push(effectiveSkip);
      const sortedIdsRaw = await this.prisma.$queryRawUnsafe<{ id: number }[]>(
        `SELECT i.id
         FROM invoices i
         LEFT JOIN return_orders ro ON ro."invoiceId" = i.id
         ${whereClause}
         GROUP BY i.id, i."grandTotal", i."paidAmount"
         ORDER BY ${aggregateExpr} ${sortDirSql}, i.id ${sortDirSql}
         LIMIT $${sqlParams.length - 1} OFFSET $${sqlParams.length}`,
        ...sqlParams,
      );

      const sortedIds = sortedIdsRaw.map((r) => Number(r.id));

      if (sortedIds.length === 0) {
        data = [];
      } else {
        const unsortedData = await this.prisma.invoice.findMany({
          where: { id: { in: sortedIds } },
          select: invoiceListSelect,
        });
        const dataMap = new Map(unsortedData.map((inv) => [inv.id, inv]));
        data = sortedIds.map((id) => dataMap.get(id)).filter(Boolean);
      }
    } else {
      // Sort theo DB field thông thường — dùng Prisma orderBy.
      // Thêm id để các hóa đơn trùng giá trị sort không bị lặp/sót khi sang trang.
      const prismaOrderBy: Prisma.InvoiceOrderByWithRelationInput[] = [
        { [sortField]: sortDir },
        { id: sortDir },
      ];

      [data, total, statusCounts] = await Promise.all([
        this.prisma.invoice.findMany({
          where,
          skip: effectiveSkip,
          take: effectiveLimit,
          select: invoiceListSelect,
          orderBy: prismaOrderBy,
        }),
        this.prisma.invoice.count({ where }),
        includeStatusCounts
          ? this.getInvoiceStatusCounts(where)
          : Promise.resolve(undefined),
      ]);
    }

    // Tính toán 4 trường mới cho mỗi invoice. List select đã bỏ returnOrders
    // nên các field này được tính bằng truy vấn batch tối thiểu theo trang.
    const returnSummaries = await this.getInvoiceReturnSummaries(
      data.map((invoice) => invoice.id),
    );
    const dataWithReturnCalculations = await this.attachPriceBookWarnings(
      data.map((invoice) => {
        const summary = returnSummaries.get(invoice.id);

        return {
          ...invoice,
          returnOrderAmount: summary?.returnOrderAmount || 0,
          cashRefundAmount: summary?.cashRefundAmount || 0,
          debtOffsetAmount: summary?.debtOffsetAmount || 0,
          remainingAmount:
            summary?.remainingAmount ??
            Number(invoice.grandTotal) - Number(invoice.paidAmount),
        };
      }),
    );

    if (includeStatusCounts && statusCounts === undefined) {
      statusCounts = await this.getInvoiceStatusCounts(where);
    }

    return {
      data: dataWithReturnCalculations,
      total,
      ...(statusCounts ? { statusCounts } : {}),
    };
  }

  private async getInvoiceReturnSummaries(invoiceIds: number[]) {
    const summaries = new Map<
      number,
      {
        returnOrderAmount: number;
        cashRefundAmount: number;
        debtOffsetAmount: number;
        remainingAmount: number;
      }
    >();
    if (invoiceIds.length === 0) return summaries;

    const invoices = await this.prisma.invoice.findMany({
      where: { id: { in: invoiceIds } },
      select: {
        id: true,
        grandTotal: true,
        paidAmount: true,
        returnOrders: {
          where: {
            status: { gte: 2, not: 5 },
            code: { startsWith: 'TH' },
          },
          select: {
            code: true,
            status: true,
            refundAmount: true,
            refundedAmount: true,
            refundType: true,
          },
        },
      },
    });

    for (const invoice of invoices) {
      summaries.set(
        invoice.id,
        this.calculateReturnSummary(
          invoice.returnOrders || [],
          Number(invoice.grandTotal),
          Number(invoice.paidAmount),
        ),
      );
    }

    return summaries;
  }

  /**
   * Icon nhóm "Cảnh báo hóa đơn" trên danh sách (Hóa đơn + Hóa đơn VAT), khớp
   * đúng điều kiện của applyInvoiceAlertFilters:
   * - Lệch giá: bảng giá 2/3, dòng có (price - discount) < giá niêm yết đang active.
   * - Lệch số lượng: xem findInvoiceQuantityMismatches (đơn tách giao so với SL còn lại).
   *   Hai cảnh báo trên bỏ qua hóa đơn đã hủy.
   * - Hủy còn giao hàng: findOrphanedPackingInvoiceIds (chỉ xét hóa đơn hủy của trang).
   * - Có phí ship: shippingFee > 0.
   * - Hàng lạnh: có dòng sản phẩm cargoType = 'COLD'.
   */
  private async attachPriceBookWarnings<T extends { id: number }>(
    invoices: T[],
  ): Promise<
    (T & {
      hasPriceBookWarning: boolean;
      hasQuantityWarning: boolean;
      hasOrphanedPacking: boolean;
      hasShippingFee: boolean;
      hasColdItems: boolean;
      warnings: InvoiceListWarnings | null;
    })[]
  > {
    if (invoices.length === 0) return [];

    const active = invoices.filter(
      (invoice) =>
        ![INVOICE_STATUS.CANCELLED].includes((invoice as any).status),
    );
    const cancelled = invoices
      .filter((invoice) => (invoice as any).status === INVOICE_STATUS.CANCELLED)
      .map((invoice) => ({
        id: invoice.id,
        code: String((invoice as any).code ?? ''),
      }));
    const priceIds = active
      .filter((invoice) =>
        [2, 3].includes(Number((invoice as any).priceBookId)),
      )
      .map((invoice) => invoice.id);
    const activeIds = active.map((invoice) => invoice.id);
    const warnings = new Map<number, InvoiceListWarnings>();
    const entry = (id: number) => {
      let w = warnings.get(id);
      if (!w) {
        w = {
          price: [],
          quantity: [],
          orderCode: null,
          previousInvoiceCodes: [],
        };
        warnings.set(id, w);
      }
      return w;
    };

    const [priceRows, quantityMismatches, orphanIds, coldRows] =
      await Promise.all([
        findInvoicePriceWarnings(this.prisma, priceIds),
        findInvoiceQuantityMismatches(this.prisma, activeIds),
        cancelled.length > 0
          ? this.findOrphanedPackingInvoiceIds(cancelled)
          : Promise.resolve([] as number[]),
        this.prisma.invoiceDetail.findMany({
          where: {
            invoiceId: { in: invoices.map((invoice) => invoice.id) },
            product: { cargoType: 'COLD' },
          },
          select: { invoiceId: true },
          distinct: ['invoiceId'],
        }),
      ]);
    const orphanSet = new Set(orphanIds);
    const coldSet = new Set(coldRows.map((row) => row.invoiceId));

    for (const row of priceRows) {
      entry(Number(row.id)).price.push({
        productCode: row.productCode,
        productName: row.productName,
        price: Number(row.price),
        listPrice: Number(row.listPrice),
      });
    }
    for (const [id, m] of quantityMismatches) {
      const w = entry(id);
      w.orderCode = m.orderCode;
      w.previousInvoiceCodes = m.previousInvoiceCodes;
      w.quantity = m.items;
    }

    return invoices.map((invoice) => {
      const w = warnings.get(invoice.id) ?? null;
      return {
        ...invoice,
        hasPriceBookWarning: (w?.price.length ?? 0) > 0,
        hasQuantityWarning: (w?.quantity.length ?? 0) > 0,
        hasOrphanedPacking: orphanSet.has(invoice.id),
        hasShippingFee: Number((invoice as any).shippingFee ?? 0) > 0,
        hasColdItems: coldSet.has(invoice.id),
        warnings: w,
      };
    });
  }

  private async getInvoiceStatusCounts(where: any) {
    const countWhere = { ...where };
    delete countWhere.status;

    const grouped = await this.prisma.invoice.groupBy({
      by: ['status'],
      where: countWhere,
      _count: { _all: true },
    });

    const counts: Record<string, number> = {
      all: grouped.reduce((sum, item) => sum + item._count._all, 0),
    };
    for (const item of grouped) {
      counts[String(item.status)] = item._count._all;
    }
    return counts;
  }

  /** Cột sort của trang hóa đơn VAT; giá trị khác → mặc định createdAt. */
  private resolveVatSort(
    rawOrderBy?: string,
    orderDirection?: string,
  ): { sortField: string; sortDir: 'asc' | 'desc' } {
    const VAT_SORT_FIELDS = [
      'purchaseDate',
      'createdAt',
      'updatedAt',
      'grandTotal',
    ];
    const sortField =
      rawOrderBy && VAT_SORT_FIELDS.includes(rawOrderBy)
        ? rawOrderBy
        : 'createdAt';
    const sortDir = orderDirection === 'asc' ? 'asc' : 'desc';
    return { sortField, sortDir };
  }

  /**
   * Danh sách hóa đơn cho trang /don-hang/hoa-don-vat.
   * Tái dùng nguyên filter `buildInvoiceListWhere`, nhưng mỗi hóa đơn được gắn
   * thêm khối `vat` (tiền trước thuế / VAT 8% / sau thuế) tính theo đúng logic
   * misa-voucher.service (qua computeInvoiceVat) + các field đồng bộ Misa.
   *
   * VAT chỉ tính trên các dòng có `product.misa_code` để khớp với voucher thật.
   */
  async findAllVat(query: InvoiceQueryDto, currentUser?: any) {
    const {
      page = 1,
      limit = 15,
      pageSize,
      currentItem,
      orderBy: rawOrderBy,
      orderDirection,
    } = query;

    const effectiveLimit = pageSize || limit;
    const effectiveSkip =
      currentItem !== undefined ? currentItem : (page - 1) * effectiveLimit;

    const where = await this.buildInvoiceListWhere(query, currentUser);
    const { sortField, sortDir } = this.resolveVatSort(
      rawOrderBy,
      orderDirection,
    );

    const [data, total] = await this.prisma.$transaction([
      this.prisma.invoice.findMany({
        where,
        skip: effectiveSkip,
        take: effectiveLimit,
        // Thêm id để các hóa đơn trùng giá trị sort không bị lặp/sót khi sang trang.
        orderBy: [{ [sortField]: sortDir }, { id: sortDir }],
        include: {
          customer: {
            select: {
              id: true,
              code: true,
              name: true,
              contactNumber: true,
              taxCode: true,
              identificationNumber: true,
              invoiceAddress: true,
              misaEmployeeId: true,
              misaEmployeeCode: true,
              misaEmployeeName: true,
            },
          },
          branch: { select: { id: true, name: true } },
          soldBy: { select: { id: true, name: true } },
          creator: { select: { id: true, name: true } },
          details: {
            include: {
              product: {
                select: {
                  id: true,
                  code: true,
                  name: true,
                  vat: true,
                  misa_code: true,
                  misa_name: true,
                  misa_unit: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.invoice.count({ where }),
    ]);

    const dataWithVat = data.map((invoice) => {
      // Tính VAT theo từng dòng sản phẩm (đúng nghiệp vụ kế toán) rồi cộng dồn.
      // SP007601: 5% hoặc KKKNT theo lựa chọn GTGT dòng — khớp voucher Misa.
      // + phân bổ ship/thùng xốp/giảm giá tổng HĐ, đổi đơn vị BSA1 — y hệt
      // chứng từ đẩy Misa (planMisaInvoiceLines).
      const vat = planInvoiceVatFromDetails(invoice);
      const missingMisaCode = (invoice.details || []).some(
        (d) =>
          !isMisaPackagingProduct(d.product?.code ?? d.productCode) &&
          (!d.product?.misa_code || d.product.misa_code.trim() === ''),
      );

      return {
        ...invoice,
        vat: {
          totalPreTax: vat.totalPreTax,
          totalVat: vat.totalVat,
          totalAfterTax: vat.totalAfterTax,
        },
        missingMisaCode,
      };
    });

    // Icon nhóm "Cảnh báo hóa đơn" — cùng nguồn với danh sách hóa đơn thường.
    const dataWithAlerts = await this.attachPriceBookWarnings(dataWithVat);

    return { data: dataWithAlerts, total };
  }

  /**
   * Tổng các cột VAT của TOÀN BỘ hóa đơn match filter (không phân trang).
   * Dùng cho hàng "tổng" dưới header bảng hóa đơn VAT.
   *
   * Cộng ngay trong Postgres thay vì kéo mọi dòng chi tiết về Node (cách cũ
   * mất 12–21s khi filter rộng). Công thức từng dòng bê y hệt
   * planMisaInvoiceLines (misa-vat.util) để tổng khớp với findAllVat và voucher
   * đẩy Misa:
   *  - after_tax = Math.round((price - discount) * quantity) + phần phân bổ
   *    (ship + thùng xốp − giảm giá tổng HĐ, chia theo SL, làm tròn lũy kế)
   *  - pre_tax   = Math.round(after_tax / (1 + vat/100))
   *  - VAT       = after_tax - pre_tax
   * `FLOOR(x + 0.5)` = Math.round của JS (ROUND của Postgres khác ở số âm .5).
   * Danh sách id truyền 1 tham số mảng nên không vướng giới hạn bind variable.
   */
  async getVatTotals(query: InvoiceQueryDto, currentUser?: any) {
    const where = await this.buildInvoiceListWhere(query, currentUser);

    const invoices = await this.prisma.invoice.findMany({
      where,
      select: { id: true },
    });
    const ids = invoices.map((inv) => inv.id);
    if (ids.length === 0) {
      return { count: 0, totalPreTax: 0, totalVat: 0, totalAfterTax: 0 };
    }

    const [sums] = await this.prisma.$queryRaw<
      { totalAfterTax: Prisma.Decimal; totalPreTax: Prisma.Decimal }[]
    >(Prisma.sql`
      WITH lines AS (
        SELECT d."invoiceId" AS inv_id,
               d.id AS line_id,
               d.quantity AS qty,
               FLOOR((d.price - d.discount) * d.quantity + 0.5) AS base_after,
               COALESCE(p.code, d."productCode") IN (${Prisma.join(MISA_PACKAGING_PRODUCT_CODES)}) AS is_pack,
               -- SP007601 theo GTGT dòng POS: 5 → 5%; 0 → KKKNT (không kê khai
               -- nộp thuế, KHÔNG phải thuế suất 0%) — tính rate 0 chỉ để thuế = 0,
               -- trước thuế = sau thuế. Dòng cũ (trống) & SP khác: VAT SP như cũ.
               CASE
                 WHEN COALESCE(p.code, d."productCode") IN (${Prisma.join(LINE_VAT_PRODUCT_CODES)})
                      AND d.line_vat_rate IS NOT NULL
                 THEN d.line_vat_rate
                 ELSE COALESCE(p.vat, 8)
               END AS rate
        FROM unnest(${ids}::int[]) AS f(id)
        JOIN invoice_details d ON d."invoiceId" = f.id
        LEFT JOIN products p ON p.id = d."productId"
      ),
      flagged AS (
        SELECT l.*,
               (NOT l.is_pack AND l.base_after > 0 AND l.qty > 0) AS eligible
        FROM lines l
      ),
      -- pool = ship − giảm giá tổng HĐ + tiền thùng xốp; elig_qty = tổng SL
      -- các dòng > 0đ (không tính thùng xốp) — y hệt planMisaInvoiceLines.
      inv AS (
        SELECT f.inv_id,
               FLOOR(i."shippingFee" + 0.5) - FLOOR(i.discount + 0.5)
                 + COALESCE(SUM(f.base_after) FILTER (WHERE f.is_pack), 0) AS pool,
               COALESCE(SUM(f.qty) FILTER (WHERE f.eligible), 0) AS elig_qty
        FROM flagged f
        JOIN invoices i ON i.id = f.inv_id
        GROUP BY f.inv_id, i."shippingFee", i.discount
      ),
      -- Giảm giá (pool < 0): xét từ đơn giá thấp → cao, dòng bị trừ quá tiền
      -- của nó thì về 0đ (zeroed), phần dư chia cho các dòng còn lại.
      -- Điều kiện nhân chéo y hệt planMisaInvoiceLines.
      ranked AS (
        SELECT f.inv_id, f.line_id,
               inv.pool < 0
               AND f.base_after * (inv.elig_qty - (SUM(f.qty) OVER w - f.qty))
                   <= (-inv.pool - (SUM(f.base_after) OVER w - f.base_after)) * f.qty
                 AS zeroed
        FROM flagged f
        JOIN inv ON inv.inv_id = f.inv_id
        WHERE f.eligible
        WINDOW w AS (
          PARTITION BY f.inv_id
          ORDER BY f.base_after / f.qty, f.line_id
          ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        )
      ),
      marked AS (
        SELECT f.*, COALESCE(r.zeroed, false) AS zeroed,
               (f.eligible AND NOT COALESCE(r.zeroed, false)) AS active
        FROM flagged f
        LEFT JOIN ranked r ON r.line_id = f.line_id
      ),
      inv2 AS (
        SELECT m.inv_id,
               inv.pool + COALESCE(SUM(m.base_after) FILTER (WHERE m.zeroed), 0)
                 AS active_pool,
               COALESCE(SUM(m.qty) FILTER (WHERE m.active), 0) AS active_qty
        FROM marked m
        JOIN inv ON inv.inv_id = m.inv_id
        GROUP BY m.inv_id, inv.pool
      ),
      -- Làm tròn lũy kế theo id dòng trên các dòng còn lại:
      -- extra = round(pool·Q_i/Q) − round(pool·Q_{i−1}/Q).
      alloc AS (
        SELECT m.*, inv.elig_qty,
               CASE
                 WHEN m.zeroed THEN -m.base_after
                 WHEN m.active AND inv2.active_qty > 0 THEN
                   FLOOR(inv2.active_pool * cum_qty / inv2.active_qty + 0.5)
                   - FLOOR(inv2.active_pool * (cum_qty - m.qty) / inv2.active_qty + 0.5)
                 ELSE 0
               END AS extra
        FROM (
          SELECT m.*,
                 SUM(CASE WHEN m.active THEN m.qty ELSE 0 END)
                   OVER (PARTITION BY m.inv_id ORDER BY m.line_id) AS cum_qty
          FROM marked m
        ) m
        JOIN inv ON inv.inv_id = m.inv_id
        JOIN inv2 ON inv2.inv_id = m.inv_id
      ),
      -- Thùng xốp đã phân bổ (có dòng để phân bổ) không đẩy Misa → bỏ.
      result_lines AS (
        SELECT base_after + extra AS after_tax, rate
        FROM alloc
        WHERE NOT (is_pack AND elig_qty > 0)
      )
      SELECT COALESCE(SUM(after_tax), 0) AS "totalAfterTax",
             COALESCE(SUM(FLOOR(after_tax / (1 + rate / 100) + 0.5)), 0) AS "totalPreTax"
      FROM result_lines
    `);

    const totalAfterTax = Number(sums?.totalAfterTax ?? 0);
    const totalPreTax = Number(sums?.totalPreTax ?? 0);

    return {
      count: ids.length,
      totalPreTax,
      totalVat: totalAfterTax - totalPreTax,
      totalAfterTax,
    };
  }

  /**
   * Toàn bộ hóa đơn match filter trang hóa đơn VAT (không phân trang) để đẩy
   * Misa hàng loạt theo bộ lọc. Cùng filter + thứ tự với findAllVat nên khớp
   * `total` trên bảng. Bỏ trước các hóa đơn mà createSaleVoucherFromInvoice
   * (không force) chắc chắn từ chối: đã hủy, đã đồng bộ / đã có mã chứng từ.
   * Chỉ trả id + code (id để frontend ghép thông tin người mua nhập tay).
   */
  async getVatPushCandidates(query: InvoiceQueryDto, currentUser?: any) {
    const where = await this.buildInvoiceListWhere(query, currentUser);
    const { sortField, sortDir } = this.resolveVatSort(
      query.orderBy,
      query.orderDirection,
    );

    const rows = await this.prisma.invoice.findMany({
      where,
      orderBy: [{ [sortField]: sortDir }, { id: sortDir }],
      select: {
        id: true,
        code: true,
        status: true,
        misaSyncStatus: true,
        misaOrgRefId: true,
      },
    });

    let skippedCancelled = 0;
    let skippedSynced = 0;
    const invoices: { id: number; code: string }[] = [];
    for (const row of rows) {
      if (row.status === 2) {
        skippedCancelled++;
      } else if (row.misaSyncStatus === 'SYNCED' || row.misaOrgRefId) {
        skippedSynced++;
      } else {
        invoices.push({ id: row.id, code: row.code });
      }
    }

    return {
      total: rows.length,
      invoices,
      skippedSynced,
      skippedCancelled,
    };
  }

  async findPickupDetails(ids: number[]) {
    if (ids.length === 0) return [];

    return this.prisma.invoice.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        code: true,
        customer: {
          select: {
            id: true,
            name: true,
          },
        },
        details: {
          select: {
            productId: true,
            productCode: true,
            productName: true,
            quantity: true,
            price: true,
            discount: true,
            conditionType: true,
            isGift: true,
            lineType: true,
          },
        },
      },
    });
  }

  /** Có phiếu giao hàng thu tiền mặt chưa hủy chứa hóa đơn này không (khóa sửa/hủy ở web + app). */
  async getCashPackingLock(id: number): Promise<{ locked: boolean }> {
    const slip = await this.prisma.packingSlip.findFirst({
      where: {
        cancelledAt: null,
        paymentMethod: 'cash',
        invoices: { some: { invoiceId: id } },
      },
      select: { id: true },
    });
    return { locked: !!slip };
  }

  async findOne(id: number) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id },
      include: {
        customer: {
          include: {
            addresses: {
              orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
            },
          },
        },
        branch: true,
        deliveryCarrier: { select: CARRIER_BRIEF_SELECT },
        soldBy: { select: USER_PUBLIC_SELECT },
        creator: { select: USER_PUBLIC_SELECT },
        details: {
          include: {
            product: { include: { inventories: true } },
            promotion: {
              select: {
                id: true,
                code: true,
                name: true,
                promoStockMode: true,
              },
            },
          },
        },
        payments: true,
        paymentNotes: { orderBy: { createdAt: 'desc' } },
        // Tên đối tác giao hàng — điền "Nhà xe" khi in tem A6.
        delivery: {
          include: { partnerDelivery: { select: { id: true, name: true } } },
        },
        _count: { select: { returnOrders: true } },
        returnOrders: {
          where: { code: { startsWith: 'TH' } },
          select: {
            id: true,
            code: true,
            status: true,
            refundAmount: true,
            refundedAmount: true,
            refundType: true,
          },
        },
      },
    });

    if (!invoice) {
      throw new NotFoundException(`Invoice with ID ${id} not found`);
    }

    const returnSummary = this.calculateReturnSummary(
      invoice.returnOrders,
      Number(invoice.grandTotal),
      Number(invoice.paidAmount),
    );

    const details = await this.attachLineCostPrice(invoice);

    return {
      ...invoice,
      details,
      returnOrderAmount: returnSummary.returnOrderAmount,
      cashRefundAmount: returnSummary.cashRefundAmount,
      debtOffsetAmount: returnSummary.debtOffsetAmount,
      remainingAmount: returnSummary.remainingAmount,
    };
  }

  /**
   * Giá vốn 1 đơn vị gốc LÚC BÁN của từng dòng HĐ, key `${invoiceId}:${productId}`.
   * Cách tính giống báo cáo Lợi nhuận (lg_cost): bình quân costPrice của thẻ
   * kho SALE của HĐ (quantity < 0, costPrice > 0). Dòng không có trong map
   * (HĐ cũ, giá vốn 0đ lúc bán) → dùng fallbackUnitCost.
   * Dùng chung cho chi tiết HĐ (findOne) và file "Xuất chi tiết" (exportDetail).
   */
  private async loadSaleUnitCosts(
    invoiceIds: number[],
    productIds: number[],
  ): Promise<Map<string, number>> {
    return loadSaleUnitCosts(this.prisma, invoiceIds, productIds);
  }

  /** Không có giá vốn lúc bán → giá vốn hiện tại ở chi nhánh HĐ, rồi tới giá vốn cao nhất các chi nhánh. */
  private fallbackUnitCost(
    inventories: { branchId: number; cost: unknown }[] | undefined,
    branchId: number | null,
  ): number {
    return fallbackUnitCost(inventories, branchId);
  }

  /**
   * Gắn `costPrice` (giá vốn 1 đơn vị gốc, lúc bán) cho từng dòng HĐ.
   * FE chỉ hiển thị khi user có quyền invoices:view_cost_price.
   */
  private async attachLineCostPrice<
    D extends {
      productId: number | null;
      product: { inventories: { branchId: number; cost: unknown }[] } | null;
    },
  >(invoice: { id: number; branchId: number | null; details: D[] }) {
    const productIds = [
      ...new Set(
        invoice.details
          .map((d) => d.productId)
          .filter((v): v is number => v != null),
      ),
    ];
    const saleCost = await this.loadSaleUnitCosts([invoice.id], productIds);
    return invoice.details.map((d) => ({
      ...d,
      costPrice:
        saleCost.get(`${invoice.id}:${d.productId}`) ??
        this.fallbackUnitCost(d.product?.inventories, invoice.branchId),
    }));
  }

  /**
   * Dựng danh sách dòng quà từ lựa chọn của thu ngân cho KM requiresChoice.
   * - Cộng dồn (choice.rewardSelections): phân bổ theo suất, mỗi SP quà nhận
   *   rewardTimes × perTime; validate tổng suất ≤ số suất đạt được (r.rewardTimes).
   * - Single choice (choice.giftProductId): giữ hành vi cũ (1 SP nhận toàn bộ).
   * Mọi SP quà đều phải thuộc rewardOptions và được cap theo opt.remaining.
   *
   * Đơn vị: qty tính theo đơn vị CT (gói với unit, thùng với carton). Trước khi
   * ghi dòng, quy về GÓI thực tế: carton → qty × opt.conversionValue (số gói/thùng
   * của SP quà) để lưu/kho đúng số lượng bán lẻ.
   */
  private resolveChoiceGiftLines(r: any, choice: any, perTime: number): any[] {
    if (!choice) return [];
    const optOf = (productId: number) =>
      (r.rewardOptions || []).find((o: any) => o.productId === productId);
    // carton: số thùng → số gói theo conversionValue của SP quà. unit: giữ gói.
    const isCarton = r.unitMode === 'carton';
    const toGoi = (qtyThung: number, opt: any) =>
      isCarton
        ? Math.round(qtyThung * Number(opt?.conversionValue || 1))
        : qtyThung;

    // ── KM cộng dồn: phân bổ nhiều SP quà theo suất ──
    if (
      Array.isArray(choice.rewardSelections) &&
      choice.rewardSelections.length
    ) {
      const totalTimes = Number(r.rewardTimes || 0);
      const requestedTimes = choice.rewardSelections.reduce(
        (s: number, sel: any) => s + Number(sel.rewardTimes || 0),
        0,
      );
      if (requestedTimes > totalTimes) {
        throw new BadRequestException(
          `PROMOTION_CHANGED: số suất quà đã chọn (${requestedTimes}) vượt số suất đạt được (${totalTimes}) của chương trình "${r.name}"`,
        );
      }
      const lines: any[] = [];
      for (const sel of choice.rewardSelections) {
        const times = Number(sel.rewardTimes || 0);
        if (times <= 0) continue;
        const opt = optOf(sel.productId);
        if (!opt) {
          throw new BadRequestException(
            `PROMOTION_CHANGED: sản phẩm tặng đã chọn không thuộc chương trình "${r.name}"`,
          );
        }
        let qty = times * perTime; // đơn vị CT (gói/thùng)
        if (opt.remaining != null) qty = Math.min(qty, Number(opt.remaining));
        const qtyGoi = toGoi(qty, opt);
        if (qtyGoi <= 0) continue;
        lines.push({
          productId: opt.productId,
          productName: opt.productName,
          quantity: qtyGoi,
          price: 0,
          promotionId: r.promotionId,
          triggerProductId: r.triggerProductId,
        });
      }
      return lines;
    }

    // ── Single choice (legacy): 1 SP nhận toàn bộ rewardQuantity ──
    if (choice.giftProductId) {
      const opt = optOf(choice.giftProductId);
      if (!opt) {
        throw new BadRequestException(
          `PROMOTION_CHANGED: sản phẩm tặng đã chọn không thuộc chương trình "${r.name}"`,
        );
      }
      let qty = Math.min(
        Number(choice.giftQuantity || r.rewardQuantity),
        Number(r.rewardQuantity),
      );
      if (opt.remaining != null) qty = Math.min(qty, Number(opt.remaining));
      const qtyGoi = toGoi(qty, opt);
      if (qtyGoi <= 0) return [];
      return [
        {
          productId: opt.productId,
          productName: opt.productName,
          quantity: qtyGoi,
          price: 0,
          promotionId: r.promotionId,
          triggerProductId: r.triggerProductId,
        },
      ];
    }

    return [];
  }

  /**
   * Re-validate + dựng danh sách dòng hàng hiệu dụng theo khuyến mãi.
   * - Dòng gift do FE gửi bị bỏ, BE tự sinh lại từ engine (authoritative).
   * - Dòng discounted_buy của FE được validate với engine (sai → PROMOTION_CHANGED).
   * - Dòng thường khớp PRODUCT/CATEGORY_DISCOUNT sẽ được cộng thêm discount.
   * Trả về { effectiveItems, extraInvoiceDiscount, logs }.
   */
  private async processPromotions(
    tx: any,
    dto: CreateInvoiceDto,
    opts?: { reconstructCumulativeChoices?: boolean },
  ): Promise<{
    effectiveItems: any[];
    extraInvoiceDiscount: number;
    logs: any[];
  }> {
    // Gom SL quà (theo GÓI) mà FE gửi lên theo promotionId, TRƯỚC khi lọc bỏ dòng
    // gift engine. Dùng để giữ quà đã đổi (giftSwap) và tái dựng rewardSelections
    // cho KM cộng dồn cần chọn quà khi FE gửi thiếu choice (race: tab HĐ-từ-đơn
    // chưa hydrate opt-in cấp tab — chỉ khi opts.reconstructCumulativeChoices).
    const feGiftQtyByPromoProduct = new Map<number, Map<number, number>>();
    for (const it of dto.items) {
      const isGift = !!(it.isGift || (it.lineType || 'normal') === 'gift');
      if (!isGift || it.promotionId == null) continue;
      const pid = Number(it.promotionId);
      const inner =
        feGiftQtyByPromoProduct.get(pid) || new Map<number, number>();
      inner.set(
        Number(it.productId),
        (inner.get(Number(it.productId)) || 0) + Number(it.quantity || 0),
      );
      feGiftQtyByPromoProduct.set(pid, inner);
    }

    // Bỏ dòng gift do KM engine sinh (có promotionId) — BE tự sinh lại.
    // GIỮ dòng gift thủ công (thu ngân đánh dấu 🎁, không gắn promotionId).
    const baseItems: any[] = dto.items
      .filter(
        (it) => (it.lineType || 'normal') !== 'gift' || it.promotionId == null,
      )
      .map((it) => {
        const lineType = it.lineType || 'normal';
        const manualGift = lineType === 'gift' && it.promotionId == null;
        // promotionId trên dòng 'normal' chỉ là "trigger stamp" phái sinh (mục 2b) —
        // engine sẽ tự gán lại. Reset về null để tránh giữ stamp sai từ dữ liệu cũ
        // (dòng thường không phải hàng X bị dính promotionId của quà cùng mã SP).
        // Giữ nguyên cho discounted_buy (cần để validate) và gift thủ công.
        const derivedNormalStamp = lineType === 'normal';
        return {
          productId: it.productId,
          productCode: it.productCode,
          productName: it.productName,
          quantity: Number(it.quantity),
          quantityUnit: it.quantityUnit === 'carton' ? 'carton' : 'base',
          conversionValueSnapshot:
            Number(it.conversionValueSnapshot) > 0
              ? Number(it.conversionValueSnapshot)
              : 1,
          price: manualGift ? 0 : Number(it.price),
          discount: manualGift ? 0 : Number(it.discount || 0),
          discountRatio: Number(it.discountRatio || 0),
          totalPrice: manualGift ? 0 : Number(it.totalPrice),
          lineVatRate: manualGift ? 0 : Number(it.lineVatRate ?? 0),
          note: it.note,
          conditionType: it.conditionType || 'normal',
          soldExpiryDate: it.soldExpiryDate
            ? new Date(it.soldExpiryDate)
            : null,
          lineType: manualGift ? 'gift' : it.lineType || 'normal',
          isGift: manualGift,
          promotionId: derivedNormalStamp ? null : (it.promotionId ?? null),
          triggerProductId: it.triggerProductId,
          enabledPromotionIds: it.enabledPromotionIds,
        };
      });

    if (dto.skipPromotions || !dto.branchId) {
      return { effectiveItems: baseItems, extraInvoiceDiscount: 0, logs: [] };
    }

    // Một CTKM có thể áp độc lập cho nhiều mã X. Key phải gồm cả mã X kích hoạt,
    // nếu chỉ dùng promotionId thì lựa chọn của dòng sau sẽ ghi đè dòng trước.
    const choiceKey = (promotionId: number, triggerProductId?: number | null) =>
      `${promotionId}:${triggerProductId ?? ''}`;
    const choiceMap: Record<string, any> = {};
    (dto.appliedPromotions ?? []).forEach((c) => {
      choiceMap[choiceKey(c.promotionId, c.triggerProductId)] = c;
    });
    const appliedIds =
      dto.appliedPromotions && dto.appliedPromotions.length > 0
        ? dto.appliedPromotions.map((c) => c.promotionId)
        : (dto.appliedPromotionIds ?? []);

    // Engine chạy trên dòng thường (không tính discounted_buy vào điều kiện mua-thưởng).
    // Chỉ hàng loại tồn 'normal' mới được hưởng/tính vào ngưỡng KM — hàng bục rách
    // (damaged) và cận date (near_expiry) LOẠI khỏi engine (không tính ngưỡng, không sinh quà).
    const engineItems = baseItems
      .filter(
        (it) =>
          it.lineType === 'normal' &&
          (it.conditionType || 'normal') === 'normal',
      )
      .map((it) => ({
        productId: it.productId,
        quantity: it.quantity,
        price: it.price,
        discount: it.discount,
        enabledPromotionIds: it.enabledPromotionIds,
      }));

    const evalResult = await this.promotionsService.evaluateForInvoice({
      branchId: dto.branchId,
      customerId: dto.customerId ?? null,
      userId: dto.soldById ?? null,
      purchaseDate: dto.purchaseDate ? new Date(dto.purchaseDate) : new Date(),
      items: engineItems,
      appliedPromotionIds: appliedIds,
    });

    const applied = (evalResult as any).applied as any[];
    let extraInvoiceDiscount = 0;
    const logs: any[] = [];

    // Resolve giftLines hiệu dụng cho từng KM (engine tự sinh hoặc theo lựa chọn thu ngân)
    const resolvedGifts: Record<string, any[]> = {};
    for (const r of applied) {
      const resultKey = choiceKey(r.promotionId, r.triggerProductId);
      let giftLines = r.giftLines as any[];
      if (r.giftSwap) {
        // Mua N tặng M: thu ngân đổi suất ghép giữa các SP đồng giá.
        const choice =
          choiceMap[resultKey] || choiceMap[choiceKey(r.promotionId)];
        const swapped = resolveGiftSwapLines(
          r,
          choice?.rewardSelections,
          feGiftQtyByPromoProduct.get(Number(r.promotionId)),
        );
        if (!swapped) {
          throw new BadRequestException(
            `PROMOTION_CHANGED: quà đã đổi không còn khớp giỏ hàng của chương trình "${r.name}"`,
          );
        }
        giftLines = swapped;
      } else if (
        // KM cần thu ngân chọn quà (nhóm Y nhiều SP)
        (r.type === 'BUY_X_GET_Y' || r.type === 'BUY_N_GET_M_SAME') &&
        r.requiresChoice
      ) {
        let choice =
          choiceMap[resultKey] || choiceMap[choiceKey(r.promotionId)];
        // Số quà mỗi suất = tổng SL / số suất (fallback = tổng SL nếu thiếu times).
        const perTime =
          r.rewardTimes && r.rewardTimes > 0
            ? Number(r.rewardQuantity) / Number(r.rewardTimes)
            : Number(r.rewardQuantity);

        // Tái dựng rewardSelections từ dòng quà FE gửi khi choice thiếu/rỗng.
        // Chỉ áp cho KM cộng dồn (triggerProductId==null) ở luồng createFromOrder.
        // Suy ngược số suất từ SL quà (gói) — mirror logic FE effect:
        //   carton: times = round(qtyGoi / perTime / conversionValue)
        //   unit:   times = round(qtyGoi / perTime)
        // resolveChoiceGiftLines vẫn re-validate tổng suất ≤ r.rewardTimes + cap remaining.
        const choiceHasSelections =
          choice &&
          Array.isArray(choice.rewardSelections) &&
          choice.rewardSelections.some((s: any) => Number(s.rewardTimes) > 0);
        if (
          opts?.reconstructCumulativeChoices &&
          r.triggerProductId == null &&
          !choiceHasSelections &&
          perTime > 0
        ) {
          const feGifts = feGiftQtyByPromoProduct.get(Number(r.promotionId));
          if (feGifts && feGifts.size > 0) {
            const isCarton = r.unitMode === 'carton';
            const rewardSelections: any[] = [];
            for (const [productId, qtyGoi] of feGifts) {
              const opt = (r.rewardOptions || []).find(
                (o: any) => o.productId === productId,
              );
              if (!opt) continue;
              const conv = Number(opt.conversionValue || 1) || 1;
              const times = isCarton
                ? Math.round(qtyGoi / perTime / conv)
                : Math.round(qtyGoi / perTime);
              if (times > 0)
                rewardSelections.push({ productId, rewardTimes: times });
            }
            if (rewardSelections.length > 0) choice = { rewardSelections };
          }
        }

        giftLines = this.resolveChoiceGiftLines(r, choice, perTime);
      }
      resolvedGifts[resultKey] = giftLines.map((g: any) => ({
        ...g,
        triggerProductId: r.triggerProductId,
      }));
    }

    // Lấy code/name + cost cho sản phẩm tặng
    const giftProductIds = Object.values(resolvedGifts)
      .flat()
      .map((g: any) => g.productId);
    const giftProducts = giftProductIds.length
      ? await tx.product.findMany({
          where: { id: { in: giftProductIds } },
          select: { id: true, code: true, name: true },
        })
      : [];
    const giftProductMap: Record<number, any> = {};
    giftProducts.forEach((p) => (giftProductMap[p.id] = p));

    const giftCosts = giftProductIds.length
      ? await tx.inventory.findMany({
          where: { branchId: dto.branchId, productId: { in: giftProductIds } },
          select: { productId: true, cost: true },
        })
      : [];
    const costMap: Record<number, number> = {};
    giftCosts.forEach((c) => (costMap[c.productId] = Number(c.cost)));

    for (const r of applied) {
      const resultKey = choiceKey(r.promotionId, r.triggerProductId);
      // 1) Giảm giá hóa đơn
      // Defense-in-depth: nếu KM không autoApply và user chưa chọn → bỏ qua,
      // dù filter ở promotions.service có lọt thì đây vẫn chặn.
      if (r.type === 'INVOICE_DISCOUNT') {
        if (r.autoApply !== false || appliedIds.includes(r.promotionId)) {
          extraInvoiceDiscount += Number(r.discountAmount);
        }
      }

      // 2) Giảm giá dòng (PRODUCT/CATEGORY_DISCOUNT)
      for (const dl of r.discountLines) {
        const target = baseItems.find(
          (it) =>
            it.productId === dl.productId &&
            it.lineType === 'normal' &&
            (it.conditionType || 'normal') === 'normal',
        );
        if (target) {
          target.discount += Number(dl.perUnitDiscount);
          target.totalPrice =
            (target.price - target.discount) * target.quantity;
          target.lineType = 'promo_discount';
          target.promotionId = r.promotionId;
        }
      }

      // 2b) Gắn promotionId lên dòng X (hàng mua điều kiện) để thống kê.
      // GIỮ lineType='normal' — đây là hàng bán giá thường, KHÔNG phải hàng KM.
      const matchedIds: number[] = r.triggerProductId
        ? [r.triggerProductId]
        : r.matchedProductIds || [];
      if (matchedIds.length) {
        for (const it of baseItems) {
          if (
            it.lineType === 'normal' &&
            (it.conditionType || 'normal') === 'normal' &&
            it.promotionId == null &&
            matchedIds.includes(it.productId) &&
            // Opt-in theo TỪNG dòng: dòng user đã bỏ KM không bị stamp lại chỉ
            // vì cùng mã SP với dòng khác đang tham gia.
            (it.enabledPromotionIds === undefined ||
              it.enabledPromotionIds.includes(r.promotionId))
          ) {
            it.promotionId = r.promotionId;
          }
        }
      }

      // 3) Hàng tặng (BE tự sinh dòng giá 0). Cho phép tồn âm (chỉ cảnh báo ở FE).
      const giftLines = resolvedGifts[resultKey] || [];
      for (const g of giftLines) {
        const p = giftProductMap[g.productId];
        baseItems.push({
          productId: g.productId,
          productCode: p?.code || '',
          productName: p?.name || g.productName || '',
          quantity: Number(g.quantity),
          price: 0,
          discount: 0,
          discountRatio: 0,
          totalPrice: 0,
          note: undefined,
          conditionType: 'normal',
          lineType: 'gift',
          isGift: true,
          promotionId: r.promotionId,
          triggerProductId: r.triggerProductId,
          enabledPromotionIds: undefined,
        });
      }

      // 4) Validate dòng mua kèm giá KM (discounted_buy) do FE gửi.
      //    Với KM requiresChoice, rewardOptions là tập SP hợp lệ; nếu không thì 1 SP cố định.
      const allowedBuyIds: number[] =
        r.requiresChoice && r.type === 'BUY_X_BUY_Y_PRICE'
          ? (r.rewardOptions || []).map((o: any) => o.productId)
          : (r.discountedBuyLines || []).map((d: any) => d.productId);
      const baseBuyQty =
        r.rewardQuantity != null
          ? Number(r.rewardQuantity)
          : (r.discountedBuyLines?.[0]?.maxQuantity ?? 0);
      const isCartonBuy = r.unitMode === 'carton';
      for (const feLine of baseItems.filter(
        (it) =>
          it.lineType === 'discounted_buy' &&
          it.promotionId === r.promotionId &&
          (it.triggerProductId == null ||
            it.triggerProductId === r.triggerProductId),
      )) {
        if (!allowedBuyIds.includes(feLine.productId)) {
          throw new BadRequestException(
            `PROMOTION_CHANGED: sản phẩm mua kèm "${feLine.productName}" không thuộc chương trình "${r.name}"`,
          );
        }
        // Cap theo suất còn lại (lifetime) của đúng SP mua kèm được chọn.
        const opt = (r.rewardOptions || []).find(
          (o: any) => o.productId === feLine.productId,
        );
        let maxBuyQty = baseBuyQty; // đơn vị CT (gói/thùng)
        if (opt?.remaining != null) {
          maxBuyQty = Math.min(maxBuyQty, Number(opt.remaining));
        }
        // carton: quy maxBuyQty (thùng) → gói theo conversionValue của SP mua kèm.
        if (isCartonBuy) {
          maxBuyQty = Math.round(maxBuyQty * Number(opt?.conversionValue || 1));
        }
        if (maxBuyQty && feLine.quantity > maxBuyQty) {
          throw new BadRequestException(
            `PROMOTION_CHANGED: số lượng mua kèm "${feLine.productName}" vượt mức cho phép (${maxBuyQty})`,
          );
        }
      }

      const giftValue = giftLines.reduce(
        (s: number, g: any) =>
          s + (costMap[g.productId] || 0) * Number(g.quantity),
        0,
      );
      logs.push({
        promotionId: r.promotionId,
        promotionCode: r.code,
        promotionName: r.name,
        type: r.type,
        discountAmount: Number(r.discountAmount),
        giftValue,
        rewardSnapshot: {
          giftLines,
          discountLines: r.discountLines,
          discountedBuyLines: r.discountedBuyLines,
          rewardOptions: r.rewardOptions,
        },
        status: 'applied',
      });
    }

    // Chèn gift / discounted_buy ngay sau đúng SP X kích hoạt.
    // mirror FE giỏ hàng. Không có reward → thứ tự giữ nguyên.
    const isRewardLine = (it: any) => {
      const lt = it.lineType || 'normal';
      return lt === 'gift' || lt === 'discounted_buy' || !!it.isGift;
    };
    const normals = baseItems.filter((it) => !isRewardLine(it));
    const rewards = baseItems.filter((it) => isRewardLine(it));
    if (rewards.length > 0) {
      const used = new Set<any>();
      const reordered: any[] = [];
      for (const n of normals) {
        reordered.push(n);
        if (n.promotionId != null) {
          for (const r of rewards) {
            if (
              !used.has(r) &&
              r.promotionId === n.promotionId &&
              (r.triggerProductId == null || r.triggerProductId === n.productId)
            ) {
              reordered.push(r);
              used.add(r);
            }
          }
        }
      }
      for (const r of rewards) {
        if (!used.has(r)) reordered.push(r);
      }
      baseItems.length = 0;
      baseItems.push(...reordered);
    }

    return { effectiveItems: baseItems, extraInvoiceDiscount, logs };
  }

  async create(dto: CreateInvoiceDto, userId: number, fromPos = false) {
    const touchedProductIds = new Set<number>();
    const result = await this.prisma.$transaction(
      async (tx) => {
        const code = await this.generateSafeInvoiceCode(tx);

        const promo = await this.processPromotions(tx, dto);
        const effectiveItems = await this.markPromoStockDeductionItems(
          tx,
          promo.effectiveItems,
        );

        const totalAmount = roundMoney(
          effectiveItems.reduce((sum, item) => sum + item.totalPrice, 0),
        );
        // Giảm giá cấp hóa đơn: discountRatio > 0 ⇒ mode %, quy đổi ra tiền theo
        // tổng tiền hàng (thêm/bớt hàng thì tiền đổi, % giữ nguyên).
        // ratio = 0 ⇒ mode tiền, giữ nguyên số user nhập.
        const discountAmount = roundMoney(
          dto.discountRatio && dto.discountRatio > 0
            ? (totalAmount * dto.discountRatio) / 100 +
                promo.extraInvoiceDiscount
            : (dto.discountAmount || 0) + promo.extraInvoiceDiscount,
        );
        const shippingFee = dto.shippingFee ?? 0;
        const grandTotal = roundMoney(
          totalAmount - discountAmount + shippingFee,
        );
        const requestedPaymentAmount = this.getPosPaymentAmount(
          dto,
          Number(dto.paidAmount || 0),
        );
        const paidAmount = fromPos
          ? requestedPaymentAmount
          : Number(dto.paidAmount || 0);
        const debtAmount = roundMoney(grandTotal - paidAmount);

        const status: number = INVOICE_STATUS.PROCESSING;
        // Hóa đơn mới luôn bắt đầu ở PROCESSING — không tự chuyển COMPLETED dù đã thanh toán đủ,
        // vì chưa giao hàng. COMPLETED chỉ áp dụng khi đã DELIVERED + thanh toán đủ.

        const customer = dto.customerId
          ? await tx.customer.findUnique({
              where: { id: dto.customerId },
              select: {
                id: true,
                totalDebt: true,
                name: true,
                debtPolicy: {
                  select: {
                    debtForm: true,
                    hasCreditLimit: true,
                    hasTermDays: true,
                    isActive: true,
                    requireFullPaymentForInvoice: true,
                  },
                },
              },
            })
          : null;

        const parentCustomerId = customer ? customer.id : null;

        await assertCanCreateInvoiceForCustomer(tx, customer?.id);

        if (fromPos) {
          if (
            Math.abs(Number(dto.paidAmount || 0) - requestedPaymentAmount) >
            POS_PAYMENT_EPSILON
          ) {
            throw new BadRequestException(
              'Tổng các khoản thanh toán không khớp số tiền khách đã thanh toán.',
            );
          }
        }

        const paymentMethod = dto.paymentNoteType || dto.paymentType;

        this.assertCustomerInvoiceCanBeCreated({
          policy: customer?.debtPolicy,
          paidAmount,
          grandTotal,
          currentCustomerDebt: Number(customer?.totalDebt || 0),
          mode: 'invoice',
          paymentMethod,
        });

        const currentCustomerDebt = Number(customer?.totalDebt || 0);
        const customerDebtSnapshot = currentCustomerDebt + debtAmount;

        let priceBook: any = null;

        if (dto.priceBookId && dto.priceBookId > 0) {
          priceBook = await tx.priceBook.findFirst({
            where: { id: dto.priceBookId, isActive: true },
          });
        } else if (dto.priceBookId === undefined || dto.priceBookId === null) {
          const applicablePriceBooks = await tx.priceBook.findMany({
            where: {
              isActive: true,
              OR: [
                { isGlobal: true },
                { priceBookBranches: { some: { branchId: dto.branchId } } },
                ...(dto.customerId
                  ? [
                      {
                        priceBookCustomerGroups: {
                          some: {
                            customerGroup: {
                              customerGroupDetails: {
                                some: { customerId: dto.customerId },
                              },
                            },
                          },
                        },
                      },
                      { forAllCusGroup: true },
                    ]
                  : []),
              ],
            },
            orderBy: { priority: 'desc' },
            take: 1,
          });
          priceBook = applicablePriceBooks[0] || null;
        }
        // dto.priceBookId === 0 → "Bảng giá chung" → priceBook giữ null

        // Snapshot địa chỉ cũ (3 cấp) + mới (2 cấp) từ customer_addresses để shipper xem cả hai.
        const invoiceAddrSnapshot = await resolveDeliveryAddress(
          tx,
          dto.customerId,
          dto.delivery,
        );

        // Bán hàng sự kiện: chỉ SP trong phiếu chuyển, không vượt tồn phiếu
        const salesEventId =
          (await this.salesEvents?.applyToDocument(tx, {
            customerId: dto.customerId,
            branchId: dto.branchId,
            items: effectiveItems,
          })) ?? null;

        // POS không gửi lựa chọn giao → mặc định theo khách (chành ★ cùng chi nhánh / giao trực tiếp)
        const invoiceDoc = {
          customerId: dto.customerId ?? null,
          branchId: dto.branchId ?? null,
        };
        let deliveryChoice = await resolveDeliveryChoice(tx, dto, invoiceDoc);
        if (!deliveryChoice?.deliveryMode)
          deliveryChoice = await defaultDeliveryChoice(tx, invoiceDoc);
        const invoice = await tx.invoice.create({
          data: {
            ...deliveryChoice,
            code,
            customerId: dto.customerId,
            parentCustomerId,
            branchId: dto.branchId,
            salesEventId,
            soldById: dto.soldById,
            saleChannelId: dto.saleChannelId,
            priceBookId: priceBook?.id || null,
            priceBookName: priceBook?.name || null,
            purchaseDate: dto.purchaseDate
              ? new Date(dto.purchaseDate)
              : new Date(),
            totalAmount,
            discount: discountAmount,
            discountRatio: dto.discountRatio || 0,
            shippingFee,
            grandTotal,
            paidAmount,
            debtAmount,
            status,
            statusValue: getStatusLabel(status),
            usingCod: dto.usingCod || false,
            description: dto.description,
            createdBy: userId,
            customerDebtSnapshot,
            details: {
              createMany: {
                data: effectiveItems.map((item) => ({
                  productId: item.productId,
                  productCode: item.productCode,
                  productName: item.productName,
                  quantity: item.quantity,
                  quantityUnit:
                    item.quantityUnit === 'carton' ? 'carton' : 'base',
                  conversionValueSnapshot:
                    Number(item.conversionValueSnapshot) > 0
                      ? Number(item.conversionValueSnapshot)
                      : 1,
                  price: item.price,
                  discount: item.discount || 0,
                  discountRatio: item.discountRatio || 0,
                  totalPrice: item.totalPrice,
                  note: item.note,
                  conditionType: item.conditionType || 'normal',
                  soldExpiryDate: item.soldExpiryDate
                    ? new Date(item.soldExpiryDate)
                    : null,
                  lineType: item.lineType || 'normal',
                  isGift: item.isGift || false,
                  promotionId: item.promotionId ?? null,
                  lineVatRate: Number(item.lineVatRate ?? 0),
                })),
              },
            },
            ...(dto.delivery && {
              delivery: {
                create: {
                  receiver: dto.delivery.receiver,
                  contactNumber: dto.delivery.contactNumber,
                  address: dto.delivery.address,
                  locationName: dto.delivery.locationName,
                  wardName: dto.delivery.wardName,
                  oldCityName: invoiceAddrSnapshot.oldCityName,
                  oldDistrictName: invoiceAddrSnapshot.oldDistrictName,
                  oldWardName: invoiceAddrSnapshot.oldWardName,
                  newCityName: invoiceAddrSnapshot.newCityName,
                  newWardName: invoiceAddrSnapshot.newWardName,
                  weight: dto.delivery.weight,
                  weightUnit: dto.delivery.weightUnit || 'g',
                  length: dto.delivery.length,
                  width: dto.delivery.width,
                  height: dto.delivery.height,
                  noteForDriver: dto.delivery.noteForDriver,
                },
              },
            }),
          },
          include: {
            details: true,
            payments: true,
            delivery: true,
          },
        });

        if (paidAmount > 0) {
          if (!dto.branchId) {
            throw new Error('Vui lòng chọn chi nhánh');
          }

          const paymentCustomer = dto.customerId
            ? await tx.customer.findUnique({
                where: { id: dto.customerId },
                select: { id: true, name: true },
              })
            : null;

          // Tách thành từng phương thức thanh toán. Nếu FE không gửi mảng
          // payments (data cũ) thì fallback về 1 phiếu thu tiền mặt.
          const paymentItems =
            dto.payments && dto.payments.length > 0
              ? dto.payments
              : [{ method: 'cash', amount: paidAmount, accountId: undefined }];

          const existingPayments = await tx.invoicePayment.findMany({
            where: { invoiceId: invoice.id },
          });
          let paymentSequence = existingPayments.length;
          let cumulativePaid = 0;

          for (const item of paymentItems) {
            paymentSequence += 1;
            const paymentCode = `TT${invoice.code}-${paymentSequence}`;
            const method = item.method || 'cash';

            await tx.invoicePayment.create({
              data: {
                code: paymentCode,
                invoiceId: invoice.id,
                status: 1,
                statusValue: 'Paid',
                amount: item.amount,
                paymentDate: new Date(),
                paymentMethod: method,
                accountId: item.accountId,
                description: `Thu tiền hóa đơn ${invoice.code} - Lần ${paymentSequence}`,
              },
            });

            cumulativePaid += Number(item.amount);

            await tx.cashFlow.create({
              data: {
                code: paymentCode,
                branchId: dto.branchId,
                cashFlowGroupId: 3,
                isReceipt: true,
                amount: item.amount,
                transDate: new Date(),
                method,
                accountId: item.accountId,
                partnerType: 'C',
                partnerId: invoice.customerId,
                partnerName: paymentCustomer?.name,
                description: `Thu tiền hóa đơn ${invoice.code} - Lần ${paymentSequence}`,
                status: 0,
                statusValue: 'Đã thanh toán',
                createdBy: userId,
                usedForFinancialReporting: 1,
                customerDebtSnapshot:
                  currentCustomerDebt + grandTotal - cumulativePaid,
              },
            });
          }
        }

        const branch = await tx.branch.findUnique({
          where: { id: dto.branchId },
          select: { id: true, name: true },
        });

        // Fetch người thực hiện sớm để ghi userId/createdByName vào InventoryLog
        // (truy vết trách nhiệm trên thẻ kho). Trước đây chỉ fetch sau vòng lặp
        // xuất kho → InventoryLog không lưu được ai xuất.
        const actorUser = await tx.user.findUnique({
          where: { id: userId },
          select: { name: true, email: true },
        });
        const logActor = buildInventoryLogActor(
          userId,
          actorUser?.name || actorUser?.email,
        );

        // Lấy giá vốn 1 lần cho mọi dòng và gom thẻ kho để ghi 1 lượt (tránh N+1).
        // Duyệt theo productId để các transaction khóa dòng tồn kho cùng thứ tự.
        const costSnapshots = await this.loadInventoryCostSnapshots(
          tx,
          effectiveItems.map((item) => item.productId),
          dto.branchId!,
        );
        const saleLogRows: Prisma.InventoryLogCreateManyInput[] = [];
        const itemsByProduct = [...effectiveItems].sort(
          (a, b) => a.productId - b.productId,
        );
        for (const item of itemsByProduct) {
          const condition = item.conditionType || 'normal';
          const invSnapshot = costSnapshots.get(item.productId);

          await this.validateConditionQuantity(
            tx,
            item.productId,
            dto.branchId!,
            item.quantity,
            condition,
            item.soldExpiryDate,
          );

          await tx.inventory.updateMany({
            where: { productId: item.productId, branchId: dto.branchId },
            data: this.buildInventoryDeductData(item.quantity, condition, {
              isGift: !!(item.isGift || item.lineType === 'gift'),
              deductPromoStock: !!item.deductPromoStock,
              promoBucket: item.promoBucket,
            }),
          });
          touchedProductIds.add(item.productId);

          saleLogRows.push({
            productId: item.productId,
            productCode: item.productCode || '',
            productName: item.productName || '',
            branchId: dto.branchId!,
            branchName: branch?.name || '',
            transactionType: 'SALE',
            refCode: invoice.code,
            refType: 'invoice',
            refId: invoice.id,
            quantity: -Number(item.quantity),
            costPrice: invSnapshot ? Number(invSnapshot.cost) : 0,
            transactionPrice: Number(item.price),
            partnerId: dto.customerId || null,
            partnerName: customer?.name,
            // Thẻ kho phải lấy theo "Thời gian" (purchaseDate) của hóa đơn,
            // KHÔNG theo "Thời gian tạo" (createdAt). Đồng nhất với nhánh
            // sửa hóa đơn (.xx) và khớp ý thiết kế schema (transactionDate
            // là ngày phát sinh giao dịch, hỗ trợ lùi ngày khi backdate).
            transactionDate: invoice.purchaseDate,
            ...buildInventoryLogBase(logActor),
          });

          // Sổ cái loại tồn: trừ bucket (damaged/near_expiry/PROMO) khi bán.
          await this.writeSaleConditionLog(tx, {
            item,
            branchId: dto.branchId!,
            branchName: branch?.name || '',
            invoiceCode: invoice.code,
            invoiceId: invoice.id,
            transactionDate: invoice.purchaseDate,
            costPrice: invSnapshot ? Number(invSnapshot.cost) : 0,
          });
        }
        if (saleLogRows.length > 0) {
          await tx.inventoryLog.createMany({ data: saleLogRows });
        }

        // Recalc cache bucket từ sổ cái cho mọi sản phẩm vừa bán.
        await recalcConditionBucketsForPairs(
          tx,
          effectiveItems.map((item) => ({
            productId: item.productId,
            branchId: dto.branchId!,
          })),
        );

        // Ghi log khuyến mãi đã áp + tăng usageCount
        if (promo.logs.length > 0) {
          await tx.invoicePromotionLog.createMany({
            data: promo.logs.map((l) => ({ ...l, invoiceId: invoice.id })),
          });
          await tx.promotion.updateMany({
            where: { id: { in: promo.logs.map((l) => l.promotionId) } },
            data: { usageCount: { increment: 1 } },
          });
        }

        // NGUỒN CHÂN LÝ: onHand = Σ log active. Sau khi đã ghi log SALE cho
        // mọi item, recalc lại onHand từ thẻ kho (đè giá trị decrement rời rạc).
        await recalcOnHandForPairs(
          tx,
          effectiveItems.map((item) => ({
            productId: item.productId,
            branchId: dto.branchId!,
          })),
        );

        if (dto.customerId) {
          await this.updateCustomerTotals(dto.customerId, tx);
        }

        const user = await tx.user.findUnique({
          where: { id: userId },
          select: { name: true, email: true },
        });

        const orderCode = await tx.order.findUnique({
          where: { id: Number(invoice.orderId) },
          select: { code: true },
        });

        const customerName = await tx.customer.findUnique({
          where: { id: Number(invoice.customerId) },
          select: { name: true },
        });

        await this.auditLogsService.create({
          actionType: 'POST',
          actionCode: 'INVOICE_CREATE',
          entityType: 'invoices',
          entityId: invoice.id.toString(),
          entityCode: invoice.code,
          category: getCategoryFromActionCode('INVOICE_CREATE'),
          severity: getSeverityFromActionCode('INVOICE_CREATE'),
          snapshot: this.buildInvoiceSnapshot(invoice),
          message: renderAuditMessage('INVOICE_CREATE', {
            invoiceCode: invoice.code,
            orderCode: orderCode || '',
            customerName: customerName || '',
          }),
          messageTemplate: 'INVOICE_CREATE',
          userId,
          userName: user?.name || user?.email || 'System',
          branchId: invoice.branchId || undefined,
        });

        await this.metaPurchaseOutbox.enqueuePurchase(tx, {
          id: invoice.id,
          code: invoice.code,
          createdAt: invoice.createdAt,
          grandTotal: Number(invoice.grandTotal),
          customer: invoice.customerId
            ? await tx.customer.findUnique({
                where: { id: invoice.customerId },
                select: {
                  id: true,
                  email: true,
                  phone: true,
                  contactNumber: true,
                },
              })
            : null,
          details: invoice.details.map((d: any) => ({
            productId: (d as any).productId,
            productCode: (d as any).productCode,
            productName: (d as any).productName,
            quantity: Number((d as any).quantity),
            price: Number((d as any).price),
            totalPrice: Number((d as any).totalPrice),
            isGift: (d as any).isGift,
            lineType: (d as any).lineType,
          })),
        });

        const ttCustomer = invoice.customerId
          ? await tx.customer.findUnique({
              where: { id: invoice.customerId },
              select: { id: true, phone: true, contactNumber: true },
            })
          : null;
        await this.tiktokOutbox.enqueuePurchase(tx, {
          id: invoice.id,
          code: invoice.code,
          createdAt: invoice.createdAt,
          grandTotal: Number(invoice.grandTotal),
          customer: ttCustomer,
          details: invoice.details.map((d: any) => ({
            productCode: (d as any).productCode,
            quantity: Number((d as any).quantity),
            price: Number((d as any).price),
            totalPrice: Number((d as any).totalPrice),
          })),
        });

        return tx.invoice.findUnique({
          where: { id: invoice.id },
          include: {
            details: true,
            payments: true,
            delivery: true,
            customer: true,
            branch: true,
            soldBy: { select: USER_PUBLIC_SELECT },
            priceBook: true,
          },
        });
      },
      { timeout: 30000 },
    );

    for (const productId of touchedProductIds) {
      this.larkProductSync.enqueueSync(productId);
    }

    // Hóa đơn gắn đơn đặt mà SL lệch → báo nhóm Lark kho (fire-and-forget)
    if (result?.orderId) {
      this.invoiceQtyNotifier?.notifyAsync(result.id, {
        action: 'create',
        actorId: userId,
      });
    }

    return result;
  }

  async validateMerge(
    sourceInvoiceIds: number[],
  ): Promise<{ valid: boolean; errors: string[] }> {
    const sourceIds = [...new Set(sourceInvoiceIds.map(Number))];
    const errors: string[] = [];

    if (sourceIds.length < 2) {
      return { valid: false, errors: ['Cần chọn ít nhất hai hóa đơn để gộp'] };
    }

    const invoices = await this.prisma.invoice.findMany({
      where: { id: { in: sourceIds } },
      select: {
        id: true,
        code: true,
        status: true,
        branchId: true,
        customerId: true,
        misaConfirmed: true,
        misaSyncStatus: true,
        returnOrderDetails: {
          where: { returnOrder: { status: { not: 5 } } },
          select: { id: true },
          take: 1,
        },
        promotionLogs: {
          where: { status: 'applied' },
          select: { id: true },
          take: 1,
        },
      },
    });

    if (invoices.length !== sourceIds.length) {
      return { valid: false, errors: ['Một hoặc nhiều hóa đơn không tồn tại'] };
    }

    for (const inv of invoices) {
      if (inv.status === INVOICE_STATUS.CANCELLED) {
        errors.push(`Hóa đơn ${inv.code} đã bị hủy`);
      } else if (inv.status === INVOICE_STATUS.RETURNED) {
        errors.push(`Hóa đơn ${inv.code} đã trả hàng`);
      }
      if (inv.returnOrderDetails.length > 0) {
        errors.push(`Hóa đơn ${inv.code} có phiếu trả hàng đang hoạt động`);
      }
      if (inv.promotionLogs.length > 0) {
        errors.push(`Hóa đơn ${inv.code} có khuyến mãi đã áp dụng`);
      }
      if (inv.misaConfirmed || inv.misaSyncStatus === 'SYNCED') {
        errors.push(`Hóa đơn ${inv.code} đã đồng bộ Misa`);
      }
    }

    const branchIds = new Set(invoices.map((i) => i.branchId));
    if (branchIds.size > 1) {
      errors.push('Các hóa đơn phải cùng chi nhánh');
    }
    if (branchIds.has(null) || branchIds.has(undefined as any)) {
      errors.push('Có hóa đơn chưa có chi nhánh');
    }

    const customerIds = new Set(invoices.map((i) => i.customerId ?? null));
    if (customerIds.size > 1) {
      errors.push('Các hóa đơn phải cùng khách hàng');
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Gộp nhiều hóa đơn thành một hóa đơn mới. Đây là một transaction domain
   * riêng, không ghép bằng chuỗi PUT/DELETE từ client vì còn phải chuyển payment
   * và các relation báo đơn một cách nguyên tử.
   */
  async merge(dto: MergeInvoicesDto, userId: number) {
    const sourceIds = [...new Set(dto.sourceInvoiceIds.map(Number))];
    if (sourceIds.length < 2) {
      throw new BadRequestException('Cần chọn ít nhất hai hóa đơn để gộp');
    }
    if (!sourceIds.includes(Number(dto.representativeInvoiceId))) {
      throw new BadRequestException(
        'Hóa đơn đại diện phải nằm trong danh sách đã chọn',
      );
    }

    const touchedProductIds = new Set<number>();
    const result = await this.prisma.$transaction(async (tx) => {
      for (const sourceId of [...sourceIds].sort((a, b) => a - b)) {
        await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${sourceId} FOR UPDATE`;
      }

      const invoices = await tx.invoice.findMany({
        where: { id: { in: sourceIds } },
        include: {
          details: true,
          payments: true,
          delivery: true,
          order: { select: { id: true, code: true } },
          customer: { select: { id: true, name: true, totalDebt: true } },
          mergeTargets: {
            include: {
              sources: true,
            },
          },
          packingSlips: {
            where: { packingSlip: { cancelledAt: null } },
            select: { packingSlipId: true },
          },
          packingHangs: {
            where: { packingHang: { cancelledAt: null } },
            select: { packingHangId: true },
          },
          packingLoadings: {
            where: { packingLoading: { cancelledAt: null } },
            select: { packingLoadingId: true },
          },
          returnOrderDetails: {
            where: { returnOrder: { status: { not: 5 } } },
            select: { id: true },
          },
          promotionLogs: {
            where: { status: 'applied' },
            select: { id: true },
          },
        },
      });

      if (invoices.length !== sourceIds.length) {
        throw new NotFoundException('Một hoặc nhiều hóa đơn không tồn tại');
      }

      const representative = invoices.find(
        (invoice) => invoice.id === Number(dto.representativeInvoiceId),
      )!;
      const invalid = invoices.find(
        (invoice) =>
          invoice.status === INVOICE_STATUS.CANCELLED ||
          invoice.status === INVOICE_STATUS.RETURNED ||
          invoice.returnOrderDetails.length > 0 ||
          invoice.promotionLogs.length > 0 ||
          invoice.misaConfirmed ||
          invoice.misaSyncStatus === 'SYNCED',
      );
      if (invalid) {
        throw new BadRequestException(
          `Hóa đơn ${invalid.code} có trạng thái hoặc nghiệp vụ không thể gộp`,
        );
      }

      const branchId = representative.branchId;
      const customerId = representative.customerId ?? null;
      if (invoices.some((invoice) => invoice.branchId !== branchId)) {
        throw new BadRequestException('Các hóa đơn phải cùng chi nhánh');
      }
      if (
        invoices.some((invoice) => (invoice.customerId ?? null) !== customerId)
      ) {
        throw new BadRequestException('Các hóa đơn phải cùng khách hàng');
      }
      if (!branchId) {
        throw new BadRequestException('Hóa đơn chưa có chi nhánh');
      }

      const sourceNotes = new Map<
        number,
        {
          id: number;
          code: string;
          note: string;
          date: Date;
          orderId: number | null;
          orderCode: string | null;
        }
      >();
      for (const invoice of invoices) {
        const nested = invoice.mergeTargets.flatMap((merge) =>
          merge.sources.map((item) => ({
            id: item.sourceInvoiceId,
            code: item.sourceCode,
            note: item.sourceDescription?.trim() || '',
            date: item.sourcePurchaseDate,
            orderId: item.sourceOrderId ?? null,
            orderCode: item.sourceOrderCode ?? null,
          })),
        );
        const snapshots =
          nested.length > 0
            ? nested
            : [
                {
                  id: invoice.id,
                  code: invoice.code,
                  note: invoice.description?.trim() || '',
                  date: invoice.purchaseDate,
                  orderId: invoice.orderId ?? null,
                  orderCode: invoice.order?.code ?? null,
                },
              ];
        for (const snapshot of snapshots) {
          if (!sourceNotes.has(snapshot.id))
            sourceNotes.set(snapshot.id, snapshot);
        }
      }
      const orderedNotes = [...sourceNotes.values()].sort(
        (a, b) =>
          a.date.getTime() - b.date.getTime() || a.code.localeCompare(b.code),
      );
      const descriptionParts = [
        `Hóa đơn được gộp từ: ${orderedNotes.map((item) => item.code).join(', ')}`,
      ];
      const notes = orderedNotes.filter((item) => item.note);
      if (notes.length > 0) {
        descriptionParts.push(
          [
            'Ghi chú hóa đơn gốc:',
            ...notes.map((item) => `- ${item.code}: ${item.note}`),
          ].join('\n'),
        );
      }

      const detailData = invoices.flatMap((invoice) =>
        invoice.details.map((detail) => ({
          productId: detail.productId,
          productCode: detail.productCode,
          productName: detail.productName,
          quantity: detail.quantity,
          quantityUnit: detail.quantityUnit || 'base',
          conversionValueSnapshot: Number(detail.conversionValueSnapshot || 1),
          price: detail.price,
          discount: detail.discount,
          discountRatio: detail.discountRatio,
          totalPrice: detail.totalPrice,
          note: detail.note,
          conditionType: detail.conditionType,
          isGift: detail.isGift,
          lineType: detail.lineType,
          promotionId: detail.promotionId,
          lineVatRate: detail.lineVatRate,
          manufactureDate: detail.manufactureDate,
          soldExpiryDate: detail.soldExpiryDate,
        })),
      );
      const totalAmount = roundMoney(
        detailData.reduce((sum, item) => sum + Number(item.totalPrice), 0),
      );
      const discount = roundMoney(
        invoices.reduce((sum, invoice) => sum + Number(invoice.discount), 0),
      );
      const shippingFee = invoices.reduce(
        (sum, invoice) => sum + Number(invoice.shippingFee),
        0,
      );
      const grandTotal = roundMoney(totalAmount - discount + shippingFee);
      const activePayments = invoices.flatMap((invoice) =>
        invoice.payments.filter((payment) => payment.status !== 2),
      );
      const paidAmount = roundMoney(
        activePayments.reduce(
          (sum, payment) => sum + Number(payment.amount),
          0,
        ),
      );
      const debtAmount = roundMoney(grandTotal - paidAmount);

      const slipIds = [
        ...new Set(
          invoices.flatMap((invoice) =>
            invoice.packingSlips.map((row) => row.packingSlipId),
          ),
        ),
      ];
      const hangIds = [
        ...new Set(
          invoices.flatMap((invoice) =>
            invoice.packingHangs.map((row) => row.packingHangId),
          ),
        ),
      ];
      const loadingIds = [
        ...new Set(
          invoices.flatMap((invoice) =>
            invoice.packingLoadings.map((row) => row.packingLoadingId),
          ),
        ),
      ];
      const firstSlip =
        slipIds.length > 0
          ? await tx.packingSlip.findFirst({
              where: { id: { in: slipIds }, cancelledAt: null },
              orderBy: { createdAt: 'asc' },
              select: { createdAt: true },
            })
          : null;
      const status =
        slipIds.length > 0
          ? INVOICE_STATUS.DELIVERED
          : loadingIds.length > 0
            ? INVOICE_STATUS.LOADING
            : hangIds.length > 0
              ? INVOICE_STATUS.PACKED
              : debtAmount <= 0 &&
                  invoices.every(
                    (invoice) => invoice.status === INVOICE_STATUS.COMPLETED,
                  )
                ? INVOICE_STATUS.COMPLETED
                : INVOICE_STATUS.PROCESSING;

      const code = await this.generateSafeInvoiceCode(tx);
      // Các hoá đơn gộp cùng 1 lựa chọn giao hàng → giữ; khác nhau → để trống
      const sameDelivery = invoices.every(
        (inv) =>
          inv.deliveryMode === invoices[0].deliveryMode &&
          inv.deliveryCarrierId === invoices[0].deliveryCarrierId,
      );
      // Gộp HĐ cùng 1 sự kiện → HĐ gộp vẫn tính vào tồn phiếu sự kiện
      const mergedSalesEventId = invoices.every(
        (inv) => inv.salesEventId === invoices[0].salesEventId,
      )
        ? invoices[0].salesEventId
        : null;
      const target = await tx.invoice.create({
        data: {
          salesEventId: mergedSalesEventId,
          deliveryMode: sameDelivery ? invoices[0].deliveryMode : null,
          deliveryCarrierId: sameDelivery
            ? invoices[0].deliveryCarrierId
            : null,
          code,
          orderId: null,
          customerId,
          parentCustomerId: customerId,
          branchId,
          soldById: representative.soldById,
          saleChannelId: representative.saleChannelId,
          priceBookId: representative.priceBookId,
          priceBookName: representative.priceBookName,
          purchaseDate: representative.purchaseDate,
          deliveredAt: firstSlip?.createdAt ?? null,
          totalAmount,
          discount,
          discountRatio: 0,
          shippingFee,
          grandTotal,
          paidAmount,
          debtAmount,
          status,
          statusValue: getStatusLabel(status),
          usingCod: representative.usingCod,
          description: descriptionParts.join('\n\n'),
          createdBy: userId,
          customerDebtSnapshot: null,
          details: { create: detailData },
          ...(representative.delivery
            ? {
                delivery: {
                  create: {
                    ...this.copyInvoiceDelivery(representative.delivery),
                  },
                },
              }
            : {}),
        },
        include: { details: true, payments: true, delivery: true },
      });

      const sourceInvoices = invoices.map((invoice) => invoice.id);
      for (const payment of activePayments) {
        await tx.invoicePayment.update({
          where: { id: payment.id },
          data: {
            invoiceId: target.id,
            description: `${payment.description || 'Thanh toán hóa đơn'} (Chuyển từ ${payment.invoiceId} sang ${target.code})`,
          },
        });
      }

      const actorUser = await tx.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });
      const actor = buildInventoryLogActor(
        userId,
        actorUser?.name || actorUser?.email,
      );
      for (const invoice of invoices) {
        for (const detail of invoice.details) {
          if (detail.productId == null) continue;
          await tx.inventory.updateMany({
            where: { productId: detail.productId, branchId },
            data: this.buildInventoryRestoreData(
              Number(detail.quantity),
              detail.conditionType,
              { isGift: detail.isGift },
            ),
          });
          touchedProductIds.add(detail.productId);
        }
        await tx.invoice.update({
          where: { id: invoice.id },
          data: {
            status: INVOICE_STATUS.CANCELLED,
            statusValue: getStatusLabel(INVOICE_STATUS.CANCELLED),
            paidAmount: 0,
            debtAmount: 0,
          },
        });
      }
      for (const detail of target.details) {
        if (detail.productId == null) continue;
        const condition = detail.conditionType || 'normal';
        await this.validateConditionQuantity(
          tx,
          detail.productId,
          branchId,
          Number(detail.quantity),
          condition,
          detail.soldExpiryDate,
        );
        await tx.inventory.updateMany({
          where: { productId: detail.productId, branchId },
          data: this.buildInventoryDeductData(
            Number(detail.quantity),
            condition,
            { isGift: detail.isGift },
          ),
        });
      }
      // Thẻ kho: chép log bán của HĐ nguồn sang HĐ đích, giữ NGÀY XUẤT GỐC.
      // Không ghi theo ngày HĐ đại diện: dòng bán trước một phiếu kiểm mà bị dời
      // ra sau phiếu đó thì tồn bị trừ 2 lần (phiếu kiểm đã chốt số sau khi bán).
      const inventoryLogBase = buildInventoryLogBase(actor);
      await this.copySaleInventoryLogsToInvoice(
        tx,
        sourceInvoices,
        target,
        inventoryLogBase,
      );
      // Sổ tồn loại: HĐ nguồn vừa hủy → log SALE_OUT của chúng thành inactive
      // (bucket được hoàn). Chép sang HĐ đích để trừ lại đúng phần đó — nếu
      // không, recalc bên dưới đè mất phần trừ cache ở trên và bucket bị thừa.
      await this.copySaleConditionLogsToInvoice(tx, sourceInvoices, target, {
        createdByName: inventoryLogBase.createdByName,
      });

      // Chuyển relation active theo từng document, rồi tạo duy nhất một row target.
      await tx.packingSlipInvoice.deleteMany({
        where: {
          invoiceId: { in: sourceInvoices },
          packingSlipId: { in: slipIds },
        },
      });
      await tx.packingHangInvoice.deleteMany({
        where: {
          invoiceId: { in: sourceInvoices },
          packingHangId: { in: hangIds },
        },
      });
      await tx.packingLoadingInvoice.deleteMany({
        where: {
          invoiceId: { in: sourceInvoices },
          packingLoadingId: { in: loadingIds },
        },
      });
      if (slipIds.length)
        await tx.packingSlipInvoice.createMany({
          data: slipIds.map((packingSlipId) => ({
            packingSlipId,
            invoiceId: target.id,
          })),
        });
      if (hangIds.length)
        await tx.packingHangInvoice.createMany({
          data: hangIds.map((packingHangId) => ({
            packingHangId,
            invoiceId: target.id,
          })),
        });
      if (loadingIds.length)
        await tx.packingLoadingInvoice.createMany({
          data: loadingIds.map((packingLoadingId) => ({
            packingLoadingId,
            invoiceId: target.id,
          })),
        });

      await recalcConditionBucketsForPairs(
        tx,
        detailData
          .filter((item) => item.productId != null)
          .map((item) => ({ productId: item.productId!, branchId })),
      );
      await recalcOnHandForPairs(
        tx,
        detailData
          .filter((item) => item.productId != null)
          .map((item) => ({ productId: item.productId!, branchId })),
      );
      if (customerId) await recalcCustomerDebt(tx, customerId);

      const merge = await tx.invoiceMerge.create({
        data: {
          targetInvoiceId: target.id,
          representativeInvoiceId: representative.id,
          createdBy: userId,
          reason: dto.reason,
          sources: {
            create: orderedNotes.map((item) => {
              const source = invoices.find(
                (invoice) => invoice.code === item.code,
              );
              return {
                sourceInvoiceId: item.id,
                sourceCode: item.code,
                sourceOrderId: item.orderId,
                sourceOrderCode: item.orderCode,
                sourceDescription: item.note || null,
                sourcePurchaseDate: item.date,
              };
            }),
          },
        },
        include: { sources: true },
      });

      await this.auditLogsService.create({
        actionType: 'POST',
        actionCode: 'INVOICE_MERGE',
        entityType: 'invoices',
        entityId: String(target.id),
        entityCode: target.code,
        category: getCategoryFromActionCode('INVOICE_MERGE'),
        severity: getSeverityFromActionCode('INVOICE_MERGE'),
        snapshot: {
          targetInvoiceId: target.id,
          targetInvoiceCode: target.code,
          sourceInvoiceIds: sourceIds,
          sourceInvoiceCodes: invoices.map((invoice) => invoice.code),
          description: target.description,
          slipIds,
          hangIds,
          loadingIds,
          paymentIds: activePayments.map((payment) => payment.id),
        },
        message: renderAuditMessage('INVOICE_MERGE', {
          invoiceCode: target.code,
          sourceInvoiceCodes: invoices
            .map((invoice) => invoice.code)
            .join(', '),
        }),
        messageTemplate: 'INVOICE_MERGE',
        userId,
        userName: actorUser?.name || actorUser?.email || 'System',
        branchId,
      });

      const invoice = await tx.invoice.findUnique({
        where: { id: target.id },
        include: { details: true, payments: true, delivery: true },
      });
      return { invoice, merge };
    }, INVOICE_TX_OPTIONS);

    for (const productId of touchedProductIds)
      this.larkProductSync.enqueueSync(productId);
    return result;
  }

  private copyInvoiceDelivery(delivery: any) {
    const {
      id,
      invoiceId,
      createdAt,
      updatedAt,
      invoice,
      location,
      partnerDelivery,
      ...data
    } = delivery;
    return data;
  }

  async update(
    id: number,
    dto: UpdateInvoiceDto,
    userId?: number,
    options: {
      cancellationAuthorized?: boolean;
      finalizedEditAuthorized?: boolean;
    } = {},
  ) {
    await this.findOne(id);
    this.assertCancellationAuthorized(dto, options);

    // Lệch SL trước khi sửa: sửa xong mà lệch y như cũ thì không báo Lark lại
    const qtySignatureBefore = this.invoiceQtyNotifier
      ? quantityMismatchSignature(
          (await findInvoiceQuantityMismatches(this.prisma, [id])).get(id),
        )
      : '';

    // Danh sách packing slip (giao-hang) bị ảnh hưởng bởi versioning để gửi lại Zalo
    // sau khi transaction commit (fire-and-forget).
    let affectedPackingSlipIds: number[] = [];
    const touchedProductIds = new Set<number>();

    // Tra người thao tác TRƯỚC transaction và ghi audit log SAU khi commit:
    // cả hai đều chạy ngoài `tx`, nếu gọi trong transaction sẽ phải xin thêm
    // connection thứ 2 trong lúc transaction đang giữ khóa.
    const actingUser = userId
      ? await this.prisma.user.findUnique({
          where: { id: userId },
          select: { name: true, email: true },
        })
      : null;
    const pendingAuditLogs: Parameters<AuditLogsService['create']>[0][] = [];

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${id} FOR UPDATE`;
      const currentInvoice = await tx.invoice.findUnique({
        where: { id },
        include: {
          details: true,
          customer: { select: { totalDebt: true, code: true, name: true } },
          payments: true,
          delivery: true,
          branch: true,
          soldBy: { select: USER_PUBLIC_SELECT },
          order: true,
        },
      });

      if (!currentInvoice) {
        throw new NotFoundException(`Invoice with ID ${id} not found`);
      }

      this.assertFinalizedEditAuthorized(currentInvoice.status, dto, options);

      // Lựa chọn giao hàng: không gửi → giữ nguyên (cả bản sửa .xx kế thừa)
      const deliveryChoice = (await resolveDeliveryChoice(
        tx,
        dto,
        {
          customerId: dto.customerId ?? currentInvoice.customerId,
          branchId: dto.branchId ?? currentInvoice.branchId,
        },
        currentInvoice,
      )) ?? {
        deliveryMode: currentInvoice.deliveryMode,
        deliveryCarrierId: currentInvoice.deliveryCarrierId,
      };

      if (dto.items && this.hasVersionableChanges(currentInvoice, dto)) {
        const newCode = await this.generateInvoiceCodeWithSuffix(
          currentInvoice.code,
          tx,
        );

        const { cancelLog, newLog } = this.buildProductChangesLog(
          currentInvoice.details,
          dto.items,
        );

        const userName = actingUser;

        // Actor cho InventoryLog nhánh versioning (.xx). userId optional →
        // guard tránh truyền undefined. Truy vết ai xuất kho cho hóa đơn sửa.
        const versioningLogActor = buildInventoryLogActor(
          userId,
          userName?.name,
        );

        pendingAuditLogs.push({
          actionType: 'DELETE',
          actionCode: 'INVOICE_CANCEL',
          entityType: 'invoices',
          entityId: String(currentInvoice.id),
          entityCode: currentInvoice.code,
          category: getCategoryFromActionCode('INVOICE_CANCEL'),
          severity: getSeverityFromActionCode('INVOICE_CANCEL'),
          snapshot: this.buildInvoiceSnapshot(currentInvoice),
          message: renderAuditMessage('INVOICE_CANCEL', {
            invoiceCode: currentInvoice.code,
          }),
          messageTemplate: 'INVOICE_CANCEL',
          userId: userId || currentInvoice.createdBy,
          userName: userName?.name || 'System',
          branchId: currentInvoice.branchId || undefined,
        });

        for (const oldDetail of currentInvoice.details) {
          // Không có productId → where chỉ còn branchId, sẽ cộng tồn cho MỌI
          // sản phẩm của chi nhánh.
          if (oldDetail.productId == null) continue;
          await tx.inventory.updateMany({
            where: {
              productId: oldDetail.productId,
              branchId: currentInvoice.branchId || 1,
            },
            data: this.buildInventoryRestoreData(
              Number(oldDetail.quantity),
              (oldDetail as any).conditionType || 'normal',
              {
                isGift: !!(
                  (oldDetail as any).isGift ||
                  (oldDetail as any).lineType === 'gift'
                ),
              },
            ),
          });
          if (oldDetail.productId != null)
            touchedProductIds.add(oldDetail.productId);
        }

        // Auto-cancel CTN gắn HĐ cũ (đồng bộ với D6 block trong CANCEL flow)
        const linkedCtns = await tx.returnOrder.findMany({
          where: {
            invoiceId: id,
            refundType: 'manual_offset',
            status: 4,
          },
          select: { id: true },
        });

        if (linkedCtns.length > 0) {
          await tx.returnOrder.updateMany({
            where: { id: { in: linkedCtns.map((c) => c.id) } },
            data: { status: 5, statusValue: 'Đã hủy' },
          });
        }

        await tx.invoice.update({
          where: { id },
          data: {
            status: INVOICE_STATUS.CANCELLED,
            statusValue: 'Đã hủy',
            paidAmount: 0,
            debtAmount: 0,
          },
        });

        // Revert log KM của HĐ cũ (tránh lệch usageCount khi tạo HĐ mới .xx).
        // Bao gồm cả log orderId=null (HĐ bán thẳng) và log orderId!=null (HĐ từ
        // đơn đã "tiếp quản" tracking). Log reverted giữ lại để audit.
        const oldPromoLogs = await tx.invoicePromotionLog.findMany({
          where: { invoiceId: id, status: 'applied' },
          select: { id: true, promotionId: true },
        });
        if (oldPromoLogs.length > 0) {
          for (const lg of oldPromoLogs) {
            await tx.promotion.updateMany({
              where: { id: lg.promotionId },
              data: { usageCount: { decrement: 1 } },
            });
          }
          await tx.invoicePromotionLog.updateMany({
            where: { id: { in: oldPromoLogs.map((l) => l.id) } },
            data: { status: 'reverted' },
          });
        }

        // Chạy engine KM để re-validate + sinh lại dòng quà authoritatively
        // (kể cả KM cộng dồn rewardSelections). skipPromotions === true → giữ
        // dto.items nguyên, không chạy engine.
        let effectiveItems: any[] = dto.items as any[];
        let extraInvoiceDiscount = 0;
        let promoLogs: any[] = [];
        if (dto.skipPromotions !== true) {
          const promo = await this.processPromotions(tx, dto as any);
          effectiveItems = promo.effectiveItems;
          extraInvoiceDiscount = promo.extraInvoiceDiscount;
          promoLogs = promo.logs;
        }
        effectiveItems = await this.markPromoStockDeductionItems(
          tx,
          effectiveItems,
        );

        const totalAmount = roundMoney(
          effectiveItems.reduce((sum, item) => sum + item.totalPrice, 0),
        );
        const discountAmount = roundMoney(
          dto.discountRatio && dto.discountRatio > 0
            ? (totalAmount * dto.discountRatio) / 100 + extraInvoiceDiscount
            : (dto.discountAmount || 0) + extraInvoiceDiscount,
        );
        const shippingFee =
          dto.shippingFee ?? Number(currentInvoice.shippingFee || 0);
        const grandTotal = roundMoney(
          totalAmount - discountAmount + shippingFee,
        );
        // Chỉ cộng các payment còn active (loại đã hủy) — payments sẽ được transfer sang HĐ mới
        const activePayments = currentInvoice.payments.filter(
          (p: any) => p.status !== 2,
        );
        const paidAmount = roundMoney(
          activePayments.reduce(
            (sum: number, p: any) => sum + Number(p.amount),
            0,
          ),
        );
        const debtAmount = roundMoney(grandTotal - paidAmount);

        // Hóa đơn mới (.xx) kế thừa nguyên trạng thái của hóa đơn cũ
        // (processing → processing, packed → packed, loading → loading,
        // delivered → delivered) để báo đơn nhất quán.
        // Hai ngoại lệ:
        // - COMPLETED: phụ thuộc thanh toán đã tính lại — còn nợ thì lùi về
        //   DELIVERED, hết nợ thì giữ COMPLETED.
        // - CANCELLED: hóa đơn mới không thể mang trạng thái "đã hủy" → PROCESSING.
        let status: number;
        if (currentInvoice.status === INVOICE_STATUS.COMPLETED) {
          status =
            debtAmount <= 0
              ? INVOICE_STATUS.COMPLETED
              : INVOICE_STATUS.DELIVERED;
        } else if (currentInvoice.status === INVOICE_STATUS.CANCELLED) {
          status = INVOICE_STATUS.PROCESSING;
        } else {
          status = currentInvoice.status;
        }

        const customerDebtSnapshot = currentInvoice.customer
          ? Number(currentInvoice.customer.totalDebt) -
            Number(currentInvoice.debtAmount) +
            debtAmount
          : null;

        const cancelCustomerId = dto.customerId ?? currentInvoice.customerId;
        const cancelParentCustomerId = cancelCustomerId;

        // Xác định priceBook cho hóa đơn mới
        let newPriceBookId = currentInvoice.priceBookId;
        let newPriceBookName = currentInvoice.priceBookName;

        if (dto.priceBookId !== undefined && dto.priceBookId !== null) {
          if (dto.priceBookId > 0) {
            const priceBook = await tx.priceBook.findFirst({
              where: { id: dto.priceBookId, isActive: true },
            });
            newPriceBookId = priceBook?.id || null;
            newPriceBookName = priceBook?.name || null;
          } else {
            // dto.priceBookId === 0 → "Bảng giá chung"
            newPriceBookId = null;
            newPriceBookName = null;
          }
        }

        // Snapshot địa chỉ cũ+mới: resolve lại theo customerId mới (nếu đổi khách) hoặc giữ snapshot cũ.
        const updateCustomerId = dto.customerId ?? currentInvoice.customerId;
        const updateAddrSnapshot = dto.delivery
          ? await resolveDeliveryAddress(tx, updateCustomerId, dto.delivery)
          : null;

        // Bán hàng sự kiện: HĐ cũ vừa hủy ở trên nên tồn phiếu đã trả lại SL cũ
        const newSalesEventId =
          (await this.salesEvents?.applyToDocument(tx, {
            customerId: updateCustomerId,
            branchId: dto.branchId ?? currentInvoice.branchId,
            existingSalesEventId: currentInvoice.salesEventId,
            sourceInvoiceId: currentInvoice.id,
            items: effectiveItems,
            consumeOrder: currentInvoice.orderId
              ? { orderId: currentInvoice.orderId, items: effectiveItems }
              : null,
          })) ?? null;

        const newInvoice = await tx.invoice.create({
          data: {
            ...deliveryChoice,
            code: newCode,
            orderId: currentInvoice.orderId,
            consignmentId: currentInvoice.consignmentId,
            customerId: dto.customerId ?? currentInvoice.customerId,
            parentCustomerId: cancelParentCustomerId,
            branchId: dto.branchId ?? currentInvoice.branchId,
            salesEventId: newSalesEventId,
            soldById: dto.soldById ?? currentInvoice.soldById,
            saleChannelId: currentInvoice.saleChannelId,
            priceBookId: newPriceBookId,
            priceBookName: newPriceBookName,
            // Hóa đơn con (.xx) là bản sửa của hóa đơn gốc → luôn kế thừa
            // purchaseDate ("Thời gian") của hóa đơn gốc, bỏ qua dto.purchaseDate
            // (frontend luôn gửi thời điểm lưu hiện tại). createdAt vẫn là thời
            // điểm tạo thật của hóa đơn con (cột "Thời gian tạo").
            purchaseDate: currentInvoice.purchaseDate,
            // Mốc BÁO ĐƠN GIAO HÀNG phải theo hóa đơn sang bản .xx: các phiếu
            // báo đơn được repoint sang hóa đơn mới ngay bên dưới, nên nếu
            // không kế thừa mốc thì hóa đơn mới trở thành "chưa báo đơn" và
            // hạn công nợ theo ngày không bao giờ khởi động.
            deliveredAt: currentInvoice.deliveredAt,
            totalAmount,
            discount: discountAmount,
            discountRatio: dto.discountRatio || 0,
            shippingFee,
            grandTotal,
            paidAmount,
            debtAmount,
            status,
            statusValue: getStatusLabel(status),
            customerDebtSnapshot,
            usingCod: currentInvoice.usingCod,
            description: dto.description ?? currentInvoice.description,
            createdBy: currentInvoice.createdBy,
            details: {
              create: effectiveItems.map((item) => ({
                productId: item.productId,
                productCode: item.productCode,
                productName: item.productName,
                quantity: item.quantity,
                quantityUnit:
                  item.quantityUnit === 'carton' ? 'carton' : 'base',
                conversionValueSnapshot:
                  Number(item.conversionValueSnapshot) > 0
                    ? Number(item.conversionValueSnapshot)
                    : 1,
                price: item.price,
                discount: item.discount || 0,
                discountRatio: item.discountRatio || 0,
                totalPrice: item.totalPrice,
                note: item.note,
                conditionType: item.conditionType || 'normal',
                soldExpiryDate: item.soldExpiryDate
                  ? new Date(item.soldExpiryDate)
                  : null,
                lineType: item.lineType || 'normal',
                isGift: item.isGift || false,
                promotionId: item.promotionId ?? null,
                lineVatRate: Number(item.lineVatRate ?? 0),
              })),
            },
            ...(dto.delivery
              ? {
                  delivery: {
                    create: {
                      receiver: dto.delivery.receiver,
                      contactNumber: dto.delivery.contactNumber,
                      address: dto.delivery.address,
                      locationName: dto.delivery.locationName,
                      wardName: dto.delivery.wardName,
                      oldCityName: updateAddrSnapshot?.oldCityName ?? null,
                      oldDistrictName:
                        updateAddrSnapshot?.oldDistrictName ?? null,
                      oldWardName: updateAddrSnapshot?.oldWardName ?? null,
                      newCityName: updateAddrSnapshot?.newCityName ?? null,
                      newWardName: updateAddrSnapshot?.newWardName ?? null,
                      weight: dto.delivery.weight,
                      weightUnit: dto.delivery.weightUnit || 'g',
                      length: dto.delivery.length,
                      width: dto.delivery.width,
                      height: dto.delivery.height,
                      noteForDriver: dto.delivery.noteForDriver,
                      status: 1,
                      statusValue: 'Chờ xử lý',
                    },
                  },
                }
              : currentInvoice.delivery
                ? {
                    delivery: {
                      create: {
                        receiver: currentInvoice.delivery.receiver,
                        contactNumber: currentInvoice.delivery.contactNumber,
                        address: currentInvoice.delivery.address,
                        locationName: currentInvoice.delivery.locationName,
                        wardName: currentInvoice.delivery.wardName,
                        oldCityName: currentInvoice.delivery.oldCityName,
                        oldDistrictName:
                          currentInvoice.delivery.oldDistrictName,
                        oldWardName: currentInvoice.delivery.oldWardName,
                        newCityName: currentInvoice.delivery.newCityName,
                        newWardName: currentInvoice.delivery.newWardName,
                        weight: currentInvoice.delivery.weight,
                        weightUnit: currentInvoice.delivery.weightUnit || 'g',
                        length: currentInvoice.delivery.length,
                        width: currentInvoice.delivery.width,
                        height: currentInvoice.delivery.height,
                        noteForDriver: currentInvoice.delivery.noteForDriver,
                        status: currentInvoice.delivery.status,
                        statusValue: currentInvoice.delivery.statusValue,
                      },
                    },
                  }
                : {}),
          },
          include: {
            details: true,
            delivery: true,
            customer: true,
            order: true,
            branch: true,
            soldBy: { select: USER_PUBLIC_SELECT },
            priceBook: true,
          },
        });

        // Hóa đơn nguồn của sự kiện bán hàng: chuyển liên kết sang bản .xx mới
        await this.salesEvents?.replaceSourceInvoice(
          tx,
          currentInvoice.id,
          newInvoice.id,
        );

        // Repoint các phiếu báo đơn (giao hàng / đóng hàng / loading) đang trỏ
        // tới hóa đơn cũ (vừa bị hủy) sang hóa đơn mới (.01). Vì newInvoice.id là
        // id hoàn toàn mới nên không vi phạm @@unique([packingXId, invoiceId]).
        const affectedSlipRows = await tx.packingSlipInvoice.findMany({
          where: { invoiceId: id },
          select: { packingSlipId: true },
        });
        affectedPackingSlipIds = affectedSlipRows.map((r) => r.packingSlipId);

        await tx.packingSlipInvoice.updateMany({
          where: { invoiceId: id },
          data: { invoiceId: newInvoice.id },
        });
        await tx.packingHangInvoice.updateMany({
          where: { invoiceId: id },
          data: { invoiceId: newInvoice.id },
        });
        await tx.packingLoadingInvoice.updateMany({
          where: { invoiceId: id },
          data: { invoiceId: newInvoice.id },
        });

        for (const payment of currentInvoice.payments) {
          await tx.invoicePayment.update({
            where: { id: payment.id },
            data: {
              invoiceId: newInvoice.id,
              description: `${payment.description || 'Thanh toán hóa đơn'} (Chuyển từ ${currentInvoice.code} sang ${newCode})`,
            },
          });
        }

        // Lấy giá vốn 1 lần cho mọi dòng và gom thẻ kho để ghi 1 lượt (tránh N+1).
        // Duyệt theo productId để các transaction khóa dòng tồn kho cùng thứ tự.
        const costSnapshots = await this.loadInventoryCostSnapshots(
          tx,
          effectiveItems.map((item) => item.productId),
          newInvoice.branchId || 1,
        );
        const saleLogRows: Prisma.InventoryLogCreateManyInput[] = [];
        const itemsByProduct = [...effectiveItems].sort(
          (a, b) => a.productId - b.productId,
        );
        // HĐ đã gộp: mỗi dòng giữ ngày xuất kho gốc và giá vốn lúc bán. HĐ
        // thường: 1 phần duy nhất theo purchaseDate, giá vốn hiện tại.
        const saleLots = splitItemsByOriginalLots(
          itemsByProduct,
          await this.loadMergedInvoiceSaleLogs(tx, currentInvoice),
          (productId) => ({
            // Thẻ kho phải lấy theo "Thời gian" (purchaseDate) của hóa đơn,
            // KHÔNG theo "Thời gian tạo" (createdAt). Hóa đơn .xx kế thừa
            // purchaseDate của hóa đơn gốc → transactionDate cũng phải kế thừa
            // tương ứng, nếu không thẻ kho sẽ nhảy về thời điểm sửa.
            transactionDate: newInvoice.purchaseDate,
            costPrice: Number(costSnapshots.get(productId)?.cost ?? 0),
          }),
        );
        for (const [itemIndex, item] of itemsByProduct.entries()) {
          const condition = item.conditionType || 'normal';
          await this.validateConditionQuantity(
            tx,
            item.productId,
            newInvoice.branchId || 1,
            item.quantity,
            condition,
            item.soldExpiryDate,
          );
          await tx.inventory.updateMany({
            where: {
              productId: item.productId,
              branchId: newInvoice.branchId || 1,
            },
            data: this.buildInventoryDeductData(item.quantity, condition, {
              isGift: !!(item.isGift || item.lineType === 'gift'),
              deductPromoStock: !!item.deductPromoStock,
              promoBucket: item.promoBucket,
            }),
          });
          touchedProductIds.add(item.productId);

          for (const lot of saleLots[itemIndex]) {
            saleLogRows.push({
              productId: item.productId,
              productCode: item.productCode || '',
              productName: item.productName || '',
              branchId: newInvoice.branchId || 1,
              branchName: newInvoice.branch?.name || '',
              transactionType: 'SALE',
              refCode: newInvoice.code,
              refType: 'invoice',
              refId: newInvoice.id,
              quantity: -lot.quantity,
              costPrice: lot.costPrice,
              transactionPrice: Number(item.price),
              partnerId: newInvoice.customerId || null,
              partnerName: newInvoice.customer?.name || null,
              transactionDate: lot.transactionDate,
              ...buildInventoryLogBase(versioningLogActor),
            });

            // Sổ cái loại tồn cho HĐ .xx.
            await this.writeSaleConditionLog(tx, {
              item: { ...item, quantity: lot.quantity },
              branchId: newInvoice.branchId || 1,
              branchName: newInvoice.branch?.name || '',
              invoiceCode: newInvoice.code,
              invoiceId: newInvoice.id,
              transactionDate: lot.transactionDate,
              costPrice: lot.costPrice,
            });
          }
        }
        if (saleLogRows.length > 0) {
          await tx.inventoryLog.createMany({ data: saleLogRows });
        }

        // Ghi log KM mới + tăng usageCount cho HĐ .xx.
        if (promoLogs.length > 0) {
          await tx.invoicePromotionLog.createMany({
            data: promoLogs.map((l) => ({ ...l, invoiceId: newInvoice.id })),
          });
          await tx.promotion.updateMany({
            where: { id: { in: promoLogs.map((l) => l.promotionId) } },
            data: { usageCount: { increment: 1 } },
          });
        }

        // NGUỒN CHÂN LÝ: recalc onHand cho mọi sản phẩm bị ảnh hưởng (hoàn kho
        // HĐ cũ đã hủy + trừ kho HĐ mới). Σ log active tự loại log HĐ cũ
        // (status=2) và cộng log HĐ mới.
        await recalcOnHandForPairs(tx, [
          ...currentInvoice.details.map((d) => ({
            productId: d.productId,
            branchId: currentInvoice.branchId || 1,
          })),
          ...effectiveItems.map((item) => ({
            productId: item.productId,
            branchId: newInvoice.branchId || 1,
          })),
        ]);

        // Recalc cache bucket từ sổ cái (HĐ cũ hủy + HĐ .xx mới).
        await recalcConditionBucketsForPairs(tx, [
          ...currentInvoice.details.map((d) => ({
            productId: d.productId,
            branchId: currentInvoice.branchId || 1,
          })),
          ...effectiveItems.map((item) => ({
            productId: item.productId,
            branchId: newInvoice.branchId || 1,
          })),
        ]);

        if (newInvoice.customerId) {
          await this.updateCustomerTotals(newInvoice.customerId, tx);
        }

        if (currentInvoice.orderId) {
          await this.ordersService['updateOrderStatusByInvoices'](
            currentInvoice.orderId,
            tx,
          );
        }

        const deliveryInfo = dto.delivery || currentInvoice.delivery;
        const deliveryLog = deliveryInfo
          ? `\nThông tin giao hàng:\n- Người nhận: ${deliveryInfo.receiver || ''}\n- Phí giao hàng: ${'price' in deliveryInfo ? deliveryInfo.price || 0 : 0}\n- Thu hộ tiền hàng: ${deliveryInfo.noteForDriver ? 'Có' : 'Không'}\n- Trạng thái giao: Chờ xử lý`
          : '';

        pendingAuditLogs.push({
          actionType: 'POST',
          actionCode: 'INVOICE_CREATE_FROM_CANCELLED',
          entityType: 'invoices',
          entityId: String(newInvoice.id),
          entityCode: newCode,
          category: getCategoryFromActionCode('INVOICE_CREATE_FROM_CANCELLED'),
          severity: getSeverityFromActionCode('INVOICE_CREATE_FROM_CANCELLED'),
          snapshot: this.buildInvoiceSnapshot(newInvoice),
          message: renderAuditMessage('INVOICE_CREATE_FROM_CANCELLED', {
            invoiceCode: newCode,
            oldInvoiceCode: currentInvoice.code,
          }),
          messageTemplate: 'INVOICE_CREATE_FROM_CANCELLED',
          userId: userId || currentInvoice.createdBy,
          userName: userName?.name || 'System',
          branchId: newInvoice.branchId || undefined,
        });

        return tx.invoice.findUnique({
          where: { id: newInvoice.id },
          include: {
            details: true,
            payments: true,
            delivery: true,
            customer: true,
            branch: true,
            soldBy: { select: USER_PUBLIC_SELECT },
            order: true,
            priceBook: true,
          },
        });
      }

      const updateData: any = { ...deliveryChoice };

      if (dto.customerId !== undefined) updateData.customerId = dto.customerId;
      if (dto.branchId !== undefined) updateData.branchId = dto.branchId;
      if (dto.soldById !== undefined) updateData.soldById = dto.soldById;
      if (dto.description !== undefined)
        updateData.description = dto.description;
      if (dto.shippingFee !== undefined) {
        updateData.shippingFee = dto.shippingFee;
        updateData.grandTotal = roundMoney(
          Number(currentInvoice.totalAmount) -
            Number(currentInvoice.discount) +
            dto.shippingFee,
        );
        updateData.debtAmount = roundMoney(
          updateData.grandTotal - Number(currentInvoice.paidAmount),
        );
        if (currentInvoice.status === INVOICE_STATUS.COMPLETED) {
          updateData.status =
            updateData.debtAmount <= 0
              ? INVOICE_STATUS.COMPLETED
              : INVOICE_STATUS.DELIVERED;
          updateData.statusValue = getStatusLabel(updateData.status);
        } else if (
          currentInvoice.status === INVOICE_STATUS.DELIVERED &&
          updateData.debtAmount <= 0
        ) {
          updateData.status = INVOICE_STATUS.COMPLETED;
          updateData.statusValue = getStatusLabel(updateData.status);
        }
      }

      let shouldUpdateCustomerDebt = false;

      if (dto.status !== undefined) {
        if (
          dto.status === INVOICE_STATUS.CANCELLED &&
          currentInvoice.status !== INVOICE_STATUS.CANCELLED
        ) {
          if (!currentInvoice.branchId) {
            throw new BadRequestException(
              'Không thể hủy hóa đơn vì không có thông tin chi nhánh',
            );
          }

          for (const detail of currentInvoice.details) {
            // Không có productId → where chỉ còn branchId, sẽ cộng tồn cho
            // MỌI sản phẩm của chi nhánh.
            if (detail.productId == null) continue;
            await tx.inventory.updateMany({
              where: {
                productId: detail.productId,
                branchId: currentInvoice.branchId,
              },
              data: this.buildInventoryRestoreData(
                Number(detail.quantity),
                (detail as any).conditionType || 'normal',
                {
                  isGift: !!(
                    (detail as any).isGift ||
                    (detail as any).lineType === 'gift'
                  ),
                },
              ),
            });
            if (detail.productId != null)
              touchedProductIds.add(detail.productId);
          }

          // Hoàn khuyến mãi: chỉ áp cho hóa đơn bán thẳng (orderId = null).
          // Hóa đơn tạo từ đơn hàng kế thừa KM của đơn — usageCount/log thuộc về order,
          // sẽ được hoàn khi hủy chính đơn hàng đó.
          const revertLogs = await tx.invoicePromotionLog.findMany({
            where: { invoiceId: id, orderId: null, status: 'applied' },
            select: { promotionId: true },
          });
          if (revertLogs.length > 0) {
            for (const lg of revertLogs) {
              await tx.promotion.updateMany({
                where: { id: lg.promotionId },
                data: { usageCount: { decrement: 1 } },
              });
            }
            await tx.invoicePromotionLog.updateMany({
              where: { invoiceId: id, orderId: null, status: 'applied' },
              data: { status: 'reverted' },
            });
          }

          const linkedCtns = await tx.returnOrder.findMany({
            where: {
              invoiceId: id,
              refundType: 'manual_offset',
              status: 4,
            },
            select: { id: true, refundAmount: true },
          });

          if (linkedCtns.length > 0) {
            const totalCtnAmount = linkedCtns.reduce(
              (sum, ctn) => sum + Number(ctn.refundAmount),
              0,
            );

            await tx.returnOrder.updateMany({
              where: { id: { in: linkedCtns.map((c) => c.id) } },
              data: {
                status: 5,
                statusValue: 'Đã hủy',
              },
            });

            updateData.paidAmount = Math.max(
              0,
              Number(currentInvoice.paidAmount) - totalCtnAmount,
            );
          }

          if (
            dto.cancelPayments &&
            currentInvoice.payments &&
            currentInvoice.payments.length > 0
          ) {
            const paymentIds = currentInvoice.payments.map((p) => p.id);
            const paymentCodes = currentInvoice.payments
              .map((p) => p.code)
              .filter((c): c is string => !!c);
            const explicitCashFlowIds = currentInvoice.payments
              .map((p) => p.cashFlowId)
              .filter((cfId): cfId is number => cfId != null);

            // Soft-cancel cashFlow: ưu tiên cashFlowId, fallback match theo code
            // (cover cả historical data có cashFlowId = NULL)
            const orConditions: any[] = [];
            if (explicitCashFlowIds.length > 0) {
              orConditions.push({ id: { in: explicitCashFlowIds } });
            }
            if (paymentCodes.length > 0) {
              orConditions.push({ code: { in: paymentCodes } });
            }

            if (orConditions.length > 0) {
              await tx.cashFlow.updateMany({
                where: {
                  OR: orConditions,
                  status: { not: 2 },
                },
                data: { status: 2, statusValue: 'Đã hủy' },
              });
            }

            // Soft-cancel invoicePayment
            await tx.invoicePayment.updateMany({
              where: { id: { in: paymentIds } },
              data: { status: 2, statusValue: 'Đã hủy' },
            });

            // Reset paidAmount = 0 (cả CTN + cash đều bị hủy)
            updateData.paidAmount = 0;
          }

          updateData.debtAmount = 0;

          if (currentInvoice.customerId && currentInvoice.customer) {
            shouldUpdateCustomerDebt = true;
          }
        }

        updateData.status = dto.status;
        updateData.statusValue = getStatusLabel(dto.status);

        // "Đã Báo Đơn" trên màn hình hóa đơn đổi trạng thái trực tiếp sang
        // DELIVERED, không đi qua PackingSlip. Ghi mốc này để hạn công nợ theo
        // ngày bắt đầu tính; phiếu giao thật (nếu có) vẫn luôn giữ mốc sớm hơn.
        if (dto.status === INVOICE_STATUS.DELIVERED) {
          await assertCanDeliverForCustomer(tx, currentInvoice.customerId);
        }
        if (
          dto.status === INVOICE_STATUS.DELIVERED &&
          !currentInvoice.deliveredAt
        ) {
          const firstPackingSlip = await tx.packingSlipInvoice.findFirst({
            where: { invoiceId: id, packingSlip: { cancelledAt: null } },
            orderBy: { packingSlip: { createdAt: 'asc' } },
            select: { packingSlip: { select: { createdAt: true } } },
          });
          updateData.deliveredAt =
            firstPackingSlip?.packingSlip?.createdAt ?? new Date();
        }
      }

      // Xử lý items khi chỉ thay đổi giá (cùng sản phẩm, cùng số lượng)
      if (
        dto.items &&
        (!dto.status || dto.status !== INVOICE_STATUS.CANCELLED)
      ) {
        await tx.invoiceDetail.deleteMany({ where: { invoiceId: id } });

        // Revert log KM cũ trước khi re-validate (tránh lệch usageCount).
        const inPlaceOldLogs = await tx.invoicePromotionLog.findMany({
          where: { invoiceId: id, status: 'applied' },
          select: { id: true, promotionId: true },
        });
        if (inPlaceOldLogs.length > 0) {
          for (const lg of inPlaceOldLogs) {
            await tx.promotion.updateMany({
              where: { id: lg.promotionId },
              data: { usageCount: { decrement: 1 } },
            });
          }
          await tx.invoicePromotionLog.updateMany({
            where: { id: { in: inPlaceOldLogs.map((l) => l.id) } },
            data: { status: 'reverted' },
          });
        }

        // Chạy engine KM để re-validate + sinh lại dòng quà (kể cả khi user
        // sửa giá dòng X → thay đổi điều kiện KM). skipPromotions === true →
        // giữ dto.items nguyên.
        let inPlaceItems: any[] = dto.items as any[];
        let inPlaceExtraDiscount = 0;
        let inPlacePromoLogs: any[] = [];
        if (dto.skipPromotions !== true) {
          const promo = await this.processPromotions(tx, dto as any);
          inPlaceItems = promo.effectiveItems;
          inPlaceExtraDiscount = promo.extraInvoiceDiscount;
          inPlacePromoLogs = promo.logs;
        }

        // Sửa tại chỗ vẫn có thể đổi dòng nào tham gia KM (bật/tắt KM theo dòng)
        // → ghi lại log PROMO của HĐ cho khớp promotionId mới, nếu không tồn KM
        // giữ nguyên phần trừ của dòng đã bị bỏ khỏi chương trình.
        inPlaceItems = await this.markPromoStockDeductionItems(
          tx,
          inPlaceItems,
        );
        const inPlacePromoLogWhere = {
          refType: 'invoice',
          refId: id,
          bucket: BUCKET_PROMO,
          transactionType: 'SALE_OUT',
        };
        const inPlaceOldPromoStockLogs = await tx.stockConditionLog.findMany({
          where: inPlacePromoLogWhere,
          select: { productId: true, costPrice: true, createdByName: true },
        });
        const inPlaceOldCostByProduct = new Map<number, number>(
          inPlaceOldPromoStockLogs.map((l) => [
            l.productId,
            Number(l.costPrice),
          ]),
        );
        await tx.stockConditionLog.deleteMany({ where: inPlacePromoLogWhere });
        for (const item of inPlaceItems) {
          if ((item.conditionType || 'normal') !== 'normal') continue;
          await this.writeSaleConditionLog(tx, {
            item,
            branchId: currentInvoice.branchId || 1,
            branchName: currentInvoice.branch?.name || '',
            invoiceCode: currentInvoice.code,
            invoiceId: id,
            transactionDate: currentInvoice.purchaseDate,
            costPrice: inPlaceOldCostByProduct.get(item.productId) ?? 0,
            createdByName: inPlaceOldPromoStockLogs[0]?.createdByName ?? null,
          });
        }
        await recalcConditionBucketsForPairs(tx, [
          ...currentInvoice.details.map((d) => ({
            productId: d.productId,
            branchId: currentInvoice.branchId || 1,
          })),
          ...inPlaceItems.map((item) => ({
            productId: item.productId,
            branchId: currentInvoice.branchId || 1,
          })),
        ]);

        const totalAmount = roundMoney(
          inPlaceItems.reduce((sum, item) => sum + item.totalPrice, 0),
        );
        const discountAmount = roundMoney(
          dto.discountRatio && dto.discountRatio > 0
            ? (totalAmount * dto.discountRatio) / 100 + inPlaceExtraDiscount
            : (dto.discountAmount || 0) + inPlaceExtraDiscount,
        );
        const shippingFee =
          dto.shippingFee ?? Number(currentInvoice.shippingFee || 0);
        const grandTotal = roundMoney(
          totalAmount - discountAmount + shippingFee,
        );

        // Tổng invoicePayment còn active (loại đã hủy)
        const payments = await tx.invoicePayment.findMany({
          where: { invoiceId: id, status: { not: 2 } },
        });
        const sumPayments = payments.reduce(
          (sum, p) => sum + Number(p.amount),
          0,
        );

        // Tổng CTN còn active (manual_offset, status=4) — tránh ghi đè mất phần CTN
        const ctns = await tx.returnOrder.findMany({
          where: { invoiceId: id, refundType: 'manual_offset', status: 4 },
          select: { refundAmount: true },
        });
        const sumCtns = ctns.reduce(
          (sum, c) => sum + Number(c.refundAmount),
          0,
        );

        const paidAmount = roundMoney(sumPayments + sumCtns);
        const debtAmount = roundMoney(grandTotal - paidAmount);

        let status: number = currentInvoice.status;
        if (
          status !== INVOICE_STATUS.CANCELLED &&
          status !== INVOICE_STATUS.FAILED_DELIVERY
        ) {
          // Chỉ chuyển trạng thái dựa trên thanh toán khi hóa đơn đã giao thành công.
          // Các trạng thái khác (PROCESSING, PACKED, LOADING) giữ nguyên.
          if (debtAmount <= 0) {
            if (status === INVOICE_STATUS.DELIVERED) {
              status = INVOICE_STATUS.COMPLETED;
            }
          } else {
            if (status === INVOICE_STATUS.COMPLETED) {
              status = INVOICE_STATUS.DELIVERED;
            }
          }
        }

        updateData.totalAmount = totalAmount;
        updateData.discount = discountAmount;
        updateData.discountRatio = dto.discountRatio || 0;
        updateData.shippingFee = shippingFee;
        updateData.grandTotal = grandTotal;
        updateData.debtAmount = debtAmount;
        updateData.paidAmount = paidAmount;
        updateData.status = status;
        updateData.statusValue = getStatusLabel(status);

        updateData.details = {
          create: inPlaceItems.map((item) => ({
            productId: item.productId,
            productCode: item.productCode,
            productName: item.productName,
            quantity: item.quantity,
            quantityUnit: item.quantityUnit === 'carton' ? 'carton' : 'base',
            conversionValueSnapshot:
              Number(item.conversionValueSnapshot) > 0
                ? Number(item.conversionValueSnapshot)
                : 1,
            price: item.price,
            discount: item.discount || 0,
            discountRatio: item.discountRatio || 0,
            totalPrice: item.totalPrice,
            note: item.note,
            conditionType: item.conditionType || 'normal',
            soldExpiryDate: item.soldExpiryDate
              ? new Date(item.soldExpiryDate)
              : null,
            lineType: item.lineType || 'normal',
            isGift: item.isGift || false,
            promotionId: item.promotionId ?? null,
            lineVatRate: Number(item.lineVatRate ?? 0),
          })),
        };

        // Ghi log KM mới + tăng usageCount cho HĐ đang sửa.
        if (inPlacePromoLogs.length > 0) {
          await tx.invoicePromotionLog.createMany({
            data: inPlacePromoLogs.map((l) => ({ ...l, invoiceId: id })),
          });
          await tx.promotion.updateMany({
            where: { id: { in: inPlacePromoLogs.map((l) => l.promotionId) } },
            data: { usageCount: { increment: 1 } },
          });
        }
      }

      if (dto.delivery) {
        // Snapshot địa chỉ cũ+mới theo customerId (ưu tiên dto, fallback currentInvoice).
        const inPlaceCustomerId = dto.customerId ?? currentInvoice.customerId;
        const inPlaceAddrSnapshot = await resolveDeliveryAddress(
          tx,
          inPlaceCustomerId,
          dto.delivery,
        );
        await tx.invoiceDelivery.deleteMany({
          where: { invoiceId: id },
        });
        updateData.delivery = {
          create: {
            receiver: dto.delivery.receiver,
            contactNumber: dto.delivery.contactNumber,
            address: dto.delivery.address,
            locationName: dto.delivery.locationName,
            wardName: dto.delivery.wardName,
            oldCityName: inPlaceAddrSnapshot.oldCityName,
            oldDistrictName: inPlaceAddrSnapshot.oldDistrictName,
            oldWardName: inPlaceAddrSnapshot.oldWardName,
            newCityName: inPlaceAddrSnapshot.newCityName,
            newWardName: inPlaceAddrSnapshot.newWardName,
            weight: dto.delivery.weight,
            length: dto.delivery.length,
            width: dto.delivery.width,
            height: dto.delivery.height,
            noteForDriver: dto.delivery.noteForDriver,
          },
        };
      }

      // Chỉ động đến priceBook khi DTO chủ động gửi.
      // dto.priceBookId === undefined / null → giữ nguyên giá trị đã chốt
      //   (PUT không kèm priceBookId từ các flow patch nhỏ không được phép
      //    thay đổi bảng giá đã lưu).
      // dto.priceBookId > 0 → set theo bảng giá user chọn.
      // dto.priceBookId === 0 → "Bảng giá chung" → null/null.
      if (dto.priceBookId !== undefined && dto.priceBookId !== null) {
        if (dto.priceBookId > 0) {
          const priceBook = await tx.priceBook.findFirst({
            where: { id: dto.priceBookId, isActive: true },
          });
          updateData.priceBookId = priceBook?.id || null;
          updateData.priceBookName = priceBook?.name || null;
        } else {
          // dto.priceBookId === 0 → "Bảng giá chung"
          updateData.priceBookId = null;
          updateData.priceBookName = null;
        }
      }

      const updatedInvoice = await tx.invoice.update({
        where: { id },
        data: updateData,
        include: {
          customer: true,
          branch: { select: { id: true, name: true } },
          soldBy: { select: { id: true, name: true } },
          creator: { select: { id: true, name: true } },
          details: { include: { product: true } },
          payments: true,
          delivery: true,
          priceBook: true,
        },
      });

      // NGUỒN CHÂN LÝ: khi hủy hóa đơn (status=2 vừa ghi ở trên), log SALE trở
      // thành inactive → recalc onHand = Σ log active cho các sản phẩm của HĐ.
      if (dto.status === INVOICE_STATUS.CANCELLED && currentInvoice.branchId) {
        await recalcOnHandForPairs(
          tx,
          currentInvoice.details.map((d) => ({
            productId: d.productId,
            branchId: currentInvoice.branchId!,
          })),
        );
        // Log SALE_OUT của HĐ (status=2) trở thành inactive → recalc bucket
        // để hoàn lại tồn loại tồn (damaged/near_expiry/PROMO).
        await recalcConditionBucketsForPairs(
          tx,
          currentInvoice.details.map((d) => ({
            productId: d.productId,
            branchId: currentInvoice.branchId!,
          })),
        );
      }

      if (shouldUpdateCustomerDebt && currentInvoice.customerId) {
        await recalcCustomerDebt(tx, currentInvoice.customerId);
      }

      // Cập nhật lại công nợ khách hàng khi items thay đổi giá
      if (
        (dto.items || dto.shippingFee !== undefined) &&
        !shouldUpdateCustomerDebt &&
        currentInvoice.customerId
      ) {
        await this.updateCustomerTotals(currentInvoice.customerId, tx);
      }

      if (currentInvoice.orderId) {
        await this.ordersService['updateOrderStatusByInvoices'](
          currentInvoice.orderId,
          tx,
        );
      }

      if (dto.status !== INVOICE_STATUS.CANCELLED) {
        const updatingUser = actingUser;

        pendingAuditLogs.push({
          actionType: 'PUT',
          actionCode: 'INVOICE_UPDATE',
          entityType: 'invoices',
          entityId: id.toString(),
          entityCode: currentInvoice.code,
          category: getCategoryFromActionCode('INVOICE_UPDATE'),
          severity: getSeverityFromActionCode('INVOICE_UPDATE'),
          snapshot: this.buildInvoiceSnapshot(updatedInvoice),
          message: renderAuditMessage('INVOICE_UPDATE', {
            invoiceCode: currentInvoice.code,
          }),
          messageTemplate: 'INVOICE_UPDATE',
          userId: userId || currentInvoice.createdBy,
          userName: updatingUser?.name || updatingUser?.email || 'System',
          branchId: currentInvoice.branchId || undefined,
        });
      } else {
        // Nhánh hủy hóa đơn đơn giản (chỉ đổi status, không versioning).
        // Trước đây bị bỏ qua → không có vết audit khi hủy. Bổ sung INVOICE_CANCEL
        // để truy vết ai hủy hóa đơn.
        const cancellingUser = actingUser;

        pendingAuditLogs.push({
          actionType: 'PUT',
          actionCode: 'INVOICE_CANCEL',
          entityType: 'invoices',
          entityId: id.toString(),
          entityCode: currentInvoice.code,
          category: getCategoryFromActionCode('INVOICE_CANCEL'),
          severity: getSeverityFromActionCode('INVOICE_CANCEL'),
          snapshot: this.buildInvoiceSnapshot(updatedInvoice),
          message: renderAuditMessage('INVOICE_CANCEL', {
            invoiceCode: currentInvoice.code,
          }),
          messageTemplate: 'INVOICE_CANCEL',
          userId: userId || currentInvoice.createdBy,
          userName: cancellingUser?.name || cancellingUser?.email || 'System',
          branchId: currentInvoice.branchId || undefined,
        });
      }

      return updatedInvoice;
    }, INVOICE_TX_OPTIONS);

    // Không chờ ghi audit: response trả về ngay khi hóa đơn đã lưu xong.
    // AuditLogsService.create tự nuốt lỗi nên không cần catch.
    void (async () => {
      for (const auditLog of pendingAuditLogs) {
        await this.auditLogsService.create(auditLog);
      }
    })();

    // Sau khi commit: gửi lại tin nhắn Zalo cho các phiếu giao hàng đã được
    // repoint sang hóa đơn mới (versioning). Fire-and-forget, không chặn response.
    const uniquePackingSlipIds = [...new Set(affectedPackingSlipIds)];
    for (const slipId of uniquePackingSlipIds) {
      void this.packingSlipsService.resendDeliverySafe(slipId);
    }

    for (const productId of touchedProductIds) {
      this.larkProductSync.enqueueSync(productId);
    }

    // Sửa/hủy hóa đơn có thể làm đổi trạng thái đơn hàng gốc.
    if (result?.orderId) {
      this.realtime?.emitOrderChanged({
        orderId: result.orderId,
        branchId: result.branchId,
      });
      this.invoiceQtyNotifier?.notifyAsync(result.id, {
        action: 'update',
        actorId: userId,
        previousSignature: qtySignatureBefore,
      });
    }

    return result;
  }

  private assertCancellationAuthorized(
    dto: UpdateInvoiceDto,
    options: { cancellationAuthorized?: boolean },
  ) {
    if (
      dto.status === INVOICE_STATUS.CANCELLED &&
      !options.cancellationAuthorized
    ) {
      throw new ForbiddenException(
        'Vui lòng sử dụng chức năng Hủy hóa đơn để thực hiện thao tác này',
      );
    }
  }

  // Hóa đơn đã Giao thành công / Hoàn thành: chỉ đổi trạng thái (Kết thúc,
  // Báo đơn), ghi chú và hủy là tự do; sửa nội dung cần invoices:update_finalized.
  private assertFinalizedEditAuthorized(
    currentStatus: number,
    dto: UpdateInvoiceDto,
    options: { finalizedEditAuthorized?: boolean },
  ) {
    if (options.finalizedEditAuthorized) return;
    if (
      currentStatus !== INVOICE_STATUS.DELIVERED &&
      currentStatus !== INVOICE_STATUS.COMPLETED
    ) {
      return;
    }
    const contentKeys = Object.keys(dto).filter(
      (key) =>
        !FINALIZED_FREE_UPDATE_KEYS.has(key) &&
        dto[key as keyof UpdateInvoiceDto] !== undefined,
    );
    if (contentKeys.length > 0) {
      throw new ForbiddenException(
        'Bạn không có quyền sửa hóa đơn đã giao thành công / hoàn thành',
      );
    }
  }

  private async loadInventoryCostSnapshots(
    tx: any,
    productIds: number[],
    branchId: number,
  ): Promise<Map<number, { cost: any }>> {
    const rows = await tx.inventory.findMany({
      where: { productId: { in: [...new Set(productIds)] }, branchId },
      select: { productId: true, cost: true },
    });
    return new Map(rows.map((r: any) => [r.productId, { cost: r.cost }]));
  }

  private async updateCustomerTotals(customerId: number, tx: any) {
    // totalPurchased = Σ grandTotal HĐ chưa hủy — recalcCustomerDebt đã tính
    // đúng tổng này nên ghi luôn, không đọc lại danh sách hóa đơn.
    await recalcCustomerDebt(tx, customerId, { syncTotalPurchased: true });
  }

  private getPosPaymentAmount(
    dto: Pick<CreateInvoiceDto, 'paidAmount' | 'payments'>,
    fallback: number,
  ) {
    if (!dto.payments?.length) return fallback;
    return dto.payments.reduce(
      (sum, payment) => sum + Number(payment.amount || 0),
      0,
    );
  }

  private assertCustomerInvoiceCanBeCreated(input: {
    policy:
      | {
          debtForm: string | null;
          hasCreditLimit: boolean;
          hasTermDays: boolean;
          isActive: boolean;
          requireFullPaymentForInvoice?: boolean;
        }
      | null
      | undefined;
    paidAmount: number;
    grandTotal: number;
    currentCustomerDebt?: number;
    mode: 'invoice' | 'order';
    paymentMethod?: 'cash' | 'transfer' | string;
    /** Ghi đè thông báo mặc định theo `mode`. */
    message?: string;
  }) {
    assertPrepaidPolicySatisfied({
      policy: input.policy,
      paidAmount: input.paidAmount,
      grandTotal: input.grandTotal,
      currentCustomerDebt: input.currentCustomerDebt,
      paymentMethod: input.paymentMethod,
      message:
        input.message ??
        (input.mode === 'order'
          ? POS_PREPAID_ORDER_MESSAGE
          : POS_PREPAID_INVOICE_MESSAGE),
    });
  }

  async createFromOrder(
    orderId: number,
    dto: CreateInvoiceFromOrderDto,
    userId: number,
    fromPos = false,
  ) {
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          items: true,
          payments: true,
          delivery: true,
          paymentNotes: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
          invoices: {
            where: { status: { not: INVOICE_STATUS.CANCELLED } },
            include: { details: true },
          },
          customer: {
            select: {
              id: true,
              name: true,
              contactNumber: true,
              totalDebt: true,
              debtPolicy: {
                select: {
                  debtForm: true,
                  hasCreditLimit: true,
                  hasTermDays: true,
                  isActive: true,
                  requireFullPaymentForInvoice: true,
                },
              },
              addresses: {
                where: { isDefault: true },
                take: 1,
                select: { address: true },
              },
            },
          },
        },
      });

      if (!order) throw new NotFoundException('Order not found');
      if (order.status === ORDER_STATUS.CANCELLED) {
        throw new BadRequestException(
          'Không thể tạo hóa đơn từ đơn hàng đã hủy',
        );
      }
      if (order.status === ORDER_STATUS.COMPLETED) {
        throw new BadRequestException('Đơn hàng đã hoàn thành');
      }
      // Chỉ tạo hóa đơn khi đơn "Đã xác nhận" hoặc "Đã ra 1 phần hóa đơn".
      if (
        order.status !== ORDER_STATUS.CONFIRMED &&
        order.status !== ORDER_STATUS.PARTIALLY_INVOICED
      ) {
        throw new BadRequestException(
          'Đơn hàng chưa được xác nhận, không thể tạo hóa đơn',
        );
      }
      if (!order.branchId) {
        throw new BadRequestException('Đơn hàng không có thông tin chi nhánh');
      }

      await assertCanCreateInvoiceForCustomer(tx, order.customerId);

      // Khách có chính sách không công nợ phải có đủ tiền đã ghi nhận TRÊN
      // ĐƠN trước khi được tạo hóa đơn. Không dùng tiền nhập thêm ở màn tạo
      // hóa đơn để vượt qua kiểm tra này.
      const activeOrderPaid = order.payments
        .filter((payment) => payment.status !== 2)
        .reduce((sum, payment) => sum + Number(payment.amount), 0);

      // Miễn kiểm tra "thu tiền mặt khi giao" chỉ theo ghi chú thanh toán
      // của ĐƠN (giống assertCanConfirmOrder). Đổi CK → TM ở màn tạo hóa
      // đơn không được dùng để vượt qua kiểm tra.
      const orderPaymentMethod = order.paymentNotes?.[0]?.paymentType;
      const switchedToCash =
        (dto.paymentNoteType || dto.paymentType) === 'cash' &&
        orderPaymentMethod !== 'cash';

      // Tiền đã trả trên đơn (activeOrderPaid) đã là phiếu thu nằm trong
      // totalDebt → dùng công nợ đã bỏ phần của đơn này và tiền gắn đơn khác,
      // tránh tính 2 lần. Chỉ truy vấn thêm khi thật sự phải kiểm tra trả đủ.
      const orderTotalDebt = Number(order.customer?.totalDebt || 0);
      const currentCustomerDebt =
        order.customerId &&
        requiresFullPayment(order.customer?.debtPolicy) &&
        orderPaymentMethod !== 'cash'
          ? await customerDebtForOrderPrepaidCheck(tx, {
              orderId: order.id,
              customerId: order.customerId,
              totalDebt: orderTotalDebt,
            })
          : orderTotalDebt;

      this.assertCustomerInvoiceCanBeCreated({
        policy: order.customer?.debtPolicy,
        paidAmount: activeOrderPaid,
        grandTotal: Number(order.grandTotal),
        currentCustomerDebt,
        mode: 'order',
        paymentMethod: orderPaymentMethod,
        message: switchedToCash
          ? POS_PREPAID_ORDER_CASH_SWITCH_MESSAGE
          : undefined,
      });

      const invoicedQuantities: Record<number, number> = {};
      order.invoices.forEach((inv) => {
        inv.details.forEach((d) => {
          if (d.productId != null) {
            invoicedQuantities[d.productId] =
              (invoicedQuantities[d.productId] || 0) + Number(d.quantity);
          }
        });
      });

      const remainingItems = order.items
        .map((item) => {
          const invoiced = invoicedQuantities[item.productId] || 0;
          const remaining = Number(item.quantity) - invoiced;
          return { ...item, remainingQuantity: remaining };
        })
        .filter((item) => item.remainingQuantity > 0);

      if (remainingItems.length === 0) {
        throw new BadRequestException(
          'Tất cả sản phẩm trong đơn hàng đã được xuất hóa đơn',
        );
      }

      const usedDiscount = order.invoices.reduce(
        (sum, inv) => sum + Number(inv.discount),
        0,
      );
      const remainingDiscount = Number(order.discount) - usedDiscount;
      // Giảm giá cho HĐ này:
      // - FE gửi discountAmount/discountRatio (user chỉnh tay ở màn tạo HĐ) → ưu tiên,
      //   kể cả 0 (nghĩa là bỏ giảm giá). ratio > 0 ⇒ mode %, quy đổi sau khi có
      //   totalAmount (xem tính lại bên dưới).
      // - Không gửi → giữ cơ chế kế thừa "giảm giá còn lại" của đơn gốc (xuất HĐ
      //   nhiều lần thì mỗi HĐ chỉ dùng phần chưa dùng).
      const dtoDiscountRatio =
        dto.discountRatio != null ? Number(dto.discountRatio) : null;
      const dtoDiscountAmount =
        dto.discountAmount != null ? Number(dto.discountAmount) : null;
      const hasManualDiscount =
        dtoDiscountRatio != null || dtoDiscountAmount != null;
      const discountForThisInvoice = hasManualDiscount
        ? dtoDiscountAmount != null
          ? dtoDiscountAmount
          : 0
        : remainingDiscount > 0
          ? remainingDiscount
          : 0;

      const code = await this.generateSafeInvoiceCode(tx);

      const isFirstInvoice = order.invoices.length === 0;

      const activeOrderPayments = order.payments.filter(
        (payment) => payment.status !== 2,
      );
      const totalPaidFromOrder = isFirstInvoice
        ? activeOrderPayments.reduce((sum, p) => sum + Number(p.amount), 0)
        : 0;
      const additionalPayment = Number(dto.additionalPayment || 0);
      const totalPaid = totalPaidFromOrder + additionalPayment;

      // Client cũ (app điện thoại chưa cập nhật) gửi dòng hàng không kèm GTGT dòng
      // → lấy theo dòng của đơn gốc (NULL = dòng cũ giữ NULL), không để mặc định
      // NULL làm dòng đơn mới bị coi là dòng cũ.
      const withOrderLineVat = (it: NonNullable<typeof dto.items>[number]) => {
        if (it.lineVatRate !== undefined) return it;
        const condition = it.conditionType || 'normal';
        const sameProduct = order.items.filter(
          (o) => o.productId === it.productId,
        );
        const match =
          sameProduct.find(
            (o) => (o.conditionType || 'normal') === condition,
          ) ?? sameProduct[0];
        return {
          ...it,
          lineVatRate: match
            ? match.lineVatRate == null
              ? null
              : Number(match.lineVatRate)
            : 0,
        };
      };

      const rawItemsToInvoice =
        dto.items && dto.items.length > 0
          ? dto.items.map(withOrderLineVat)
          : remainingItems.map((item) => ({
              productId: item.productId,
              productCode: item.productCode,
              productName: item.productName,
              quantity: item.remainingQuantity,
              quantityUnit: item.quantityUnit || 'base',
              conversionValueSnapshot: Number(
                item.conversionValueSnapshot || 1,
              ),
              price: Number(item.price),
              discount: Number(item.discount),
              discountRatio: Number(item.discountRatio),
              totalPrice:
                (Number(item.price) - Number(item.discount)) *
                item.remainingQuantity,
              note: item.note,
              conditionType: (item as any).conditionType || 'normal',
              soldExpiryDate: (item as any).soldExpiryDate ?? null,
              lineType: (item as any).lineType || 'normal',
              isGift: (item as any).isGift || false,
              promotionId: (item as any).promotionId ?? null,
              lineVatRate: (item as any).lineVatRate ?? null, // giữ NULL = dòng cũ
            }));

      // Stamp promotionId lên dòng thường (X) để mở lại HĐ còn opt-in KM.
      // Nếu FE gửi appliedPromotions → chạy engine để BE re-validate + sinh lại
      // dòng quà authoritatively (xử lý cả KM cộng dồn rewardSelections).
      const isPromoGiftLine = (it: any) =>
        !!(
          it?.isGift ||
          it?.lineType === 'gift' ||
          it?.lineType === 'discounted_buy'
        );

      // Chỉ kế thừa promotionId từ đúng dòng X (hàng mua điều kiện) của đơn gốc.
      // KHÔNG suy đoán từ dòng quà: khi SP quà trùng mã một SP bán thường
      // (vd tặng "testcombo1" trong khi cũng bán "testcombo1"), việc gán id của
      // quà cho dòng thường sẽ dán nhầm badge KM lên hàng bán giá thường.
      // Chỉ kế thừa cho dòng conditionType='normal' — hàng bục rách (damaged) /
      // cận date (near_expiry) KHÔNG hưởng KM nên không cần mang promotionId.
      const orderNormalPromoByProduct = new Map<number, number>();
      for (const oi of order.items) {
        if (
          oi.productId != null &&
          (oi as any).promotionId != null &&
          !isPromoGiftLine(oi) &&
          ((oi as any).conditionType || 'normal') === 'normal'
        ) {
          orderNormalPromoByProduct.set(
            oi.productId,
            Number((oi as any).promotionId),
          );
        }
      }

      const itemsToInvoice = rawItemsToInvoice.map((item: any) => {
        if (isPromoGiftLine(item)) {
          return {
            ...item,
            lineType: item.lineType || (item.isGift ? 'gift' : 'normal'),
            isGift: !!(item.isGift || item.lineType === 'gift'),
            promotionId: item.promotionId ?? null,
          };
        }
        // Hàng bục rách / cận date không được hưởng KM → luôn promotionId=null.
        if ((item.conditionType || 'normal') !== 'normal') {
          return {
            ...item,
            lineType: item.lineType || 'normal',
            isGift: false,
            promotionId: null,
          };
        }
        let promotionId =
          item.promotionId != null ? Number(item.promotionId) : null;
        if (promotionId == null || Number.isNaN(promotionId)) {
          const enabled = item.enabledPromotionIds;
          if (Array.isArray(enabled) && enabled.length > 0) {
            promotionId = Number(enabled[0]);
          }
        }
        // FE gửi enabledPromotionIds (kể cả []) = đã nói rõ dòng này có tham gia
        // KM hay không → không kế thừa stamp của đơn gốc theo mã SP.
        if (
          (promotionId == null || Number.isNaN(promotionId)) &&
          !Array.isArray(item.enabledPromotionIds) &&
          item.productId != null &&
          orderNormalPromoByProduct.has(item.productId)
        ) {
          promotionId = orderNormalPromoByProduct.get(item.productId)!;
        }
        return {
          ...item,
          lineType: item.lineType || 'normal',
          isGift: false,
          promotionId:
            promotionId != null && !Number.isNaN(promotionId)
              ? promotionId
              : null,
        };
      });

      // Chạy engine KM nếu FE gửi appliedPromotions (user bật KM ở POS).
      // - Re-validate trần/điều kiện, sinh lại dòng quà authoritatively (kể cả
      //   KM cộng dồn rewardSelections), ghi InvoicePromotionLog + tăng usageCount.
      // - Tránh double-count với order log: nếu order đã ghi log cùng KM (đơn mới
      //   có KM), revert order log trước khi ghi HĐ log. HĐ "tiếp quản" tracking.
      // - skipPromotions === true hoặc không gửi appliedPromotions → giữ nguyên
      //   itemsToInvoice (kế thừa dòng quà từ payload/đơn gốc), không chạy engine.
      let effectiveItems = itemsToInvoice;
      let extraInvoiceDiscount = 0;
      let promoLogs: any[] = [];
      const hasAppliedPromos =
        (dto.appliedPromotions && dto.appliedPromotions.length > 0) ||
        (dto.appliedPromotionIds && dto.appliedPromotionIds.length > 0);
      if (!dto.skipPromotions && hasAppliedPromos) {
        const promo = await this.processPromotions(
          tx,
          {
            items: itemsToInvoice as any,
            branchId: order.branchId,
            customerId: order.customerId ?? undefined,
            soldById: dto.soldById ?? order.soldById ?? undefined,
            purchaseDate: new Date().toISOString(),
            appliedPromotions: dto.appliedPromotions,
            appliedPromotionIds: dto.appliedPromotionIds,
          } as any,
          { reconstructCumulativeChoices: true },
        );
        effectiveItems = promo.effectiveItems;
        extraInvoiceDiscount = promo.extraInvoiceDiscount;
        promoLogs = promo.logs;
      }
      effectiveItems = await this.markPromoStockDeductionItems(
        tx,
        effectiveItems,
      );

      const totalAmount = roundMoney(
        effectiveItems.reduce((sum, item) => sum + item.totalPrice, 0),
      );

      // Mode %: quy đổi ra tiền theo tổng tiền hàng thực tế của HĐ này.
      const effectiveManualDiscount = roundMoney(
        dtoDiscountRatio != null && dtoDiscountRatio > 0
          ? (totalAmount * dtoDiscountRatio) / 100
          : discountForThisInvoice,
      );

      const shippingFee = this.allocateSourceShippingFee(
        order.shippingFee,
        order.invoices,
        dto.shippingFee,
      );
      const grandTotal = roundMoney(
        totalAmount -
          effectiveManualDiscount -
          extraInvoiceDiscount +
          shippingFee,
      );
      const debtAmount = roundMoney(grandTotal - totalPaid);

      // Hóa đơn tạo từ order luôn bắt đầu ở PROCESSING — chưa giao hàng nên không thể là COMPLETED.
      const status = INVOICE_STATUS.PROCESSING;

      const orderCustomer = order.customerId
        ? await tx.customer.findUnique({
            where: { id: order.customerId },
            select: { id: true },
          })
        : null;

      const parentCustomerId = orderCustomer ? orderCustomer.id : null;

      // Bán hàng sự kiện: kế thừa sự kiện của đơn; SL hóa đơn trừ vào phần đơn đang giữ
      const salesEventId =
        (await this.salesEvents?.applyToDocument(tx, {
          customerId: order.customerId,
          branchId: order.branchId,
          existingSalesEventId: order.salesEventId,
          items: effectiveItems,
          consumeOrder: { orderId: order.id, items: effectiveItems },
        })) ?? null;

      // Giao hàng: kế thừa đơn; POS gửi lựa chọn (đã sửa trên màn tạo hoá đơn) thì kiểm tra rồi dùng.
      // Vẫn trống (đơn cũ chưa có lựa chọn) → mặc định theo khách: chành ★ cùng chi nhánh / giao trực tiếp
      const orderDoc = {
        customerId: order.customerId,
        branchId: order.branchId,
      };
      let deliveryChoice = (await resolveDeliveryChoice(
        tx,
        dto,
        orderDoc,
        order,
      )) ?? {
        deliveryMode: order.deliveryMode,
        deliveryCarrierId: order.deliveryCarrierId,
      };
      if (!deliveryChoice.deliveryMode)
        deliveryChoice = await defaultDeliveryChoice(tx, orderDoc);
      const invoice = await tx.invoice.create({
        data: {
          ...deliveryChoice,
          code,
          orderId: order.id,
          customerId: order.customerId,
          parentCustomerId,
          branchId: order.branchId,
          salesEventId,
          soldById: dto.soldById ?? order.soldById,
          saleChannelId: order.saleChannelId,
          priceBookId: order.priceBookId,
          priceBookName: order.priceBookName,
          purchaseDate: new Date(),
          totalAmount,
          discount: effectiveManualDiscount + extraInvoiceDiscount,
          discountRatio: dtoDiscountRatio ?? 0,
          shippingFee,
          grandTotal,
          paidAmount: totalPaid,
          debtAmount,
          status,
          statusValue: getStatusLabel(status),
          usingCod: order.usingCod || false,
          description: order.description,
          createdBy: userId,
          customerDebtSnapshot: null,
          details: {
            create: effectiveItems.map((item) => ({
              productId: item.productId,
              productCode: item.productCode,
              productName: item.productName,
              quantity: item.quantity,
              quantityUnit: item.quantityUnit === 'carton' ? 'carton' : 'base',
              conversionValueSnapshot:
                Number(item.conversionValueSnapshot) > 0
                  ? Number(item.conversionValueSnapshot)
                  : 1,
              price: item.price,
              discount: item.discount,
              discountRatio: item.discountRatio,
              totalPrice: item.totalPrice,
              note: item.note,
              conditionType: item.conditionType || 'normal',
              soldExpiryDate: item.soldExpiryDate
                ? new Date(item.soldExpiryDate)
                : null,
              lineType: item.lineType || 'normal',
              isGift: item.isGift || false,
              promotionId: item.promotionId ?? null,
              lineVatRate:
                item.lineVatRate == null ? null : Number(item.lineVatRate),
            })),
          },
          ...(order.delivery && {
            delivery: {
              create: {
                receiver: order.delivery.receiver,
                contactNumber: order.delivery.contactNumber,
                address: order.delivery.address,
                locationName: order.delivery.locationName,
                wardName: order.delivery.wardName,
                oldCityName: order.delivery.oldCityName,
                oldDistrictName: order.delivery.oldDistrictName,
                oldWardName: order.delivery.oldWardName,
                newCityName: order.delivery.newCityName,
                newWardName: order.delivery.newWardName,
                weight: order.delivery.weight,
                weightUnit: order.delivery.weightUnit || 'g',
                length: order.delivery.length,
                width: order.delivery.width,
                height: order.delivery.height,
              },
            },
          }),
        },
        include: {
          details: true,
          payments: true,
          delivery: true,
          customer: {
            include: {
              addresses: {
                where: { isDefault: true },
                take: 1,
                select: { address: true },
              },
            },
          },
          priceBook: true,
        },
      });

      const soldByName = await this.prisma.user.findUnique({
        where: { id: Number(order.soldById) },
        select: { name: true },
      });

      const createdByName = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true },
      });

      // Actor cho InventoryLog (xuất kho bán từ đơn hàng). Truy vết ai xuất kho.
      const fromOrderLogActor = buildInventoryLogActor(
        userId,
        createdByName?.name,
      );

      const invoiceData = invoice;

      const cashFlowIdsToUpdate: number[] = [];

      if (isFirstInvoice && totalPaidFromOrder > 0) {
        for (const orderPayment of activeOrderPayments) {
          const seq = await tx.invoicePayment.count({
            where: { invoiceId: invoice.id },
          });
          const paymentCode = `TTTU${invoice.code}-${seq + 1}`;

          const cashFlow = await tx.cashFlow.create({
            data: {
              code: paymentCode,
              branchId: invoice.branchId || 1,
              cashFlowGroupId: 3,
              isReceipt: true,
              amount: orderPayment.amount,
              transDate: orderPayment.paymentDate,
              method: orderPayment.paymentMethod || 'cash',
              accountId: null,
              partnerType: 'C',
              partnerId: invoice.customerId,
              partnerName: invoice.customer?.name,
              contactNumber: invoice.customer?.contactNumber,
              address: invoice.customer?.addresses?.[0]?.address || null,
              description: `Thu tiền tạm ứng từ đơn hàng ${order.code} sang hóa đơn ${invoice.code}`,
              status: 0,
              statusValue: 'Đã thanh toán',
              createdBy: userId,
              usedForFinancialReporting: 1,
              customerDebtSnapshot: null,
            },
          });

          cashFlowIdsToUpdate.push(cashFlow.id);

          await tx.invoicePayment.create({
            data: {
              code: paymentCode,
              invoiceId: invoice.id,
              amount: orderPayment.amount,
              paymentDate: orderPayment.paymentDate,
              paymentMethod: orderPayment.paymentMethod,
              description: `Thanh toán từ đơn hàng ${order.code}`,
              status: 1,
              cashFlowId: cashFlow.id,
            },
          });
        }
      }

      if (dto.payments && dto.payments.length > 0) {
        for (const payment of dto.payments) {
          const seq = await tx.invoicePayment.count({
            where: { invoiceId: invoice.id },
          });
          const paymentCode = `TT${invoice.code}-${seq + 1}`;

          const cashFlow = await tx.cashFlow.create({
            data: {
              code: paymentCode,
              branchId: invoice.branchId || 1,
              cashFlowGroupId: 3,
              isReceipt: true,
              amount: payment.amount,
              transDate: new Date(),
              method: payment.method || 'cash',
              accountId: null,
              partnerType: 'C',
              partnerId: invoice.customerId,
              partnerName: invoice.customer?.name,
              contactNumber: invoice.customer?.contactNumber,
              address: invoice.customer?.addresses?.[0]?.address || null,
              description: `Thu tiền thanh toán thêm khi tạo hóa đơn ${invoice.code}`,
              status: 0,
              statusValue: 'Đã thanh toán',
              createdBy: userId,
              usedForFinancialReporting: 1,
              customerDebtSnapshot: null,
            },
          });

          cashFlowIdsToUpdate.push(cashFlow.id);

          await tx.invoicePayment.create({
            data: {
              code: paymentCode,
              invoiceId: invoice.id,
              amount: payment.amount,
              paymentDate: new Date(),
              paymentMethod: payment.method,
              description: `Thanh toán thêm khi tạo hóa đơn ${invoice.code}`,
              status: 1,
              cashFlowId: cashFlow.id,
            },
          });
        }
      }

      const branch = await this.prisma.branch.findUnique({
        where: { id: order.branchId },
        select: { id: true, name: true },
      });

      const touchedProductIds = new Set<number>();
      // Lấy giá vốn 1 lần cho mọi dòng và gom thẻ kho để ghi 1 lượt (tránh N+1).
      // Duyệt theo productId để các transaction khóa dòng tồn kho cùng thứ tự.
      const costSnapshots = await this.loadInventoryCostSnapshots(
        tx,
        effectiveItems.map((item) => item.productId),
        order.branchId,
      );
      const saleLogRows: Prisma.InventoryLogCreateManyInput[] = [];
      const itemsByProduct = [...effectiveItems].sort(
        (a, b) => a.productId - b.productId,
      );
      for (const item of itemsByProduct) {
        const invSnapshot = costSnapshots.get(item.productId);

        const condition = item.conditionType || 'normal';
        await this.validateConditionQuantity(
          tx,
          item.productId,
          order.branchId,
          item.quantity,
          condition,
          item.soldExpiryDate,
        );
        await tx.inventory.updateMany({
          where: { productId: item.productId, branchId: order.branchId },
          data: this.buildInventoryDeductData(item.quantity, condition, {
            isGift: !!(item.isGift || item.lineType === 'gift'),
            deductPromoStock: !!item.deductPromoStock,
            promoBucket: item.promoBucket,
          }),
        });
        touchedProductIds.add(item.productId);

        saleLogRows.push({
          productId: item.productId,
          productCode: item.productCode || '',
          productName: item.productName || '',
          branchId: order.branchId,
          branchName: branch?.name || '',
          transactionType: 'SALE',
          refCode: invoice.code,
          refType: 'invoice',
          refId: invoice.id,
          quantity: -Number(item.quantity),
          costPrice: invSnapshot ? Number(invSnapshot.cost) : 0,
          transactionPrice: Number(item.price),
          partnerId: order.customerId || null,
          partnerName: order.customer?.name || null,
          ...buildInventoryLogBase(fromOrderLogActor),
        });

        // Sổ cái loại tồn khi xuất HĐ từ đơn hàng.
        await this.writeSaleConditionLog(tx, {
          item,
          branchId: order.branchId,
          branchName: branch?.name || '',
          invoiceCode: invoice.code,
          invoiceId: invoice.id,
          transactionDate: invoice.purchaseDate,
          costPrice: invSnapshot ? Number(invSnapshot.cost) : 0,
        });
      }
      if (saleLogRows.length > 0) {
        await tx.inventoryLog.createMany({ data: saleLogRows });
      }

      // Ghi log KM + tăng usageCount (HĐ "tiếp quản" tracking từ order).
      // Trước tiên revert order log cùng KM (tránh double-count khi đơn đã có KM).
      if (promoLogs.length > 0) {
        const promoIds = promoLogs.map((l) => l.promotionId);
        const orderLogs = await tx.invoicePromotionLog.findMany({
          where: {
            orderId: order.id,
            status: 'applied',
            promotionId: { in: promoIds },
          },
          select: { id: true, promotionId: true },
        });
        if (orderLogs.length > 0) {
          for (const lg of orderLogs) {
            await tx.promotion.updateMany({
              where: { id: lg.promotionId },
              data: { usageCount: { decrement: 1 } },
            });
          }
          await tx.invoicePromotionLog.updateMany({
            where: { id: { in: orderLogs.map((l) => l.id) } },
            data: { status: 'reverted' },
          });
        }
        await tx.invoicePromotionLog.createMany({
          data: promoLogs.map((l) => ({ ...l, invoiceId: invoice.id })),
        });
        await tx.promotion.updateMany({
          where: { id: { in: promoIds } },
          data: { usageCount: { increment: 1 } },
        });
      }

      await recalcOnHandForPairs(
        tx,
        effectiveItems.map((i) => ({
          productId: i.productId,
          branchId: order.branchId,
        })),
      );

      // Recalc cache bucket từ sổ cái cho mọi sản phẩm vừa xuất HĐ từ đơn.
      await recalcConditionBucketsForPairs(
        tx,
        effectiveItems.map((i) => ({
          productId: i.productId,
          branchId: order.branchId,
        })),
      );

      const allInvoicedQty: Record<number, number> = {};
      const updatedInvoices = await tx.invoice.findMany({
        where: { orderId: order.id, status: { not: INVOICE_STATUS.CANCELLED } },
        include: { details: true },
      });
      updatedInvoices.forEach((inv) => {
        inv.details.forEach((d) => {
          if (d.productId != null) {
            allInvoicedQty[d.productId] =
              (allInvoicedQty[d.productId] || 0) + Number(d.quantity);
          }
        });
      });

      await this.ordersService['updateOrderStatusByInvoices'](
        order.id,
        tx,
        dto.forceComplete ?? false,
      );

      if (order.customerId) {
        await this.updateCustomerTotals(order.customerId, tx);

        const targetDebtCustomerId = order.customerId;
        const updatedCustomer = targetDebtCustomerId
          ? await tx.customer.findUnique({
              where: { id: targetDebtCustomerId },
              select: { totalDebt: true },
            })
          : null;

        const finalCustomerDebtSnapshot = updatedCustomer
          ? Number(updatedCustomer.totalDebt)
          : null;

        await tx.invoice.update({
          where: { id: invoice.id },
          data: {
            customerDebtSnapshot: finalCustomerDebtSnapshot,
          },
        });

        if (cashFlowIdsToUpdate.length > 0) {
          await tx.cashFlow.updateMany({
            where: {
              id: { in: cashFlowIdsToUpdate },
            },
            data: {
              customerDebtSnapshot: finalCustomerDebtSnapshot,
            },
          });
        }
      }

      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      await this.auditLogsService.create({
        actionType: 'POST',
        actionCode: 'INVOICE_CREATE',
        entityType: 'invoices',
        entityId: invoice.id.toString(),
        entityCode: invoice.code,
        category: getCategoryFromActionCode('INVOICE_CREATE'),
        severity: getSeverityFromActionCode('INVOICE_CREATE'),
        snapshot: this.buildInvoiceSnapshot(
          invoiceData,
          order,
          soldByName,
          createdByName,
        ),
        message: renderAuditMessage('INVOICE_CREATE', {
          invoiceCode: invoice.code,
          orderCode: order.code,
          customerName: invoice.customer?.name || 'N/A',
        }),
        messageTemplate: 'INVOICE_CREATE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: invoice.branchId || undefined,
      });

      await this.metaPurchaseOutbox.enqueuePurchase(tx, {
        id: invoice.id,
        code: invoice.code,
        createdAt: invoice.createdAt,
        grandTotal: Number(invoice.grandTotal),
        customer: invoice.customerId
          ? await tx.customer.findUnique({
              where: { id: invoice.customerId },
              select: {
                id: true,
                email: true,
                phone: true,
                contactNumber: true,
              },
            })
          : null,
        details: invoice.details.map((d: any) => ({
          productId: (d as any).productId,
          productCode: (d as any).productCode,
          productName: (d as any).productName,
          quantity: Number((d as any).quantity),
          price: Number((d as any).price),
          totalPrice: Number((d as any).totalPrice),
          isGift: (d as any).isGift,
          lineType: (d as any).lineType,
        })),
      });

      const ttCustomer2 = invoice.customerId
        ? await tx.customer.findUnique({
            where: { id: invoice.customerId },
            select: { id: true, phone: true, contactNumber: true },
          })
        : null;
      await this.tiktokOutbox.enqueuePurchase(tx, {
        id: invoice.id,
        code: invoice.code,
        createdAt: invoice.createdAt,
        grandTotal: Number(invoice.grandTotal),
        customer: ttCustomer2,
        details: invoice.details.map((d: any) => ({
          productCode: (d as any).productCode,
          quantity: Number((d as any).quantity),
          price: Number((d as any).price),
          totalPrice: Number((d as any).totalPrice),
        })),
      });

      return tx.invoice.findUnique({
        where: { id: invoice.id },
        include: {
          details: true,
          payments: true,
          delivery: true,
          customer: true,
          branch: true,
          soldBy: { select: USER_PUBLIC_SELECT },
          order: { select: { code: true } },
        },
      });
    }, INVOICE_TX_OPTIONS);

    // Sau commit: báo client đơn hàng đã đổi trạng thái (ra 1 phần / hoàn thành).
    this.realtime?.emitOrderChanged({
      orderId,
      branchId: created?.branchId,
    });
    if (created) {
      this.invoiceQtyNotifier?.notifyAsync(created.id, {
        action: 'create',
        actorId: userId,
      });
    }
    return created;
  }

  /**
   * B3 — Xuất hóa đơn từ phiếu ký gửi. Mirror createFromOrder NHƯNG:
   *   - KHÔNG trừ kho / KHÔNG ghi inventoryLog SALE (kho đã trừ ở B2 - PACKED).
   *   - Set invoice.consignmentId; lúc này mới phát sinh công nợ khách
   *     (recalcCustomerDebt cộng theo bảng invoices).
   *   - Hỗ trợ xuất nhiều hóa đơn (xuất từng phần): số đã xuất derive từ các
   *     hóa đơn con; sau khi tạo gọi updateConsignmentStatusByInvoices() để
   *     chuyển phiếu sang "Ký gửi một phần" / "Hoàn thành".
   */
  async createFromConsignment(
    consignmentId: number,
    dto: CreateInvoiceFromConsignmentDto,
    userId: number,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM consignments WHERE id = ${consignmentId} FOR UPDATE`;
      const consignment = await tx.consignment.findUnique({
        where: { id: consignmentId },
        include: {
          items: true,
          invoices: {
            where: { status: { not: INVOICE_STATUS.CANCELLED } },
            include: { details: true },
          },
          customer: {
            select: {
              id: true,
              name: true,
              contactNumber: true,
              totalDebt: true,
              debtPolicy: {
                select: {
                  debtForm: true,
                  hasCreditLimit: true,
                  hasTermDays: true,
                  isActive: true,
                  requireFullPaymentForInvoice: true,
                },
              },
              addresses: {
                where: { isDefault: true },
                take: 1,
                select: { address: true },
              },
            },
          },
        },
      });

      if (!consignment)
        throw new NotFoundException('Không tìm thấy phiếu ký gửi');
      if (consignment.status === CONSIGNMENT_STATUS.CANCELLED) {
        throw new BadRequestException(
          'Không thể xuất hóa đơn từ phiếu ký gửi đã hủy',
        );
      }
      if (consignment.status === CONSIGNMENT_STATUS.COMPLETED) {
        throw new BadRequestException('Phiếu ký gửi đã hoàn thành');
      }
      // Phải đã giao hàng (đã trừ kho ở B2) mới được xuất hóa đơn.
      if (consignment.status < CONSIGNMENT_STATUS.DELIVERED) {
        throw new BadRequestException(
          'Phiếu chưa giao hàng (chưa xử lý kho) — không thể xuất hóa đơn',
        );
      }
      if (!consignment.branchId) {
        throw new BadRequestException('Phiếu không có thông tin chi nhánh');
      }

      await assertCanCreateInvoiceForCustomer(tx, consignment.customerId);

      // Số đã xuất hóa đơn theo product (derive từ các hóa đơn con).
      const invoicedQuantities: Record<number, number> = {};
      consignment.invoices.forEach((inv) => {
        inv.details.forEach((d) => {
          if (d.productId != null) {
            invoicedQuantities[d.productId] =
              (invoicedQuantities[d.productId] || 0) + Number(d.quantity);
          }
        });
      });

      // Số đã hoàn về kho theo product (consignmentReturn đã nhận hàng = 2).
      // Phần này cũng làm giảm "ký gửi còn lại" giống xuất hóa đơn.
      const receivedReturns = await tx.consignmentReturn.findMany({
        where: { consignmentId, status: 2 },
        include: { details: true },
      });
      const returnedQuantities: Record<number, number> = {};
      receivedReturns.forEach((ro: any) => {
        ro.details.forEach((d: any) => {
          if (d.productId != null) {
            returnedQuantities[d.productId] =
              (returnedQuantities[d.productId] || 0) +
              Number(d.returnQuantity || 0);
          }
        });
      });

      const remainingItems = consignment.items
        .map((item) => {
          const invoiced = invoicedQuantities[item.productId] || 0;
          const returned = returnedQuantities[item.productId] || 0;
          const remaining = Number(item.quantity) - invoiced - returned;
          return { ...item, remainingQuantity: remaining };
        })
        .filter((item) => item.remainingQuantity > 0);

      if (remainingItems.length === 0) {
        throw new BadRequestException(
          'Tất cả sản phẩm trong phiếu ký gửi đã được xuất hóa đơn',
        );
      }

      // Chặn xuất vượt phần còn lại (FE gửi quantity tùy ý qua dto.items).
      if (dto.items && dto.items.length > 0) {
        const remainingByProduct: Record<number, number> = {};
        remainingItems.forEach((item) => {
          remainingByProduct[item.productId] = item.remainingQuantity;
        });
        for (const reqItem of dto.items) {
          const allowed = remainingByProduct[reqItem.productId] ?? 0;
          if (Number(reqItem.quantity) > allowed) {
            throw new BadRequestException(
              `Số lượng xuất hóa đơn (${reqItem.quantity}) vượt quá số còn lại (${allowed}) của sản phẩm ${reqItem.productCode || reqItem.productId}`,
            );
          }
        }
      }

      const usedDiscount = consignment.invoices.reduce(
        (sum, inv) => sum + Number(inv.discount),
        0,
      );
      const remainingDiscount = Number(consignment.discount) - usedDiscount;
      const discountForThisInvoice =
        remainingDiscount > 0 ? remainingDiscount : 0;

      const code = await this.generateSafeInvoiceCode(tx, 'HDKG');
      const isFirstInvoice = consignment.invoices.length === 0;

      const additionalPayment = Number(dto.additionalPayment || 0);
      const totalPaid = additionalPayment;

      const itemsToInvoice =
        dto.items && dto.items.length > 0
          ? dto.items
          : remainingItems.map((item) => ({
              productId: item.productId,
              productCode: item.productCode,
              productName: item.productName,
              quantity: item.remainingQuantity,
              quantityUnit: 'base',
              conversionValueSnapshot: 1,
              price: Number(item.price),
              discount: Number(item.discount),
              discountRatio: Number(item.discountRatio),
              totalPrice:
                (Number(item.price) - Number(item.discount)) *
                item.remainingQuantity,
              note: item.note,
              conditionType: 'normal',
              lineVatRate: (item as any).lineVatRate ?? null, // giữ NULL = dòng cũ
            }));

      const totalAmount = roundMoney(
        itemsToInvoice.reduce((sum, item) => sum + item.totalPrice, 0),
      );
      const shippingFee = this.allocateSourceShippingFee(
        consignment.shippingFee,
        consignment.invoices,
        dto.shippingFee,
      );
      const grandTotal = roundMoney(
        totalAmount - discountForThisInvoice + shippingFee,
      );
      const debtAmount = roundMoney(grandTotal - totalPaid);

      const consignmentPaymentMethod = dto.paymentNoteType || dto.paymentType;

      this.assertCustomerInvoiceCanBeCreated({
        policy: consignment.customer?.debtPolicy,
        paidAmount: totalPaid,
        grandTotal,
        currentCustomerDebt: Number(consignment.customer?.totalDebt || 0),
        mode: 'invoice',
        paymentMethod: consignmentPaymentMethod,
      });

      // Hàng đã giao ở B2 → hóa đơn ký gửi tạo ở DELIVERED (đã giao).
      const status = INVOICE_STATUS.DELIVERED;

      const invoice = await tx.invoice.create({
        data: {
          // Kế thừa lựa chọn giao hàng của phiếu ký gửi
          deliveryMode: consignment.deliveryMode,
          deliveryCarrierId: consignment.deliveryCarrierId,
          code,
          consignmentId: consignment.id,
          customerId: consignment.customerId,
          parentCustomerId: consignment.customerId,
          branchId: consignment.branchId,
          soldById: dto.soldById ?? consignment.soldById,
          saleChannelId: consignment.saleChannelId,
          priceBookId: consignment.priceBookId,
          priceBookName: consignment.priceBookName,
          purchaseDate: new Date(),
          totalAmount,
          discount: discountForThisInvoice,
          discountRatio: 0,
          shippingFee,
          grandTotal,
          paidAmount: totalPaid,
          debtAmount,
          status,
          statusValue: getStatusLabel(status),
          description: consignment.description,
          createdBy: userId,
          customerDebtSnapshot: null,
          details: {
            create: itemsToInvoice.map((item) => ({
              productId: item.productId,
              productCode: item.productCode,
              productName: item.productName,
              quantity: item.quantity,
              quantityUnit: item.quantityUnit === 'carton' ? 'carton' : 'base',
              conversionValueSnapshot:
                Number(item.conversionValueSnapshot) > 0
                  ? Number(item.conversionValueSnapshot)
                  : 1,
              price: item.price,
              discount: item.discount,
              discountRatio: item.discountRatio,
              totalPrice: item.totalPrice,
              lineVatRate:
                item.lineVatRate == null ? null : Number(item.lineVatRate),
              note: item.note,
              conditionType: item.conditionType || 'normal',
              soldExpiryDate: item.soldExpiryDate
                ? new Date(item.soldExpiryDate)
                : null,
            })),
          },
        },
        include: {
          details: true,
          payments: true,
          customer: {
            include: {
              addresses: {
                where: { isDefault: true },
                take: 1,
                select: { address: true },
              },
            },
          },
          priceBook: true,
        },
      });

      const cashFlowIdsToUpdate: number[] = [];

      if (dto.payments && dto.payments.length > 0) {
        for (const payment of dto.payments) {
          const seq = await tx.invoicePayment.count({
            where: { invoiceId: invoice.id },
          });
          const paymentCode = `TT${invoice.code}-${seq + 1}`;

          const cashFlow = await tx.cashFlow.create({
            data: {
              code: paymentCode,
              branchId: invoice.branchId || 1,
              cashFlowGroupId: 3,
              isReceipt: true,
              amount: payment.amount,
              transDate: new Date(),
              method: payment.method || 'cash',
              accountId: null,
              partnerType: 'C',
              partnerId: invoice.customerId,
              partnerName: invoice.customer?.name,
              contactNumber: invoice.customer?.contactNumber,
              address: invoice.customer?.addresses?.[0]?.address || null,
              description: `Thu tiền thanh toán khi xuất hóa đơn ký gửi ${invoice.code}`,
              status: 0,
              statusValue: 'Đã thanh toán',
              createdBy: userId,
              usedForFinancialReporting: 1,
              customerDebtSnapshot: null,
            },
          });

          cashFlowIdsToUpdate.push(cashFlow.id);

          await tx.invoicePayment.create({
            data: {
              code: paymentCode,
              invoiceId: invoice.id,
              amount: payment.amount,
              paymentDate: new Date(),
              paymentMethod: payment.method,
              description: `Thanh toán khi xuất hóa đơn ký gửi ${invoice.code}`,
              status: 1,
              cashFlowId: cashFlow.id,
            },
          });
        }
      }

      // KHÔNG trừ kho ở đây — kho đã trừ tại B2 (CONSIGNMENT_OUT).

      // Cập nhật trạng thái phiếu ký gửi theo các hóa đơn (một phần / hoàn thành).
      await this.consignmentsService.updateConsignmentStatusByInvoices(
        consignment.id,
        tx,
      );

      // Lúc này MỚI tính công nợ khách (recalcCustomerDebt cộng theo invoices).
      if (consignment.customerId) {
        await this.updateCustomerTotals(consignment.customerId, tx);

        const updatedCustomer = await tx.customer.findUnique({
          where: { id: consignment.customerId },
          select: { totalDebt: true },
        });
        const finalCustomerDebtSnapshot = updatedCustomer
          ? Number(updatedCustomer.totalDebt)
          : null;

        await tx.invoice.update({
          where: { id: invoice.id },
          data: { customerDebtSnapshot: finalCustomerDebtSnapshot },
        });

        if (cashFlowIdsToUpdate.length > 0) {
          await tx.cashFlow.updateMany({
            where: { id: { in: cashFlowIdsToUpdate } },
            data: { customerDebtSnapshot: finalCustomerDebtSnapshot },
          });
        }
      }

      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      await this.auditLogsService.create({
        actionType: 'POST',
        actionCode: 'INVOICE_CREATE',
        entityType: 'invoices',
        entityId: invoice.id.toString(),
        entityCode: invoice.code,
        category: getCategoryFromActionCode('INVOICE_CREATE'),
        severity: getSeverityFromActionCode('INVOICE_CREATE'),
        // Bổ sung snapshot (trước đây nhánh createFromConsignment không có
        // snapshot → không truy vết được items đã xuất hóa đơn từ ký gửi).
        snapshot: this.buildInvoiceSnapshot(invoice),
        message: renderAuditMessage('INVOICE_CREATE', {
          invoiceCode: invoice.code,
          orderCode: consignment.code,
          customerName: invoice.customer?.name || 'N/A',
        }),
        messageTemplate: 'INVOICE_CREATE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: invoice.branchId || undefined,
      });

      await this.metaPurchaseOutbox.enqueuePurchase(tx, {
        id: invoice.id,
        code: invoice.code,
        createdAt: invoice.createdAt,
        grandTotal: Number(invoice.grandTotal),
        customer: invoice.customerId
          ? await tx.customer.findUnique({
              where: { id: invoice.customerId },
              select: {
                id: true,
                email: true,
                phone: true,
                contactNumber: true,
              },
            })
          : null,
        details: invoice.details.map((d: any) => ({
          productId: (d as any).productId,
          productCode: (d as any).productCode,
          productName: (d as any).productName,
          quantity: Number((d as any).quantity),
          price: Number((d as any).price),
          totalPrice: Number((d as any).totalPrice),
          isGift: (d as any).isGift,
          lineType: (d as any).lineType,
        })),
      });

      const ttCustomer3 = invoice.customerId
        ? await tx.customer.findUnique({
            where: { id: invoice.customerId },
            select: { id: true, phone: true, contactNumber: true },
          })
        : null;
      await this.tiktokOutbox.enqueuePurchase(tx, {
        id: invoice.id,
        code: invoice.code,
        createdAt: invoice.createdAt,
        grandTotal: Number(invoice.grandTotal),
        customer: ttCustomer3,
        details: invoice.details.map((d: any) => ({
          productCode: (d as any).productCode,
          quantity: Number((d as any).quantity),
          price: Number((d as any).price),
          totalPrice: Number((d as any).totalPrice),
        })),
      });

      return tx.invoice.findUnique({
        where: { id: invoice.id },
        include: {
          details: true,
          payments: true,
          customer: true,
          branch: true,
          soldBy: { select: USER_PUBLIC_SELECT },
          consignment: { select: { code: true } },
        },
      });
    }, INVOICE_TX_OPTIONS);
  }

  /**
   * Quyết định việc SỬA hóa đơn có cần tạo phiên bản mới (mã có hậu tố .xx) hay không.
   *
   * Trả về true (→ hủy HĐ cũ + clone HĐ .xx) khi có BẤT KỲ thay đổi nào sau:
   *   - Dòng sản phẩm: thêm/bớt SP, đổi số lượng, đổi giá bán, đổi giảm giá trên SP,
   *     đổi tỉ lệ giảm giá trên SP, đổi tình trạng hàng (conditionType).
   *   - Giảm giá toàn hóa đơn (discountAmount) hoặc tỉ lệ giảm giá hóa đơn (discountRatio).
   *   - Đổi bảng giá (priceBook A → B, hoặc về "bảng giá chung").
   *
   * KHÔNG xét: ghi chú hóa đơn (description) và ghi chú bưu tá (delivery.noteForDriver)
   * → các thay đổi này được cập nhật tại chỗ ở nhánh dưới, không tạo .xx, không đụng CTN.
   *
   * Mỗi điều kiện chỉ so sánh khi DTO chủ động gửi field tương ứng (!== undefined),
   * tránh false-positive với các flow patch nhỏ.
   */
  private hasVersionableChanges(
    currentInvoice: any,
    dto: UpdateInvoiceDto,
  ): boolean {
    // (1) Bảng giá: chuẩn hóa dto.priceBookId (>0 → id, 0 → null) rồi so với giá trị đã chốt.
    if (dto.priceBookId !== undefined && dto.priceBookId !== null) {
      const normalizedPriceBookId =
        dto.priceBookId > 0 ? dto.priceBookId : null;
      if (normalizedPriceBookId !== (currentInvoice.priceBookId ?? null)) {
        return true;
      }
    }

    // (2) Giảm giá toàn hóa đơn (tiền).
    if (
      dto.discountAmount !== undefined &&
      Number(dto.discountAmount) !== Number(currentInvoice.discount)
    ) {
      return true;
    }

    // (3) Tỉ lệ giảm giá toàn hóa đơn.
    if (
      dto.discountRatio !== undefined &&
      Number(dto.discountRatio) !== Number(currentInvoice.discountRatio)
    ) {
      return true;
    }

    // (4) Dòng sản phẩm — so khớp đa tập chữ ký từng dòng.
    if (dto.items !== undefined) {
      const oldDetails = currentInvoice.details || [];
      if (oldDetails.length !== dto.items.length) return true;

      const buildSignature = (item: any): string =>
        [
          item.productId,
          item.conditionType || 'normal',
          Number(item.quantity),
          Number(item.price),
          Number(item.discount) || 0,
          Number(item.discountRatio) || 0,
        ].join('|');

      const oldSignatures = oldDetails.map(buildSignature).sort();
      const newSignatures = dto.items.map(buildSignature).sort();

      for (let i = 0; i < oldSignatures.length; i++) {
        if (oldSignatures[i] !== newSignatures[i]) return true;
      }
    }

    return false;
  }

  private allocateSourceShippingFee(
    sourceShippingFee: unknown,
    priorInvoices: Array<{ shippingFee?: unknown; status?: number }>,
    requestedShippingFee?: number,
  ): number {
    const allocated = priorInvoices
      .filter((invoice) => invoice.status !== INVOICE_STATUS.CANCELLED)
      .reduce((sum, invoice) => sum + Number(invoice.shippingFee || 0), 0);
    const remaining = Math.max(Number(sourceShippingFee || 0) - allocated, 0);

    if (requestedShippingFee === undefined) return remaining;
    if (requestedShippingFee > remaining + POS_PAYMENT_EPSILON) {
      throw new BadRequestException(
        `Phí giao hàng phân bổ không được vượt quá ${remaining}`,
      );
    }
    return Math.min(requestedShippingFee, remaining);
  }

  private async generateInvoiceCodeWithSuffix(
    baseCode: string,
    tx: any,
  ): Promise<string> {
    const basePart = baseCode.match(/^(HD\d{6})/)?.[1] || baseCode;

    const existingVersions = await tx.invoice.findMany({
      where: {
        code: { startsWith: basePart },
      },
      select: { code: true },
    });

    const suffixes = existingVersions
      .map((inv) => {
        const match = inv.code.match(/\.(\d+)$/);
        return match ? parseInt(match[1]) : 0;
      })
      .filter((s) => s > 0);

    const nextSuffix = suffixes.length > 0 ? Math.max(...suffixes) + 1 : 1;
    return `${basePart}.${String(nextSuffix).padStart(2, '0')}`;
  }

  /**
   * Mã hóa đơn kế tiếp = `<prefix>` + 6 số (HD000123, HDKG000045). Phải gọi
   * trong $transaction.
   *
   * Khóa advisory theo transaction (mỗi prefix 1 khóa, giống
   * orders.generateCode): 2 lần lưu cùng lúc sinh mã lần lượt thay vì cùng ra
   * 1 mã (code @unique → lần sau lỗi 409, cả giao dịch bị hủy). Khóa giữ tới
   * commit/rollback nên lần sau chỉ đọc số lớn nhất SAU khi lần trước đã ghi.
   *
   * Số lớn nhất lấy bằng 1 truy vấn SQL (trước đây tải mọi mã HD… về rồi sort
   * trong JS). Chỉ tính mã đúng dạng `<prefix>` + 6 số: bỏ HD000123.01, và bỏ
   * HDKG… khi prefix = HD. Số lớn nhất + 1 chắc chắn chưa có nên không cần
   * kiểm tra trùng lại.
   */
  private async generateSafeInvoiceCode(
    tx: any,
    prefix = 'HD',
  ): Promise<string> {
    const lockKey = `invoices.generateCode:${prefix}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}::text))`;

    const pattern = `^${prefix}([0-9]{6})$`;
    const rows: Array<{ maxNumber: number | null }> = await tx.$queryRaw`
      SELECT max(substring(code from ${pattern}::text)::int) AS "maxNumber"
      FROM invoices
      WHERE code LIKE ${`${prefix}%`}::text
    `;
    const nextNumber = Number(rows[0]?.maxNumber ?? 0) + 1;
    return `${prefix}${String(nextNumber).padStart(6, '0')}`;
  }

  async findUnpaidByPartner(partnerId: number, partnerType: string) {
    if (partnerType !== 'C' && partnerType !== 'S') {
      return { data: [] };
    }

    const where: any = {
      status: {
        notIn: [INVOICE_STATUS.CANCELLED],
      },
      debtAmount: {
        gt: 0,
      },
    };

    if (partnerType === 'C') {
      where.customerId = partnerId;
    } else {
      return { data: [] };
    }

    const invoices = await this.prisma.invoice.findMany({
      where,
      select: {
        id: true,
        code: true,
        purchaseDate: true,
        grandTotal: true,
        paidAmount: true,
        debtAmount: true,
        status: true,
        statusValue: true,
      },
      orderBy: {
        purchaseDate: 'desc',
      },
    });

    return { data: invoices };
  }

  async getPaymentHistory(invoiceId: number) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: { orderId: true },
    });

    const payments = await this.prisma.invoicePayment.findMany({
      where: { invoiceId },
      include: { cashFlow: true },
      orderBy: { createdAt: 'asc' },
    });

    let orderPayments: any[] = [];
    if (invoice?.orderId) {
      orderPayments = await this.prisma.orderPayment.findMany({
        where: { orderId: invoice.orderId },
        select: {
          id: true,
          code: true,
          amount: true,
          paymentDate: true,
          paymentMethod: true,
        },
        orderBy: { createdAt: 'asc' },
      });
    }

    const enriched = payments.map((p) => {
      if (!p.code.startsWith('TTTUHD')) return p;

      const matched = orderPayments.find(
        (op) =>
          Number(op.amount) === Number(p.amount) &&
          new Date(op.paymentDate).getTime() ===
            new Date(p.paymentDate).getTime(),
      );

      return {
        ...p,
        sourceOrderPaymentCode: matched?.code ?? null,
      };
    });

    // [NEW] Lấy CTN (cấn trừ nợ) gắn với hóa đơn, normalize sang shape giống invoicePayment
    const ctns = await this.prisma.returnOrder.findMany({
      where: {
        invoiceId,
        refundType: 'manual_offset',
        status: { in: [4, 5] },
      },
      select: {
        id: true,
        code: true,
        refundAmount: true,
        refundConfirmedAt: true,
        createdAt: true,
        status: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    const ctnRows = ctns.map((c) => ({
      id: -c.id, // negative để không trùng id với invoicePayment
      code: c.code,
      invoiceId,
      amount: c.refundAmount,
      paymentDate: c.refundConfirmedAt || c.createdAt,
      createdAt: c.createdAt,
      paymentMethod: null,
      status: c.status === 5 ? 2 : 1, // map: 4→1 (active), 5→2 (cancelled) để FE dùng cùng convention
      cashFlow: null,
      isCTN: true,
    }));

    return [...enriched, ...ctnRows].sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
  }

  async findForReturnOrder(query: {
    search?: string;
    branchId?: number;
    limit?: number;
  }) {
    const { search, branchId, limit = 20 } = query;

    const where: any = {
      status: {
        in: [
          INVOICE_STATUS.COMPLETED,
          INVOICE_STATUS.PROCESSING,
          INVOICE_STATUS.PACKED,
          INVOICE_STATUS.LOADING,
          INVOICE_STATUS.DELIVERED,
        ],
      },
    };

    if (branchId) where.branchId = branchId;
    if (search && search.trim()) {
      const term = search.trim();
      const matchedIds = await searchCustomerIds(this.prisma, term);
      where.OR = [
        { code: { contains: term, mode: 'insensitive' } },
        { customerId: { in: matchedIds.length > 0 ? matchedIds : [-1] } },
      ];
    }

    const invoices = await this.prisma.invoice.findMany({
      where,
      include: {
        details: true,
        customer: { select: { id: true, name: true, code: true } },
        soldBy: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    if (invoices.length === 0) return [];

    const invoiceIds = invoices.map((inv) => inv.id);

    // ── Lấy tất cả phiếu trả hàng (trừ đã hủy) liên quan đến các hóa đơn này
    const existingReturns = await this.prisma.returnOrder.findMany({
      where: {
        status: { notIn: [5] }, // 5 = CANCELLED
        details: {
          some: { invoiceId: { in: invoiceIds } },
        },
      },
      select: {
        status: true,
        details: {
          where: { invoiceId: { in: invoiceIds } },
          select: {
            invoiceId: true,
            invoiceDetailId: true,
            productId: true,
            requestQuantity: true,
            confirmedQuantity: true,
          },
        },
      },
    });

    // ── Status đã nhập kho (bước 2 trở lên): dùng confirmedQuantity (số thực tế nhập)
    // ── Status chưa nhập kho (bước 1, draft):  dùng requestQuantity (để block double-submit)
    const CONFIRMED_STATUSES = new Set([2, 3, 4]); // STOCK_RECEIVED, REFUND_REQUESTED, COMPLETED

    // Gom số đã trả theo 2 cấp:
    //  - byDetail: phiếu MỚI (có invoiceDetailId) → trừ chính xác vào dòng gốc
    //  - byProduct: phiếu CŨ (chưa có invoiceDetailId) → phân bổ tuần tự
    const returnedByDetail: Record<number, number> = {};
    const returnedMap: Record<string, number> = {};
    existingReturns.forEach((ro) => {
      const useConfirmed = CONFIRMED_STATUSES.has(ro.status);
      ro.details.forEach((d) => {
        const qty = useConfirmed
          ? Number(d.confirmedQuantity ?? 0)
          : Number(d.requestQuantity ?? 0);

        if (d.invoiceDetailId) {
          returnedByDetail[d.invoiceDetailId] =
            (returnedByDetail[d.invoiceDetailId] || 0) + qty;
        } else {
          const key = `${d.invoiceId}-${d.productId}`;
          returnedMap[key] = (returnedMap[key] || 0) + qty;
        }
      });
    });

    return invoices
      .map((inv) => {
        // Hóa đơn có thể có NHIỀU dòng cùng productId (khác lô / giá / hàng
        // tặng). Phiếu trả CŨ chỉ biết productId nên phải PHÂN BỔ TUẦN TỰ,
        // tránh trừ trùng; phiếu MỚI trừ chính xác vào dòng qua invoiceDetailId.
        const remainingPool: Record<string, number> = {};

        const mappedDetails = inv.details
          .map((d) => {
            const key = `${inv.id}-${d.productId}`;
            if (remainingPool[key] === undefined) {
              remainingPool[key] = returnedMap[key] || 0;
            }
            const lineQty = Number(d.quantity);

            // (1) Trừ chính xác phần đã trả gắn đúng dòng này
            const exact = returnedByDetail[d.id] || 0;
            const afterExact = Math.max(0, lineQty - exact);

            // (2) Phần còn lại từ phiếu cũ (không rõ dòng) — phân bổ tuần tự
            const legacy = Math.min(remainingPool[key], afterExact);
            remainingPool[key] -= legacy;

            const consumed = Math.min(lineQty, exact + legacy);

            return {
              ...d,
              alreadyReturned: consumed,
              remainingQuantity: lineQty - consumed,
            };
          })
          .filter((d) => d.remainingQuantity > 0);

        return {
          ...inv,
          details: mappedDetails,
        };
      })
      .filter((inv) => inv.details.length > 0);
  }

  // ── Lấy hóa đơn cho luồng báo đơn (giao hàng / đóng hàng / loading)
  // Trả minimal data: id, code, customer.name, grandTotal, branchId
  // Dùng cho dropdown chọn invoice ở form báo đơn — không cần invoices:view
  async findForPacking(query: {
    branchId?: number;
    pageSize?: number;
    search?: string;
    excludeDelivered?: boolean;
    packingType?: 'giao-hang' | 'dong-hang' | 'loading';
  }) {
    const {
      branchId,
      pageSize = 100,
      search,
      excludeDelivered,
      packingType,
    } = query;
    const take = Math.min(Math.max(pageSize, 1), 200);

    const where: any = {};
    if (branchId) where.branchId = branchId;

    // Hóa đơn đã hủy không được báo đơn. Loading và đóng hàng còn loại
    // hóa đơn đã giao hoặc đã hoàn thành.
    const excludedStatuses: number[] = [INVOICE_STATUS.CANCELLED];
    if (excludeDelivered) {
      excludedStatuses.push(INVOICE_STATUS.DELIVERED, INVOICE_STATUS.COMPLETED);
    }
    where.status = { notIn: excludedStatuses };

    const keyword = search?.trim();
    if (keyword) {
      const matchedIds = await searchCustomerIds(this.prisma, keyword);
      where.OR = [
        { code: { contains: keyword } },
        { customerId: { in: matchedIds.length > 0 ? matchedIds : [-1] } },
      ];
    }

    const data = await this.prisma.invoice.findMany({
      where,
      select: {
        id: true,
        code: true,
        branchId: true,
        grandTotal: true,
        purchaseDate: true,
        customer: { select: { id: true, name: true } },
        // Giao tới chành → hiện chành khi chọn chứng từ báo đơn / loading
        deliveryMode: true,
        deliveryCarrier: { select: CARRIER_BRIEF_SELECT },
        paymentNotes: LATEST_PAYMENT_NOTE,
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
      orderBy: { createdAt: 'desc' },
      take,
    });

    const packingCountByInvoiceId = new Map<number, number>();
    if (packingType && data.length > 0) {
      const invoiceIds = data.map((invoice) => invoice.id);
      const rows =
        packingType === 'giao-hang'
          ? await this.prisma.packingSlipInvoice.groupBy({
              by: ['invoiceId'],
              where: {
                invoiceId: { in: invoiceIds },
              },
              _count: { invoiceId: true },
            })
          : packingType === 'dong-hang'
            ? await this.prisma.packingHangInvoice.groupBy({
                by: ['invoiceId'],
                where: {
                  invoiceId: { in: invoiceIds },
                },
                _count: { invoiceId: true },
              })
            : await this.prisma.packingLoadingInvoice.groupBy({
                by: ['invoiceId'],
                where: {
                  invoiceId: { in: invoiceIds },
                },
                _count: { invoiceId: true },
              });

      for (const row of rows) {
        if (row.invoiceId != null) {
          packingCountByInvoiceId.set(row.invoiceId, row._count.invoiceId);
        }
      }
    }

    // Trả cùng shape với findAll để frontend khỏi đổi nhiều
    return {
      data: data.map((invoice) => ({
        ...invoice,
        ...mapColdCargoInvoice(invoice),
        ...(packingType
          ? { packingCount: packingCountByInvoiceId.get(invoice.id) ?? 0 }
          : {}),
        paymentNote: latestPaymentNote(invoice.paymentNotes),
        paymentNotes: undefined,
        details: undefined,
      })),
      total: data.length,
      page: 1,
      limit: take,
    };
  }

  /**
   * Tổng quan giao hàng cho trang báo đơn:
   *  - stats: { total, delivered, pending } theo khoảng ngày + chi nhánh
   *  - data : danh sách hóa đơn CHƯA giao (có phân trang) để render bảng
   *
   * Định nghĩa trạng thái:
   *  - Giao thành công = DELIVERED(7) hoặc COMPLETED(1)
   *  - Chưa giao       = PROCESSING(3), PACKED(5), LOADING(6), FAILED_DELIVERY(4)
   *  - Tổng đơn        = mọi hóa đơn (trừ CANCELLED(2)) trong khoảng
   *
   * Khoảng thời gian:
   *  - Ưu tiên fromDate/toDate (lọc theo createdAt).
   *  - Nếu không có, fallback về `date` (1 ngày), mặc định hôm nay.
   */
  async findDeliveryOverview(query: {
    branchId?: number;
    date?: string;
    fromDate?: string;
    toDate?: string;
    search?: string;
    pageSize?: number;
    currentItem?: number;
    currentUser?: any;
  }) {
    const {
      branchId,
      date,
      fromDate,
      toDate,
      search,
      pageSize = 20,
      currentItem = 0,
      currentUser,
    } = query;
    const take = Math.min(Math.max(pageSize, 1), 100);

    // Xác định khoảng [start, end]. Ưu tiên fromDate/toDate, fallback `date`/hôm nay.
    const rangeStart = new Date(fromDate || toDate || date || new Date());
    rangeStart.setHours(0, 0, 0, 0);
    const rangeEnd = new Date(toDate || fromDate || date || new Date());
    rangeEnd.setHours(23, 59, 59, 999);

    const DELIVERED_STATUSES = [
      INVOICE_STATUS.DELIVERED,
      INVOICE_STATUS.COMPLETED,
    ];

    const baseWhere: any = {
      createdAt: { gte: rangeStart, lte: rangeEnd },
      status: { not: INVOICE_STATUS.CANCELLED },
    };
    if (branchId) baseWhere.branchId = branchId;

    // Danh sách hiển thị + ô "Chưa giao": CHỈ hóa đơn đang LOADING (lấy hàng).
    const listWhere: any = {
      ...baseWhere,
      status: INVOICE_STATUS.LOADING,
    };

    // Quyền: nếu bật canViewOnlyOwnLoadingInvoices → chỉ thấy hóa đơn nằm trong
    // phiếu loading mà chính user này là người loading (loadingById).
    if (currentUser?.canViewOnlyOwnLoadingInvoices && currentUser?.id) {
      listWhere.packingLoadings = {
        some: {
          packingLoading: {
            loadingById: currentUser.id,
            cancelledAt: null,
          },
        },
      };
    }

    const keyword = search?.trim();
    if (keyword) {
      const matchedIds = await searchCustomerIds(this.prisma, keyword);
      listWhere.OR = [
        { code: { contains: keyword } },
        { customerId: { in: matchedIds.length > 0 ? matchedIds : [-1] } },
      ];
    }

    const [total, delivered, pending, listTotal, data] = await Promise.all([
      this.prisma.invoice.count({ where: baseWhere }),
      this.prisma.invoice.count({
        where: { ...baseWhere, status: { in: DELIVERED_STATUSES } },
      }),
      // "Chưa giao" = số hóa đơn đang LOADING (khớp với danh sách hiển thị bên dưới)
      this.prisma.invoice.count({ where: listWhere }),
      this.prisma.invoice.count({ where: listWhere }),
      this.prisma.invoice.findMany({
        where: listWhere,
        select: {
          id: true,
          code: true,
          status: true,
          statusValue: true,
          branchId: true,
          grandTotal: true,
          createdAt: true,
          customer: { select: { id: true, name: true } },
          paymentNotes: LATEST_PAYMENT_NOTE,
        },
        orderBy: { createdAt: 'desc' },
        skip: currentItem,
        take,
      }),
    ]);

    return {
      stats: { total, delivered, pending },
      data: data.map(({ paymentNotes, ...invoice }) => ({
        ...invoice,
        paymentNote: latestPaymentNote(paymentNotes),
      })),
      total: listTotal,
    };
  }

  private buildProductChangesLog(
    oldDetails: any[],
    newItems: any[],
  ): {
    cancelLog: string;
    newLog: string;
  } {
    const oldMap = new Map(
      oldDetails.map((d) => [
        d.productId,
        {
          code: d.productCode,
          quantity: Number(d.quantity),
          price: Number(d.price),
        },
      ]),
    );

    const newMap = new Map(
      newItems.map((i) => [
        i.productId,
        {
          code: i.productCode,
          quantity: Number(i.quantity),
          price: Number(i.price),
        },
      ]),
    );

    const removed: string[] = [];
    const added: string[] = [];
    const changed: string[] = [];
    const unchanged: string[] = [];

    for (const [productId, oldData] of oldMap) {
      const newData = newMap.get(productId);
      if (!newData) {
        removed.push(
          `${oldData.code} : ${oldData.quantity}*${new Intl.NumberFormat('vi-VN').format(oldData.price)} (Đã xóa)`,
        );
      } else if (oldData.quantity !== newData.quantity) {
        changed.push(
          `${oldData.code} : ${oldData.quantity}*${new Intl.NumberFormat('vi-VN').format(oldData.price)} → ${newData.quantity}*${new Intl.NumberFormat('vi-VN').format(newData.price)}`,
        );
      } else {
        unchanged.push(
          `${oldData.code} : ${oldData.quantity}*${new Intl.NumberFormat('vi-VN').format(oldData.price)}`,
        );
      }
    }

    for (const [productId, newData] of newMap) {
      if (!oldMap.has(productId)) {
        added.push(
          `${newData.code} : ${newData.quantity}*${new Intl.NumberFormat('vi-VN').format(newData.price)} (Mới thêm)`,
        );
      }
    }

    const cancelParts: string[] = [];
    if (unchanged.length > 0) {
      cancelParts.push(...unchanged);
    }
    if (changed.length > 0) {
      cancelParts.push(...changed.map((c) => c.split(' → ')[0]));
    }
    if (removed.length > 0) {
      cancelParts.push(...removed);
    }

    const newParts: string[] = [];
    if (unchanged.length > 0) {
      newParts.push(...unchanged);
    }
    if (changed.length > 0) {
      newParts.push(...changed.map((c) => c.split(' → ')[1]));
    }
    if (added.length > 0) {
      newParts.push(...added);
    }

    let changesSummary = '\n\nThay đổi:';
    if (removed.length > 0) {
      changesSummary += `\n- Đã xóa: ${removed.length} sản phẩm\n  ${removed.join('\n  ')}`;
    }
    if (added.length > 0) {
      changesSummary += `\n- Mới thêm: ${added.length} sản phẩm\n  ${added.join('\n  ')}`;
    }
    if (changed.length > 0) {
      changesSummary += `\n- Thay đổi số lượng: ${changed.length} sản phẩm\n  ${changed.join('\n  ')}`;
    }

    return {
      cancelLog: cancelParts.join('\n- ') + changesSummary,
      newLog: newParts.join('\n- '),
    };
  }

  private calculateReturnSummary(
    returnOrders: any[],
    grandTotal: number,
    paidAmount: number,
  ) {
    let totalReturnAmount = 0;
    let totalCashRefund = 0;
    let totalDebtOffset = 0;

    // CHỈ XỬ LÝ ReturnOrder có code bắt đầu bằng 'TH' (phiếu trả hàng)
    // Không tính CTN (cấn trừ nợ từ modal thanh toán) vì đã được tính vào paidAmount
    for (const ro of returnOrders) {
      if (!ro.code || !ro.code.startsWith('TH')) continue;

      const refundAmount = Number(ro.refundAmount || 0);

      // Trả hàng: Tổng refundAmount từ các phiếu đã nhập kho (status 2/3/4),
      // loại trừ phiếu đã hủy (status 5)
      if (ro.status >= 2 && ro.status !== 5) {
        totalReturnAmount += refundAmount;
      }

      // Phiếu chi: refundedAmount từ phiếu với refundType = 'cash_refund' (status = 4)
      if (ro.status === 4 && ro.refundType === 'cash_refund') {
        totalCashRefund += Number(ro.refundedAmount || 0);
      }

      // Cấn trừ nợ: refundAmount từ phiếu với refundType = 'debt_offset' (status = 4)
      if (ro.status === 4 && ro.refundType === 'debt_offset') {
        totalDebtOffset += refundAmount;
      }
    }

    // Credit = phần trả hàng vượt quá khoản nợ ban đầu (tiền khách đã trả, được hoàn lại)
    // Với hóa đơn chưa trả: debtBeforeReturn = grandTotal → credit = 0 → effectiveDebtOffset = 0
    // Với hóa đơn đã trả: debtBeforeReturn = 0 → credit = totalReturnAmount → effectiveDebtOffset = totalDebtOffset
    const debtBeforeReturn = grandTotal - paidAmount;
    const credit = Math.max(0, totalReturnAmount - debtBeforeReturn);
    const effectiveDebtOffset = Math.min(totalDebtOffset, credit);

    // Cấn trừ nợ chỉ hiển thị khi hóa đơn có thanh toán trước (paidAmount > 0)
    // Với hóa đơn chưa trả: "Trả hàng" đã đại diện cho việc giảm nợ rồi
    const displayDebtOffset = paidAmount > 0 ? -effectiveDebtOffset : 0;

    const remainingAmount =
      grandTotal -
      paidAmount -
      totalReturnAmount +
      totalCashRefund +
      effectiveDebtOffset;

    return {
      returnOrderAmount: totalReturnAmount,
      cashRefundAmount: totalCashRefund,
      debtOffsetAmount: effectiveDebtOffset,
      remainingAmount,
    };
  }

  private buildInvoiceSnapshot(
    invoice: any,
    order?: any,
    soldByName?: any,
    createdByName?: any,
  ) {
    return {
      code: invoice.code,
      purchaseDate: invoice.purchaseDate,
      status: invoice.status,
      statusValue: invoice.statusValue,
      deliveredAt: invoice.deliveredAt ?? null,
      grandTotal: Number(invoice.grandTotal),
      totalAmount: Number(invoice.totalAmount || 0),
      discount: Number(invoice.discount || 0),
      discountRatio: Number(invoice.discountRatio || 0),
      paidAmount: Number(invoice.paidAmount || 0),
      debtAmount: Number(invoice.debtAmount || 0),
      description: invoice.description,
      usingCod: invoice.usingCod,
      priceBookName: invoice.priceBookName || invoice.priceBook?.name || null,
      customer: invoice.customer
        ? { code: invoice.customer.code, name: invoice.customer.name }
        : null,
      order: order,
      soldBy:
        soldByName != null
          ? typeof soldByName === 'object'
            ? { name: soldByName.name }
            : { name: soldByName }
          : invoice.soldBy
            ? { name: invoice.soldBy.name }
            : null,
      branch: invoice.branch ? { name: invoice.branch.name } : null,
      items: (invoice.details || []).map((i: any) => ({
        productId: i.productId,
        productCode: i.productCode || i.product?.code,
        productName: i.productName || i.product?.name,
        quantity: Number(i.quantity),
        quantityUnit: i.quantityUnit || 'base',
        conversionValueSnapshot: Number(i.conversionValueSnapshot || 1),
        price: Number(i.price),
        discount: Number(i.discount || 0),
        isRewardPoint: i.isRewardPoint,
      })),
      delivery: invoice.delivery
        ? {
            receiver: invoice.delivery.receiver,
            contactNumber: invoice.delivery.contactNumber,
            address: invoice.delivery.address,
            wardName: invoice.delivery.wardName,
            // Địa chỉ cũ (3 cấp) + mới (2 cấp) — để shipper xem cả hai.
            oldCityName: invoice.delivery.oldCityName,
            oldDistrictName: invoice.delivery.oldDistrictName,
            oldWardName: invoice.delivery.oldWardName,
            newCityName: invoice.delivery.newCityName,
            newWardName: invoice.delivery.newWardName,
            weight: invoice.delivery.weight,
            length: invoice.delivery.length,
            width: invoice.delivery.width,
            height: invoice.delivery.height,
            price: invoice.delivery.price,
            noteForDriver: invoice.delivery.noteForDriver,
            statusValue: invoice.delivery.statusValue,
          }
        : null,
    };
  }

  /**
   * Quyết định từng dòng hàng có trừ vào bucket PROMO (tồn khuyến mãi) không,
   * theo `Promotion.promoStockMode`:
   * - 'all'       : dòng X (BUY_X_GET_Y / BUY_N_GET_M_SAME) + quà Y trừ PROMO.
   * - 'gift_only' : chỉ quà Y trừ PROMO, dòng X trừ tồn thường.
   * - 'none'      : mọi dòng trừ tồn thường (không đụng tồn KM).
   * Quà thủ công (không promotionId) hoặc CT không còn → giữ hành vi cũ (PROMO).
   * damaged/near_expiry luôn trừ bucket riêng của chúng, không bao giờ PROMO.
   * Kết quả ghi vào `item.promoBucket` (+ `deductPromoStock` cho dòng X, giữ tương thích).
   */
  private async markPromoStockDeductionItems(
    tx: any,
    items: any[],
  ): Promise<any[]> {
    const isNormal = (item: any) =>
      (item.conditionType || 'normal') === 'normal';
    const isGiftLine = (item: any) =>
      !!(item.isGift || item.lineType === 'gift');

    const promotionIds = Array.from(
      new Set(
        items
          .filter((item) => item.promotionId != null && isNormal(item))
          .map((item) => Number(item.promotionId)),
      ),
    ).filter((id) => Number.isInteger(id));

    const promotions = promotionIds.length
      ? await tx.promotion.findMany({
          where: { id: { in: promotionIds } },
          select: { id: true, type: true, promoStockMode: true },
        })
      : [];
    const promoById = new Map<number, { type: string; promoStockMode: string }>(
      promotions.map((p: any) => [p.id, p]),
    );
    const X_PROMO_TYPES = new Set(['BUY_X_GET_Y', 'BUY_N_GET_M_SAME']);

    return items.map((item) => {
      if (!isNormal(item)) {
        return { ...item, deductPromoStock: false, promoBucket: false };
      }
      const promo =
        item.promotionId != null
          ? promoById.get(Number(item.promotionId))
          : undefined;
      const mode = promo?.promoStockMode || 'all';

      if (isGiftLine(item)) {
        // Quà thủ công / CT không tìm thấy → PROMO như cũ.
        const promoBucket = !promo || mode !== 'none';
        return { ...item, deductPromoStock: false, promoBucket };
      }

      const xPromo =
        !!promo &&
        item.lineType !== 'discounted_buy' &&
        X_PROMO_TYPES.has(promo.type) &&
        mode === 'all';
      return { ...item, deductPromoStock: xPromo, promoBucket: xPromo };
    });
  }

  /**
   * Trừ kho khi xuất HĐ.
   * - conditionType damaged/near_expiry: trừ bucket tương ứng
   * - promoBucket (đã tính bởi markPromoStockDeductionItems): trừ promoQuantity
   *   (cho phép âm). Luồng chưa đánh dấu (undefined) → fallback isGift/deductPromoStock.
   */
  private buildInventoryDeductData(
    quantity: number,
    conditionType?: string,
    opts?: {
      isGift?: boolean;
      deductPromoStock?: boolean;
      promoBucket?: boolean;
    },
  ): Record<string, any> {
    const data: Record<string, any> = {
      onHand: { decrement: quantity },
    };
    if (conditionType === 'damaged') {
      data.damagedQuantity = { decrement: quantity };
    } else if (conditionType === 'near_expiry') {
      data.nearExpiryQuantity = { decrement: quantity };
    }
    const toPromo =
      opts?.promoBucket ?? !!(opts?.isGift || opts?.deductPromoStock);
    if (toPromo) {
      data.promoQuantity = { decrement: quantity };
    }
    return data;
  }

  /**
   * Xây dựng data object để hoàn kho (khi hủy hóa đơn).
   * Gift line: cộng lại promoQuantity (có thể từ số âm về 0/dương).
   */
  private buildInventoryRestoreData(
    quantity: number,
    conditionType?: string,
    opts?: { isGift?: boolean },
  ): Record<string, any> {
    const data: Record<string, any> = {
      onHand: { increment: quantity },
    };
    if (conditionType === 'damaged') {
      data.damagedQuantity = { increment: quantity };
    } else if (conditionType === 'near_expiry') {
      data.nearExpiryQuantity = { increment: quantity };
    }
    if (opts?.isGift) {
      data.promoQuantity = { increment: quantity };
    }
    return data;
  }

  /**
   * Validate số lượng damaged/near_expiry trước khi trừ kho — ĐỌC TỪ SỔ CÁI
   * StockConditionLog (nguồn chân lý), KHÔNG đọc cột cache Inventory (có thể
   * stale trước recalc). Với near_expiry còn kiểm tồn theo từng lô (expiryDate).
   */
  private async validateConditionQuantity(
    tx: any,
    productId: number,
    branchId: number,
    quantity: number,
    conditionType?: string,
    soldExpiryDate?: string | Date | null,
  ): Promise<void> {
    if (!conditionType || conditionType === 'normal') return;

    const totals = await computeBucketTotals(tx, productId, branchId);

    if (conditionType === 'damaged') {
      if (quantity > totals.damaged) {
        throw new BadRequestException(
          `Sản phẩm (ID: ${productId}) chỉ có ${totals.damaged} hàng bục rách, không đủ ${quantity}`,
        );
      }
    } else if (conditionType === 'near_expiry') {
      if (quantity > totals.nearExpiry) {
        throw new BadRequestException(
          `Sản phẩm (ID: ${productId}) chỉ có ${totals.nearExpiry} hàng cận date, không đủ ${quantity}`,
        );
      }
      // LUÔN validate theo LÔ, kể cả khi không chọn lô cụ thể.
      //
      // Không chọn lô → dòng bán được ghi sổ với expiryDate = null, tức trừ vào
      // "lô chưa xác định NSX". Nếu chỉ validate theo TỔNG, người bán có thể
      // bán số lượng lớn hơn tồn của lô null (vì tổng gồm cả các lô khác) →
      // lô null bị âm dù tổng bucket vẫn dương.
      const wanted = soldExpiryDate
        ? new Date(soldExpiryDate).toISOString().slice(0, 10)
        : null;
      const lots = await computeNearExpiryLots(tx, productId, branchId);
      const lot = lots.find((l) => l.expiryDate === wanted);
      const lotQty = lot ? lot.quantity : 0;
      if (quantity > lotQty) {
        const lotLabel = wanted
          ? `lô cận date ${wanted}`
          : 'lô cận date chưa xác định NSX';
        throw new BadRequestException(
          `Sản phẩm (ID: ${productId}) ${lotLabel} chỉ còn ${lotQty}, không đủ ${quantity}. Vui lòng chọn lô (NSX) phù hợp.`,
        );
      }
    }
  }

  /**
   * Ghi sổ cái StockConditionLog cho 1 dòng hóa đơn khi XUẤT BÁN (SALE_OUT).
   * Chỉ ghi nếu dòng thuộc 1 bucket (damaged/near_expiry hoặc quà = PROMO).
   * quantity ghi ÂM (rời khỏi bucket). Không ghi log đảo khi hủy — active-finder
   * refType='invoice' (status != 2) tự loại log của hóa đơn đã hủy khi recalc.
   */
  private async writeSaleConditionLog(
    tx: any,
    params: {
      item: any;
      branchId: number;
      branchName: string;
      invoiceCode: string;
      invoiceId: number;
      transactionDate: Date;
      costPrice?: number;
      createdByName?: string | null;
    },
  ): Promise<void> {
    const { item } = params;
    if (item.productId == null) return;

    const isGift = !!(item.isGift || item.lineType === 'gift');
    let bucket: string | null = null;
    if (item.conditionType === 'damaged') bucket = BUCKET_DAMAGED;
    else if (item.conditionType === 'near_expiry') bucket = BUCKET_NEAR_EXPIRY;
    else if (item.promoBucket ?? (isGift || item.deductPromoStock))
      bucket = BUCKET_PROMO;
    if (!bucket) return;

    await tx.stockConditionLog.create({
      data: {
        productId: item.productId,
        productCode: item.productCode || '',
        productName: item.productName || '',
        branchId: params.branchId,
        branchName: params.branchName || '',
        bucket,
        transactionType: 'SALE_OUT',
        refCode: params.invoiceCode,
        refType: 'invoice',
        refId: params.invoiceId,
        quantity: -Number(item.quantity),
        expiryDate:
          bucket === BUCKET_NEAR_EXPIRY && item.soldExpiryDate
            ? new Date(item.soldExpiryDate)
            : null,
        costPrice: params.costPrice ?? 0,
        transactionDate: params.transactionDate,
        createdByName: params.createdByName ?? null,
      },
    });
  }

  /**
   * Thẻ kho (log bán) của HĐ sắp sửa, CHỈ khi HĐ đó là HĐ gộp hoặc bản sửa .xx
   * của HĐ gộp (dòng hàng có nhiều ngày xuất kho). HĐ thường → mảng rỗng.
   */
  private async loadMergedInvoiceSaleLogs(
    tx: Prisma.TransactionClient,
    invoice: { id: number; code: string },
  ) {
    const merge = await tx.invoiceMerge.findFirst({
      where: { targetInvoice: { code: invoice.code.replace(/(\.\d+)+$/, '') } },
      select: { id: true },
    });
    if (!merge) return [];
    return tx.inventoryLog.findMany({
      where: { refType: 'invoice', refId: invoice.id, quantity: { lt: 0 } },
      orderBy: { id: 'asc' },
      select: {
        productId: true,
        quantity: true,
        costPrice: true,
        transactionPrice: true,
        transactionDate: true,
      },
    });
  }

  /**
   * Gộp HĐ: chép thẻ kho (log bán) của các HĐ nguồn sang HĐ đích, giữ nguyên
   * số lượng, giá vốn lúc bán và NGÀY XUẤT GỐC của từng dòng. HĐ nguồn bị hủy
   * nên log của chúng thành inactive; bản chép thế đúng vị trí cũ trên thẻ kho,
   * nên tồn cuối và số lệch của các phiếu kiểm nằm giữa đều không đổi.
   *
   * HĐ nguồn không có log (dữ liệu KiotViet cũ, HĐ từ phiếu ký gửi) → không
   * chép gì → tồn vẫn giữ nguyên.
   */
  private async copySaleInventoryLogsToInvoice(
    tx: Prisma.TransactionClient,
    sourceInvoiceIds: number[],
    target: { id: number; code: string },
    logBase: ReturnType<typeof buildInventoryLogBase>,
  ): Promise<number> {
    if (sourceInvoiceIds.length === 0) return 0;
    const logs = await tx.inventoryLog.findMany({
      where: { refType: 'invoice', refId: { in: sourceInvoiceIds } },
      orderBy: { id: 'asc' },
    });
    if (logs.length === 0) return 0;
    await tx.inventoryLog.createMany({
      data: logs.map((log) => ({
        productId: log.productId,
        productCode: log.productCode,
        productName: log.productName,
        branchId: log.branchId,
        branchName: log.branchName,
        transactionType: log.transactionType,
        refCode: target.code,
        refType: 'invoice',
        refId: target.id,
        quantity: log.quantity,
        costPrice: log.costPrice,
        transactionPrice: log.transactionPrice,
        partnerId: log.partnerId,
        partnerName: log.partnerName,
        note: log.note,
        manufactureDate: log.manufactureDate,
        transactionDate: log.transactionDate,
        ...logBase,
      })),
    });
    return logs.length;
  }

  /**
   * Gộp HĐ: chép sổ tồn loại (bục rách / cận date / tồn KM) của các HĐ nguồn
   * sang HĐ đích. HĐ nguồn bị hủy nên log của chúng thành inactive; bản chép
   * trỏ HĐ đích trừ lại y hệt, nên gộp HĐ không làm đổi tồn loại.
   *
   * Chép nguyên log thay vì tính lại từ dòng hàng: giữ đúng lô cận date, giá
   * vốn và quyết định trừ tồn KM lúc bán (CTKM có thể đã đổi nguồn trừ tồn).
   * HĐ nguồn không có log (dữ liệu cũ) → không chép gì → tồn loại vẫn giữ nguyên.
   */
  private async copySaleConditionLogsToInvoice(
    tx: Prisma.TransactionClient,
    sourceInvoiceIds: number[],
    target: { id: number; code: string },
    opts: { createdByName?: string | null } = {},
  ): Promise<number> {
    if (sourceInvoiceIds.length === 0) return 0;
    const logs = await tx.stockConditionLog.findMany({
      where: { refType: 'invoice', refId: { in: sourceInvoiceIds } },
      orderBy: { id: 'asc' },
    });
    if (logs.length === 0) return 0;
    await tx.stockConditionLog.createMany({
      data: logs.map((log) => ({
        productId: log.productId,
        productCode: log.productCode,
        productName: log.productName,
        branchId: log.branchId,
        branchName: log.branchName,
        bucket: log.bucket,
        transactionType: log.transactionType,
        refCode: target.code,
        refType: 'invoice',
        refId: target.id,
        quantity: log.quantity,
        expiryDate: log.expiryDate,
        costPrice: log.costPrice,
        note: log.note,
        transactionDate: log.transactionDate,
        createdByName: opts.createdByName ?? log.createdByName,
      })),
    });
    return logs.length;
  }

  private async buildInvoiceExportWhere(
    query: InvoiceQueryDto,
    currentUser: any,
  ): Promise<any> {
    const {
      search,
      customerIds,
      customerGroupIds,
      branchId,
      branchIds,
      statusIds,
      fromDate,
      toDate,
      fromPurchaseDate,
      toPurchaseDate,
      fromCreatedDate,
      toCreatedDate,
      deliveryStatus,
      paymentMethod,
      bankAccountIds,
      invoiceCodeSearch,
      productSearch,
      customerSearch,
      deliveryCodeSearch,
      orderCodeSearch,
      descriptionSearch,
      productNoteSearch,
    } = query;

    const where: any = {};

    if (currentUser && !currentUser.canViewOtherStaffData) {
      where.createdBy = currentUser.id;
    }

    if (search) {
      const matchedIds = await searchCustomerIds(this.prisma, search);
      where.OR = [
        { code: { contains: search, mode: 'insensitive' } },
        { customerId: { in: matchedIds.length > 0 ? matchedIds : [-1] } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (invoiceCodeSearch) {
      where.code = { contains: invoiceCodeSearch, mode: 'insensitive' };
    }

    if (customerSearch) {
      const matchedIds = await searchCustomerIds(this.prisma, customerSearch);
      const ids = matchedIds.length > 0 ? matchedIds : [-1];
      where.customerId = where.customerId?.in
        ? { in: where.customerId.in.filter((id: number) => ids.includes(id)) }
        : { in: ids };
    }

    if (deliveryCodeSearch) {
      where.delivery = {
        ...where.delivery,
        deliveryCode: { contains: deliveryCodeSearch, mode: 'insensitive' },
      };
    }

    if (orderCodeSearch) {
      where.order = {
        code: { contains: orderCodeSearch, mode: 'insensitive' },
      };
    }

    if (descriptionSearch) {
      where.description = { contains: descriptionSearch, mode: 'insensitive' };
    }

    const detailsConditions: any = {};
    if (productSearch) {
      detailsConditions.OR = [
        { productCode: { contains: productSearch, mode: 'insensitive' } },
        { productName: { contains: productSearch, mode: 'insensitive' } },
      ];
    }
    if (productNoteSearch) {
      detailsConditions.note = {
        contains: productNoteSearch,
        mode: 'insensitive',
      };
    }
    if (Object.keys(detailsConditions).length > 0) {
      where.details = { some: detailsConditions };
    }

    if (customerIds?.length) {
      where.customerId = where.customerId?.in
        ? {
            in: where.customerId.in.filter((id: number) =>
              customerIds.includes(id),
            ),
          }
        : { in: customerIds };
    }
    if (customerGroupIds?.length) {
      where.customer = {
        ...(where.customer || {}),
        customerGroupDetails: {
          some: { customerGroupId: { in: customerGroupIds } },
        },
      };
    }
    if (branchIds?.length) {
      where.branchId = { in: branchIds };
    } else if (branchId) {
      where.branchId = branchId;
    }

    if (statusIds?.length) where.status = { in: statusIds };

    if (fromDate || toDate || fromPurchaseDate || toPurchaseDate) {
      where.purchaseDate = {};
      if (fromDate || fromPurchaseDate)
        where.purchaseDate.gte = new Date((fromDate || fromPurchaseDate)!);
      if (toDate || toPurchaseDate)
        where.purchaseDate.lte = new Date((toDate || toPurchaseDate)!);
    }

    if (fromCreatedDate || toCreatedDate) {
      where.createdAt = {};
      if (fromCreatedDate) where.createdAt.gte = new Date(fromCreatedDate);
      if (toCreatedDate) where.createdAt.lte = new Date(toCreatedDate);
    }

    if (deliveryStatus) {
      if (deliveryStatus === 'none') where.delivery = null;
      else if (deliveryStatus === 'pending')
        where.delivery = { ...where.delivery, status: 1 };
      else if (deliveryStatus === 'delivered')
        where.delivery = { ...where.delivery, status: { gte: 2 } };
    }

    if (paymentMethod) {
      where.payments = { some: { paymentMethod } };
    }

    if (bankAccountIds?.length) {
      where.payments = {
        some: {
          ...(paymentMethod ? { paymentMethod } : {}),
          accountId: { in: bankAccountIds },
        },
      };
    }

    // ── Các filter dưới đây phải khớp với buildInvoiceListWhere, nếu không file
    // xuất ra sẽ chứa nhiều dữ liệu hơn danh sách đang hiển thị trên màn hình.
    if (query.fromUpdatedDate || query.toUpdatedDate) {
      where.updatedAt = {};
      if (query.fromUpdatedDate)
        where.updatedAt.gte = new Date(query.fromUpdatedDate);
      if (query.toUpdatedDate)
        where.updatedAt.lte = new Date(query.toUpdatedDate);
    }

    if (query.fromMisaSyncedDate || query.toMisaSyncedDate) {
      where.misaSyncedAt = {};
      if (query.fromMisaSyncedDate)
        where.misaSyncedAt.gte = new Date(query.fromMisaSyncedDate);
      if (query.toMisaSyncedDate)
        where.misaSyncedAt.lte = new Date(query.toMisaSyncedDate);
    }

    if (query.createdByIds?.length && !where.createdBy) {
      where.createdBy = { in: query.createdByIds };
    }

    if (query.soldByIds?.length) {
      where.soldById = { in: query.soldByIds };
    }

    if (query.saleChannelId) {
      where.saleChannelId = query.saleChannelId;
    }

    if (query.misaSyncStatus?.length) {
      where.misaSyncStatus = { in: query.misaSyncStatus };
    }

    if (query.misaEmployeeCodes?.length) {
      where.customer = {
        ...(where.customer || {}),
        misaEmployeeCode: { in: query.misaEmployeeCodes },
      };
    }

    // Trạng thái mã số thuế: lấy taxCode, fallback identificationNumber.
    // Gộp vào customer.AND để không ghi đè filter customer khác.
    if (query.taxCodeStatus === 'empty' || query.taxCodeStatus === 'filled') {
      const taxCondition =
        query.taxCodeStatus === 'empty'
          ? {
              AND: [
                { OR: [{ taxCode: null }, { taxCode: '' }] },
                {
                  OR: [
                    { identificationNumber: null },
                    { identificationNumber: '' },
                  ],
                },
              ],
            }
          : {
              OR: [
                {
                  AND: [{ taxCode: { not: null } }, { taxCode: { not: '' } }],
                },
                {
                  AND: [
                    { identificationNumber: { not: null } },
                    { identificationNumber: { not: '' } },
                  ],
                },
              ],
            };
      where.customer = {
        ...(where.customer || {}),
        AND: [...(where.customer?.AND || []), taxCondition],
      };
    }

    await this.applyInvoiceAlertFilters(where, query);

    return where;
  }

  getDetailColumns(): Array<{ key: string; header: string; width: number }> {
    return [
      { key: 'branchName', header: 'Chi nhánh', width: 18 },
      { key: 'invoiceCode', header: 'Mã hóa đơn', width: 16 },
      { key: 'purchaseDate', header: 'Thời gian mua hàng', width: 18 },
      { key: 'createdAt', header: 'Thời gian tạo', width: 18 },
      { key: 'updatedAt', header: 'Thời gian cập nhật', width: 18 },
      { key: 'orderCode', header: 'Mã đặt hàng', width: 16 },
      { key: 'customerCode', header: 'Mã khách hàng', width: 14 },
      { key: 'customerName', header: 'Tên khách hàng', width: 22 },
      { key: 'customerGroupName', header: 'Nhóm khách hàng', width: 20 },
      { key: 'customerPhone', header: 'Điện thoại', width: 14 },
      { key: 'customerAddress', header: 'Địa chỉ KH', width: 28 },
      { key: 'customerLocationName', header: 'Khu vực KH', width: 18 },
      { key: 'customerWardName', header: 'Phường-Xã KH', width: 18 },
      { key: 'priceBookName', header: 'Bảng giá', width: 16 },
      { key: 'soldByName', header: 'Người bán', width: 18 },
      { key: 'creatorName', header: 'Người tạo', width: 18 },
      { key: 'deliveryReceiver', header: 'Người nhận', width: 18 },
      { key: 'deliveryPhone', header: 'ĐT người nhận', width: 14 },
      { key: 'deliveryAddress', header: 'Địa chỉ giao', width: 28 },
      { key: 'deliveryLocationName', header: 'Khu vực giao', width: 18 },
      { key: 'deliveryWardName', header: 'Phường-Xã giao', width: 18 },
      { key: 'deliveryWeight', header: 'Trọng lượng (gram)', width: 20 },
      { key: 'deliveryNote', header: 'Ghi chú giao hàng', width: 22 },
      { key: 'description', header: 'Ghi chú', width: 22 },
      { key: 'totalAmount', header: 'Tổng tiền hàng', width: 16 },
      { key: 'discount', header: 'Giảm giá HĐ', width: 14 },
      { key: 'shippingFee', header: 'Phí ship', width: 14 },
      { key: 'grandTotal', header: 'Khách cần trả', width: 16 },
      { key: 'paidAmount', header: 'Khách đã trả', width: 16 },
      { key: 'cashPayment', header: 'Tiền mặt', width: 14 },
      { key: 'bankTransferPayment', header: 'Chuyển khoản', width: 16 },
      { key: 'codAmount', header: 'Còn cần thu (COD)', width: 20 },
      { key: 'statusValue', header: 'Trạng thái', width: 16 },
      { key: 'productCode', header: 'Mã hàng', width: 14 },
      { key: 'productName', header: 'Tên hàng', width: 28 },
      { key: 'productNote', header: 'Ghi chú hàng hóa', width: 22 },
      { key: 'quantity', header: 'Số lượng', width: 12 },
      // Chỉ xuất khi user có invoices:view_cost_price (exportDetail tự bỏ cột).
      { key: 'costPrice', header: 'Giá vốn', width: 14 },
      { key: 'unitPrice', header: 'Đơn giá', width: 14 },
      { key: 'detailDiscountRatio', header: 'Giảm giá %', width: 12 },
      { key: 'detailDiscount', header: 'Giảm giá', width: 14 },
      { key: 'sellingPrice', header: 'Giá bán', width: 14 },
      { key: 'totalPrice', header: 'Thành tiền', width: 16 },
    ];
  }

  // ─── EXPORT 1: Tổng quan (1 dòng/hóa đơn) ──────────────────────────────────
  async exportOverview(
    query: InvoiceQueryDto,
    res: Response,
    currentUser: any,
  ): Promise<void> {
    const where = await this.buildInvoiceExportWhere(query, currentUser);
    const BATCH_SIZE = 500;

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('Hóa đơn tổng quan');

    sheet.columns = [
      { header: 'STT', key: 'stt', width: 6 },
      { header: 'Chi nhánh', key: 'branchName', width: 18 },
      { header: 'Mã hóa đơn', key: 'invoiceCode', width: 16 },
      { header: 'Thời gian mua hàng', key: 'purchaseDate', width: 18 },
      { header: 'Thời gian tạo', key: 'createdAt', width: 18 },
      { header: 'Mã đặt hàng', key: 'orderCode', width: 16 },
      { header: 'Mã khách hàng', key: 'customerCode', width: 14 },
      { header: 'Tên khách hàng', key: 'customerName', width: 22 },
      { header: 'Nhóm khách hàng', key: 'customerGroupName', width: 20 },
      { header: 'Điện thoại', key: 'customerPhone', width: 14 },
      { header: 'Địa chỉ KH', key: 'customerAddress', width: 28 },
      { header: 'Bảng giá', key: 'priceBookName', width: 16 },
      { header: 'Người bán', key: 'soldByName', width: 18 },
      { header: 'Người tạo', key: 'creatorName', width: 18 },
      { header: 'Người nhận', key: 'deliveryReceiver', width: 18 },
      { header: 'Ghi chú giao hàng', key: 'deliveryNote', width: 22 },
      { header: 'Ghi chú', key: 'description', width: 22 },
      { header: 'Tổng tiền hàng', key: 'totalAmount', width: 16 },
      { header: 'Giảm giá', key: 'discount', width: 14 },
      { header: 'Phí ship', key: 'shippingFee', width: 14 },
      { header: 'Khách cần trả', key: 'grandTotal', width: 16 },
      { header: 'Khách đã trả', key: 'paidAmount', width: 16 },
      { header: 'Còn nợ', key: 'debtAmount', width: 14 },
      { header: 'Trạng thái', key: 'statusValue', width: 16 },
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, size: 11 };
    headerRow.alignment = { horizontal: 'center', vertical: 'middle' };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD9E1F2' },
    };
    headerRow.commit();

    let stt = 0;
    let cursor = 0;

    while (true) {
      const batch = await this.prisma.invoice.findMany({
        where,
        skip: cursor,
        take: BATCH_SIZE,
        // id: trùng ngày vẫn có thứ tự cố định, file không lặp/sót dòng giữa các lô.
        orderBy: [{ purchaseDate: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          code: true,
          purchaseDate: true,
          createdAt: true,
          totalAmount: true,
          discount: true,
          shippingFee: true,
          grandTotal: true,
          paidAmount: true,
          debtAmount: true,
          statusValue: true,
          description: true,
          priceBookName: true,
          branch: { select: { name: true } },
          customer: {
            select: {
              code: true,
              name: true,
              contactNumber: true,
              phone: true,
              addresses: {
                where: { isDefault: true },
                take: 1,
                select: { address: true },
              },
              customerGroupDetails: {
                select: { customerGroup: { select: { name: true } } },
              },
            },
          },
          order: { select: { code: true } },
          soldBy: { select: { name: true } },
          creator: { select: { name: true } },
          delivery: { select: { receiver: true, noteForDriver: true } },
        },
      });

      if (batch.length === 0) break;

      for (const inv of batch) {
        stt++;
        const defaultAddr =
          (inv.customer as any)?.addresses?.[0]?.address ?? '';
        sheet
          .addRow({
            stt,
            branchName: inv.branch?.name ?? '',
            invoiceCode: inv.code,
            purchaseDate: new Date(inv.purchaseDate),
            createdAt: new Date(inv.createdAt),
            orderCode: inv.order?.code ?? '',
            customerCode: inv.customer?.code ?? 'Khách vãng lai',
            customerName: inv.customer?.name ?? 'Khách vãng lai',
            customerPhone:
              inv.customer?.contactNumber ?? (inv.customer as any)?.phone ?? '',
            customerAddress: defaultAddr,
            customerGroupName: (
              (inv.customer as any)?.customerGroupDetails ?? []
            )
              .map((d: any) => d.customerGroup?.name)
              .filter(Boolean)
              .join(', '),
            priceBookName: inv.priceBookName ?? '',
            soldByName: inv.soldBy?.name ?? '',
            creatorName: inv.creator?.name ?? '',
            deliveryReceiver: inv.delivery?.receiver ?? '',
            deliveryNote: inv.delivery?.noteForDriver ?? '',
            description: inv.description ?? '',
            totalAmount: Number(inv.totalAmount),
            discount: Number(inv.discount),
            shippingFee: Number(inv.shippingFee ?? 0),
            grandTotal: Number(inv.grandTotal),
            paidAmount: Number(inv.paidAmount),
            debtAmount: Number(inv.debtAmount),
            statusValue: inv.statusValue ?? '',
          })
          .commit();
      }

      cursor += batch.length;
      if (batch.length < BATCH_SIZE) break;
    }

    await workbook.commit();
  }

  // ─── EXPORT 2: Chi tiết (1 dòng/sản phẩm) ──────────────────────────────────
  async exportDetail(
    query: InvoiceQueryDto,
    selectedColumns: string[],
    res: Response,
    currentUser: any,
    // false khi user thiếu invoices:view_cost_price → bỏ cột "Giá vốn".
    canViewCostPrice = false,
  ): Promise<void> {
    const where = await this.buildInvoiceExportWhere(query, currentUser);
    const BATCH_SIZE = 500;
    const catalog = this.getDetailColumns().filter(
      (c) => canViewCostPrice || c.key !== 'costPrice',
    );

    const activeCols =
      selectedColumns.length > 0
        ? catalog.filter((c) => selectedColumns.includes(c.key))
        : catalog;
    const needCost = activeCols.some((c) => c.key === 'costPrice');

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('Hóa đơn chi tiết');

    sheet.columns = [
      { header: 'STT', key: 'stt', width: 6 },
      ...activeCols.map((c) => ({
        header: c.header,
        key: c.key,
        width: c.width,
      })),
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, size: 11 };
    headerRow.alignment = { horizontal: 'center', vertical: 'middle' };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD9E1F2' },
    };
    headerRow.commit();

    let stt = 0;
    let cursor = 0;

    while (true) {
      const batch = await this.prisma.invoice.findMany({
        where,
        skip: cursor,
        take: BATCH_SIZE,
        // id: trùng ngày vẫn có thứ tự cố định, file không lặp/sót dòng giữa các lô.
        orderBy: [{ purchaseDate: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          code: true,
          purchaseDate: true,
          createdAt: true,
          updatedAt: true,
          totalAmount: true,
          discount: true,
          shippingFee: true,
          grandTotal: true,
          paidAmount: true,
          debtAmount: true,
          statusValue: true,
          description: true,
          priceBookName: true,
          usingCod: true,
          branchId: true,
          branch: { select: { name: true } },
          order: { select: { code: true } },
          customer: {
            select: {
              code: true,
              name: true,
              contactNumber: true,
              phone: true,
              addresses: {
                where: { isDefault: true },
                take: 1,
                select: { address: true, locationName: true, wardName: true },
              },
              customerGroupDetails: {
                select: { customerGroup: { select: { name: true } } },
              },
            },
          },
          soldBy: { select: { name: true } },
          creator: { select: { name: true } },
          delivery: {
            select: {
              receiver: true,
              contactNumber: true,
              address: true,
              locationName: true,
              wardName: true,
              weight: true,
              weightUnit: true,
              noteForDriver: true,
              priceCodPayment: true,
            },
          },
          payments: {
            select: { paymentMethod: true, amount: true },
          },
          details: {
            select: {
              productId: true,
              productCode: true,
              productName: true,
              note: true,
              quantity: true,
              price: true,
              discount: true,
              discountRatio: true,
              totalPrice: true,
            },
          },
        },
      });

      if (batch.length === 0) break;

      // Giá vốn cả lô: 1 truy vấn thẻ kho; dòng thiếu giá lúc bán thì lấy giá
      // vốn tồn kho hiện tại (1 truy vấn nữa, chỉ cho SP còn thiếu).
      let saleCost = new Map<string, number>();
      const fallbackInv = new Map<
        number,
        { branchId: number; cost: unknown }[]
      >();
      if (needCost) {
        const productIds = [
          ...new Set(
            batch.flatMap((inv) =>
              (inv.details ?? [])
                .map((d) => d.productId)
                .filter((v): v is number => v != null),
            ),
          ),
        ];
        saleCost = await this.loadSaleUnitCosts(
          batch.map((inv) => inv.id),
          productIds,
        );
        const missing = [
          ...new Set(
            batch.flatMap((inv) =>
              (inv.details ?? [])
                .filter(
                  (d) =>
                    d.productId != null &&
                    !saleCost.has(`${inv.id}:${d.productId}`),
                )
                .map((d) => d.productId as number),
            ),
          ),
        ];
        if (missing.length) {
          const rows = await this.prisma.inventory.findMany({
            where: { productId: { in: missing } },
            select: { productId: true, branchId: true, cost: true },
          });
          for (const r of rows) {
            const list = fallbackInv.get(r.productId) ?? [];
            list.push({ branchId: r.branchId, cost: r.cost });
            fallbackInv.set(r.productId, list);
          }
        }
      }

      for (const inv of batch) {
        const addr = (inv.customer as any)?.addresses?.[0];

        const payMap = { cash: 0, card: 0, wallet: 0, Transfer: 0 };
        for (const p of inv.payments ?? []) {
          const m = p.paymentMethod ?? 'cash';
          if (m in payMap) payMap[m as keyof typeof payMap] += Number(p.amount);
        }

        let weightGram = 0;
        if (inv.delivery?.weight != null) {
          const w = Number(inv.delivery.weight);
          weightGram = inv.delivery.weightUnit === 'kg' ? w * 1000 : w;
        }

        // POS không lưu tiền COD riêng (priceCodPayment luôn trống, kể cả HĐ
        // KiotViet): bật COD thì số còn nợ của HĐ chính là số shipper phải thu.
        const codAmount = Number(
          inv.delivery?.priceCodPayment ?? inv.debtAmount,
        );

        const invData: Record<string, any> = {
          branchName: inv.branch?.name ?? '',
          invoiceCode: inv.code,
          purchaseDate: new Date(inv.purchaseDate),
          createdAt: new Date(inv.createdAt),
          updatedAt: new Date(inv.updatedAt),
          orderCode: inv.order?.code ?? '',
          customerCode: inv.customer?.code ?? 'Khách vãng lai',
          customerName: inv.customer?.name ?? 'Khách vãng lai',
          customerGroupName: ((inv.customer as any)?.customerGroupDetails ?? [])
            .map((d: any) => d.customerGroup?.name)
            .filter(Boolean)
            .join(', '),
          customerPhone:
            inv.customer?.contactNumber ?? (inv.customer as any)?.phone ?? '',
          customerAddress: addr?.address ?? '',
          customerLocationName: addr?.locationName ?? '',
          customerWardName: addr?.wardName ?? '',
          priceBookName: inv.priceBookName ?? '',
          soldByName: inv.soldBy?.name ?? '',
          creatorName: inv.creator?.name ?? '',
          deliveryReceiver: inv.delivery?.receiver ?? '',
          deliveryPhone: inv.delivery?.contactNumber ?? '',
          deliveryAddress: inv.delivery?.address ?? '',
          deliveryLocationName: inv.delivery?.locationName ?? '',
          deliveryWardName: inv.delivery?.wardName ?? '',
          deliveryWeight: weightGram,
          deliveryNote: inv.delivery?.noteForDriver ?? '',
          description: inv.description ?? '',
          totalAmount: Number(inv.totalAmount),
          discount: Number(inv.discount),
          shippingFee: Number(inv.shippingFee ?? 0),
          grandTotal: Number(inv.grandTotal),
          paidAmount: Number(inv.paidAmount),
          cashPayment: payMap.cash,
          bankTransferPayment: payMap.Transfer,
          codAmount,
          statusValue: inv.statusValue ?? '',
        };

        const details = inv.details?.length ? inv.details : [null];

        for (const detail of details) {
          stt++;
          const row: Record<string, any> = { stt };

          for (const col of activeCols) {
            if (col.key in invData) {
              row[col.key] = invData[col.key];
            } else if (detail) {
              switch (col.key) {
                case 'productCode':
                  row[col.key] = detail.productCode;
                  break;
                case 'productName':
                  row[col.key] = detail.productName;
                  break;
                case 'productNote':
                  row[col.key] = detail.note ?? '';
                  break;
                case 'quantity':
                  row[col.key] = Number(detail.quantity);
                  break;
                case 'costPrice':
                  row[col.key] = Math.round(
                    saleCost.get(`${inv.id}:${detail.productId}`) ??
                      (detail.productId != null
                        ? this.fallbackUnitCost(
                            fallbackInv.get(detail.productId),
                            inv.branchId,
                          )
                        : 0),
                  );
                  break;
                case 'unitPrice':
                  row[col.key] = Number(detail.price);
                  break;
                case 'detailDiscountRatio':
                  row[col.key] = Number(detail.discountRatio);
                  break;
                case 'detailDiscount':
                  row[col.key] = Number(detail.discount);
                  break;
                case 'sellingPrice':
                  {
                    const qty = Number(detail.quantity);
                    row[col.key] =
                      qty > 0 ? Number(detail.totalPrice) / qty : 0;
                    break;
                  }
                  break;
                case 'totalPrice':
                  row[col.key] = Number(detail.totalPrice);
                  break;
                default:
                  row[col.key] = '';
              }
            } else {
              row[col.key] = '';
            }
          }

          sheet.addRow(row).commit();
        }
      }

      cursor += batch.length;
      if (batch.length < BATCH_SIZE) break;
    }

    await workbook.commit();
  }

  // ─── EXPORT VAT: Catalog cột chi tiết (1 dòng/sản phẩm, có VAT từng dòng) ───
  getVatDetailColumns(): Array<{ key: string; header: string; width: number }> {
    return [
      { key: 'branchName', header: 'Chi nhánh', width: 18 },
      { key: 'invoiceCode', header: 'Mã hóa đơn', width: 16 },
      { key: 'purchaseDate', header: 'Thời gian', width: 18 },
      { key: 'createdAt', header: 'Thời gian tạo', width: 18 },
      { key: 'updatedAt', header: 'Thời gian cập nhật', width: 18 },
      { key: 'orderCode', header: 'Mã đặt hàng', width: 16 },
      { key: 'customerCode', header: 'Mã khách hàng', width: 14 },
      { key: 'customerName', header: 'Tên khách hàng', width: 22 },
      { key: 'customerPhone', header: 'Điện thoại', width: 14 },
      { key: 'customerTaxCode', header: 'Mã số thuế', width: 16 },
      { key: 'customerInvoiceAddress', header: 'Địa chỉ xuất HĐ', width: 28 },
      { key: 'misaEmployeeCode', header: 'Mã NV phụ trách', width: 16 },
      { key: 'misaEmployeeName', header: 'Nhân viên phụ trách', width: 20 },
      { key: 'soldByName', header: 'Người bán', width: 18 },
      { key: 'creatorName', header: 'Người tạo', width: 18 },
      { key: 'description', header: 'Ghi chú', width: 22 },
      { key: 'misaStatusValue', header: 'Trạng thái Misa', width: 16 },
      { key: 'misaOrgRefId', header: 'Mã chứng từ Misa', width: 26 },
      { key: 'misaSyncedAt', header: 'Thời gian đồng bộ', width: 18 },
      { key: 'missingMisaCode', header: 'Thiếu mã Misa', width: 14 },
      { key: 'misaErrorMessage', header: 'Lỗi Misa', width: 30 },
      { key: 'grandTotal', header: 'Tổng HĐ (gốc)', width: 16 },
      { key: 'invoicePreTax', header: 'Tiền trước thuế (HĐ)', width: 18 },
      { key: 'invoiceVat', header: 'Thuế VAT (HĐ)', width: 16 },
      { key: 'invoiceAfterTax', header: 'Tiền sau thuế (HĐ)', width: 18 },
      // ── Cột mức sản phẩm ──
      { key: 'productCode', header: 'Mã hàng', width: 14 },
      { key: 'productName', header: 'Tên hàng', width: 28 },
      { key: 'misaCode', header: 'Mã Misa hàng hóa', width: 18 },
      { key: 'misaUnit', header: 'ĐVT Misa', width: 12 },
      { key: 'productNote', header: 'Ghi chú hàng hóa', width: 22 },
      { key: 'quantity', header: 'Số lượng', width: 12 },
      { key: 'vatRate', header: 'Thuế suất (%)', width: 12 },
      { key: 'unitPriceAfterTax', header: 'Đơn giá sau thuế', width: 16 },
      { key: 'unitPriceBeforeTax', header: 'Đơn giá trước thuế', width: 18 },
      { key: 'linePreTax', header: 'Thành tiền trước thuế', width: 18 },
      { key: 'lineVat', header: 'Tiền thuế VAT', width: 16 },
      { key: 'lineAfterTax', header: 'Thành tiền sau thuế', width: 18 },
    ];
  }

  /** Chuyển status hóa đơn (số) → nhãn trạng thái Misa cho file xuất. */
  private misaStatusLabel(status?: string | null): string {
    switch (status) {
      case 'SYNCED':
        return 'Đã đồng bộ';
      case 'FAILED':
        return 'Thất bại';
      case 'PENDING':
        return 'Chờ xử lý';
      case 'SKIP':
        return 'Bỏ qua';
      default:
        return 'Bỏ qua';
    }
  }

  // ─── EXPORT VAT 1: Tổng quan (1 dòng/hóa đơn, có cột VAT) ───────────────────
  async exportVatOverview(
    query: InvoiceQueryDto,
    res: Response,
    currentUser: any,
  ): Promise<void> {
    const where = await this.buildInvoiceExportWhere(query, currentUser);
    const BATCH_SIZE = 500;

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('Hóa đơn VAT tổng quan');

    sheet.columns = [
      { header: 'STT', key: 'stt', width: 6 },
      { header: 'Chi nhánh', key: 'branchName', width: 18 },
      { header: 'Mã hóa đơn', key: 'invoiceCode', width: 16 },
      { header: 'Thời gian', key: 'purchaseDate', width: 18 },
      { header: 'Mã khách hàng', key: 'customerCode', width: 14 },
      { header: 'Tên khách hàng', key: 'customerName', width: 22 },
      { header: 'Mã số thuế', key: 'customerTaxCode', width: 16 },
      { header: 'Địa chỉ xuất HĐ', key: 'customerInvoiceAddress', width: 28 },
      { header: 'Nhân viên phụ trách', key: 'misaEmployeeName', width: 20 },
      { header: 'Tiền trước thuế', key: 'invoicePreTax', width: 16 },
      { header: 'Thuế VAT', key: 'invoiceVat', width: 16 },
      { header: 'Tiền sau thuế', key: 'invoiceAfterTax', width: 16 },
      { header: 'Tổng HĐ (gốc)', key: 'grandTotal', width: 16 },
      { header: 'Trạng thái Misa', key: 'misaStatusValue', width: 16 },
      { header: 'Mã chứng từ Misa', key: 'misaOrgRefId', width: 26 },
      { header: 'Thời gian đồng bộ', key: 'misaSyncedAt', width: 18 },
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, size: 11 };
    headerRow.alignment = { horizontal: 'center', vertical: 'middle' };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD9E1F2' },
    };
    headerRow.commit();

    let stt = 0;
    let cursor = 0;

    while (true) {
      const batch = await this.prisma.invoice.findMany({
        where,
        skip: cursor,
        take: BATCH_SIZE,
        // id: trùng ngày vẫn có thứ tự cố định, file không lặp/sót dòng giữa các lô.
        orderBy: [{ purchaseDate: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          code: true,
          purchaseDate: true,
          grandTotal: true,
          shippingFee: true,
          discount: true,
          misaSyncStatus: true,
          misaOrgRefId: true,
          misaSyncedAt: true,
          branch: { select: { name: true } },
          customer: {
            select: {
              code: true,
              name: true,
              taxCode: true,
              identificationNumber: true,
              invoiceAddress: true,
              misaEmployeeCode: true,
              misaEmployeeName: true,
            },
          },
          details: {
            select: {
              id: true,
              productCode: true,
              quantity: true,
              price: true,
              discount: true,
              lineVatRate: true,
              product: { select: { code: true, vat: true } },
            },
          },
        },
      });

      if (batch.length === 0) break;

      for (const inv of batch) {
        stt++;
        const vat = planInvoiceVatFromDetails(inv);
        sheet
          .addRow({
            stt,
            branchName: inv.branch?.name ?? '',
            invoiceCode: inv.code,
            purchaseDate: new Date(inv.purchaseDate),
            customerCode: inv.customer?.code ?? '',
            customerName: inv.customer?.name ?? 'Khách lẻ',
            customerTaxCode:
              inv.customer?.taxCode ?? inv.customer?.identificationNumber ?? '',
            customerInvoiceAddress: inv.customer?.invoiceAddress ?? '',
            misaEmployeeName:
              inv.customer?.misaEmployeeName ??
              inv.customer?.misaEmployeeCode ??
              '',
            invoicePreTax: vat.totalPreTax,
            invoiceVat: vat.totalVat,
            invoiceAfterTax: vat.totalAfterTax,
            grandTotal: Number(inv.grandTotal),
            misaStatusValue: this.misaStatusLabel(inv.misaSyncStatus),
            misaOrgRefId: inv.misaOrgRefId ?? '',
            misaSyncedAt: inv.misaSyncedAt ? new Date(inv.misaSyncedAt) : '',
          })
          .commit();
      }

      cursor += batch.length;
      if (batch.length < BATCH_SIZE) break;
    }

    await workbook.commit();
  }

  // ─── EXPORT VAT 2: Chi tiết (1 dòng/sản phẩm, VAT từng dòng) ────────────────
  async exportVatDetail(
    query: InvoiceQueryDto,
    selectedColumns: string[],
    res: Response,
    currentUser: any,
  ): Promise<void> {
    const where = await this.buildInvoiceExportWhere(query, currentUser);
    const BATCH_SIZE = 500;
    const catalog = this.getVatDetailColumns();

    const activeCols =
      selectedColumns.length > 0
        ? catalog.filter((c) => selectedColumns.includes(c.key))
        : catalog;

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('Hóa đơn VAT chi tiết');

    sheet.columns = [
      { header: 'STT', key: 'stt', width: 6 },
      ...activeCols.map((c) => ({
        header: c.header,
        key: c.key,
        width: c.width,
      })),
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, size: 11 };
    headerRow.alignment = { horizontal: 'center', vertical: 'middle' };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD9E1F2' },
    };
    headerRow.commit();

    let stt = 0;
    let cursor = 0;

    while (true) {
      const batch = await this.prisma.invoice.findMany({
        where,
        skip: cursor,
        take: BATCH_SIZE,
        // id: trùng ngày vẫn có thứ tự cố định, file không lặp/sót dòng giữa các lô.
        orderBy: [{ purchaseDate: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          code: true,
          purchaseDate: true,
          createdAt: true,
          updatedAt: true,
          grandTotal: true,
          shippingFee: true,
          discount: true,
          description: true,
          misaSyncStatus: true,
          misaOrgRefId: true,
          misaSyncedAt: true,
          misaErrorMessage: true,
          branch: { select: { name: true } },
          order: { select: { code: true } },
          customer: {
            select: {
              code: true,
              name: true,
              contactNumber: true,
              phone: true,
              taxCode: true,
              identificationNumber: true,
              invoiceAddress: true,
              misaEmployeeCode: true,
              misaEmployeeName: true,
            },
          },
          soldBy: { select: { name: true } },
          creator: { select: { name: true } },
          details: {
            select: {
              id: true,
              productCode: true,
              productName: true,
              note: true,
              quantity: true,
              price: true,
              discount: true,
              lineVatRate: true,
              product: {
                select: {
                  code: true,
                  vat: true,
                  misa_code: true,
                  misa_unit: true,
                },
              },
            },
          },
        },
      });

      if (batch.length === 0) break;

      for (const inv of batch) {
        const resolveDetailVat = (d: (typeof inv.details)[number]) =>
          resolveLineVatRate(
            {
              productCode: d.product?.code ?? d.productCode,
              lineVatRate: d.lineVatRate,
            },
            Number((d.product as any)?.vat ?? 8),
          );
        // Số liệu theo chứng từ Misa: phân bổ ship/thùng xốp/giảm giá tổng HĐ,
        // đổi đơn vị BSA1 (planMisaInvoiceLines). Dòng thùng xốp đã phân bổ = 0.
        const invVat = planInvoiceVatFromDetails(inv);
        const missingMisaCode = (inv.details || []).some(
          (d) =>
            !isMisaPackagingProduct(d.product?.code ?? d.productCode) &&
            (!d.product?.misa_code || d.product.misa_code.trim() === ''),
        );

        const invData: Record<string, any> = {
          branchName: inv.branch?.name ?? '',
          invoiceCode: inv.code,
          purchaseDate: new Date(inv.purchaseDate),
          createdAt: new Date(inv.createdAt),
          updatedAt: new Date(inv.updatedAt),
          orderCode: inv.order?.code ?? '',
          customerCode: inv.customer?.code ?? '',
          customerName: inv.customer?.name ?? 'Khách lẻ',
          customerPhone:
            inv.customer?.contactNumber ?? (inv.customer as any)?.phone ?? '',
          customerTaxCode:
            inv.customer?.taxCode ?? inv.customer?.identificationNumber ?? '',
          customerInvoiceAddress: inv.customer?.invoiceAddress ?? '',
          misaEmployeeCode: inv.customer?.misaEmployeeCode ?? '',
          misaEmployeeName: inv.customer?.misaEmployeeName ?? '',
          soldByName: inv.soldBy?.name ?? '',
          creatorName: inv.creator?.name ?? '',
          description: inv.description ?? '',
          misaStatusValue: this.misaStatusLabel(inv.misaSyncStatus),
          misaOrgRefId: inv.misaOrgRefId ?? '',
          misaSyncedAt: inv.misaSyncedAt ? new Date(inv.misaSyncedAt) : '',
          missingMisaCode: missingMisaCode ? 'Có' : 'Không',
          misaErrorMessage: inv.misaErrorMessage ?? '',
          grandTotal: Number(inv.grandTotal),
          invoicePreTax: invVat.totalPreTax,
          invoiceVat: invVat.totalVat,
          invoiceAfterTax: invVat.totalAfterTax,
        };

        const detailEntries = inv.details?.length ? inv.details : [null];

        for (let i = 0; i < detailEntries.length; i++) {
          const detail = detailEntries[i];
          stt++;
          const row: Record<string, any> = { stt };

          const resolvedVat = detail ? resolveDetailVat(detail) : null;
          // KKKNT ghi chữ, không ghi 0 — không phải thuế suất 0%.
          const vatRate = resolvedVat
            ? resolvedVat.kind === 'KKKNT'
              ? resolvedVat.label
              : resolvedVat.misaVatRate
            : 0;
          const lineVat = detail ? invVat.lines[i] : null;

          for (const col of activeCols) {
            if (col.key in invData) {
              row[col.key] = invData[col.key];
            } else if (detail) {
              switch (col.key) {
                case 'productCode':
                  row[col.key] = detail.productCode ?? '';
                  break;
                case 'productName':
                  row[col.key] = detail.productName ?? '';
                  break;
                case 'misaCode':
                  row[col.key] = (detail.product as any)?.misa_code ?? '';
                  break;
                case 'misaUnit':
                  row[col.key] = (detail.product as any)?.misa_unit ?? '';
                  break;
                case 'productNote':
                  row[col.key] = detail.note ?? '';
                  break;
                case 'quantity':
                  // Số lượng theo Misa (BSA1: bao × 25 = kg).
                  row[col.key] = lineVat?.misaQuantity ?? 0;
                  break;
                case 'vatRate':
                  row[col.key] = vatRate;
                  break;
                case 'unitPriceAfterTax':
                  row[col.key] = lineVat?.unitPriceAfterTax ?? 0;
                  break;
                case 'unitPriceBeforeTax':
                  row[col.key] = lineVat?.unitPrice ?? 0;
                  break;
                case 'linePreTax':
                  row[col.key] = lineVat?.amountBeforeTax ?? 0;
                  break;
                case 'lineVat':
                  row[col.key] = lineVat?.vatAmount ?? 0;
                  break;
                case 'lineAfterTax':
                  row[col.key] = lineVat?.amountAfterTax ?? 0;
                  break;
                default:
                  row[col.key] = '';
              }
            } else {
              row[col.key] = '';
            }
          }

          sheet.addRow(row).commit();
        }
      }

      cursor += batch.length;
      if (batch.length < BATCH_SIZE) break;
    }

    await workbook.commit();
  }
}
