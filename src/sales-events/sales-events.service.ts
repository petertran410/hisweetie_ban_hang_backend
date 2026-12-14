import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSalesEventDto, UpdateSalesEventDto } from './dto';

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
  /** Σ SL nhận của các phiếu chuyển */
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
  items: { productId: number; quantity: number | Prisma.Decimal }[];
}

const num = (v: unknown) => Number(v ?? 0) || 0;

@Injectable()
export class SalesEventsService {
  constructor(private prisma: PrismaService) {}

  // ==================== CẤU HÌNH ====================

  async findAll() {
    const events = await this.prisma.salesEvent.findMany({
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
      include: {
        customer: { select: { id: true, code: true, name: true } },
        branch: { select: { id: true, name: true } },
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
    return events.map((e) => ({
      ...e,
      transfers: e.transferIds
        .map((id) => byId.get(id))
        .filter((t): t is NonNullable<typeof t> => !!t),
    }));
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
    const data = {
      name: dto.name.trim(),
      customerId: dto.customerId,
      branchId: dto.branchId,
      transferIds: [...new Set(dto.transferIds)],
      bankAccountId: dto.bankAccountId ?? null,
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
    await this.validateConfig(data, id);
    return this.prisma.salesEvent.update({ where: { id }, data });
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
      bankAccountId: number | null;
      isActive: boolean;
    },
    selfId: number | null,
  ) {
    if (!data.transferIds.length) {
      throw new BadRequestException('Chọn ít nhất 1 phiếu chuyển hàng');
    }
    const [customer, branch, transfers] = await Promise.all([
      this.prisma.customer.findUnique({
        where: { id: data.customerId },
        select: { id: true },
      }),
      this.prisma.branch.findUnique({
        where: { id: data.branchId },
        select: { id: true },
      }),
      this.prisma.transfer.findMany({
        where: { id: { in: data.transferIds } },
        select: { id: true, code: true, status: true, toBranchId: true },
      }),
    ]);
    if (!customer) throw new BadRequestException('Khách hàng không tồn tại');
    if (!branch) throw new BadRequestException('Chi nhánh không tồn tại');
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
    return this.prisma.salesEvent.findFirst({
      where: { customerId, branchId, isActive: true },
      select: {
        id: true,
        name: true,
        customerId: true,
        branchId: true,
        transferIds: true,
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
    event: { id: number; branchId: number; transferIds: number[] },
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

    const invoiceWhere: Prisma.InvoiceWhereInput = {
      salesEventId: event.id,
      status: { not: INVOICE_CANCELLED },
      ...(opts.excludeInvoiceId ? { id: { not: opts.excludeInvoiceId } } : {}),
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
      isActive: boolean;
    } | null = null;

    if (params.existingSalesEventId) {
      event = await tx.salesEvent.findUnique({
        where: { id: params.existingSalesEventId },
        select: {
          id: true,
          branchId: true,
          customerId: true,
          transferIds: true,
          isActive: true,
        },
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
        select: {
          id: true,
          branchId: true,
          customerId: true,
          transferIds: true,
          isActive: true,
        },
      });
      if (!event) return null;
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
        `Không có trong phiếu chuyển của sự kiện: ${products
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
}
