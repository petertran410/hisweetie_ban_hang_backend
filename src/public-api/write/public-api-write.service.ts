import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { CategoriesService } from '../../categories/categories.service';
import { CustomersService } from '../../customers/customers.service';
import { InvoicePaymentsService } from '../../invoices/invoice-payments.service';
import { InvoicesService } from '../../invoices/invoices.service';
import {
  INVOICE_STATUS,
  INVOICE_STATUS_STRING_MAP,
} from '../../invoices/dto/invoice-status.constants';
import { ORDER_STATUS } from '../../orders/dto/order-status.constants';
import { createOrderPaymentInTx } from '../../orders/order-payments.service';
import { OrdersService } from '../../orders/orders.service';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateProductDto, UpdateProductDto } from '../../products/dto';
import { ProductsService } from '../../products/products.service';
import { PublicApiClientContext } from '../core/public-api-context';
import {
  PublicApiException,
  businessRule,
  notFound,
} from '../core/public-api-errors';
import { PublicResource } from '../core/public-api-scopes';
import * as F from '../resources/resource-fields';
import { toPublicJson } from '../resources/resource-presenter';
import { PublicApiReadService } from '../read/public-api-read.service';
import {
  PublicAddressDto,
  PublicCreateCustomerDto,
  PublicUpdateAddressDto,
  PublicUpdateCustomerDto,
} from './dto/public-customer.dto';
import {
  PublicCancelDto,
  PublicCategoryDto,
  PublicCreateInvoiceDto,
  PublicCreateOrderDto,
  PublicCreatePaymentDto,
  PublicDeliveryUpdateDto,
  PublicUpdateCategoryDto,
  PublicUpdateInvoiceDto,
  PublicUpdateOrderDto,
} from './dto/public-sale.dto';
import {
  PublicApiReferenceService,
  ResolvedLine,
  isUniqueViolation,
} from './public-api-references.service';

/** Cho phép lệch làm tròn khi so số tiền thu với công nợ còn lại. */
const MONEY_EPSILON = 1;

/** Trường địa chỉ gửi lại cho CustomersService khi thay bộ địa chỉ. */
const ADDRESS_INPUT_FIELDS = [
  'label',
  'receiver',
  'contactNumber',
  'address',
  'cityCode',
  'cityName',
  'districtCode',
  'districtName',
  'wardCode',
  'wardName',
  'newCityCode',
  'newCityName',
  'newWardCode',
  'newWardName',
  'locationName',
] as const;

const pick = (source: Record<string, any>, keys: readonly string[]) =>
  Object.fromEntries(
    keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]),
  );

/**
 * Đường ghi của Public API: DTO công khai → tham chiếu nội bộ → service POS.
 * Không dựng lại logic kho/công nợ/khuyến mãi ở đây — dữ liệu đối tác tạo đi
 * đúng một đường xử lý với dữ liệu nhân viên tạo trên POS.
 */
