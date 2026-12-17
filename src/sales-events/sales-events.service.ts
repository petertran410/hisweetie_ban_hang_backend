import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSalesEventDto, UpdateSalesEventDto } from './dto';
import { salesEventQrAccount } from './sales-event-qr.util';

type Db = Prisma.TransactionClient | PrismaService;

/** Phiếu chuyển "Đã nhận". */
const TRANSFER_RECEIVED = 3;
/** Hóa đơn "Đã hủy". */
const INVOICE_CANCELLED = 2;
/** Đơn đặt hàng còn giữ hàng: Phiếu tạm, Đã xác nhận, Đã ra 1 phần hóa đơn. */
const ORDER_OPEN_STATUSES = [1, 5, 6];
/** Phiếu trả hàng đã nhập kho: Đã nhận hàng, Chờ hoàn tiền, Hoàn thành. */
const RETURN_STOCKED_STATUSES = [2, 3, 4];
/** Khóa advisory theo sự kiện: 2 thu ngân lưu cùng lúc không bán quá tồn phiếu. */
const SALES_EVENT_LOCK_KEY = 71231;

export interface SalesEventStockRow {
  productId: number;
  productCode: string;
  productName: string;
  /** Σ SL nguồn: SL nhận của phiếu chuyển + SL hóa đơn nguồn (đã trừ trả hàng) */
  received: number;
  /** Σ SL trên hóa đơn chưa hủy − SL khách trả đã nhập kho */
  sold: number;
  /** SL đơn đặt hàng đang mở chưa ra hóa đơn */
  reserved: number;
  remaining: number;
}

export interface SalesEventStockOptions {
  /** Đơn đặt hàng đang lưu: bỏ phần giữ hàng cũ của chính nó */
  excludeOrderId?: number | null;
  /** Hóa đơn đang sửa: bỏ SL cũ của chính nó */
  excludeInvoiceId?: number | null;
  /** Hóa đơn tạo/sửa từ đơn này: SL hóa đơn trừ vào phần đơn đang giữ */
  consumeOrder?: {
    orderId: number;
    items: { productId: number; quantity: number }[];
  } | null;
}

export interface ApplySalesEventParams extends SalesEventStockOptions {
  customerId?: number | null;
  branchId?: number | null;
  /** salesEventId đang lưu trên chứng từ (sửa chứng từ / tạo HĐ từ đơn) */
  existingSalesEventId?: number | null;
  /** Đang sửa hóa đơn này: là hóa đơn nguồn của sự kiện thì không phải hàng bán của sự kiện */
  sourceInvoiceId?: number | null;
  items: { productId: number; quantity: number | Prisma.Decimal }[];
}

const num = (v: unknown) => Number(v ?? 0) || 0;

type QrFields = {
  qrBankCode?: string | null;
  qrBankName?: string | null;
  qrAccountNumber?: string | null;
  qrAccountHolder?: string | null;
};

/** TK nhập tay đã chuẩn hóa; chọn TK trong POS thì bỏ TK nhập tay. */
const normalizeQr = (bankAccountId: number | null, f: QrFields) => {
  const clean = (v?: string | null) => v?.trim() || null;
  if (bankAccountId) {
    return {
      qrBankCode: null,
      qrBankName: null,
      qrAccountNumber: null,
      qrAccountHolder: null,
    };
  }
  return {
    qrBankCode: clean(f.qrBankCode),
    qrBankName: clean(f.qrBankName),
    qrAccountNumber: clean(f.qrAccountNumber)?.replace(/\s+/g, '') || null,
    qrAccountHolder: clean(f.qrAccountHolder)?.toUpperCase() || null,
  };
};

const EVENT_SOURCE_SELECT = {
  id: true,
  branchId: true,
  customerId: true,
  transferIds: true,
  invoiceIds: true,
  isActive: true,
} as const;

@Injectable()
export class SalesEventsService {
  constructor(private prisma: PrismaService) {}

  // ==================== CẤU HÌNH ====================

