import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PriceBooksService } from '../../price-books/price-books.service';
import {
  PublicApiClientContext,
  hasScope,
} from '../core/public-api-context';
import {
  badRequest,
  branchForbidden,
  notFound,
} from '../core/public-api-errors';
import { PublicResource, normalizeResource } from '../core/public-api-scopes';
import { PublicApiListQueryDto } from '../dto/public-api-list-query.dto';
import { PublicCustomerLedgerQueryDto } from '../dto/public-customer-ledger-query.dto';
import { PublicPriceQueryDto } from '../dto/public-price-query.dto';
import * as F from '../resources/resource-fields';
import {
  PresentContext,
  buildSelect,
  parseList,
  present,
  resolveIncludes,
  toPublicJson,
} from '../resources/resource-presenter';
import {
  EXTRA_FILTERS,
  INT_FILTERS,
  RESOURCES,
  ResourceDef,
  changeFieldOf,
  keyFieldOf,
  supportsSync,
  supportsWebhook,
} from '../resources/resource-registry';
import {
  KeysetPosition,
  afterPosition,
  decodeCursor,
  encodeCursor,
} from './public-api-cursor';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const MAX_LIST_FILTER = 100;

type Where = { AND: Record<string, unknown>[] };

export interface ChangeBatch {
  /** Dòng đã chiếu công khai, còn giữ `createdAt`/`updatedAt` dạng ISO. */
  rows: Record<string, any>[];
  last: KeysetPosition | null;
  hasMore: boolean;
}

export interface PriceInfo {
  price: number;
  priceBookId: number | null;
  priceBookName: string | null;
}

const select = (fields: readonly string[]) =>
  Object.fromEntries(fields.map((field) => [field, true]));

/**
 * Đọc dữ liệu cho Public API. Mọi truy vấn đi qua registry: chỉ trường trong
 * whitelist, chỉ quan hệ khai báo, và luôn áp giới hạn chi nhánh của client.
 */