@Injectable()
export class PublicApiWriteService {
  private readonly logger = new Logger(PublicApiWriteService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly read: PublicApiReadService,
    private readonly refs: PublicApiReferenceService,
    private readonly customers: CustomersService,
    private readonly products: ProductsService,
    private readonly categories: CategoriesService,
    private readonly orders: OrdersService,
    private readonly invoices: InvoicesService,
    private readonly invoicePayments: InvoicePaymentsService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  private async respond(
    resource: PublicResource,
    id: number,
    client: PublicApiClientContext,
    extra: Record<string, unknown> = {},
  ) {
    return {
      data: await this.read.presentById(resource, id, client),
      ...extra,
      timestamp: new Date().toISOString(),
    };
  }

  /** Bản ghi phải tồn tại và nằm trong phạm vi chi nhánh của client. */
  private async loadScoped<T extends Record<string, any>>(
    resource: 'orders' | 'invoices',
    id: number,
    client: PublicApiClientContext,
    select: Record<string, true>,
  ): Promise<T & { id: number; branchId: number }> {
    const row = await (this.prisma as any)[
      resource === 'orders' ? 'order' : 'invoice'
    ].findUnique({ where: { id }, select: { id: true, branchId: true, ...select } });
    if (
      !row ||
      (client.allowedBranchIds.length &&
        !client.allowedBranchIds.includes(Number(row.branchId)))
    ) {
      throw notFound();
    }
    return row;
  }

  // ── Khách hàng ───────────────────────────────────────────────────────────

  async createCustomer(dto: PublicCreateCustomerDto, client: PublicApiClientContext) {
    const customer = await this.refs.createCustomerWithRetry(
      { ...dto, addresses: dto.addresses ?? [] },
      client.actingUserId,
    );
    return this.respond('customers', customer.id, client);
  }

  async updateCustomer(
    id: number,
    dto: PublicUpdateCustomerDto,
    client: PublicApiClientContext,
  ) {
    await this.assertCustomer(id);
    await this.customers.update(id, dto as any, client.actingUserId);
    return this.respond('customers', id, client);
  }

  /** Ngừng hoạt động (`isActive = false`), không xóa — vẫn đọc được qua includeInactive. */
  async deactivateCustomer(id: number, client: PublicApiClientContext) {
    await this.assertCustomer(id);
    await this.customers.remove(id, client.actingUserId);
    return this.respond('customers', id, client);
  }

  async setCustomerGroups(
    id: number,
    groupIds: number[],
    client: PublicApiClientContext,
  ) {
    await this.assertCustomer(id);
    await this.customers.update(id, { groupIds } as any, client.actingUserId);
    return this.respond('customers', id, client);
  }

  /**
   * POS không có API sửa từng địa chỉ: đọc bộ hiện tại, gộp thay đổi rồi gửi cả
   * bộ qua CustomersService.update (giữ kiểm tra ≥1 địa chỉ, 1 mặc định, đồng bộ
   * Lark). Hai lệnh sửa địa chỉ cùng lúc cho cùng khách → lệnh sau thắng.
   */
  async addCustomerAddress(
    customerId: number,
    dto: PublicAddressDto,
    client: PublicApiClientContext,
  ) {
    const current = await this.currentAddresses(customerId);
    const incoming = { ...pick(dto, ADDRESS_INPUT_FIELDS), isDefault: Boolean(dto.isDefault) };
    const addresses = [
      ...current.map((address) => ({
        id: address.id,
        isDefault: dto.isDefault ? false : address.isDefault,
      })),
      incoming,
    ];
    await this.customers.update(customerId, { addresses } as any, client.actingUserId);
    const after = await this.read.listCustomerAddresses(customerId, client);
    const knownIds = new Set(current.map((address) => address.id));
    return {
      data: after.data.find((address: any) => !knownIds.has(address.id)) ?? null,
      addresses: after.data,
      timestamp: new Date().toISOString(),
    };
  }

  async updateCustomerAddress(
    customerId: number,
    addressId: number,
    dto: PublicUpdateAddressDto,
    client: PublicApiClientContext,
  ) {
    const current = await this.currentAddresses(customerId);
    if (!current.some((address) => address.id === addressId)) throw notFound();
    const addresses = current.map((address) =>
      address.id === addressId
        ? {
            id: address.id,
            ...pick(dto, ADDRESS_INPUT_FIELDS),
            isDefault: dto.isDefault ?? address.isDefault,
          }
        : {
            id: address.id,
            isDefault: dto.isDefault ? false : address.isDefault,
          },
    );
    await this.customers.update(customerId, { addresses } as any, client.actingUserId);
    const after = await this.read.listCustomerAddresses(customerId, client);
    return {
      data: after.data.find((address: any) => address.id === addressId) ?? null,
      addresses: after.data,
      timestamp: new Date().toISOString(),
    };
  }

  async deleteCustomerAddress(
    customerId: number,
    addressId: number,
    client: PublicApiClientContext,
  ) {
    const current = await this.currentAddresses(customerId);
    if (!current.some((address) => address.id === addressId)) throw notFound();
    if (current.length === 1) {
      throw businessRule('Khách hàng phải có ít nhất 1 địa chỉ giao hàng');
    }
    const addresses = current
      .filter((address) => address.id !== addressId)
      .map((address) => ({ id: address.id, isDefault: address.isDefault }));
    await this.customers.update(customerId, { addresses } as any, client.actingUserId);
    return this.read.listCustomerAddresses(customerId, client);
  }

  private async assertCustomer(id: number) {
    const found = await this.prisma.customer.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!found) throw notFound();
  }