  async findAll() {
    const events = await this.prisma.salesEvent.findMany({
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
      include: {
        customer: {
          select: { id: true, code: true, name: true, isActive: true },
        },
        branch: { select: { id: true, name: true, isActive: true } },
        bankAccount: {
          select: {
            id: true,
            bankCode: true,
            bankName: true,
            accountNumber: true,
            accountHolder: true,
          },
        },
        _count: { select: { orders: true, invoices: true } },
      },
    });
    const transferIds = [...new Set(events.flatMap((e) => e.transferIds))];
    const transfers = transferIds.length
      ? await this.prisma.transfer.findMany({
          where: { id: { in: transferIds } },
          select: {
            id: true,
            code: true,
            fromBranchName: true,
            receivedDate: true,
            status: true,
          },
        })
      : [];
    const byId = new Map(transfers.map((t) => [t.id, t]));
    const invoiceIds = [...new Set(events.flatMap((e) => e.invoiceIds))];
    const invoices = invoiceIds.length
      ? await this.prisma.invoice.findMany({
          where: { id: { in: invoiceIds } },
          select: {
            id: true,
            code: true,
            status: true,
            purchaseDate: true,
            customer: { select: { name: true } },
            branch: { select: { name: true } },
          },
        })
      : [];
    const invById = new Map(invoices.map((i) => [i.id, i]));
    return events.map((e) => ({
      ...e,
      transfers: e.transferIds
        .map((id) => byId.get(id))
        .filter((t): t is NonNullable<typeof t> => !!t),
      invoices: e.invoiceIds
        .map((id) => invById.get(id))
        .filter((i): i is NonNullable<typeof i> => !!i),
      /** TK QR đang dùng (TK trong POS hoặc TK nhập tay) */
      qrAccount: salesEventQrAccount(e),
    }));
  }

  /** Tìm hóa đơn chưa hủy theo mã — để chọn làm hàng nguồn của sự kiện. */
  async invoiceOptions(search: string) {
    return this.prisma.invoice.findMany({
      where: {
        code: { contains: search.trim(), mode: 'insensitive' },
        status: { not: INVOICE_CANCELLED },
        // Hóa đơn bán trong sự kiện không làm nguồn được
        salesEventId: null,
      },
      orderBy: { id: 'desc' },
      take: 20,
      select: {
        id: true,
        code: true,
        status: true,
        purchaseDate: true,
        customer: { select: { name: true } },
        branch: { select: { name: true } },
        _count: { select: { details: true } },
      },
    });
  }

  /** Phiếu chuyển Đã nhận về chi nhánh — để chọn trong cấu hình sự kiện. */
  async transferOptions(branchId: number) {
    return this.prisma.transfer.findMany({
      where: { toBranchId: branchId, status: TRANSFER_RECEIVED },
      orderBy: [{ receivedDate: 'desc' }, { id: 'desc' }],
      take: 200,
      select: {
        id: true,
        code: true,
        fromBranchName: true,
        toBranchName: true,
        receivedDate: true,
        _count: { select: { details: true } },
      },
    });
  }

  async create(dto: CreateSalesEventDto, userId: number) {
    const bankAccountId = dto.bankAccountId ?? null;
    const data = {
      name: dto.name.trim(),
      customerId: dto.customerId,
      branchId: dto.branchId,
      transferIds: [...new Set(dto.transferIds ?? [])],
      invoiceIds: [...new Set(dto.invoiceIds ?? [])],
      bankAccountId,
      ...normalizeQr(bankAccountId, dto),
      isActive: dto.isActive ?? true,
      note: dto.note?.trim() || null,
    };
    await this.validateConfig(data, null);
    return this.prisma.salesEvent.create({
      data: { ...data, createdById: userId },
    });
  }

  async update(id: number, dto: UpdateSalesEventDto) {
    const current = await this.prisma.salesEvent.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Không tìm thấy sự kiện');
    const data = {
      name: dto.name !== undefined ? dto.name.trim() : current.name,
      customerId: dto.customerId ?? current.customerId,
      branchId: dto.branchId ?? current.branchId,
      transferIds:
        dto.transferIds !== undefined
          ? [...new Set(dto.transferIds)]
          : current.transferIds,
      invoiceIds:
        dto.invoiceIds !== undefined
          ? [...new Set(dto.invoiceIds)]
          : current.invoiceIds,
      bankAccountId:
        dto.bankAccountId !== undefined
          ? dto.bankAccountId
          : current.bankAccountId,
      isActive: dto.isActive ?? current.isActive,
      note: dto.note !== undefined ? dto.note?.trim() || null : current.note,
    };
    const hasDocs =
      (await this.prisma.order.count({ where: { salesEventId: id } })) +
        (await this.prisma.invoice.count({ where: { salesEventId: id } })) >
      0;
    if (
      hasDocs &&
      (data.customerId !== current.customerId ||
        data.branchId !== current.branchId)
    ) {
      throw new BadRequestException(
        'Sự kiện đã có chứng từ: không đổi được khách hàng hoặc chi nhánh',
      );
    }
    const pick = <K extends keyof QrFields>(k: K) =>
      dto[k] !== undefined ? dto[k] : current[k];
    const full = {
      ...data,
      ...normalizeQr(data.bankAccountId, {
        qrBankCode: pick('qrBankCode'),
        qrBankName: pick('qrBankName'),
        qrAccountNumber: pick('qrAccountNumber'),
        qrAccountHolder: pick('qrAccountHolder'),
      }),
    };
    await this.validateConfig(full, id, current);
    return this.prisma.salesEvent.update({ where: { id }, data: full });
  }