@Injectable()
export class PublicApiReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly priceBooks: PriceBooksService,
  ) {}

  resolve(resource: string): ResourceDef {
    const name = normalizeResource(resource);
    if (!name) {
      throw badRequest(`Unsupported public API resource: ${resource}`);
    }
    return RESOURCES[name];
  }

  presentContext(client: PublicApiClientContext): PresentContext {
    return {
      canSeeCost: hasScope(client, 'inventory-cost:read'),
      allowedBranchIds: client.allowedBranchIds,
    };
  }

  // ── Danh sách / chi tiết ──────────────────────────────────────────────────

  async list(
    resource: string,
    query: PublicApiListQueryDto,
    client: PublicApiClientContext,
  ) {
    const def = this.resolve(resource);
    const ctx = this.presentContext(client);
    const where = await this.buildWhere(def, query, client);
    const includeKeys = resolveIncludes(def, parseList(query.include));
    const relationWhere = await this.relationWhere(def, query, includeKeys);
    const selectArg = buildSelect(def, includeKeys, ctx, relationWhere);
    const pageSize = Math.min(
      Math.max(query.pageSize || DEFAULT_PAGE_SIZE, 1),
      MAX_PAGE_SIZE,
    );
    const delegate = this.delegate(def);

    if (query.mode === 'cursor' || query.cursor) {
      return this.listByCursor(def, query, where, selectArg, includeKeys, pageSize);
    }

    const currentItem = Math.max(query.currentItem || 0, 0);
    const [total, rows] = await this.prisma.$transaction([
      delegate.count({ where }),
      delegate.findMany({
        where,
        select: selectArg,
        orderBy: this.orderBy(def, query),
        skip: currentItem,
        take: pageSize,
      }),
    ]);

    // Envelope theo tài liệu KiotViet Public API — giữ nguyên cho đối tác cũ.
    return {
      total,
      pageSize,
      currentItem,
      data: rows.map((row: unknown) => present(def, row, includeKeys)),
      timestamp: new Date().toISOString(),
    };
  }

  async get(
    resource: string,
    id: number,
    includeParam: string | undefined,
    client: PublicApiClientContext,
  ) {
    const def = this.resolve(resource);
    if (keyFieldOf(def) !== 'id') {
      throw badRequest(
        `Resource ${def.resource} không có id số, tra bằng GET /${def.resource}/code/{${keyFieldOf(def)}}`,
        { field: 'id' },
        'lookup_not_supported',
      );
    }
    return this.findOne(def, { id }, includeParam, client);
  }

  async getByCode(
    resource: string,
    code: string,
    includeParam: string | undefined,
    client: PublicApiClientContext,
  ) {
    const def = this.resolve(resource);
    if (!def.codeField) {
      throw badRequest(`Resource ${def.resource} không tra cứu theo mã`);
    }
    return this.findOne(def, { [def.codeField]: code }, includeParam, client);
  }

  /** Chiếu 1 dòng theo id cho đường ghi: trả về đúng hình dạng như khi đọc. */
  async presentById(
    resource: PublicResource,
    id: number,
    client: PublicApiClientContext,
  ) {
    const result = await this.findOne(RESOURCES[resource], { id }, undefined, client);
    return result.data;
  }

  private async findOne(
    def: ResourceDef,
    where: Record<string, unknown>,
    includeParam: string | undefined,
    client: PublicApiClientContext,
  ) {
    const includeKeys = resolveIncludes(
      def,
      parseList(includeParam),
      def.getAlways ?? [],
    );
    const selectArg = buildSelect(def, includeKeys, this.presentContext(client));
    const row = await this.delegate(def).findFirst({ where, select: selectArg });
    if (!row || !this.inBranchScope(def, row, client)) throw notFound();
    return {
      data: present(def, row, includeKeys),
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Vị trí con trỏ của 1 dòng. Bảng theo `id`: thời điểm lấy `createdAt` (hoặc
   * ngày nghiệp vụ) chỉ để hiển thị/eventId — điều kiện lọc chỉ so `id`.
   */
  private positionOf(def: ResourceDef, row: Record<string, any>): KeysetPosition {
    const field = changeFieldOf(def);
    const time =
      field === 'id'
        ? (row.createdAt ?? (def.businessDate ? row[def.businessDate] : null))
        : row[field];
    return { updatedAt: new Date(time ?? 0), id: Number(row.id) };
  }

  /**
   * Mốc bắt đầu của webhook mới: từ lúc đăng ký, không dội lại lịch sử. Bảng
   * theo `id` → bắt đầu sau `id` lớn nhất hiện có.
   */
  async startPosition(resource: PublicResource): Promise<KeysetPosition> {
    const def = RESOURCES[resource];
    if (changeFieldOf(def) !== 'id') return { updatedAt: new Date(), id: 0 };
    const agg = await this.delegate(def).aggregate({ _max: { id: true } });
    return { updatedAt: new Date(), id: Number(agg._max.id ?? 0) };
  }

  /**
   * Lô thay đổi theo `(cột thay đổi, id)` cho webhook. Không lọc trạng thái
   * hoạt động (đối tác cần biết cả bản ghi vừa bị tắt), vẫn áp chi nhánh + giá vốn.
   */
  async listChanges(
    resource: PublicResource,
    options: {
      after?: KeysetPosition | null;
      until?: Date | null;
      take?: number;
      client: PublicApiClientContext;
    },
  ): Promise<ChangeBatch> {
    const def = RESOURCES[resource];
    if (!supportsWebhook(def)) {
      throw badRequest(`Resource ${def.resource} không hỗ trợ webhook`);
    }
    const field = changeFieldOf(def);
    const take = Math.min(Math.max(options.take || 100, 1), 100);
    const and: Record<string, unknown>[] = [];
    const after = afterPosition(options.after, field);
    if (after) and.push(after);
    // Bảng theo `id` không có mốc thời gian lưu → không áp độ trễ an toàn.
    if (options.until && field !== 'id') {
      and.push({ [field]: { lte: options.until } });
    }
    const branch = this.branchWhere(def, [], options.client);
    if (branch) and.push(branch);
    const includeKeys = resolveIncludes(def, def.webhookIncludes ?? []);
    const rows = await this.delegate(def).findMany({
      where: { AND: and },
      select: buildSelect(def, includeKeys, this.presentContext(options.client)),
      orderBy: this.syncOrder(def),
      take,
    });
    const lastRow = rows.length ? rows[rows.length - 1] : null;
    return {
      rows: rows.map((row: unknown) => present(def, row, includeKeys)),
      last: lastRow ? this.positionOf(def, lastRow) : null,
      hasMore: rows.length === take,
    };
  }

  private async listByCursor(
    def: ResourceDef,
    query: PublicApiListQueryDto,
    where: Where,
    selectArg: Record<string, unknown>,
    includeKeys: string[],
    pageSize: number,
  ) {
    if (!supportsSync(def)) {
      throw badRequest(
        `Resource ${def.resource} không hỗ trợ phân trang con trỏ, dùng pageSize/currentItem`,
        undefined,
        'cursor_not_supported',
      );
    }
    const field = changeFieldOf(def);
    if (
      (query.orderBy && query.orderBy !== field) ||
      query.orderDirection === 'desc'
    ) {
      throw badRequest(
        `Phân trang con trỏ luôn sắp theo ${field} tăng dần; bỏ orderBy/orderDirection`,
        undefined,
        'invalid_cursor_combination',
      );
    }
    const position = query.cursor
      ? decodeCursor(def.resource, query.cursor)
      : null;
    const after = afterPosition(position, field);
    if (after) where.AND.push(after);

    const rows = await this.delegate(def).findMany({
      where,
      select: selectArg,
      orderBy: this.syncOrder(def),
      take: pageSize + 1,
    });
    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    const lastRow = page.length ? page[page.length - 1] : null;
    return {
      pageSize,
      hasMore,
      // Luôn trả con trỏ (kể cả trang cuối) để đối tác lưu làm mốc đồng bộ lần sau.
      nextCursor: lastRow
        ? encodeCursor(def.resource, this.positionOf(def, lastRow))
        : (query.cursor ?? null),
      data: page.map((row: unknown) => present(def, row, includeKeys)),
      timestamp: new Date().toISOString(),
    };
  }

  // ── Điều kiện lọc ─────────────────────────────────────────────────────────

  private async buildWhere(
    def: ResourceDef,
    query: PublicApiListQueryDto,
    client: PublicApiClientContext,
  ): Promise<Where> {
    const and: Record<string, unknown>[] = [];

    if (def.activeField && !query.includeInactive) {
      and.push({ [def.activeField]: true });
    }
    if (query.lastModifiedFrom || query.lastModifiedTo) {
      const field = changeFieldOf(def);
      if (field === 'id') {
        throw this.unsupported(def, 'lastModifiedFrom/lastModifiedTo (dùng fromDate/toDate)');
      }
      and.push({ [field]: this.range(query.lastModifiedFrom, query.lastModifiedTo) });
    }
    if (query.search && def.search?.length) {
      and.push({
        OR: def.search.map((item) => ({
          [item.field]: {
            contains: query.search,
            ...(item.insensitive ? { mode: 'insensitive' } : {}),
          },
        })),
      });
    }

    const branch = this.branchWhere(def, this.parseIds(query.branchIds), client);
    if (branch) and.push(branch);

    const customerIds = this.parseIds(query.customerIds);
    if (def.customerField && customerIds.length) {
      and.push({ [def.customerField]: { in: customerIds } });
    }

    if (query.status && def.status) {
      const values = parseList(query.status);
      and.push({
        [def.status.field]: {
          in:
            def.status.kind === 'int'
              ? values.map(Number).filter(Number.isFinite)
              : values,
        },
      });
    }

    // ── Bộ lọc mới: resource không hỗ trợ thì báo lỗi rõ thay vì lờ đi ──
    if (query.codes) {
      if (!def.codeField) throw this.unsupported(def, 'codes');
      and.push({ [def.codeField]: { in: this.limited(parseList(query.codes), 'codes') } });
    }
    if (query.phone) {
      if (!def.phoneFields) throw this.unsupported(def, 'phone');
      const digits = query.phone.replace(/\D/g, '');
      if (digits.length < 3) {
        throw badRequest('phone cần ít nhất 3 chữ số', { field: 'phone' });
      }
      and.push({
        OR: def.phoneFields.map((field) => ({ [field]: { contains: digits } })),
      });
    }
    for (const name of EXTRA_FILTERS) {
      const raw = query[name];
      if (!raw) continue;
      const column = def.filters?.[name];
      if (!column) throw this.unsupported(def, name);
      const values: (number | string)[] = INT_FILTERS.has(name)
        ? this.parseIds(raw)
        : parseList(raw);
      and.push({ [column]: { in: this.limited(values, name) } });
    }
    if ((query.productIds || query.productCodes) && !def.productFilter) {
      throw this.unsupported(def, query.productIds ? 'productIds' : 'productCodes');
    }
    if (def.productFilter && !def.productFilter.include) {
      const productIds = await this.resolveProductIds(query);
      if (productIds) and.push({ productId: { in: productIds } });
    }
    if (query.fromDate || query.toDate) {
      if (!def.businessDate) throw this.unsupported(def, 'fromDate/toDate');
      and.push({ [def.businessDate]: this.range(query.fromDate, query.toDate) });
    }

    return { AND: and };
  }

  /** Lọc dòng con theo sản phẩm (vd `price-books?include=details&productCodes=`). */
  private async relationWhere(
    def: ResourceDef,
    query: PublicApiListQueryDto,
    includeKeys: string[],
  ) {
    const key = def.productFilter?.include;
    if (!key || !includeKeys.includes(key)) return {};
    const productIds = await this.resolveProductIds(query);
    return productIds ? { [key]: { productId: { in: productIds } } } : {};
  }

  private async resolveProductIds(query: {
    productIds?: string;
    productCodes?: string;
  }): Promise<number[] | null> {
    if (!query.productIds && !query.productCodes) return null;
    const ids = this.parseIds(query.productIds);
    const codes = parseList(query.productCodes);
    this.limited([...ids, ...codes], 'productIds/productCodes');
    if (codes.length) {
      const rows = await this.prisma.product.findMany({
        where: { code: { in: codes } },
        select: { id: true },
      });
      ids.push(...rows.map((row) => row.id));
    }
    return ids;
  }

  /**
   * Chi nhánh: `branchIds` đối tác gửi ∩ chi nhánh client được phép (nếu
   * resource bị giới hạn). Gửi chi nhánh ngoài phạm vi → rỗng, không lộ dữ liệu.
   */
  private branchWhere(
    def: ResourceDef,
    requested: number[],
    client: PublicApiClientContext,
  ): Record<string, unknown> | null {
    if (!def.branch) return null;
    const allowed = def.branch.restrict ? client.allowedBranchIds : [];
    if (!requested.length && !allowed.length) return null;
    const ids = !allowed.length
      ? requested
      : requested.length
        ? requested.filter((id) => allowed.includes(id))
        : [...allowed];
    const conditions = def.branch.fields.map((field) => ({
      [field]: { in: ids },
    }));
    return conditions.length === 1 ? conditions[0] : { OR: conditions };
  }

  private inBranchScope(
    def: ResourceDef,
    row: Record<string, any>,
    client: PublicApiClientContext,
  ) {
    if (!def.branch?.restrict || !client.allowedBranchIds.length) return true;
    return def.branch.fields.some((field) =>
      client.allowedBranchIds.includes(Number(row[field])),
    );
  }

  assertBranchAllowed(client: PublicApiClientContext, branchId: number) {
    if (
      client.allowedBranchIds.length &&
      !client.allowedBranchIds.includes(branchId)
    ) {
      throw branchForbidden(branchId);
    }
  }

  private orderBy(def: ResourceDef, query: PublicApiListQueryDto) {
    const direction: 'asc' | 'desc' =
      query.orderDirection === 'desc' ? 'desc' : 'asc';
    const field = query.orderBy || this.defaultSort(def);
    if (!def.sortable.includes(field)) {
      throw badRequest(
        `Resource ${def.resource} không sắp xếp được theo "${field}"`,
        { field: 'orderBy', allowed: def.sortable },
      );
    }
    const key = keyFieldOf(def);
    if (field === key) return [{ [key]: direction }];
    return [{ [field]: direction }, { [key]: direction }];
  }

  /** Mặc định sắp theo cột thay đổi (bảng chỉ thêm dòng: theo `id`). */
  private defaultSort(def: ResourceDef) {
    return changeFieldOf(def);
  }

  private syncOrder(def: ResourceDef) {
    const field = changeFieldOf(def);
    return field === 'id'
      ? [{ id: 'asc' as const }]
      : [{ [field]: 'asc' as const }, { id: 'asc' as const }];
  }

  private range(from?: string, to?: string) {
    return {
      ...(from ? { gte: new Date(from) } : {}),
      ...(to ? { lte: new Date(to) } : {}),
    };
  }

  private parseIds(value?: string): number[] {
    return (value || '')
      .split(',')
      .map(Number)
      .filter((id) => Number.isInteger(id) && id > 0);
  }

  private limited<T>(values: T[], field: string): T[] {
    if (values.length > MAX_LIST_FILTER) {
      throw badRequest(`${field} tối đa ${MAX_LIST_FILTER} giá trị`, { field });
    }
    return values;
  }

  private unsupported(def: ResourceDef, field: string) {
    return badRequest(
      `Resource ${def.resource} không hỗ trợ bộ lọc ${field}`,
      { field },
      'unsupported_filter',
    );
  }

  private delegate(def: ResourceDef): any {
    return (this.prisma as any)[def.model];
  }

  // ── Endpoint bổ trợ ───────────────────────────────────────────────────────

  private async assertParent(
    resource: 'customers' | 'orders' | 'invoices',
    id: number,
    client: PublicApiClientContext,
  ) {
    const def = RESOURCES[resource];
    const row = await this.delegate(def).findUnique({
      where: { id },
      select: { id: true, ...(def.branch ? select(def.branch.fields) : {}) },
    });
    if (!row || !this.inBranchScope(def, row, client)) throw notFound();
  }

  async listCustomerAddresses(customerId: number, client: PublicApiClientContext) {
    await this.assertParent('customers', customerId, client);
    const data = await this.prisma.customerAddress.findMany({
      where: { customerId },
      select: select(F.CUSTOMER_ADDRESS),
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return {
      total: data.length,
      data: toPublicJson(data),
      timestamp: new Date().toISOString(),
    };
  }

  async listCustomerGroupMemberships(
    customerId: number,
    client: PublicApiClientContext,
  ) {
    await this.assertParent('customers', customerId, client);
    const rows = await this.prisma.customerGroupDetail.findMany({
      where: { customerId },
      select: { id: true, customerGroup: { select: select(F.CUSTOMER_GROUP) } },
      orderBy: { id: 'asc' },
    });
    return {
      total: rows.length,
      data: toPublicJson(
        rows.map((row) => ({ membershipId: row.id, ...row.customerGroup })),
      ),
      timestamp: new Date().toISOString(),
    };
  }

  async listPayments(
    resource: 'orders' | 'invoices',
    id: number,
    client: PublicApiClientContext,
  ) {
    await this.assertParent(resource, id, client);
    const orderBy = [{ paymentDate: 'desc' as const }, { id: 'desc' as const }];
    const data =
      resource === 'orders'
        ? await this.prisma.orderPayment.findMany({
            where: { orderId: id },
            select: select(F.ORDER_PAYMENT),
            orderBy,
          })
        : await this.prisma.invoicePayment.findMany({
            where: { invoiceId: id },
            select: select(F.INVOICE_PAYMENT),
            orderBy,
          });
    return {
      total: data.length,
      data: toPublicJson(data),
      timestamp: new Date().toISOString(),
    };
  }

  async getDelivery(
    resource: 'orders' | 'invoices',
    id: number,
    client: PublicApiClientContext,
  ) {
    await this.assertParent(resource, id, client);
    const data =
      resource === 'orders'
        ? await this.prisma.orderDelivery.findFirst({
            where: { orderId: id },
            select: select(F.ORDER_DELIVERY),
          })
        : await this.prisma.invoiceDelivery.findFirst({
            where: { invoiceId: id },
            select: select(F.INVOICE_DELIVERY),
          });
    return { data: toPublicJson(data), timestamp: new Date().toISOString() };
  }

  /**
   * Sổ công nợ của 1 khách: HĐ (nợ), phiếu thu/chi (có/nợ), trả hàng (có), kèm
   * dư nợ lũy kế. Công nợ là của khách (mọi chi nhánh), không theo chi nhánh client.
   */
  async getCustomerLedger(customerId: number, query: PublicCustomerLedgerQueryDto) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, code: true, name: true, totalDebt: true },
    });
    if (!customer) throw notFound();

    const from = query.fromDate ? new Date(query.fromDate) : undefined;
    const to = query.toDate ? new Date(query.toDate) : undefined;
    const dateRange = (field: string) =>
      from || to
        ? { [field]: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
        : {};
    const allowedTypes = new Set(parseList(query.types));
    const accepts = (type: string) => !allowedTypes.size || allowedTypes.has(type);
    const entries: Array<Record<string, any>> = [];

    const [invoices, cashFlows, returns] = await Promise.all([
      this.prisma.invoice.findMany({
        where: { customerId, status: { not: 2 }, ...dateRange('purchaseDate') },
        select: {
          id: true,
          code: true,
          purchaseDate: true,
          grandTotal: true,
          status: true,
          statusValue: true,
          createdAt: true,
        },
      }),
      this.prisma.cashFlow.findMany({
        where: {
          partnerType: 'C',
          partnerId: customerId,
          status: { not: 2 },
          NOT: [{ code: { startsWith: 'TTTUHD' } }],
          ...dateRange('transDate'),
        },
        select: {
          id: true,
          code: true,
          isReceipt: true,
          amount: true,
          transDate: true,
          status: true,
          statusValue: true,
          createdAt: true,
        },
      }),
      this.prisma.returnOrder.findMany({
        where: { customerId, status: { in: [1, 2, 3, 4] }, ...dateRange('createdAt') },
        select: {
          id: true,
          code: true,
          status: true,
          statusValue: true,
          refundAmount: true,
          confirmedAt: true,
          refundConfirmedAt: true,
          createdAt: true,
        },
      }),
    ]);

    if (accepts('invoice')) {
      for (const invoice of invoices) {
        entries.push({
          type: 'invoice',
          reference: invoice.code,
          sourceId: invoice.id,
          date: invoice.purchaseDate,
          createdAt: invoice.createdAt,
          amount: Number(invoice.grandTotal),
          direction: 'debit',
          status: invoice.statusValue || String(invoice.status),
          description: 'Bán hàng',
        });
      }
    }
    for (const cashFlow of cashFlows) {
      const type = cashFlow.isReceipt ? 'payment' : 'refund';
      if (!accepts(type)) continue;
      entries.push({
        type,
        reference: cashFlow.code,
        sourceId: cashFlow.id,
        date: cashFlow.transDate,
        createdAt: cashFlow.createdAt,
        amount: Number(cashFlow.amount),
        direction: cashFlow.isReceipt ? 'credit' : 'debit',
        status: cashFlow.statusValue || String(cashFlow.status),
        description: cashFlow.isReceipt ? 'Thanh toán' : 'Hoàn tiền',
      });
    }
    if (accepts('return')) {
      for (const returnOrder of returns) {
        entries.push({
          type: 'return',
          reference: returnOrder.code,
          sourceId: returnOrder.id,
          date:
            returnOrder.refundConfirmedAt ||
            returnOrder.confirmedAt ||
            returnOrder.createdAt,
          createdAt: returnOrder.createdAt,
          amount: Number(returnOrder.refundAmount),
          direction: 'credit',
          status: returnOrder.statusValue || String(returnOrder.status),
          description: 'Trả hàng',
        });
      }
    }

    const typeOrder: Record<string, number> = {
      invoice: 0,
      refund: 1,
      return: 2,
      payment: 3,
    };
    entries.sort(
      (left, right) =>
        new Date(left.date).getTime() - new Date(right.date).getTime() ||
        typeOrder[left.type] - typeOrder[right.type] ||
        new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime() ||
        left.sourceId - right.sourceId,
    );
    let runningDebt = 0;
    for (const entry of entries) {
      runningDebt += entry.direction === 'debit' ? entry.amount : -entry.amount;
      entry.runningDebt = runningDebt;
    }
    entries.reverse();
    const pageSize = Math.min(
      Math.max(query.pageSize || DEFAULT_PAGE_SIZE, 1),
      MAX_PAGE_SIZE,
    );
    const currentItem = Math.max(query.currentItem || 0, 0);
    return {
      customer: toPublicJson({
        id: customer.id,
        code: customer.code,
        name: customer.name,
        currentDebt: customer.totalDebt,
      }),
      total: entries.length,
      pageSize,
      currentItem,
      data: toPublicJson(entries.slice(currentItem, currentItem + pageSize)),
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Giá theo bảng giá cho nhiều sản phẩm, cùng quy tắc
   * `PriceBooksService.getPriceForProduct`: có `priceBookId` → giá trong bảng giá
   * đó; không → bảng giá ưu tiên cao nhất mà chi nhánh/khách/người dùng được
   * dùng. SP không có trong bảng giá nào thì không có trong Map (dùng giá gốc).
   */
  async resolvePriceMap(
    productIds: number[],
    options: {
      branchId?: number;
      customerId?: number;
      priceBookId?: number;
      userId: number;
    },
  ): Promise<Map<number, PriceInfo>> {
    const prices = new Map<number, PriceInfo>();
    if (!productIds.length || options.priceBookId === 0) return prices;
    if (options.priceBookId) {
      const details = await this.prisma.priceBookDetail.findMany({
        where: {
          priceBookId: options.priceBookId,
          productId: { in: productIds },
          isActive: true,
        },
        select: {
          productId: true,
          price: true,
          priceBook: { select: { id: true, name: true } },
        },
      });
      for (const detail of details) {
        prices.set(detail.productId, {
          price: Number(detail.price),
          priceBookId: detail.priceBook.id,
          priceBookName: detail.priceBook.name,
        });
      }
      return prices;
    }
    const wanted = new Set(productIds);
    const books = await this.priceBooks.getApplicablePriceBooks({
      branchId: options.branchId,
      customerId: options.customerId,
      userId: options.userId,
    });
    // Sắp theo ưu tiên giảm dần → bảng giá đầu tiên có SP là bảng giá áp dụng.
    for (const book of books) {
      for (const detail of book.priceBookDetails) {
        if (!wanted.has(detail.productId) || !detail.isActive) continue;
        if (prices.has(detail.productId)) continue;
        prices.set(detail.productId, {
          price: Number(detail.price),
          priceBookId: book.id,
          priceBookName: book.name,
        });
      }
    }
    return prices;
  }

  /**
   * Giá bán theo bảng giá, cùng quy tắc `PriceBooksService.getPriceForProduct`
   * nhưng tính theo lô (1 lần tải bảng giá cho cả danh sách sản phẩm).
   */
  async getPrices(query: PublicPriceQueryDto, client: PublicApiClientContext) {
    if (!query.productIds && !query.productCodes) {
      throw badRequest('Cần productIds hoặc productCodes', {
        field: 'productIds',
      });
    }
    const ids = this.parseIds(query.productIds);
    const codes = parseList(query.productCodes);
    this.limited([...ids, ...codes], 'productIds/productCodes');

    let branchId = query.branchId;
    if (branchId) this.assertBranchAllowed(client, branchId);
    else if (client.allowedBranchIds.length === 1) {
      branchId = client.allowedBranchIds[0];
    }

    let customerId = query.customerId;
    if (!customerId && query.customerCode) {
      const customer = await this.prisma.customer.findFirst({
        where: { code: query.customerCode },
        select: { id: true },
      });
      if (!customer) throw notFound(`Không tìm thấy khách hàng ${query.customerCode}`);
      customerId = customer.id;
    }

    const products = await this.prisma.product.findMany({
      where: {
        OR: [
          ...(ids.length ? [{ id: { in: ids } }] : []),
          ...(codes.length ? [{ code: { in: codes } }] : []),
        ],
      },
      select: { id: true, code: true, name: true, unit: true, basePrice: true },
    });

    const prices = await this.resolvePriceMap(
      products.map((product) => product.id),
      { branchId, customerId, priceBookId: query.priceBookId, userId: client.actingUserId },
    );

    const found = new Set<string>();
    const data = products.map((product) => {
      found.add(String(product.id));
      found.add(product.code);
      const applied = prices.get(product.id);
      return {
        productId: product.id,
        productCode: product.code,
        productName: product.name,
        unit: product.unit,
        basePrice: Number(product.basePrice),
        price: applied?.price ?? Number(product.basePrice),
        priceBookId: applied?.priceBookId ?? null,
        priceBookName: applied?.priceBookName ?? null,
      };
    });
    const notFoundKeys = [...ids.map(String), ...codes].filter(
      (key) => !found.has(key),
    );

    return {
      branchId: branchId ?? null,
      customerId: customerId ?? null,
      data,
      notFound: notFoundKeys,
      timestamp: new Date().toISOString(),
    };
  }
}