  private async currentAddresses(customerId: number) {
    await this.assertCustomer(customerId);
    return this.prisma.customerAddress.findMany({
      where: { customerId },
      select: { id: true, isDefault: true },
      orderBy: { id: 'asc' },
    });
  }

  // ── Sản phẩm & danh mục (DTO của POS, như bản trước) ─────────────────────

  async createProduct(dto: CreateProductDto, client: PublicApiClientContext) {
    const product = await this.products.create(dto, client.actingUserId);
    return this.respond('products', (product as any).id, client);
  }

  async updateProduct(id: number, dto: UpdateProductDto, client: PublicApiClientContext) {
    await this.products.update(id, dto, client.actingUserId);
    return this.respond('products', id, client);
  }

  /** POS xóa cứng sản phẩm nên chỉ mở ngừng kinh doanh, giữ lịch sử bán/tồn kho. */
  async deactivateProduct(id: number, client: PublicApiClientContext) {
    await this.products.update(
      id,
      { isActive: false } as UpdateProductDto,
      client.actingUserId,
    );
    return this.respond('products', id, client);
  }

  async createCategory(dto: PublicCategoryDto, client: PublicApiClientContext) {
    const category = await this.categories.create(dto as any);
    return this.respond('categories', category.id, client);
  }

  async updateCategory(
    id: number,
    dto: PublicUpdateCategoryDto,
    client: PublicApiClientContext,
  ) {
    await this.categories.update(id, dto as any);
    return this.respond('categories', id, client);
  }

  // ── Đơn hàng ─────────────────────────────────────────────────────────────

  async createOrder(dto: PublicCreateOrderDto, client: PublicApiClientContext) {
    const branchId = await this.refs.resolveBranch(dto, client);
    const customerId = await this.refs.resolveCustomer(dto, { branchId, client });
    if (!customerId) {
      throw new PublicApiException(
        HttpStatus.BAD_REQUEST,
        'customer_required',
        'Đơn hàng cần customerId, customerCode hoặc customer {name, phone}',
        { field: 'customerId' },
      );
    }
    const lines = await this.refs.resolveLines(dto.items, {
      branchId,
      customerId,
      priceBookId: dto.priceBookId,
      client,
    });
    const result: any = await this.orders.create(
      {
        customerId,
        branchId,
        priceBookId: dto.priceBookId,
        orderDate: dto.orderDate,
        saleChannelId: dto.saleChannelId,
        discountAmount: dto.discount,
        discountRatio: dto.discountRatio,
        shippingFee: dto.shippingFee,
        description: dto.description,
        orderStatus: dto.orderStatus ?? 'pending',
        items: this.orderItems(lines),
        delivery: dto.delivery,
        // Đối tác tự tính khuyến mãi: giá + chiết khấu họ gửi là số ghi nhận.
        skipPromotions: true,
      },
      client.actingUserId,
    );
    return this.respond('orders', result.order.id, client, {
      warnings: result.warnings ?? [],
    });
  }