  async remove(id: number) {
    const current = await this.prisma.salesEvent.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Không tìm thấy sự kiện');
    const docs =
      (await this.prisma.order.count({ where: { salesEventId: id } })) +
      (await this.prisma.invoice.count({ where: { salesEventId: id } }));
    if (docs > 0) {
      throw new BadRequestException(
        'Sự kiện đã có đơn/hóa đơn: chỉ tắt được, không xóa được',
      );
    }
    await this.prisma.salesEvent.delete({ where: { id } });
    return { message: 'Đã xóa sự kiện' };
  }

  private async validateConfig(
    data: {
      customerId: number;
      branchId: number;
      transferIds: number[];
      invoiceIds: number[];
      bankAccountId: number | null;
      isActive: boolean;
    } & QrFields,
    selfId: number | null,
    /** Sự kiện trước khi sửa: chỉ kiểm khách/chi nhánh đang hoạt động khi tạo mới hoặc đổi sang khách/chi nhánh khác */
    prev?: { customerId: number; branchId: number },
  ) {
    if (!data.transferIds.length && !data.invoiceIds.length) {
      throw new BadRequestException(
        'Chọn ít nhất 1 phiếu chuyển hàng hoặc 1 hóa đơn làm hàng nguồn',
      );
    }
    const [customer, branch, transfers, invoices] = await Promise.all([
      this.prisma.customer.findUnique({
        where: { id: data.customerId },
        select: { id: true, isActive: true },
      }),
      this.prisma.branch.findUnique({
        where: { id: data.branchId },
        select: { id: true, isActive: true },
      }),
      this.prisma.transfer.findMany({
        where: { id: { in: data.transferIds } },
        select: { id: true, code: true, status: true, toBranchId: true },
      }),
      this.prisma.invoice.findMany({
        where: { id: { in: data.invoiceIds } },
        select: { id: true, code: true, status: true, salesEventId: true },
      }),
    ]);
    if (!customer) throw new BadRequestException('Khách hàng không tồn tại');
    if (!branch) throw new BadRequestException('Chi nhánh không tồn tại');
    if (!customer.isActive && prev?.customerId !== data.customerId) {
      throw new BadRequestException('Khách hàng đã ngừng hoạt động');
    }
    if (!branch.isActive && prev?.branchId !== data.branchId) {
      throw new BadRequestException('Chi nhánh đã ngừng hoạt động');
    }
    if (transfers.length !== data.transferIds.length) {
      throw new BadRequestException('Có phiếu chuyển hàng không tồn tại');
    }
    const bad = transfers.filter(
      (t) => t.status !== TRANSFER_RECEIVED || t.toBranchId !== data.branchId,
    );
    if (bad.length) {
      throw new BadRequestException(
        `Phiếu chuyển phải ở trạng thái Đã nhận và nhận về chi nhánh của sự kiện: ${bad
          .map((t) => t.code)
          .join(', ')}`,
      );
    }
    if (invoices.length !== data.invoiceIds.length) {
      throw new BadRequestException('Có hóa đơn không tồn tại');
    }
    const badInvoices = invoices.filter(
      (i) => i.status === INVOICE_CANCELLED || i.salesEventId !== null,
    );
    if (badInvoices.length) {
      throw new BadRequestException(
        `Hóa đơn nguồn phải chưa hủy và không phải hóa đơn bán trong sự kiện: ${badInvoices
          .map((i) => i.code)
          .join(', ')}`,
      );
    }
    const manual = [
      data.qrBankCode,
      data.qrAccountNumber,
      data.qrAccountHolder,
    ];
    if (!data.bankAccountId && manual.some(Boolean)) {
      if (!manual.every(Boolean)) {
        throw new BadRequestException(
          'TK nhập tay: cần đủ ngân hàng, số tài khoản và chủ tài khoản',
        );
      }
      if (!/^[0-9A-Za-z]{4,30}$/.test(data.qrAccountNumber!)) {
        throw new BadRequestException(
          'Số tài khoản chỉ gồm chữ số / chữ cái, 4–30 ký tự',
        );
      }
    }
    if (data.bankAccountId) {
      const bank = await this.prisma.bankAccount.findUnique({
        where: { id: data.bankAccountId },
        select: { id: true },
      });
      if (!bank)
        throw new BadRequestException('Tài khoản ngân hàng không tồn tại');
    }
    if (data.isActive) {
      const clash = await this.prisma.salesEvent.findFirst({
        where: {
          customerId: data.customerId,
          branchId: data.branchId,
          isActive: true,
          ...(selfId ? { id: { not: selfId } } : {}),
        },
        select: { name: true },
      });
      if (clash) {
        throw new BadRequestException(
          `Khách này đã có sự kiện đang bật ở chi nhánh này: "${clash.name}". Tắt sự kiện đó trước.`,
        );
      }
    }
  }

