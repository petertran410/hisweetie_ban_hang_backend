import { Injectable, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { utcTs } from '../common/sql-time';
import { searchCustomerIds } from '../common/customer-search.util';
import { ReportsService } from './reports.service';
import { CustomerReportQueryDto, CustomerViewType } from './dto';
import { ReportQueryDto } from './dto';
import * as ExcelJS from 'exceljs';
import { Response } from 'express';

// Dòng dữ liệu chuẩn cho biểu đồ Khách hàng (đồng bộ schema KiotViet §8)
export interface CustomerChartRow {
  subject: string;
  value: number;
  total: number;
  extra1?: string | null;
  // ID khách hàng (PK) — dùng cho drilldown exact match, tránh ILIKE nhầm KH
  customerId?: number | null;
  // Sale view — bậc thang doanh thu (xem CHUẨN DOANH THU bên dưới)
  grossRevenue?: number;
  returnAmount?: number;
  netRevenue?: number;
  // Profit view
  revenue?: number;
  totalCost?: number;
  profit?: number;
  // Debt view
  opening?: number;
  debit?: number;
  credit?: number;
  closing?: number;
  // Shipping view — phí ship + tiền hàng theo KH
  shippingFee?: number;
  orderAmount?: number;
  grandTotal?: number;
}

const CUSTOMER_INVOICE_EXCLUDE_STATUS = [2, 8]; // CANCELLED, ...
// Báo cáo Phí ship: chỉ loại hóa đơn hủy (giữ hóa đơn trả hàng).
const SHIPPING_INVOICE_EXCLUDE_STATUS = [2];
const DEBT_GROUP_SIZE = 200;

// ═══════════════════════════════════════════════════════════════════════════
// CHUẨN DOANH THU — BÁO CÁO KHÁCH HÀNG
// ═══════════════════════════════════════════════════════════════════════════
// Doanh số sau chiết khấu = SUM(invoices.grandTotal)
//   • grandTotal = totalAmount − discount (chiết khấu toàn hóa đơn),
//     xem invoices.service.ts (grandTotal = totalAmount - discountAmount).
//   • Đây cũng là số ghi công nợ khách → đảm bảo doanh thu khớp công nợ.
//   • Phạm vi: hóa đơn status NOT IN (2 Đã hủy, 8 Trả hàng).
//
// Hàng trả = SUM(return_orders.totalReturnAmount)
//   • Chỉ tính phiếu đã thực nhận hàng: status IN (2 STOCK_RECEIVED, 4 COMPLETED).
//   • Dùng totalReturnAmount (giá trị hàng trả), KHÔNG dùng refundAmount
//     (số tiền hoàn/đối trừ — mang nghĩa dòng tiền, không phải doanh thu).
//   • Mốc thời gian: confirmedAt (lúc xác nhận nhận hàng trả), fallback
//     createdAt cho dữ liệu cũ chưa có confirmedAt.
//
// Doanh thu thuần = Doanh số sau chiết khấu − Hàng trả   ← con số báo cáo
// ═══════════════════════════════════════════════════════════════════════════
const RETURN_COUNTED_STATUS = [2, 4]; // STOCK_RECEIVED, COMPLETED

/** Query đã tra từ khóa tìm khách ra id (withCustomerSearch). */
type SearchedQuery = CustomerReportQueryDto & { customerSearchIds?: number[] };

@Injectable()
export class CustomerReportsService {
  constructor(
    private prisma: PrismaService,
    private reportsService: ReportsService,
  ) {}

  // Chuyển DTO Customer → DTO chung (ReportQueryDto) để tái dùng logic legacy.
  // customerIds: khách khớp ô tìm khách (công nợ lọc theo danh sách này).
  private toReportQuery(query: CustomerReportQueryDto): ReportQueryDto {
    return {
      fromDate: query.fromDate,
      toDate: query.toDate,
      branchId: query.branchId,
      customerId: query.customerId,
      customerGroupId: query.customerGroupId,
      page: query.page,
      limit: query.limit,
      customerIds: query.customerKeyword?.trim()
        ? this.searchedIds(query)
        : undefined,
    } as ReportQueryDto;
  }

  // ── Ô tìm khách: cùng quy tắc với Hóa đơn / Đơn hàng (customer-search.util) ──
  // Mỗi hàm public tra từ khóa ra id 1 lần (withCustomerSearch), các hàm dựng
  // WHERE chỉ đọc lại danh sách id đó.
  private async withCustomerSearch<T extends CustomerReportQueryDto>(
    query: T,
  ): Promise<T> {
    const keyword = query.customerKeyword?.trim();
    if (!keyword || (query as SearchedQuery).customerSearchIds) return query;
    return {
      ...query,
      customerSearchIds: await searchCustomerIds(this.prisma, keyword),
    };
  }

  private searchedIds(query: CustomerReportQueryDto): number[] {
    const ids = (query as SearchedQuery).customerSearchIds;
    if (!ids) throw new Error('customerKeyword chưa qua withCustomerSearch');
    return ids;
  }

  /** Điều kiện ô tìm khách trên cột id khách `col`; null khi không tìm. */
  private customerSearchSql(
    query: CustomerReportQueryDto,
    col: Prisma.Sql,
  ): Prisma.Sql | null {
    if (!query.customerKeyword?.trim()) return null;
    const ids = this.searchedIds(query);
    return ids.length
      ? Prisma.sql`${col} = ANY(${ids}::int[])`
      : Prisma.sql`FALSE`;
  }

  // TOP N cho chart/data table: `limit` (data table) thắng `top` (chart Top 20).
  private chartTop(query: CustomerReportQueryDto): number {
    const n = query.limit ?? query.top ?? 20;
    return Math.max(1, Math.min(1000000, n));
  }

  // ── WHERE invoice_details join invoices (cho Profit raw SQL) ──
  // Khi query có ít nhất 1 filter sản phẩm, các hàm gọi cần LEFT JOIN `products p`
  // trước khi dùng `where` này — cột được tham chiếu là `p."type"`, `p.parent_name`,
  // `p.middle_name`, `p.child_name`, `p."tradeMarkId"` (cột thật trong DB, không phải tên field Prisma).
  private buildDetailWhereSql(query: CustomerReportQueryDto): Prisma.Sql {
    const conds: Prisma.Sql[] = [
      Prisma.sql`i.status NOT IN (${Prisma.join(CUSTOMER_INVOICE_EXCLUDE_STATUS)})`,
    ];
    if (query.fromDate)
      conds.push(
        Prisma.sql`i."purchaseDate" >= ${utcTs(new Date(query.fromDate))}`,
      );
    if (query.toDate)
      conds.push(
        Prisma.sql`i."purchaseDate" <= ${utcTs(new Date(query.toDate))}`,
      );
    if (query.branchId)
      conds.push(Prisma.sql`i."branchId" = ${query.branchId}`);
    if (query.customerId)
      conds.push(Prisma.sql`i."customerId" = ${query.customerId}`);
    if (query.customerGroupId)
      // EXISTS thay vì JOIN để 1 KH thuộc nhiều nhóm không bị nhân đôi dòng.
      conds.push(
        Prisma.sql`EXISTS (
          SELECT 1 FROM customer_group_details cgd
          WHERE cgd."customerId" = i."customerId"
            AND cgd."customerGroupId" = ${query.customerGroupId}
        )`,
      );
    const search = this.customerSearchSql(query, Prisma.sql`i."customerId"`);
    if (search) conds.push(search);
    if (query.productKeyword) {
      const kw = `%${query.productKeyword}%`;
      conds.push(
        Prisma.sql`(d."productName" ILIKE ${kw} OR d."productCode" ILIKE ${kw})`,
      );
    }

    // Bộ lọc sản phẩm: types / parentNames / middleNames / childNames / tradeMarkIds (CSV).
    const parseCsv = (s: string | undefined): string[] => {
      if (!s) return [];
      return s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    };
    const parseCsvNumber = (s: string | undefined): number[] =>
      parseCsv(s)
        .map((x) => Number(x))
        .filter((n) => Number.isFinite(n));

    const typesArr = parseCsvNumber(query.types);
    const parentArr = parseCsv(query.parentNames);
    const middleArr = parseCsv(query.middleNames);
    const childArr = parseCsv(query.childNames);
    const tmArr = parseCsvNumber(query.tradeMarkIds);

    if (typesArr.length > 0) {
      conds.push(
        Prisma.sql`p."type" = ANY(${Prisma.sql`ARRAY[${Prisma.join(typesArr)}]::int[]`})`,
      );
    }
    if (parentArr.length > 0) {
      conds.push(
        Prisma.sql`p.parent_name = ANY(${Prisma.sql`ARRAY[${Prisma.join(parentArr)}]`})`,
      );
    }
    if (middleArr.length > 0) {
      conds.push(
        Prisma.sql`p.middle_name = ANY(${Prisma.sql`ARRAY[${Prisma.join(middleArr)}]`})`,
      );
    }
    if (childArr.length > 0) {
      conds.push(
        Prisma.sql`p.child_name = ANY(${Prisma.sql`ARRAY[${Prisma.join(childArr)}]`})`,
      );
    }
    if (tmArr.length > 0) {
      conds.push(
        Prisma.sql`p."tradeMarkId" = ANY(${Prisma.sql`ARRAY[${Prisma.join(tmArr)}]::int[]`})`,
      );
    }

    return Prisma.join(conds, ' AND ');
  }

  /**
   * Check xem query có filter sản phẩm không — để quyết định có cần LEFT JOIN products p không.
   */
  private hasProductFilter(query: CustomerReportQueryDto): boolean {
    return Boolean(
      query.types ||
      query.parentNames ||
      query.middleNames ||
      query.childNames ||
      query.tradeMarkIds ||
      query.productKeyword,
    );
  }

  // WHERE ở cấp invoice cho drilldown CustomerBySale.
  // Không có alias d./p. để có thể dùng khi không lọc sản phẩm.
  private buildInvoiceOnlyWhereSql(
    query: CustomerReportQueryDto,
    excludeStatuses: number[] = CUSTOMER_INVOICE_EXCLUDE_STATUS,
  ): Prisma.Sql {
    const conds: Prisma.Sql[] = [
      Prisma.sql`i.status NOT IN (${Prisma.join(excludeStatuses)})`,
      Prisma.sql`c."isActive" = true`,
    ];
    if (query.fromDate)
      conds.push(
        Prisma.sql`i."purchaseDate" >= ${utcTs(new Date(query.fromDate))}`,
      );
    if (query.toDate)
      conds.push(
        Prisma.sql`i."purchaseDate" <= ${utcTs(new Date(query.toDate))}`,
      );
    if (query.branchId)
      conds.push(Prisma.sql`i."branchId" = ${query.branchId}`);
    if (query.customerId)
      conds.push(Prisma.sql`i."customerId" = ${query.customerId}`);
    if (query.customerGroupId)
      conds.push(
        Prisma.sql`EXISTS (
          SELECT 1 FROM customer_group_details cgd
          WHERE cgd."customerId" = i."customerId"
            AND cgd."customerGroupId" = ${query.customerGroupId}
        )`,
      );
    const search = this.customerSearchSql(query, Prisma.sql`i."customerId"`);
    if (search) conds.push(search);
    return Prisma.join(conds, ' AND ');
  }

  /**
   * Điều kiện EXISTS lọc hóa đơn có chứa dòng khớp bộ lọc sản phẩm.
   * Dùng cho drilldown CustomerBySale (dòng chính là hóa đơn, không phải dòng SP).
   * Trả Prisma.empty khi không có filter sản phẩm nào.
   */
  private buildProductExistsSql(query: CustomerReportQueryDto): Prisma.Sql {
    const conds: Prisma.Sql[] = [];
    const parseCsv = (s: string | undefined): string[] =>
      s
        ?.split(',')
        .map((x) => x.trim())
        .filter(Boolean) || [];
    const parseCsvNumber = (s: string | undefined): number[] =>
      parseCsv(s)
        .map(Number)
        .filter((n) => Number.isFinite(n));
    const types = parseCsvNumber(query.types);
    const parentNames = parseCsv(query.parentNames);
    const middleNames = parseCsv(query.middleNames);
    const childNames = parseCsv(query.childNames);
    const tradeMarkIds = parseCsvNumber(query.tradeMarkIds);

    if (types.length)
      conds.push(
        Prisma.sql`p."type" = ANY(${Prisma.sql`ARRAY[${Prisma.join(types)}]::int[]`})`,
      );
    if (parentNames.length)
      conds.push(
        Prisma.sql`p.parent_name = ANY(${Prisma.sql`ARRAY[${Prisma.join(parentNames)}]`})`,
      );
    if (middleNames.length)
      conds.push(
        Prisma.sql`p.middle_name = ANY(${Prisma.sql`ARRAY[${Prisma.join(middleNames)}]`})`,
      );
    if (childNames.length)
      conds.push(
        Prisma.sql`p.child_name = ANY(${Prisma.sql`ARRAY[${Prisma.join(childNames)}]`})`,
      );
    if (tradeMarkIds.length)
      conds.push(
        Prisma.sql`p."tradeMarkId" = ANY(${Prisma.sql`ARRAY[${Prisma.join(tradeMarkIds)}]::int[]`})`,
      );
    if (query.productKeyword) {
      const kw = `%${query.productKeyword}%`;
      conds.push(
        Prisma.sql`(d."productName" ILIKE ${kw} OR d."productCode" ILIKE ${kw})`,
      );
    }

    return conds.length === 0
      ? Prisma.empty
      : Prisma.sql`AND EXISTS (
      SELECT 1
      FROM invoice_details d
      LEFT JOIN products p ON p.id = d."productId"
      WHERE d."invoiceId" = i.id AND ${Prisma.join(conds, ' AND ')}
    )`;
  }

  // ── WHERE cho phiếu trả hàng (return_orders ro) ──
  // Mốc thời gian: COALESCE(confirmedAt, createdAt) — confirmedAt là lúc xác
  // nhận thực nhận hàng trả (return-orders.service.ts), fallback createdAt cho
  // dữ liệu cũ. Chỉ tính phiếu đã thực nhận hàng (STOCK_RECEIVED/COMPLETED).
  private buildReturnWhereSql(query: CustomerReportQueryDto): Prisma.Sql {
    const conds: Prisma.Sql[] = [
      Prisma.sql`ro.status IN (${Prisma.join(RETURN_COUNTED_STATUS)})`,
    ];
    if (query.fromDate)
      conds.push(
        Prisma.sql`COALESCE(ro."confirmedAt", ro."createdAt") >= ${utcTs(new Date(query.fromDate))}`,
      );
    if (query.toDate)
      conds.push(
        Prisma.sql`COALESCE(ro."confirmedAt", ro."createdAt") <= ${utcTs(new Date(query.toDate))}`,
      );
    if (query.branchId)
      conds.push(Prisma.sql`ro."branchId" = ${query.branchId}`);
    if (query.customerId)
      conds.push(Prisma.sql`ro."customerId" = ${query.customerId}`);
    // Phải bám đúng tập KH của bảng tổng hợp, nếu không sẽ trừ hàng trả của KH
    // ngoài phạm vi lọc (làm doanh thu thuần bị âm/lệch).
    if (query.customerGroupId)
      conds.push(
        Prisma.sql`EXISTS (
          SELECT 1 FROM customer_group_details cgd
          WHERE cgd."customerId" = ro."customerId"
            AND cgd."customerGroupId" = ${query.customerGroupId}
        )`,
      );
    const search = this.customerSearchSql(query, Prisma.sql`ro."customerId"`);
    if (search) conds.push(search);
    // Chỉ tính KH đang hoạt động — đồng bộ điều kiện isActive ở Lv1/Lv2.
    conds.push(
      Prisma.sql`EXISTS (
        SELECT 1 FROM customers c3
        WHERE c3.id = ro."customerId" AND c3."isActive" = true
      )`,
    );
    return Prisma.join(conds, ' AND ');
  }

  /**
   * Tổng giá trị hàng trả theo từng khách trong kỳ.
   * Trả về Map<customerId, totalReturnAmount>.
   *
   * Lưu ý: KHÔNG áp bộ lọc sản phẩm ở đây — phiếu trả tính trên toàn phiếu
   * (totalReturnAmount), không tách được theo dòng sản phẩm đã lọc.
   */
  private async getReturnAmountByCustomer(
    query: CustomerReportQueryDto,
  ): Promise<Map<number, number>> {
    const where = this.buildReturnWhereSql(query);
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT
        ro."customerId" AS customer_id,
        SUM(ro."totalReturnAmount")::float8 AS amount
      FROM return_orders ro
      WHERE ${where} AND ro."customerId" IS NOT NULL
      GROUP BY ro."customerId"
    `;
    const map = new Map<number, number>();
    for (const r of rows) {
      map.set(Number(r.customer_id), Number(r.amount) || 0);
    }
    return map;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CHART (Top N)
  // ═══════════════════════════════════════════════════════════════════════════
  async getChart(query: CustomerReportQueryDto): Promise<CustomerChartRow[]> {
    query = await this.withCustomerSearch(query);
    const viewType: CustomerViewType = query.viewType || 'CustomerBySale';
    switch (viewType) {
      case 'CustomerByProfit':
        return this.chartByProfit(query);
      case 'CustomerDebt':
        return this.chartByDebt(query);
      case 'CustomerByProduct':
        return this.chartByProduct(query);
      case 'CustomerShipping':
        return this.chartByShipping(query);
      case 'CustomerBySale':
      default:
        return this.chartBySale(query);
    }
  }

  // ── CustomerBySale: doanh thu thuần (grandTotal − hàng trả) theo KH ──
  // Mặc định aggregate grandTotal ở cấp invoice rồi TRỪ hàng trả trong kỳ.
  // Khi có product filter: chuyển sang SUM(d."totalPrice") ở cấp detail (chỉ
  // tính dòng khớp filter) và KHÔNG trừ hàng trả — vì phiếu trả tính trên toàn
  // phiếu, không tách được theo sản phẩm đã lọc. Khi đó cột hiển thị mang nghĩa
  // "tiền hàng theo sản phẩm đã lọc", không phải doanh thu thuần.
  private async chartBySale(
    query: CustomerReportQueryDto,
  ): Promise<CustomerChartRow[]> {
    const where = this.buildDetailWhereSql(query);
    const hasProductFilter = this.hasProductFilter(query);

    if (!hasProductFilter) {
      // ── Path chuẩn: grandTotal theo invoice, trừ hàng trả theo KH ──
      const rows = await this.prisma.$queryRaw<any[]>`
        SELECT
          c.id AS customer_id,
          c.code AS code,
          c.name AS name,
          SUM(i_rev.revenue)::float8 AS revenue
        FROM (
          SELECT
            i.id,
            i."customerId",
            i."grandTotal" AS revenue
          FROM invoices i
          LEFT JOIN customers c ON c.id = i."customerId"
          WHERE ${where}
        ) i_rev
        JOIN customers c ON c.id = i_rev."customerId"
        WHERE c."isActive" = true
        GROUP BY c.id, c.code, c.name
      `;

      const returnMap = await this.getReturnAmountByCustomer(query);

      return rows
        .map((r) => {
          const customerId =
            r.customer_id != null ? Number(r.customer_id) : null;
          const grossRevenue = Number(r.revenue) || 0;
          const returnAmount =
            customerId != null ? returnMap.get(customerId) || 0 : 0;
          const netRevenue = grossRevenue - returnAmount;
          return {
            subject: r.name || 'Khách lẻ',
            value: netRevenue,
            total: netRevenue,
            grossRevenue,
            returnAmount,
            netRevenue,
            extra1: r.code || null,
            customerId,
          };
        })
        .sort((a, b) => b.netRevenue - a.netRevenue)
        .slice(0, this.chartTop(query));
    }

    // ── Có product filter: aggregate SUM(d."totalPrice") ở cấp detail ──
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT
        c.id AS customer_id,
        c.code AS code,
        c.name AS name,
        SUM(d."totalPrice")::float8 AS revenue
      FROM invoice_details d
      JOIN invoices i ON i.id = d."invoiceId"
      JOIN customers c ON c.id = i."customerId"
      LEFT JOIN products p ON p.id = d."productId"
      WHERE ${where} AND c."isActive" = true
      GROUP BY c.id, c.code, c.name
      ORDER BY revenue DESC
      LIMIT ${this.chartTop(query)}
    `;
    return rows.map((r) => {
      const grossRevenue = Number(r.revenue) || 0;
      return {
        subject: r.name || 'Khách lẻ',
        value: grossRevenue,
        total: grossRevenue,
        grossRevenue,
        returnAmount: 0,
        netRevenue: grossRevenue,
        extra1: r.code || null,
        customerId: r.customer_id != null ? Number(r.customer_id) : null,
      };
    });
  }

  // ── CustomerByProfit: doanh thu − giá vốn theo KH ──
  private async chartByProfit(
    query: CustomerReportQueryDto,
  ): Promise<CustomerChartRow[]> {
    const where = this.buildDetailWhereSql(query);
    const productFilterJoin = this.hasProductFilter(query)
      ? Prisma.sql`LEFT JOIN products p ON p.id = d."productId"`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT
        c.id AS customer_id,
        c.code AS code,
        c.name AS name,
        SUM(d."totalPrice")::float8 AS revenue,
        COALESCE(SUM(d.quantity * COALESCE(inv.cost, 0)), 0)::float8 AS cost
      FROM invoice_details d
      JOIN invoices i ON i.id = d."invoiceId"
      JOIN customers c ON c.id = i."customerId"
      ${productFilterJoin}
      LEFT JOIN inventories inv
        ON inv."productId" = d."productId" AND inv."branchId" = i."branchId"
      WHERE ${where} AND c."isActive" = true
      GROUP BY c.id, c.code, c.name
      ORDER BY revenue DESC
      LIMIT ${this.chartTop(query)}
    `;
    return rows.map((r) => {
      const revenue = Number(r.revenue) || 0;
      const cost = Number(r.cost) || 0;
      return {
        subject: r.name || 'Khách lẻ',
        value: revenue - cost,
        total: revenue,
        revenue,
        totalCost: cost,
        profit: revenue - cost,
        extra1: r.code || null,
        customerId: r.customer_id != null ? Number(r.customer_id) : null,
      };
    });
  }

  // ── CustomerDebt: nợ cuối kỳ theo KH (tái dùng aggregate legacy) ──
  private async chartByDebt(
    query: CustomerReportQueryDto,
  ): Promise<CustomerChartRow[]> {
    const legacy = await this.reportsService.getCustomerDebtChart(
      this.toReportQuery(query),
    );
    return legacy.map((r) => ({
      subject: r.subject,
      value: r.value,
      total: r.total,
      extra1: r.extra1,
      closing: r.value,
    }));
  }

  // ── CustomerByProduct: doanh thu (totalPrice) theo KH ──
  private async chartByProduct(
    query: CustomerReportQueryDto,
  ): Promise<CustomerChartRow[]> {
    const where = this.buildDetailWhereSql(query);
    const productFilterJoin = this.hasProductFilter(query)
      ? Prisma.sql`LEFT JOIN products p ON p.id = d."productId"`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT
        c.id AS customer_id,
        c.code AS code,
        c.name AS name,
        SUM(d."totalPrice")::float8 AS revenue
      FROM invoice_details d
      JOIN invoices i ON i.id = d."invoiceId"
      JOIN customers c ON c.id = i."customerId"
      ${productFilterJoin}
      WHERE ${where} AND c."isActive" = true
      GROUP BY c.id, c.code, c.name
      ORDER BY revenue DESC
      LIMIT ${this.chartTop(query)}
    `;
    return rows.map((r) => ({
      subject: r.name || 'Khách lẻ',
      value: Number(r.revenue) || 0,
      total: Number(r.revenue) || 0,
      extra1: r.code || null,
      customerId: r.customer_id != null ? Number(r.customer_id) : null,
    }));
  }

  // ── CustomerShipping: tổng phí ship (và tiền hàng) theo KH ──
  // Phí ship nằm ở cấp hóa đơn nên không áp bộ lọc sản phẩm. Chỉ thống kê KH
  // có phát sinh phí ship > 0 trong kỳ; loại hóa đơn hủy (status 2).
  private async chartByShipping(
    query: CustomerReportQueryDto,
  ): Promise<CustomerChartRow[]> {
    const where = this.buildInvoiceOnlyWhereSql(
      query,
      SHIPPING_INVOICE_EXCLUDE_STATUS,
    );
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT
        c.id AS customer_id,
        c.code AS code,
        c.name AS name,
        COALESCE(SUM(i."totalAmount"), 0)::float8 AS order_amount,
        COALESCE(SUM(i."shippingFee"), 0)::float8 AS shipping_fee,
        COALESCE(SUM(i."grandTotal"), 0)::float8 AS grand_total
      FROM invoices i
      JOIN customers c ON c.id = i."customerId"
      WHERE ${where}
      GROUP BY c.id, c.code, c.name
      HAVING COALESCE(SUM(i."shippingFee"), 0) > 0
      ORDER BY shipping_fee DESC
      LIMIT ${this.chartTop(query)}
    `;
    return rows.map((r) => {
      const shippingFee = Number(r.shipping_fee) || 0;
      return {
        subject: r.name || 'Khách lẻ',
        value: shippingFee,
        total: shippingFee,
        shippingFee,
        orderAmount: Number(r.order_amount) || 0,
        grandTotal: Number(r.grand_total) || 0,
        extra1: r.code || null,
        customerId: r.customer_id != null ? Number(r.customer_id) : null,
      };
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PREVIEW (bảng tổng hợp theo KH — Lv1)
  // ═══════════════════════════════════════════════════════════════════════════
  async getPreview(query: CustomerReportQueryDto) {
    query = await this.withCustomerSearch(query);
    const viewType: CustomerViewType = query.viewType || 'CustomerBySale';

    if (viewType === 'CustomerDebt') {
      return this.getDebtGroups(query);
    }

    const rows = await this.getChart(query);
    const summary = rows.reduce(
      (acc, r) => {
        acc.totalValue += r.value || 0;
        if (viewType === 'CustomerBySale') {
          // Bậc thang: doanh số sau CK → hàng trả → doanh thu thuần
          acc.totalGrossRevenue += r.grossRevenue || 0;
          acc.totalReturnAmount += r.returnAmount || 0;
          acc.totalNetRevenue += r.netRevenue || 0;
        }
        if (viewType === 'CustomerByProfit') {
          acc.totalRevenue += r.revenue || 0;
          acc.totalCost += r.totalCost || 0;
        }
        if (viewType === 'CustomerShipping') {
          acc.totalShippingFee += r.shippingFee || 0;
          acc.totalOrderAmount += r.orderAmount || 0;
        }
        return acc;
      },
      {
        totalRows: rows.length,
        totalValue: 0,
        totalRevenue: 0,
        totalCost: 0,
        totalGrossRevenue: 0,
        totalReturnAmount: 0,
        totalNetRevenue: 0,
        totalShippingFee: 0,
        totalOrderAmount: 0,
      },
    );
    return { viewType, data: rows, total: rows.length, summary };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // DEBT Lv1: nhóm rank công nợ (200 KH / nhóm) — giống KiotViet BigCustomerDebt
  // ═══════════════════════════════════════════════════════════════════════════
  private async getDebtGroups(query: CustomerReportQueryDto) {
    if (query.toDate && !query.fromDate) {
      throw new BadRequestException(
        'Vui lòng chọn "Từ ngày" khi đã chọn "Đến ngày"',
      );
    }
    // Lấy toàn bộ aggregate qua preview legacy (đã sort desc theo closingDebt).
    const legacy = await this.reportsService.getCustomerDebtPreview({
      ...this.toReportQuery(query),
      page: 1,
      limit: 1000000,
    });

    const all = legacy.data as Array<{
      customerId: number;
      customerCode: string;
      customerName: string;
      openingDebt: number;
      debit: number;
      credit: number;
      closingDebt: number;
    }>;

    const groups: any[] = [];
    for (let i = 0; i < all.length; i += DEBT_GROUP_SIZE) {
      const slice = all.slice(i, i + DEBT_GROUP_SIZE);
      const start = i + 1;
      const end = i + slice.length;
      const agg = slice.reduce(
        (acc, r) => {
          acc.opening += r.openingDebt;
          acc.debit += r.debit;
          acc.credit += r.credit;
          acc.closing += r.closingDebt;
          return acc;
        },
        { opening: 0, debit: 0, credit: 0, closing: 0 },
      );
      groups.push({
        subject: `Khách hàng từ ${start} đến ${end}`,
        value: agg.closing,
        total: agg.closing,
        opening: agg.opening,
        debit: agg.debit,
        credit: agg.credit,
        closing: agg.closing,
        rankStart: start,
        rankEnd: end,
        customerIds: slice.map((r) => r.customerId),
      });
    }

    return {
      viewType: 'CustomerDebt' as const,
      data: groups,
      total: groups.length,
      summary: {
        totalRows: all.length,
        totalValue: legacy.summary.totalClosing,
        totalOpening: legacy.summary.totalOpening,
        totalDebit: legacy.summary.totalDebit,
        totalCredit: legacy.summary.totalCredit,
        totalClosing: legacy.summary.totalClosing,
      },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // DEBT Lv2: danh sách KH trong 1 nhóm rank (rankStart..rankEnd)
  // ═══════════════════════════════════════════════════════════════════════════
  async getDebtCustomers(query: CustomerReportQueryDto) {
    query = await this.withCustomerSearch(query);
    const legacy = await this.reportsService.getCustomerDebtPreview({
      ...this.toReportQuery(query),
      page: 1,
      limit: 1000000,
    });
    const all = legacy.data as any[];
    const start = (query.rankStart || 1) - 1;
    const end = query.rankEnd || all.length;
    const slice = all.slice(start, end);

    const summary = slice.reduce(
      (acc, r) => {
        acc.totalOpening += r.openingDebt;
        acc.totalDebit += r.debit;
        acc.totalCredit += r.credit;
        acc.totalClosing += r.closingDebt;
        return acc;
      },
      {
        totalCustomers: slice.length,
        totalOpening: 0,
        totalDebit: 0,
        totalCredit: 0,
        totalClosing: 0,
      },
    );

    return { data: slice, total: slice.length, summary };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // DEBT Lv3: chi tiết phát sinh công nợ của 1 KH
  // ═══════════════════════════════════════════════════════════════════════════
  async getDebtDocuments(query: CustomerReportQueryDto) {
    query = await this.withCustomerSearch(query);
    if (!query.customerId) {
      throw new BadRequestException('Thiếu customerId');
    }
    if (query.toDate && !query.fromDate) {
      throw new BadRequestException(
        'Vui lòng chọn "Từ ngày" khi đã chọn "Đến ngày"',
      );
    }

    const fromDate = query.fromDate ? new Date(query.fromDate) : new Date(0);
    const toDate = query.toDate ? new Date(query.toDate) : new Date();
    const branchFilter = query.branchId ? { branchId: query.branchId } : {};

    // Nợ đầu kỳ: tái dùng aggregate legacy (giới hạn 1 KH).
    const legacy = await this.reportsService.getCustomerDebtPreview({
      ...this.toReportQuery(query),
      customerId: query.customerId,
      page: 1,
      limit: 1,
    });
    const opening = (legacy.data[0] as any)?.openingDebt ?? 0;

    const [invoices, cashFlowsRaw, returnOrders] = await Promise.all([
      this.prisma.invoice.findMany({
        where: {
          customerId: query.customerId,
          status: { not: 2 },
          purchaseDate: { gte: fromDate, lte: toDate },
          ...branchFilter,
        },
        orderBy: { purchaseDate: 'asc' },
        select: {
          id: true,
          code: true,
          purchaseDate: true,
          grandTotal: true,
        },
      }),
      this.prisma.cashFlow.findMany({
        where: {
          partnerId: query.customerId,
          partnerType: 'C',
          status: { not: 2 },
          transDate: { gte: fromDate, lte: toDate },
          ...branchFilter,
        },
        orderBy: { transDate: 'asc' },
        select: {
          id: true,
          code: true,
          transDate: true,
          amount: true,
          isReceipt: true,
        },
      }),
      this.prisma.returnOrder.findMany({
        where: {
          customerId: query.customerId,
          OR: [
            { status: 2 },
            { status: 4, refundType: 'debt_offset' },
            { status: 4, refundType: 'cash_refund' },
          ],
          createdAt: { gte: fromDate, lte: toDate },
          ...branchFilter,
        },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          code: true,
          createdAt: true,
          refundAmount: true,
        },
      }),
    ]);

    const cashFlows = cashFlowsRaw.filter(
      (cf) => !(cf.isReceipt && cf.code.startsWith('TTTUHD')),
    );

    type Doc = {
      time: Date;
      code: string;
      type: string;
      debit: number;
      credit: number;
    };
    const docs: Doc[] = [];
    for (const inv of invoices)
      docs.push({
        time: inv.purchaseDate,
        code: inv.code,
        type: 'Bán hàng',
        debit: Number(inv.grandTotal),
        credit: 0,
      });
    for (const cf of cashFlows) {
      if (cf.isReceipt)
        docs.push({
          time: cf.transDate,
          code: cf.code,
          type: 'Thanh toán',
          debit: 0,
          credit: Number(cf.amount),
        });
      else
        docs.push({
          time: cf.transDate,
          code: cf.code,
          type: 'Chi tiền cho KH',
          debit: Number(cf.amount),
          credit: 0,
        });
    }
    for (const ro of returnOrders)
      docs.push({
        time: ro.createdAt,
        code: ro.code,
        type: 'Trả hàng',
        debit: 0,
        credit: Number(ro.refundAmount),
      });

    docs.sort((a, b) => a.time.getTime() - b.time.getTime());

    let running = opening;
    const data = docs.map((d) => {
      running += d.debit - d.credit;
      return {
        code: d.code,
        date: d.time,
        type: d.type,
        debit: d.debit,
        credit: d.credit,
        balance: running,
      };
    });

    const summary = {
      openingDebt: opening,
      totalDebit: docs.reduce((s, d) => s + d.debit, 0),
      totalCredit: docs.reduce((s, d) => s + d.credit, 0),
      closingDebt: running,
      totalRows: data.length,
    };

    return { data, total: data.length, summary };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PRODUCTS Lv2: sản phẩm 1 KH đã mua (CustomerByProduct drilldown)
  // ═══════════════════════════════════════════════════════════════════════════
  async getCustomerProducts(query: CustomerReportQueryDto) {
    query = await this.withCustomerSearch(query);
    const where = this.buildDetailWhereSql(query);
    const page = query.page || 1;
    const limit = query.limit || 20;
    const offset = (page - 1) * limit;
    const productFilterJoin = this.hasProductFilter(query)
      ? Prisma.sql`LEFT JOIN products p ON p.id = d."productId"`
      : Prisma.empty;

    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT
        d."productCode" AS product_code,
        d."productName" AS product_name,
        SUM(d.quantity)::float8 AS quantity,
        SUM(d."totalPrice")::float8 AS revenue
      FROM invoice_details d
      JOIN invoices i ON i.id = d."invoiceId"
      JOIN customers c ON c.id = i."customerId"
      ${productFilterJoin}
      WHERE ${where}
      GROUP BY d."productCode", d."productName"
      ORDER BY revenue DESC
      LIMIT ${limit} OFFSET ${offset}
    `;

    const totalRow = await this.prisma.$queryRaw<any[]>`
      SELECT COUNT(*)::int AS total FROM (
        SELECT d."productCode"
        FROM invoice_details d
        JOIN invoices i ON i.id = d."invoiceId"
        JOIN customers c ON c.id = i."customerId"
        ${productFilterJoin}
        WHERE ${where}
        GROUP BY d."productCode", d."productName"
      ) g
    `;
    const total = Number(totalRow[0]?.total) || 0;

    const summaryRow = await this.prisma.$queryRaw<any[]>`
      SELECT
        COALESCE(SUM(d.quantity), 0)::float8 AS qty,
        COALESCE(SUM(d."totalPrice"), 0)::float8 AS revenue
      FROM invoice_details d
      JOIN invoices i ON i.id = d."invoiceId"
      JOIN customers c ON c.id = i."customerId"
      ${productFilterJoin}
      WHERE ${where}
    `;
    const s = summaryRow[0] || {};

    return {
      data: rows.map((r) => ({
        productCode: r.product_code,
        productName: r.product_name,
        quantity: Number(r.quantity) || 0,
        revenue: Number(r.revenue) || 0,
      })),
      total,
      page,
      limit,
      summary: {
        totalRows: total,
        totalQuantity: Number(s.qty) || 0,
        totalRevenue: Number(s.revenue) || 0,
      },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // SALE INVOICES Lv2: danh sách HÓA ĐƠN của 1 KH (view CustomerBySale)
  // ═══════════════════════════════════════════════════════════════════════════
  // Lấy hóa đơn làm dòng chính (không phải dòng sản phẩm) để cột cộng dồn đúng
  // bằng con số ở Lv1: SUM(grandTotal) − hàng trả = doanh thu thuần.
  // Chi tiết sản phẩm của từng hóa đơn xem ở view "Hàng bán theo khách".
  async getCustomerSaleInvoices(query: CustomerReportQueryDto) {
    query = await this.withCustomerSearch(query);
    const page = query.page || 1;
    const limit = query.limit || 20;
    const offset = (page - 1) * limit;

    // WHERE ở cấp invoice (grandTotal là giá trị toàn hóa đơn).
    const invoiceWhere = this.buildInvoiceOnlyWhereSql(query);

    // Khi có filter sản phẩm: chỉ giữ hóa đơn CÓ CHỨA dòng khớp filter, nhưng
    // giá trị vẫn lấy grandTotal của cả hóa đơn (để khớp công nợ). Vì vậy tổng
    // ở đây có thể lớn hơn phần tiền hàng của riêng sản phẩm đã lọc.
    const productExists = this.buildProductExistsSql(query);

    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT
        i.id,
        i.code AS invoice_code,
        i."purchaseDate" AS purchase_date,
        c.name AS customer_name,
        i."totalAmount"::float8 AS total_amount,
        i.discount::float8 AS discount,
        i."grandTotal"::float8 AS grand_total,
        COALESCE(ret.amount, 0)::float8 AS return_amount
      FROM invoices i
      JOIN customers c ON c.id = i."customerId"
      LEFT JOIN LATERAL (
        SELECT SUM(ro."totalReturnAmount") AS amount
        FROM return_orders ro
        WHERE ro."invoiceId" = i.id
          AND ro.status IN (${Prisma.join(RETURN_COUNTED_STATUS)})
          AND COALESCE(ro."confirmedAt", ro."createdAt") >= ${utcTs(query.fromDate ? new Date(query.fromDate) : new Date(0))}
          AND COALESCE(ro."confirmedAt", ro."createdAt") <= ${utcTs(query.toDate ? new Date(query.toDate) : new Date())}
      ) ret ON true
      WHERE ${invoiceWhere} ${productExists}
      ORDER BY i."purchaseDate" DESC
      LIMIT ${limit} OFFSET ${offset}
    `;

    const totalRow = await this.prisma.$queryRaw<any[]>`
      SELECT COUNT(*)::int AS total
      FROM invoices i
      JOIN customers c ON c.id = i."customerId"
      WHERE ${invoiceWhere} ${productExists}
    `;
    const total = Number(totalRow[0]?.total) || 0;

    const summaryRow = await this.prisma.$queryRaw<any[]>`
      SELECT
        COUNT(*)::int AS rows,
        COALESCE(SUM(i."totalAmount"), 0)::float8 AS total_amount,
        COALESCE(SUM(i.discount), 0)::float8 AS discount,
        COALESCE(SUM(i."grandTotal"), 0)::float8 AS grand_total
      FROM invoices i
      JOIN customers c ON c.id = i."customerId"
      WHERE ${invoiceWhere} ${productExists}
    `;
    const s = summaryRow[0] || {};

    // ── Hàng trả ở dòng tổng ──
    // Lấy theo KỲ (confirmedAt) giống hệt Lv1 → đảm bảo "Doanh thu thuần" ở
    // drilldown khớp tuyệt đối con số ở bảng tổng hợp.
    //
    // Lưu ý: cột "Hàng trả" trên từng dòng gắn với hóa đơn gốc (ro.invoiceId),
    // chỉ mang tính tham chiếu. Nếu phiếu trả trong kỳ thuộc hóa đơn của kỳ
    // trước (hoặc phiếu trả không gắn hóa đơn), cột này không cộng đủ bằng dòng
    // tổng — dòng tổng mới là con số dùng để báo cáo.
    const returnMap = await this.getReturnAmountByCustomer(query);
    let totalReturnAmount = 0;
    for (const amount of returnMap.values()) totalReturnAmount += amount;

    const grossRevenue = Number(s.grand_total) || 0;

    return {
      data: rows.map((r) => {
        const grandTotal = Number(r.grand_total) || 0;
        const returnAmount = Number(r.return_amount) || 0;
        return {
          id: r.id,
          invoiceCode: r.invoice_code,
          purchaseDate: r.purchase_date,
          customerName: r.customer_name,
          totalAmount: Number(r.total_amount) || 0,
          discount: Number(r.discount) || 0,
          grandTotal,
          returnAmount,
          netRevenue: grandTotal - returnAmount,
        };
      }),
      total,
      page,
      limit,
      summary: {
        totalInvoices: Number(s.rows) || 0,
        totalAmount: Number(s.total_amount) || 0,
        totalDiscount: Number(s.discount) || 0,
        grossRevenue,
        returnAmount: totalReturnAmount,
        netRevenue: grossRevenue - totalReturnAmount,
      },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // SHIPPING INVOICES Lv2: danh sách HÓA ĐƠN + phí ship của 1 KH
  // ═══════════════════════════════════════════════════════════════════════════
  async getCustomerShippingInvoices(query: CustomerReportQueryDto) {
    query = await this.withCustomerSearch(query);
    const page = query.page || 1;
    const limit = query.limit || 20;
    const offset = (page - 1) * limit;

    const invoiceWhere = this.buildInvoiceOnlyWhereSql(
      query,
      SHIPPING_INVOICE_EXCLUDE_STATUS,
    );

    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT
        i.id,
        i.code AS invoice_code,
        i."purchaseDate" AS purchase_date,
        c.name AS customer_name,
        i."totalAmount"::float8 AS total_amount,
        i.discount::float8 AS discount,
        i."shippingFee"::float8 AS shipping_fee,
        i."grandTotal"::float8 AS grand_total
      FROM invoices i
      JOIN customers c ON c.id = i."customerId"
      WHERE ${invoiceWhere}
      ORDER BY i."purchaseDate" DESC
      LIMIT ${limit} OFFSET ${offset}
    `;

    const totalRow = await this.prisma.$queryRaw<any[]>`
      SELECT COUNT(*)::int AS total
      FROM invoices i
      JOIN customers c ON c.id = i."customerId"
      WHERE ${invoiceWhere}
    `;
    const total = Number(totalRow[0]?.total) || 0;

    const summaryRow = await this.prisma.$queryRaw<any[]>`
      SELECT
        COUNT(*)::int AS rows,
        COALESCE(SUM(i."totalAmount"), 0)::float8 AS total_amount,
        COALESCE(SUM(i.discount), 0)::float8 AS discount,
        COALESCE(SUM(i."shippingFee"), 0)::float8 AS shipping_fee,
        COALESCE(SUM(i."grandTotal"), 0)::float8 AS grand_total
      FROM invoices i
      JOIN customers c ON c.id = i."customerId"
      WHERE ${invoiceWhere}
    `;
    const s = summaryRow[0] || {};

    return {
      data: rows.map((r) => ({
        id: r.id,
        invoiceCode: r.invoice_code,
        purchaseDate: r.purchase_date,
        customerName: r.customer_name,
        totalAmount: Number(r.total_amount) || 0,
        discount: Number(r.discount) || 0,
        shippingFee: Number(r.shipping_fee) || 0,
        grandTotal: Number(r.grand_total) || 0,
      })),
      total,
      page,
      limit,
      summary: {
        totalInvoices: Number(s.rows) || 0,
        totalAmount: Number(s.total_amount) || 0,
        totalDiscount: Number(s.discount) || 0,
        totalShippingFee: Number(s.shipping_fee) || 0,
        totalGrandTotal: Number(s.grand_total) || 0,
      },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // INVOICES Lv2: dòng hóa đơn của 1 KH (Sale / Profit / Product)
  // ═══════════════════════════════════════════════════════════════════════════
  async getCustomerInvoices(query: CustomerReportQueryDto) {
    query = await this.withCustomerSearch(query);
    const where = this.buildDetailWhereSql(query);
    const page = query.page || 1;
    const limit = query.limit || 20;
    const offset = (page - 1) * limit;
    const productFilterJoin = this.hasProductFilter(query)
      ? Prisma.sql`LEFT JOIN products p ON p.id = d."productId"`
      : Prisma.empty;

    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT
        d.id,
        i.code AS invoice_code,
        i."purchaseDate" AS purchase_date,
        c.name AS customer_name,
        d."productCode" AS product_code,
        d."productName" AS product_name,
        d.quantity::float8 AS quantity,
        d.price::float8 AS price,
        d.discount::float8 AS discount,
        d."totalPrice"::float8 AS total_price,
        COALESCE(inv.cost, 0)::float8 AS unit_cost
      FROM invoice_details d
      JOIN invoices i ON i.id = d."invoiceId"
      JOIN customers c ON c.id = i."customerId"
      ${productFilterJoin}
      LEFT JOIN inventories inv
        ON inv."productId" = d."productId" AND inv."branchId" = i."branchId"
      WHERE ${where}
      ORDER BY i."purchaseDate" DESC
      LIMIT ${limit} OFFSET ${offset}
    `;

    const totalRow = await this.prisma.$queryRaw<any[]>`
      SELECT COUNT(*)::int AS total
      FROM invoice_details d
      JOIN invoices i ON i.id = d."invoiceId"
      JOIN customers c ON c.id = i."customerId"
      ${productFilterJoin}
      WHERE ${where}
    `;
    const total = Number(totalRow[0]?.total) || 0;

    const summaryRow = await this.prisma.$queryRaw<any[]>`
      SELECT
        COUNT(*)::int AS rows,
        COALESCE(SUM(d.quantity), 0)::float8 AS qty,
        COALESCE(SUM(d."totalPrice"), 0)::float8 AS revenue,
        COALESCE(SUM(d.quantity * COALESCE(inv.cost, 0)), 0)::float8 AS cost
      FROM invoice_details d
      JOIN invoices i ON i.id = d."invoiceId"
      JOIN customers c ON c.id = i."customerId"
      ${productFilterJoin}
      LEFT JOIN inventories inv
        ON inv."productId" = d."productId" AND inv."branchId" = i."branchId"
      WHERE ${where}
    `;
    const s = summaryRow[0] || {};

    return {
      data: rows.map((r) => {
        const revenue = Number(r.total_price) || 0;
        const cost = (Number(r.quantity) || 0) * (Number(r.unit_cost) || 0);
        return {
          id: r.id,
          invoiceCode: r.invoice_code,
          purchaseDate: r.purchase_date,
          customerName: r.customer_name,
          productCode: r.product_code,
          productName: r.product_name,
          quantity: Number(r.quantity) || 0,
          price: Number(r.price) || 0,
          discount: Number(r.discount) || 0,
          priceAfterDiscount:
            (Number(r.price) || 0) - (Number(r.discount) || 0),
          totalPrice: revenue,
          cost,
          profit: revenue - cost,
        };
      }),
      total,
      page,
      limit,
      summary: {
        totalInvoices: Number(s.rows) || 0,
        totalQuantity: Number(s.qty) || 0,
        totalRevenue: Number(s.revenue) || 0,
        totalCost: Number(s.cost) || 0,
        totalProfit: (Number(s.revenue) || 0) - (Number(s.cost) || 0),
      },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // EXPORT EXCEL — bảng tổng hợp (overview) theo ViewType
  // ═══════════════════════════════════════════════════════════════════════════
  async exportExcel(query: CustomerReportQueryDto, res: Response) {
    query = await this.withCustomerSearch(query);
    const viewType: CustomerViewType = query.viewType || 'CustomerBySale';
    // Lấy toàn bộ theo filter (bỏ limit/top).
    const fullQuery = { ...query, limit: 1000000, top: undefined };
    const preview = await this.getPreview(fullQuery);
    const rows = preview.data as any[];

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('BaoCaoKhachHang');

    if (viewType === 'CustomerByProfit') {
      sheet.columns = [
        { header: 'STT', key: 'stt', width: 6 },
        { header: 'Mã KH', key: 'code', width: 14 },
        { header: 'Khách hàng', key: 'name', width: 32 },
        { header: 'Doanh thu', key: 'revenue', width: 16 },
        { header: 'Giá vốn', key: 'cost', width: 16 },
        { header: 'Lợi nhuận', key: 'profit', width: 16 },
      ];
    } else if (viewType === 'CustomerDebt') {
      sheet.columns = [
        { header: 'STT', key: 'stt', width: 6 },
        { header: 'Nhóm khách hàng', key: 'name', width: 32 },
        { header: 'Nợ đầu kỳ', key: 'opening', width: 16 },
        { header: 'Ghi nợ', key: 'debit', width: 16 },
        { header: 'Ghi có', key: 'credit', width: 16 },
        { header: 'Nợ cuối kỳ', key: 'closing', width: 16 },
      ];
    } else if (viewType === 'CustomerBySale') {
      // Bậc thang doanh thu: doanh số sau CK → hàng trả → doanh thu thuần.
      sheet.columns = [
        { header: 'STT', key: 'stt', width: 6 },
        { header: 'Mã KH', key: 'code', width: 14 },
        { header: 'Khách hàng', key: 'name', width: 32 },
        { header: 'Doanh số sau chiết khấu', key: 'gross', width: 22 },
        { header: 'Hàng trả', key: 'return', width: 16 },
        { header: 'Doanh thu thuần', key: 'net', width: 18 },
      ];
    } else if (viewType === 'CustomerShipping') {
      sheet.columns = [
        { header: 'STT', key: 'stt', width: 6 },
        { header: 'Mã KH', key: 'code', width: 14 },
        { header: 'Khách hàng', key: 'name', width: 32 },
        { header: 'Tiền hàng', key: 'orderAmount', width: 18 },
        { header: 'Phí ship', key: 'shippingFee', width: 18 },
      ];
    } else {
      // CustomerByProduct: tiền hàng theo giá bán từng dòng (SUM totalPrice),
      // CHƯA trừ chiết khấu toàn hóa đơn → khác "Doanh thu thuần" ở view Sale.
      sheet.columns = [
        { header: 'STT', key: 'stt', width: 6 },
        { header: 'Mã KH', key: 'code', width: 14 },
        { header: 'Khách hàng', key: 'name', width: 32 },
        { header: 'Tiền hàng (trước CK hóa đơn)', key: 'value', width: 26 },
      ];
    }

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, size: 11 };
    headerRow.alignment = { horizontal: 'center', vertical: 'middle' };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD9E1F2' },
    };
    headerRow.commit();

    rows.forEach((r, idx) => {
      if (viewType === 'CustomerByProfit') {
        sheet
          .addRow({
            stt: idx + 1,
            code: r.extra1 || '',
            name: r.subject,
            revenue: r.revenue || 0,
            cost: r.totalCost || 0,
            profit: r.profit || 0,
          })
          .commit();
      } else if (viewType === 'CustomerDebt') {
        sheet
          .addRow({
            stt: idx + 1,
            name: r.subject,
            opening: r.opening || 0,
            debit: r.debit || 0,
            credit: r.credit || 0,
            closing: r.closing || 0,
          })
          .commit();
      } else if (viewType === 'CustomerBySale') {
        sheet
          .addRow({
            stt: idx + 1,
            code: r.extra1 || '',
            name: r.subject,
            gross: r.grossRevenue || 0,
            return: r.returnAmount || 0,
            net: r.netRevenue ?? r.value ?? 0,
          })
          .commit();
      } else if (viewType === 'CustomerShipping') {
        sheet
          .addRow({
            stt: idx + 1,
            code: r.extra1 || '',
            name: r.subject,
            orderAmount: r.orderAmount || 0,
            shippingFee: r.shippingFee || 0,
          })
          .commit();
      } else {
        sheet
          .addRow({
            stt: idx + 1,
            code: r.extra1 || '',
            name: r.subject,
            value: r.value || 0,
          })
          .commit();
      }
    });

    // Dòng tổng — để kế toán đối chiếu nhanh, không phải tự cộng tay.
    if (viewType === 'CustomerBySale') {
      const s = preview.summary as any;
      sheet.addRow({}).commit();
      const totalRow = sheet.addRow({
        name: 'TỔNG CỘNG',
        gross: s.totalGrossRevenue || 0,
        return: s.totalReturnAmount || 0,
        net: s.totalNetRevenue || 0,
      });
      totalRow.font = { bold: true };
      totalRow.commit();
    } else if (viewType === 'CustomerShipping') {
      const s = preview.summary as any;
      sheet.addRow({}).commit();
      const totalRow = sheet.addRow({
        name: 'TỔNG CỘNG',
        orderAmount: s.totalOrderAmount || 0,
        shippingFee: s.totalShippingFee || 0,
      });
      totalRow.font = { bold: true };
      totalRow.commit();
    }

    sheet.commit();
    await workbook.commit();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // EXPORT EXCEL — chi tiết dòng hóa đơn (Sale/Profit/Product)
  // ═══════════════════════════════════════════════════════════════════════════
  async exportCustomerInvoices(query: CustomerReportQueryDto, res: Response) {
    query = await this.withCustomerSearch(query);
    const result = await this.getCustomerInvoices({
      ...query,
      page: 1,
      limit: 1000000,
    });
    const isProfit =
      (query.viewType || 'CustomerBySale') === 'CustomerByProfit';

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('ChiTietKhachHang');

    const cols: Partial<ExcelJS.Column>[] = [
      { header: 'STT', key: 'stt', width: 6 },
      { header: 'Mã GD', key: 'invoiceCode', width: 16 },
      { header: 'Thời gian', key: 'purchaseDate', width: 18 },
      { header: 'Khách hàng', key: 'customerName', width: 28 },
      { header: 'Mã SP', key: 'productCode', width: 14 },
      { header: 'Sản phẩm', key: 'productName', width: 32 },
      { header: 'SL', key: 'quantity', width: 10 },
      { header: 'Đơn giá', key: 'price', width: 14 },
      { header: 'Giảm giá', key: 'discount', width: 12 },
      { header: 'Thành tiền', key: 'totalPrice', width: 16 },
    ];
    if (isProfit) {
      cols.push(
        { header: 'Giá vốn', key: 'cost', width: 14 },
        { header: 'Lợi nhuận', key: 'profit', width: 14 },
      );
    }
    sheet.columns = cols;

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, size: 11 };
    headerRow.alignment = { horizontal: 'center', vertical: 'middle' };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD9E1F2' },
    };
    headerRow.commit();

    (result.data as any[]).forEach((r, idx) => {
      const row: any = {
        stt: idx + 1,
        invoiceCode: r.invoiceCode,
        purchaseDate: new Date(r.purchaseDate),
        customerName: r.customerName,
        productCode: r.productCode,
        productName: r.productName,
        quantity: r.quantity,
        price: r.price,
        discount: r.discount,
        totalPrice: r.totalPrice,
      };
      if (isProfit) {
        row.cost = r.cost;
        row.profit = r.profit;
      }
      sheet.addRow(row).commit();
    });

    sheet.commit();
    await workbook.commit();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // EXPORT EXCEL — chi tiết HÓA ĐƠN theo KH (view CustomerBySale)
  // ═══════════════════════════════════════════════════════════════════════════
  // Dòng chính là hóa đơn → cột "Doanh thu thuần" cộng dồn đúng bằng con số
  // ở bảng tổng hợp. Kèm dòng tổng bậc thang để đối chiếu.
  async exportCustomerSaleInvoices(
    query: CustomerReportQueryDto,
    res: Response,
  ) {
    query = await this.withCustomerSearch(query);
    const result = await this.getCustomerSaleInvoices({
      ...query,
      page: 1,
      limit: 1000000,
    });

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('ChiTietBanHangTheoKH');

    sheet.columns = [
      { header: 'STT', key: 'stt', width: 6 },
      { header: 'Mã hóa đơn', key: 'invoiceCode', width: 18 },
      { header: 'Thời gian', key: 'purchaseDate', width: 18 },
      { header: 'Khách hàng', key: 'customerName', width: 30 },
      { header: 'Tiền hàng', key: 'totalAmount', width: 16 },
      { header: 'Chiết khấu HĐ', key: 'discount', width: 16 },
      { header: 'Doanh số sau chiết khấu', key: 'grandTotal', width: 22 },
      { header: 'Hàng trả', key: 'returnAmount', width: 16 },
      { header: 'Doanh thu thuần', key: 'netRevenue', width: 18 },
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

    (result.data as any[]).forEach((r, idx) => {
      sheet
        .addRow({
          stt: idx + 1,
          invoiceCode: r.invoiceCode,
          purchaseDate: new Date(r.purchaseDate),
          customerName: r.customerName,
          totalAmount: r.totalAmount,
          discount: r.discount,
          grandTotal: r.grandTotal,
          returnAmount: r.returnAmount,
          netRevenue: r.netRevenue,
        })
        .commit();
    });

    // ── Dòng tổng bậc thang ──
    const s = result.summary;
    sheet.addRow({}).commit();

    const rowGross = sheet.addRow({
      customerName: 'Doanh số sau chiết khấu',
      netRevenue: s.grossRevenue,
    });
    rowGross.font = { bold: true };
    rowGross.commit();

    const rowReturn = sheet.addRow({
      customerName: '(−) Hàng trả trong kỳ',
      netRevenue: s.returnAmount,
    });
    rowReturn.font = { bold: true };
    rowReturn.commit();

    const rowNet = sheet.addRow({
      customerName: 'DOANH THU THUẦN',
      netRevenue: s.netRevenue,
    });
    rowNet.font = { bold: true, size: 12 };
    rowNet.commit();

    sheet.commit();
    await workbook.commit();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // EXPORT EXCEL — chi tiết HÓA ĐƠN + phí ship theo KH (view CustomerShipping)
  // ═══════════════════════════════════════════════════════════════════════════
  async exportCustomerShippingInvoices(
    query: CustomerReportQueryDto,
    res: Response,
  ) {
    query = await this.withCustomerSearch(query);
    const result = await this.getCustomerShippingInvoices({
      ...query,
      page: 1,
      limit: 1000000,
    });

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('ChiTietPhiShip');

    sheet.columns = [
      { header: 'STT', key: 'stt', width: 6 },
      { header: 'Mã hóa đơn', key: 'invoiceCode', width: 18 },
      { header: 'Thời gian', key: 'purchaseDate', width: 18 },
      { header: 'Khách hàng', key: 'customerName', width: 30 },
      { header: 'Tiền hàng', key: 'totalAmount', width: 16 },
      { header: 'Chiết khấu HĐ', key: 'discount', width: 16 },
      { header: 'Phí ship', key: 'shippingFee', width: 16 },
      { header: 'Tổng sau giảm', key: 'grandTotal', width: 18 },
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

    (result.data as any[]).forEach((r, idx) => {
      sheet
        .addRow({
          stt: idx + 1,
          invoiceCode: r.invoiceCode,
          purchaseDate: new Date(r.purchaseDate),
          customerName: r.customerName,
          totalAmount: r.totalAmount,
          discount: r.discount,
          shippingFee: r.shippingFee,
          grandTotal: r.grandTotal,
        })
        .commit();
    });

    const s = result.summary;
    sheet.addRow({}).commit();
    const totalRow = sheet.addRow({
      customerName: 'TỔNG CỘNG',
      totalAmount: s.totalAmount,
      discount: s.totalDiscount,
      shippingFee: s.totalShippingFee,
      grandTotal: s.totalGrandTotal,
    });
    totalRow.font = { bold: true };
    totalRow.commit();

    sheet.commit();
    await workbook.commit();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // EXPORT EXCEL — chi tiết công nợ 1 KH (Debt Lv3)
  // ═══════════════════════════════════════════════════════════════════════════
  async exportDebtDocuments(query: CustomerReportQueryDto, res: Response) {
    query = await this.withCustomerSearch(query);
    const result = await this.getDebtDocuments(query);

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('ChiTietCongNo');
    sheet.columns = [
      { header: 'STT', key: 'stt', width: 6 },
      { header: 'Thời gian', key: 'date', width: 18 },
      { header: 'Mã chứng từ', key: 'code', width: 18 },
      { header: 'Loại', key: 'type', width: 16 },
      { header: 'Ghi nợ', key: 'debit', width: 16 },
      { header: 'Ghi có', key: 'credit', width: 16 },
      { header: 'Dư nợ', key: 'balance', width: 16 },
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

    sheet
      .addRow({
        stt: '',
        date: '',
        code: '---',
        type: 'Dư nợ đầu kỳ',
        debit: 0,
        credit: 0,
        balance: result.summary.openingDebt,
      })
      .commit();

    (result.data as any[]).forEach((r, idx) => {
      sheet
        .addRow({
          stt: idx + 1,
          date: new Date(r.date),
          code: r.code,
          type: r.type,
          debit: r.debit,
          credit: r.credit,
          balance: r.balance,
        })
        .commit();
    });

    sheet.commit();
    await workbook.commit();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // EXPORT EXCEL — chi tiết công nợ TOÀN BỘ KH (hierarchical, tái dùng legacy)
  // ═══════════════════════════════════════════════════════════════════════════
  async exportDebtDetail(query: CustomerReportQueryDto, res: Response) {
    query = await this.withCustomerSearch(query);
    await this.reportsService.exportCustomerDebt(
      this.toReportQuery(query),
      res,
    );
  }
}