  async updateOrder(id: number, dto: PublicUpdateOrderDto, client: PublicApiClientContext) {
    const order = await this.loadScoped<{ customerId: number }>('orders', id, client, {
      customerId: true,
    });
    const lines = dto.items
      ? await this.refs.resolveLines(dto.items, {
          branchId: order.branchId,
          customerId: order.customerId,
          priceBookId: dto.priceBookId,
          client,
        })
      : undefined;
    const user = await this.actingUser(client);
    const result: any = await this.orders.update(
      id,
      {
        priceBookId: dto.priceBookId,
        orderDate: dto.orderDate,
        saleChannelId: dto.saleChannelId,
        discountAmount: dto.discount,
        discountRatio: dto.discountRatio,
        shippingFee: dto.shippingFee,
        description: dto.description,
        orderStatus: dto.orderStatus,
        items: lines ? this.orderItems(lines) : undefined,
        delivery: dto.delivery,
        skipPromotions: true,
      },
      user,
    );
    return this.respond('orders', id, client, { warnings: result?.warnings ?? [] });
  }

  /** POS chặn hủy đơn còn hóa đơn chưa hủy → hủy hóa đơn trước. */
  async cancelOrder(id: number, dto: PublicCancelDto, client: PublicApiClientContext) {
    await this.loadScoped('orders', id, client, {});
    await this.orders.cancelOrder(id, { cancelPayments: dto.cancelPayments }, client.actingUserId);
    return this.respond('orders', id, client);
  }