  // ==================== DÙNG Ở POS ====================

  /** Sự kiện đang bật của (khách, chi nhánh) — null nếu không có. */
  async findActive(customerId: number, branchId: number) {
    const ev = await this.prisma.salesEvent.findFirst({
      where: { customerId, branchId, isActive: true },
      select: {
        id: true,
        name: true,
        customerId: true,
        branchId: true,
        transferIds: true,
        invoiceIds: true,
        qrBankCode: true,
        qrBankName: true,
        qrAccountNumber: true,
        qrAccountHolder: true,
        bankAccount: {
          select: {
            id: true,
            bankCode: true,
            bankName: true,
            accountNumber: true,
            accountHolder: true,
          },
        },
      },
    });
    if (!ev) return null;
    return {
      id: ev.id,
      name: ev.name,
      customerId: ev.customerId,
      branchId: ev.branchId,
      transferIds: ev.transferIds,
      invoiceIds: ev.invoiceIds,
      // TK QR đang dùng: TK trong POS hoặc TK nhập tay (web/app đọc field này)
      bankAccount: salesEventQrAccount(ev),
    };
  }

  async getStock(
    id: number,
    opts: SalesEventStockOptions = {},
  ): Promise<SalesEventStockRow[]> {
    const event = await this.prisma.salesEvent.findUnique({ where: { id } });
    if (!event) throw new NotFoundException('Không tìm thấy sự kiện');
    let excludeOrderId = opts.excludeOrderId;
    // Sửa hóa đơn tạo từ đơn: SL hóa đơn lấy từ phần đơn đang giữ → bỏ luôn phần giữ của đơn đó
    if (opts.excludeInvoiceId && !excludeOrderId) {
      const inv = await this.prisma.invoice.findUnique({
        where: { id: opts.excludeInvoiceId },
        select: { orderId: true },
      });
      excludeOrderId = inv?.orderId ?? undefined;
    }
    const map = await this.computeStock(this.prisma, event, {
      excludeOrderId,
      excludeInvoiceId: opts.excludeInvoiceId,
    });
    return [...map.values()].sort((a, b) =>
      a.productCode.localeCompare(b.productCode),
    );
  }

  /**
   * Tồn phiếu theo SP (đơn vị cơ bản — quantity trên chứng từ đã là đơn vị cơ bản):
   * remaining = Σ SL nhận các phiếu − (Σ SL hóa đơn chưa hủy − SL trả đã nhập kho) − SL đơn đang giữ.
   */
  async computeStock(
    db: Db,
    event: {
      id: number;
      branchId: number;
      transferIds: number[];
      invoiceIds: number[];
    },
    opts: SalesEventStockOptions,
  ): Promise<Map<number, SalesEventStockRow>> {
    const rows = new Map<number, SalesEventStockRow>();
    const row = (productId: number, code = '', name = '') => {
      let r = rows.get(productId);
      if (!r) {
        r = {
          productId,
          productCode: code,
          productName: name,
          received: 0,
          sold: 0,
          reserved: 0,
          remaining: 0,
        };
        rows.set(productId, r);
      }
      return r;
    };

    // 1. Nhận từ phiếu chuyển
    if (event.transferIds.length) {
      const details = await db.transferDetail.findMany({
        where: {
          transferId: { in: event.transferIds },
          transfer: {
            status: TRANSFER_RECEIVED,
            toBranchId: event.branchId,
          },
        },
        select: {
          productId: true,
          productCode: true,
          productName: true,
          receivedQuantity: true,
        },
      });
      for (const d of details) {
        row(d.productId, d.productCode, d.productName).received += num(
          d.receivedQuantity,
        );
      }
    }

    // 1b. Hóa đơn nguồn: SL trên hóa đơn chưa hủy − SL trả đã nhập kho của chính hóa đơn đó
    if (event.invoiceIds.length) {
      const srcWhere: Prisma.InvoiceWhereInput = {
        id: { in: event.invoiceIds },
        status: { not: INVOICE_CANCELLED },
      };
      const srcDetails = await db.invoiceDetail.findMany({
        where: { productId: { not: null }, invoice: srcWhere },
        select: {
          productId: true,
          productCode: true,
          productName: true,
          quantity: true,
        },
      });
      for (const d of srcDetails) {
        row(d.productId!, d.productCode, d.productName).received += num(
          d.quantity,
        );
      }
      const srcReturned = await db.returnOrderDetail.findMany({
        where: {
          returnOrder: { status: { in: RETURN_STOCKED_STATUSES } },
          invoice: srcWhere,
        },
        select: {
          productId: true,
          productCode: true,
          productName: true,
          confirmedQuantity: true,
        },
      });
      for (const d of srcReturned) {
        row(d.productId, d.productCode, d.productName).received -= num(
          d.confirmedQuantity,
        );
      }
    }

    // Hóa đơn nguồn không phải hàng bán của sự kiện
    const invoiceWhere: Prisma.InvoiceWhereInput = {
      salesEventId: event.id,
      status: { not: INVOICE_CANCELLED },
      id: {
        notIn: event.invoiceIds,
        ...(opts.excludeInvoiceId ? { not: opts.excludeInvoiceId } : {}),
      },
    };

    // 2. Đã bán trên hóa đơn
    const sold = await db.invoiceDetail.findMany({
      where: { productId: { not: null }, invoice: invoiceWhere },
      select: {
        productId: true,
        productCode: true,
        productName: true,
        quantity: true,
      },
    });
    for (const d of sold) {
      row(d.productId!, d.productCode, d.productName).sold += num(d.quantity);
    }

    // 3. Khách trả hàng đã nhập kho → cộng lại
    const returned = await db.returnOrderDetail.findMany({
      where: {
        returnOrder: { status: { in: RETURN_STOCKED_STATUSES } },
        invoice: invoiceWhere,
      },
      select: {
        productId: true,
        productCode: true,
        productName: true,
        confirmedQuantity: true,
      },
    });
    for (const d of returned) {
      row(d.productId, d.productCode, d.productName).sold -= num(
        d.confirmedQuantity,
      );
    }

    // 4. Đơn đặt hàng đang giữ hàng = SL đặt − SL đã ra hóa đơn (chưa hủy)
    const orderItems = await db.orderItem.findMany({
      where: {
        order: {
          salesEventId: event.id,
          status: { in: ORDER_OPEN_STATUSES },
          ...(opts.excludeOrderId ? { id: { not: opts.excludeOrderId } } : {}),
        },
      },
      select: {
        orderId: true,
        productId: true,
        productCode: true,
        productName: true,
        quantity: true,
      },
    });
    if (orderItems.length) {
      const key = (orderId: number, productId: number) =>
        `${orderId}:${productId}`;
      const ordered = new Map<string, number>();
      for (const it of orderItems) {
        const k = key(it.orderId, it.productId);
        ordered.set(k, (ordered.get(k) || 0) + num(it.quantity));
        row(it.productId, it.productCode, it.productName);
      }
      const orderIds = [...new Set(orderItems.map((it) => it.orderId))];
      const invoiced = new Map<string, number>();
      const invoicedRows = await db.invoiceDetail.findMany({
        where: {
          productId: { not: null },
          invoice: {
            orderId: { in: orderIds },
            status: { not: INVOICE_CANCELLED },
            ...(opts.excludeInvoiceId
              ? { id: { not: opts.excludeInvoiceId } }
              : {}),
          },
        },
        select: {
          productId: true,
          quantity: true,
          invoice: { select: { orderId: true } },
        },
      });
      for (const d of invoicedRows) {
        const k = key(d.invoice.orderId!, d.productId!);
        invoiced.set(k, (invoiced.get(k) || 0) + num(d.quantity));
      }
      if (opts.consumeOrder) {
        for (const it of opts.consumeOrder.items) {
          const k = key(opts.consumeOrder.orderId, it.productId);
          invoiced.set(k, (invoiced.get(k) || 0) + num(it.quantity));
        }
      }
      for (const [k, qty] of ordered) {
        const productId = Number(k.split(':')[1]);
        row(productId).reserved += Math.max(0, qty - (invoiced.get(k) || 0));
      }
    }

    for (const r of rows.values()) {
      r.remaining = r.received - r.sold - r.reserved;
    }
    return rows;
  }