  /**
   * Thu tiền đơn: POS không khóa dòng đơn khi thu (2 lệnh song song có thể ra
   * trùng mã TT…-n), nên ở đây tự mở transaction có `FOR UPDATE` rồi gọi đúng
   * hàm nghiệp vụ POS dùng; nhật ký ghi sau khi commit như route nội bộ.
   */
  async createOrderPayment(
    id: number,
    dto: PublicCreatePaymentDto,
    client: PublicApiClientContext,
  ) {
    await this.loadScoped('orders', id, client, {});
    await this.refs.assertPaymentAccounts([dto]);
    const { payment, auditLog } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id} FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id },
        select: { status: true, grandTotal: true, paidAmount: true },
      });
      if (!order) throw notFound();
      if (order.status === ORDER_STATUS.CANCELLED) {
        throw new PublicApiException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'order_cancelled',
          'Đơn hàng đã hủy',
        );
      }
      const remaining = Number(order.grandTotal) - Number(order.paidAmount ?? 0);
      if (dto.amount > remaining + MONEY_EPSILON) {
        throw new PublicApiException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'overpayment',
          'Số tiền vượt quá số còn phải thu của đơn',
          { remaining },
        );
      }
      return createOrderPaymentInTx(
        tx,
        {
          orderId: id,
          amount: dto.amount,
          paymentMethod: dto.method,
          accountId: dto.accountId,
          paymentDate: dto.paymentDate,
          description: dto.note,
        },
        client.actingUserId,
      );
    });
    await this.auditLogs.create(auditLog).catch((error) =>
      this.logger.warn(`Không ghi được nhật ký thu tiền đơn ${id}: ${error?.message}`),
    );
    return this.paymentResponse('orders', payment.id, client);
  }

  private orderItems(lines: ResolvedLine[]) {
    return lines.map((line) => ({
      productId: line.productId,
      quantity: line.quantity,
      unitPrice: line.price,
      discount: line.discount,
      discountRatio: line.discountRatio,
      lineVatRate: line.lineVatRate,
      note: line.note,
    }));
  }

  // ── Hóa đơn ──────────────────────────────────────────────────────────────

  async createInvoice(dto: PublicCreateInvoiceDto, client: PublicApiClientContext) {
    const branchId = await this.refs.resolveBranch(dto, client);
    const customerId = await this.refs.resolveCustomer(dto, { branchId, client });
    const lines = await this.refs.resolveLines(dto.items, {
      branchId,
      customerId,
      priceBookId: dto.priceBookId,
      client,
    });
    await this.refs.assertPaymentAccounts(dto.payments);
    const payments = (dto.payments ?? []).map((payment) => ({
      method: payment.method,
      amount: payment.amount,
      accountId: payment.accountId,
    }));
    const paidAmount = payments.reduce((sum, payment) => sum + payment.amount, 0);
    const input: any = {
      customerId,
      branchId,
      priceBookId: dto.priceBookId,
      saleChannelId: dto.saleChannelId,
      purchaseDate: dto.purchaseDate,
      usingCod: dto.usingCod,
      description: dto.description,
      discountAmount: dto.discount,
      discountRatio: dto.discountRatio,
      shippingFee: dto.shippingFee,
      paidAmount,
      payments,
      items: lines,
      delivery: dto.delivery,
      skipPromotions: true,
    };

    // Mã HĐ sinh theo mã lớn nhất, không khóa DB → lệnh song song có thể trùng
    // mã. Toàn bộ tạo HĐ nằm trong 1 transaction đã rollback nên thử lại an toàn.
    for (let attempt = 1; ; attempt++) {
      try {
        const invoice: any = await this.invoices.create(input, client.actingUserId);
        return this.respond('invoices', invoice.id, client);
      } catch (error) {
        if (isUniqueViolation(error, 'code') && attempt < 3) {
          this.logger.warn(`Trùng mã hóa đơn khi tạo qua Public API, thử lại lần ${attempt + 1}`);
          continue;
        }
        throw error;
      }
    }
  }

  /**
   * Sửa hóa đơn. Khác bản trước: KHÔNG cho sửa nội dung hóa đơn đã giao/hoàn
   * thành (POS chỉ cho người có quyền) — chỉ đổi trạng thái/ghi chú được.
   */
  async updateInvoice(id: number, dto: PublicUpdateInvoiceDto, client: PublicApiClientContext) {
    const invoice = await this.loadScoped<{ customerId: number | null }>(
      'invoices',
      id,
      client,
      { customerId: true },
    );
    const lines = dto.items
      ? await this.refs.resolveLines(dto.items, {
          branchId: invoice.branchId,
          customerId: invoice.customerId ?? undefined,
          priceBookId: dto.priceBookId,
          client,
        })
      : undefined;
    await this.invoices.update(
      id,
      {
        priceBookId: dto.priceBookId,
        saleChannelId: dto.saleChannelId,
        purchaseDate: dto.purchaseDate,
        usingCod: dto.usingCod,
        description: dto.description,
        discountAmount: dto.discount,
        discountRatio: dto.discountRatio,
        shippingFee: dto.shippingFee,
        items: lines as any,
        delivery: dto.delivery,
        skipPromotions: lines ? true : undefined,
      },
      client.actingUserId,
    );
    return this.respond('invoices', id, client);
  }

  /** Hủy qua đúng nhánh hủy của POS: hoàn kho, tính lại công nợ (không xóa cứng). */
  async cancelInvoice(id: number, dto: PublicCancelDto, client: PublicApiClientContext) {
    await this.loadScoped('invoices', id, client, {});
    await this.invoices.update(
      id,
      { status: INVOICE_STATUS.CANCELLED, cancelPayments: dto.cancelPayments } as any,
      client.actingUserId,
      { cancellationAuthorized: true },
    );
    return this.respond('invoices', id, client);
  }

  /**
   * Thu tiền hóa đơn qua InvoicePaymentsService (khóa dòng HĐ, tạo phiếu thu,
   * tính lại công nợ). Kiểm tra HĐ chưa hủy và không thu quá số còn nợ trước khi
   * gọi; 2 lệnh song song cho cùng HĐ vẫn có thể cùng lọt kiểm tra này.
   */
  async createInvoicePayment(
    id: number,
    dto: PublicCreatePaymentDto,
    client: PublicApiClientContext,
  ) {
    const invoice = await this.loadScoped<{
      status: number;
      grandTotal: unknown;
      paidAmount: unknown;
    }>('invoices', id, client, { status: true, grandTotal: true, paidAmount: true });
    if (invoice.status === INVOICE_STATUS.CANCELLED) {
      throw new PublicApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'invoice_cancelled',
        'Hóa đơn đã hủy',
      );
    }
    const remaining = Number(invoice.grandTotal) - Number(invoice.paidAmount ?? 0);
    if (dto.amount > remaining + MONEY_EPSILON) {
      throw new PublicApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'overpayment',
        'Số tiền vượt quá số còn phải thu của hóa đơn',
        { remaining },
      );
    }
    await this.refs.assertPaymentAccounts([dto]);
    const result: any = await this.invoicePayments.create(
      {
        invoiceId: id,
        amount: dto.amount,
        paymentMethod: dto.method,
        accountId: dto.accountId,
        paymentDate: dto.paymentDate,
        notes: dto.note,
      },
      client.actingUserId,
    );
    return this.paymentResponse('invoices', result.payment.id, client);
  }

  /**
   * Cập nhật giao hàng từ đơn vị vận chuyển. `status` đi qua InvoicesService
   * (kiểm tra công nợ khi giao, ghi mốc giao, đồng bộ đơn). Mã vận đơn/phí hãng
   * POS không có service ghi → cập nhật hẹp đúng 2 cột thông tin đó.
   */
  async updateInvoiceDelivery(
    id: number,
    dto: PublicDeliveryUpdateDto,
    client: PublicApiClientContext,
  ) {
    if (dto.status === undefined && dto.trackingCode === undefined && dto.carrierFee === undefined) {
      throw businessRule('Cần ít nhất 1 trong status, trackingCode, carrierFee');
    }
    const invoice = await this.loadScoped<{ status: number }>('invoices', id, client, {
      status: true,
    });
    if (invoice.status === INVOICE_STATUS.CANCELLED) {
      throw new PublicApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'invoice_cancelled',
        'Hóa đơn đã hủy',
      );
    }

    if (dto.trackingCode !== undefined || dto.carrierFee !== undefined) {
      await this.prisma.$transaction(async (tx) => {
        const delivery = await tx.invoiceDelivery.findUnique({
          where: { invoiceId: id },
          select: { id: true },
        });
        if (!delivery) {
          throw new PublicApiException(
            HttpStatus.UNPROCESSABLE_ENTITY,
            'no_delivery',
            'Hóa đơn không có thông tin giao hàng',
          );
        }
        await tx.invoiceDelivery.update({
          where: { id: delivery.id },
          data: {
            ...(dto.trackingCode !== undefined ? { deliveryCode: dto.trackingCode } : {}),
            ...(dto.carrierFee !== undefined ? { price: dto.carrierFee } : {}),
          },
        });
        // Đổi updatedAt của HĐ để webhook/đồng bộ tăng dần thấy thay đổi.
        await tx.invoice.update({ where: { id }, data: { updatedAt: new Date() } });
      });
    }

    if (dto.status !== undefined) {
      await this.invoices.update(
        id,
        { status: INVOICE_STATUS_STRING_MAP[dto.status] } as any,
        client.actingUserId,
      );
    }
    return this.respond('invoices', id, client);
  }

  private async paymentResponse(
    resource: 'orders' | 'invoices',
    paymentId: number,
    client: PublicApiClientContext,
  ) {
    const fields = resource === 'orders' ? F.ORDER_PAYMENT : F.INVOICE_PAYMENT;
    const select = Object.fromEntries(fields.map((field) => [field, true]));
    const payment =
      resource === 'orders'
        ? await this.prisma.orderPayment.findUnique({ where: { id: paymentId }, select })
        : await this.prisma.invoicePayment.findUnique({ where: { id: paymentId }, select });
    const parentId = Number(
      (payment as any)?.[resource === 'orders' ? 'orderId' : 'invoiceId'],
    );
    return {
      data: toPublicJson(payment),
      [resource === 'orders' ? 'order' : 'invoice']: await this.read.presentById(
        resource,
        parentId,
        client,
      ),
      timestamp: new Date().toISOString(),
    };
  }

  private async actingUser(client: PublicApiClientContext) {
    const user = await this.prisma.user.findUnique({
      where: { id: client.actingUserId },
      select: { id: true, name: true, email: true },
    });
    return (
      user ?? {
        id: client.actingUserId,
        name: `Public API · ${client.name}`,
        email: 'public-api@system.local',
      }
    );
  }
}