  /**
   * Gắn sự kiện cho chứng từ đang lưu (trong transaction) và chặn nếu bán SP ngoài phiếu
   * hoặc vượt tồn phiếu. Trả về salesEventId cần lưu (null = không thuộc sự kiện).
   * Sự kiện đã tắt: giữ nguyên salesEventId cũ, không kiểm tra.
   */
  async applyToDocument(
    tx: Prisma.TransactionClient,
    params: ApplySalesEventParams,
  ): Promise<number | null> {
    let event: {
      id: number;
      branchId: number;
      customerId: number;
      transferIds: number[];
      invoiceIds: number[];
      isActive: boolean;
    } | null = null;

    if (params.existingSalesEventId) {
      event = await tx.salesEvent.findUnique({
        where: { id: params.existingSalesEventId },
        select: EVENT_SOURCE_SELECT,
      });
      // Đổi khách/chi nhánh trên chứng từ → xác định lại từ đầu
      if (
        event &&
        ((params.customerId && params.customerId !== event.customerId) ||
          (params.branchId && params.branchId !== event.branchId))
      ) {
        event = null;
      } else if (event && !event.isActive) {
        return event.id;
      }
    }
    if (!event) {
      if (!params.customerId || !params.branchId) return null;
      event = await tx.salesEvent.findFirst({
        where: {
          customerId: params.customerId,
          branchId: params.branchId,
          isActive: true,
        },
        select: EVENT_SOURCE_SELECT,
      });
      if (!event) return null;
    }

    // Sửa chính hóa đơn nguồn của sự kiện: không phải hàng bán của sự kiện
    if (
      params.sourceInvoiceId &&
      event.invoiceIds.includes(params.sourceInvoiceId)
    ) {
      return null;
    }

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SALES_EVENT_LOCK_KEY}::integer, ${event.id}::integer)`;

    const draft = new Map<number, number>();
    for (const it of params.items) {
      if (!it.productId) continue;
      draft.set(
        it.productId,
        (draft.get(it.productId) || 0) + num(it.quantity),
      );
    }
    const stock = await this.computeStock(tx, event, params);

    const notInTransfer: number[] = [];
    const over: string[] = [];
    for (const [productId, qty] of draft) {
      if (qty <= 0) continue;
      const r = stock.get(productId);
      if (!r || r.received <= 0) {
        notInTransfer.push(productId);
        continue;
      }
      if (qty > r.remaining + 1e-9) {
        over.push(
          `${r.productCode} ${r.productName}: còn ${Math.max(0, r.remaining)}, đang bán ${qty}`,
        );
      }
    }
    const messages: string[] = [];
    if (notInTransfer.length) {
      const products = await tx.product.findMany({
        where: { id: { in: notInTransfer } },
        select: { code: true, name: true },
      });
      messages.push(
        `Không có trong hàng nguồn của sự kiện (phiếu chuyển / hóa đơn): ${products
          .map((p) => `${p.code} ${p.name}`)
          .join(', ')}`,
      );
    }
    if (over.length) {
      messages.push(`Vượt tồn phiếu sự kiện — ${over.join('; ')}`);
    }
    if (messages.length) {
      throw new BadRequestException(messages.join('. '));
    }
    return event.id;
  }

  /**
   * Sửa hóa đơn nguồn tạo bản .xx mới (bản cũ bị hủy): chuyển liên kết sang bản mới để
   * hàng nguồn của sự kiện không mất.
   */
  async replaceSourceInvoice(
    tx: Prisma.TransactionClient,
    oldInvoiceId: number,
    newInvoiceId: number,
  ) {
    await tx.$executeRaw`UPDATE sales_events SET invoice_ids = array_replace(invoice_ids, ${oldInvoiceId}::integer, ${newInvoiceId}::integer) WHERE ${oldInvoiceId}::integer = ANY(invoice_ids)`;
  }
}
