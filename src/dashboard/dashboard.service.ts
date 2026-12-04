import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { utcTs } from '../common/sql-time';
import {
  EXCLUDED_SELLER_IDS,
  RETURN_COUNTED_STATUS,
  costAsOf,
  firstCostCte,
  logStartCte,
  productCostSql,
  saleUnitCostCte,
} from '../reports/analytics-reports.service';
import {
  bucketStarts,
  localBucketLabel,
  vnWallToInstant,
  ratePct,
  toHeatCells,
  trendTrunc,
} from './dashboard-buckets';

export type RangeKey =
  | 'today'
  | 'yesterday'
  | 'week'
  | 'd30'
  | 'month'
  | 'lastMonth'
  | 'all'
  | 'custom';
// Mốc thời gian của So sánh chi nhánh (khớp PeriodKey phía frontend).
export type PeriodKey =
  | 'today'
  | 'yesterday'
  | 'd7'
  | 'd30'
  | 'thisWeek'
  | 'thisMonth'
  | 'lastMonth'
  | 'all'
  | 'custom';
/** Khoảng ngày người dùng tự chọn (range/period = 'custom'). */
export interface CustomRange {
  from: Date;
  to: Date;
}
export type TopMetric = 'rev' | 'qty' | 'profit';
export type CategoryDimension = 'parent' | 'middle' | 'child';

interface RangeWindow {
  start: Date;
  end: Date;
  prevStart: Date;
  prevEnd: Date;
}

// Trạng thái hóa đơn (đồng bộ invoices/dto/invoice-status.constants.ts):
// 1 Hoàn thành · 2 Đã hủy · 3 Đang xử lý · 4 Không giao được ·
// 5 Đóng hàng · 6 Lấy hàng · 7 Giao thành công · 8 Trả hàng
// Doanh thu: loại Đã hủy (2) + Trả hàng (8).
const REVENUE_EXCLUDE = [2, 8];

/** Hàng SQL "tên + doanh thu + số hóa đơn" (nhân viên bán, kênh bán). */
interface NamedRevenueRow {
  id: number | null;
  name: string;
  revenue: number | null;
  cnt: number;
}
// COD cần giao: loại Hoàn thành (1), Đã hủy (2), Giao thành công (7).
const COD_DONE_OR_CANCELLED = [1, 2, 7];
// Worklist (Tổng quan) chỉ tính 3 chi nhánh đang vận hành khi không lọc cụ thể:
// 1 Kho Sài Gòn · 5 Văn phòng Hà Nội · 6 Kho Hà Nội.
const TASK_BRANCH_IDS = [1, 5, 6];
// Tab "Tồn cảnh báo" chỉ theo dõi các loại hàng này (products.parent_name).
const STOCK_WARNING_PARENT_NAMES = ['Hàng thương hiệu', 'Hàng thương mại'];

@Injectable()
export class DashboardService {
  constructor(private prisma: PrismaService) {}

  // ───────────────────────────── Helpers ─────────────────────────────

  /**
   * Tính khoảng thời gian hiện tại + kỳ trước để so sánh delta.
   * today  → từ 00:00 hôm nay; kỳ trước = hôm qua.
   * week   → 7 ngày gần nhất; kỳ trước = 7 ngày liền trước.
   * d30    → 30 ngày gần nhất (kể cả hôm nay); kỳ trước = 30 ngày liền trước.
   * month  → từ đầu tháng; kỳ trước = tháng trước (cùng số ngày trôi qua).
   */
  private getRangeWindow(range: RangeKey, custom?: CustomRange): RangeWindow {
    const now = new Date();
    if (range === 'custom' && custom) {
      // Kỳ trước = khoảng liền trước có cùng độ dài.
      const span = custom.to.getTime() - custom.from.getTime();
      const prevEnd = new Date(custom.from.getTime() - 1);
      const prevStart = new Date(prevEnd.getTime() - span);
      return { start: custom.from, end: custom.to, prevStart, prevEnd };
    }
    if (range === 'all') {
      // Toàn bộ thời gian; không có kỳ trước để so (kỳ trước rỗng → % so sánh = 0, giao diện ẩn).
      const start = new Date(0);
      return { start, end: now, prevStart: start, prevEnd: start };
    }
    if (range === 'lastMonth') {
      // Trọn tháng trước; kỳ trước = trọn tháng liền trước nữa.
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const end = new Date(now.getFullYear(), now.getMonth(), 1);
      end.setMilliseconds(-1);
      const prevStart = new Date(now.getFullYear(), now.getMonth() - 2, 1);
      const prevEnd = new Date(start.getTime() - 1);
      return { start, end, prevStart, prevEnd };
    }
    if (range === 'today') {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      const prevStart = new Date(start);
      prevStart.setDate(prevStart.getDate() - 1);
      return { start, end: now, prevStart, prevEnd: start };
    }
    if (range === 'yesterday') {
      const start = new Date(now);
      start.setDate(start.getDate() - 1);
      start.setHours(0, 0, 0, 0);
      const end = new Date(start);
      end.setHours(23, 59, 59, 999);
      const prevStart = new Date(start);
      prevStart.setDate(prevStart.getDate() - 1);
      return { start, end, prevStart, prevEnd: start };
    }
    if (range === 'week' || range === 'd30') {
      const days = range === 'week' ? 7 : 30;
      const start = new Date(now);
      start.setDate(start.getDate() - (days - 1));
      start.setHours(0, 0, 0, 0);
      const prevStart = new Date(start);
      prevStart.setDate(prevStart.getDate() - days);
      return { start, end: now, prevStart, prevEnd: start };
    }
    // month — so cùng kỳ MTD: cùng thời lượng đã trôi qua của tháng trước
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const elapsed = now.getTime() - start.getTime();
    const prevEnd = new Date(prevStart.getTime() + elapsed);
    return { start, end: now, prevStart, prevEnd };
  }

  /** Khoảng thời gian [start, end] cho các mốc PeriodKey. */
  private getPeriodWindow(
    period: PeriodKey,
    custom?: CustomRange,
  ): { start: Date; end: Date } {
    const now = new Date();
    if (period === 'custom' && custom) {
      return { start: custom.from, end: custom.to };
    }
    switch (period) {
      case 'today':
      case 'yesterday':
        return this.getRangeWindow(period);
      case 'd7':
        return this.getRangeWindow('week');
      case 'thisMonth':
        return this.getRangeWindow('month');
      case 'd30':
        return this.getRangeWindow('d30');
      case 'all':
        return this.getRangeWindow('all');
      case 'thisWeek': {
        // Tuần bắt đầu từ thứ Hai.
        const start = new Date(now);
        start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
        start.setHours(0, 0, 0, 0);
        return { start, end: now };
      }
      case 'lastMonth': {
        const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const end = new Date(now.getFullYear(), now.getMonth(), 1);
        end.setMilliseconds(-1);
        return { start, end };
      }
      default:
        return this.getRangeWindow('week');
    }
  }

  /** Độ dài khoảng (ngày) — dùng chọn mức gom nhóm cho khoảng tùy chọn. */
  private spanDays(start: Date, end: Date): number {
    return (end.getTime() - start.getTime()) / 86400000;
  }

  /** where clause chung cho Order, có lọc branch nếu truyền. */
  private orderWhere(
    window: { gte: Date; lt?: Date },
    branchId?: number,
  ): Prisma.OrderWhereInput {
    const where: Prisma.OrderWhereInput = {
      orderDate: window.lt
        ? { gte: window.gte, lt: window.lt }
        : { gte: window.gte },
      orderStatus: { not: 'cancelled' },
    };
    if (branchId) where.branchId = branchId;
    return where;
  }

  /**
   * where clause chung cho Invoice (hóa đơn) — nền tảng ghi nhận doanh thu.
   * Loại trừ hóa đơn Đã hủy + Trả hàng. Lọc branch nếu truyền.
   */
  private invoiceWhere(
    window: { gte: Date; lt?: Date; lte?: Date },
    branchId?: number,
  ): Prisma.InvoiceWhereInput {
    const where: Prisma.InvoiceWhereInput = {
      purchaseDate: window.lte
        ? { gte: window.gte, lte: window.lte }
        : window.lt
          ? { gte: window.gte, lt: window.lt }
          : { gte: window.gte },
      status: { notIn: REVENUE_EXCLUDE },
    };
    if (branchId) where.branchId = branchId;
    return where;
  }

  /**
   * Lọc chi nhánh cho số liệu doanh thu / lợi nhuận / số hóa đơn / sản lượng của trang Tổng quan:
   * chọn 1 chi nhánh → chi nhánh đó; "Tất cả chi nhánh" → MỌI chi nhánh, kể cả đã ngừng hoạt động
   * (doanh thu đã phát sinh giữ nguyên, khớp Phân tích › Kinh Doanh). Ô chọn chi nhánh vẫn chỉ hiện
   * chi nhánh đang hoạt động.
   */
  private branchSql(
    branchId?: number,
    col: Prisma.Sql = Prisma.raw('i."branchId"'),
  ): Prisma.Sql {
    return branchId ? Prisma.sql`AND ${col} = ${branchId}` : Prisma.empty;
  }

  private pct(curr: number, prev: number): number {
    if (prev <= 0) return 0;
    return Number((((curr - prev) / prev) * 100).toFixed(2));
  }

  /**
   * "Doanh thu thuần" trang Tổng quan — cùng công thức thẻ Doanh thu thuần của Phân tích › Kinh Doanh:
   *   Thành tiền dòng hàng − giảm giá trên hóa đơn (chia về dòng theo Thành tiền) − hàng trả.
   * • Hóa đơn: bỏ Đã hủy, người bán bị loại (EXCLUDED_SELLER_IDS), khách / nhân viên trong
   *   Cấu hình › Loại trừ nội bộ; tính cả khách / sản phẩm đã ngừng hoạt động; không gồm phí giao hàng.
   * • Hàng trả: phiếu đã nhận hàng (RETURN_COUNTED_STATUS), theo ngày nhận hàng trả (thiếu thì ngày
   *   tạo phiếu), chi nhánh của phiếu; phiếu gắn hóa đơn chỉ tính khi hóa đơn đó được tính doanh thu;
   *   nội bộ xét theo hóa đơn gốc (không gắn hóa đơn → người tạo phiếu) + khách của phiếu.
   * • Giá vốn (như Lợi nhuận gộp của Phân tích): số lượng (làm tròn) × giá vốn lúc bán từ thẻ kho, thiếu
   *   thì bậc 1 → 2 → 3 (costAsOf / firstCostCte / giá vốn hiện tại); hàng trả theo giá vốn lúc bán của
   *   dòng gốc (không gắn hoá đơn: bậc 1 theo ngày nhận trả → 2 → giá vốn trả hiện tại).
   * • Chi nhánh: branchSql (1 chi nhánh → chi nhánh đó; "Tất cả" → chi nhánh đang hoạt động).
   * CTE ds_mv: mỗi dòng bán (+) / dòng trả (−): t, branch_id, customer_id, seller_id, channel_id,
   * product_id, invoice_id
   * (dòng trả = NULL), qty (số lượng thuần: dòng có tiền − trả lại), net (doanh thu thuần), cost. Mọi khối cộng từ ds_mv nên cộng theo
   * chiều nào cũng ra đúng thẻ Doanh thu thuần / Lợi nhuận.
   */
  private netSalesCtes(lo: Date, hi: Date, branchId?: number): Prisma.Sql {
    const sellers = Prisma.join(EXCLUDED_SELLER_IDS);
    const retAt = Prisma.sql`COALESCE(ro."confirmedAt", ro."createdAt")`;
    return Prisma.sql`
      ds_excl AS (
        SELECT kind, code FROM analytics_management_exclusions WHERE is_active
      ),
      ds_inv AS (
        SELECT i.id, i."purchaseDate" AS t, i."branchId" AS branch_id,
               i."customerId" AS customer_id, COALESCE(i.discount, 0)::float8 AS discount,
               i."soldById" AS seller_id, i."saleChannelId" AS channel_id
        FROM invoices i
        LEFT JOIN customers c ON c.id = i."customerId"
        WHERE i."purchaseDate" >= ${utcTs(lo)}
          AND i."purchaseDate" <= ${utcTs(hi)}
          AND i.status <> 2
          AND lower(COALESCE(i."statusValue", '')) <> lower('Đã hủy')
          AND (i."soldById" IS NULL OR i."soldById" NOT IN (${sellers}))
          AND NOT EXISTS (SELECT 1 FROM ds_excl e WHERE e.kind = 'seller' AND e.code = i."soldById"::text)
          AND NOT EXISTS (SELECT 1 FROM ds_excl e WHERE e.kind = 'customer' AND e.code = c.code)
          ${this.branchSql(branchId)}
      ),
      ds_line AS (
        SELECT x.id AS invoice_id, x.t, x.branch_id, x.customer_id, x.discount,
               x.seller_id, x.channel_id,
               d."productId" AS product_id, COALESCE(d.quantity, 0)::float8 AS qty,
               ROUND(COALESCE(d."totalPrice", 0))::float8 AS amount
        FROM invoice_details d
        JOIN ds_inv x ON x.id = d."invoiceId"
      ),
      ds_ret AS (
        SELECT ${retAt} AS t, ro."branchId" AS branch_id,
               COALESCE(ro."customerId", li."customerId") AS customer_id,
               (CASE WHEN li.id IS NOT NULL THEN li."soldById" ELSE ro."createdBy" END) AS seller_id,
               li."saleChannelId" AS channel_id,
               rd."productId" AS product_id,
               li.id AS invoice_id, li."purchaseDate" AS inv_t, li."branchId" AS inv_branch_id,
               COALESCE(rd."confirmedQuantity", 0)::float8 AS qty,
               ROUND(COALESCE(rd."confirmedQuantity", 0) * COALESCE(rd."returnPrice", 0))::float8 AS amount
        FROM return_orders ro
        JOIN return_order_details rd ON rd."returnOrderId" = ro.id
        LEFT JOIN customers c ON c.id = ro."customerId"
        LEFT JOIN invoices li ON li.id = COALESCE(rd."invoiceId", ro."invoiceId")
        LEFT JOIN customers lc ON lc.id = li."customerId"
        WHERE ro.status IN (${Prisma.join(RETURN_COUNTED_STATUS)})
          AND ${retAt} >= ${utcTs(lo)}
          AND ${retAt} <= ${utcTs(hi)}
          AND (COALESCE(rd."invoiceId", ro."invoiceId") IS NULL OR (
            li.id IS NOT NULL AND li.status <> 2
            AND (li."soldById" IS NULL OR li."soldById" NOT IN (${sellers}))))
          AND NOT EXISTS (
            SELECT 1 FROM ds_excl e WHERE e.kind = 'seller'
              AND e.code = (CASE WHEN li.id IS NOT NULL THEN li."soldById"
                                 WHEN ro."createdBy" NOT IN (${sellers}) THEN ro."createdBy" END)::text)
          AND NOT EXISTS (
            SELECT 1 FROM ds_excl e WHERE e.kind = 'customer' AND e.code IN (c.code, lc.code))
          ${this.branchSql(branchId, Prisma.raw('ro."branchId"'))}
      ),
      ${saleUnitCostCte('ds_cost', Prisma.sql`SELECT id FROM ds_inv`)},
      ${productCostSql('ds_pcost')},
      ${firstCostCte('ds_first')},
      ${logStartCte('ds_start')},
      ${saleUnitCostCte('ds_rcost', Prisma.sql`SELECT invoice_id FROM ds_ret WHERE invoice_id IS NOT NULL`)},
      ds_mv AS (
        SELECT l.t, l.branch_id, l.customer_id, l.seller_id, l.channel_id, l.product_id,
               l.invoice_id,
               -- Số lượng thuần (như Sản lượng của Phân tích): chỉ dòng có tiền, làm tròn từng dòng.
               (CASE WHEN l.amount <> 0 THEN ROUND(l.qty) ELSE 0 END)::float8 AS qty,
               (l.amount - CASE WHEN SUM(l.amount) OVER (PARTITION BY l.invoice_id) > 0
                                THEN l.discount * l.amount / SUM(l.amount) OVER (PARTITION BY l.invoice_id)
                                ELSE 0 END)::float8 AS net,
               (ROUND(l.qty) * COALESCE(
                 lc.unit_cost,
                 ${costAsOf('ds_start', Prisma.raw('l.product_id'), Prisma.raw('l.branch_id'), Prisma.raw('l.t'))},
                 df.cost, pc.cost_price, 0))::float8 AS cost
        FROM ds_line l
        LEFT JOIN products p ON p.id = l.product_id
        LEFT JOIN ds_cost lc ON lc.invoice_id = l.invoice_id AND lc.product_id = l.product_id
        LEFT JOIN ds_pcost pc ON pc.code = p.code
        LEFT JOIN ds_first df ON df.product_id = l.product_id
        UNION ALL
        SELECT r.t, r.branch_id, r.customer_id, r.seller_id, r.channel_id, r.product_id,
               NULL::int, (CASE WHEN r.amount <> 0 THEN -ROUND(r.qty) ELSE 0 END)::float8,
               -r.amount,
               (-ROUND(r.qty) * COALESCE(
                 rc.unit_cost,
                 CASE WHEN r.invoice_id IS NOT NULL
                   THEN ${costAsOf('ds_start', Prisma.raw('r.product_id'), Prisma.raw('r.inv_branch_id'), Prisma.raw('r.inv_t'))}
                   ELSE ${costAsOf('ds_start', Prisma.raw('r.product_id'), Prisma.raw('r.branch_id'), Prisma.raw('r.t'))} END,
                 df.cost, pc.return_cost_price, 0))::float8
        FROM ds_ret r
        LEFT JOIN products p ON p.id = r.product_id
        LEFT JOIN ds_pcost pc ON pc.code = p.code
        LEFT JOIN ds_rcost rc ON rc.invoice_id = r.invoice_id AND rc.product_id = r.product_id
        LEFT JOIN ds_first df ON df.product_id = r.product_id
      )`;
  }

  /** Thẻ KPI: doanh thu thuần, lợi nhuận, số hóa đơn của kỳ này và kỳ trước. */
  private async netSalesKpi(w: RangeWindow, branchId?: number) {
    const lo = w.prevStart < w.start ? w.prevStart : w.start;
    const cur = Prisma.sql`m.t >= ${utcTs(w.start)} AND m.t <= ${utcTs(w.end)}`;
    const prev = Prisma.sql`m.t >= ${utcTs(w.prevStart)} AND m.t < ${utcTs(w.prevEnd)}`;
    const [r] = await this.prisma.$queryRaw<
      {
        rev: number;
        profit: number;
        orders: number;
        prev_rev: number;
        prev_profit: number;
        prev_orders: number;
      }[]
    >`
      WITH ${this.netSalesCtes(lo, w.end, branchId)}
      SELECT
        COALESCE(SUM(m.net) FILTER (WHERE ${cur}), 0)::float8 AS rev,
        COALESCE(SUM(m.net - m.cost) FILTER (WHERE ${cur}), 0)::float8 AS profit,
        COUNT(DISTINCT m.invoice_id) FILTER (WHERE ${cur})::int AS orders,
        COALESCE(SUM(m.net) FILTER (WHERE ${prev}), 0)::float8 AS prev_rev,
        COALESCE(SUM(m.net - m.cost) FILTER (WHERE ${prev}), 0)::float8 AS prev_profit,
        COUNT(DISTINCT m.invoice_id) FILTER (WHERE ${prev})::int AS prev_orders
      FROM ds_mv m
    `;
    return {
      rev: Number(r?.rev || 0),
      profit: Number(r?.profit || 0),
      orders: Number(r?.orders || 0),
      prevRev: Number(r?.prev_rev || 0),
      prevProfit: Number(r?.prev_profit || 0),
      prevOrders: Number(r?.prev_orders || 0),
    };
  }

  // ──────────────────────────── KPI Overview ────────────────────────────

  async getStatsOverview(
    range: RangeKey = 'month',
    branchId?: number,
    custom?: CustomRange,
  ) {
    try {
      const w = this.getRangeWindow(range, custom);
      const branchFilter = branchId
        ? Prisma.sql`AND i."branchId" = ${branchId}`
        : Prisma.empty;

      const [
        sales,
        totalCustomerDebt,
        totalSupplierDebt,
        lowStockResult,
        outOfStockResult,
        negativeStockResult,
        unpaidResult,
        codResult,
      ] = await Promise.all([
        // Doanh thu thuần + lợi nhuận + số hóa đơn (kỳ này, kỳ trước).
        this.netSalesKpi(w, branchId),
        this.prisma.customer.aggregate({
          where: { isActive: true, ...(branchId ? { branchId } : {}) },
          _sum: { totalDebt: true },
        }),
        this.prisma.supplier.aggregate({
          where: { isActive: true, ...(branchId ? { branchId } : {}) },
          _sum: { debt: true },
        }),
        this.prisma.$queryRaw<[{ count: bigint }]>`
          SELECT COUNT(DISTINCT i."productId") as count
          FROM inventories i
          INNER JOIN products p ON i."productId" = p.id
          INNER JOIN branches b ON i."branchId" = b.id AND b."isActive" = true
          WHERE p."isActive" = true
          AND i."onHand" > 0
          AND i."onHand" <= i."minQuality"
          ${branchId ? Prisma.sql`AND i."branchId" = ${branchId}` : Prisma.empty}
        `,
        this.prisma.$queryRaw<[{ count: bigint }]>`
          SELECT COUNT(DISTINCT i."productId") as count
          FROM inventories i
          INNER JOIN products p ON i."productId" = p.id
          INNER JOIN branches b ON i."branchId" = b.id AND b."isActive" = true
          WHERE p."isActive" = true
          AND i."onHand" = 0
          ${branchId ? Prisma.sql`AND i."branchId" = ${branchId}` : Prisma.empty}
        `,
        this.prisma.$queryRaw<[{ count: bigint }]>`
          SELECT COUNT(DISTINCT i."productId") as count
          FROM inventories i
          INNER JOIN products p ON i."productId" = p.id
          INNER JOIN branches b ON i."branchId" = b.id AND b."isActive" = true
          WHERE p."isActive" = true
          AND i."onHand" < 0
          ${branchId ? Prisma.sql`AND i."branchId" = ${branchId}` : Prisma.empty}
        `,
        // HĐ còn phải thu — theo khoảng thời gian đã chọn (purchaseDate),
        // chỉ khách hàng còn hoạt động, HĐ chưa hủy.
        this.prisma.invoice.aggregate({
          where: {
            debtAmount: { gt: 0 },
            status: { notIn: [2] },
            customer: { is: { isActive: true } },
            purchaseDate: { gte: w.start, lte: w.end },
            ...(branchId ? { branchId } : {}),
          },
          _sum: { debtAmount: true },
          _count: true,
        }),
        // COD đang luân chuyển theo Hóa đơn — loại HĐ đã Hoàn thành/Hủy/Giao thành công.
        this.prisma.$queryRaw<[{ amount: number | null; cnt: bigint }]>`
          SELECT COALESCE(SUM(i."grandTotal" - i."paidAmount"), 0)::float8 AS amount,
                 COUNT(*)::bigint AS cnt
          FROM invoices i
          WHERE i."usingCod" = true
            AND i.status NOT IN (1, 2, 7)
            ${branchFilter}
        `,
      ]);

      const currentRevenueNum = sales.rev;
      const lastRevenueNum = sales.prevRev;
      const currentOrders = sales.orders;
      const lastOrders = sales.prevOrders;
      const profit = sales.profit;
      const prevProfit = sales.prevProfit;
      const marginAvg = currentRevenueNum > 0 ? profit / currentRevenueNum : 0;
      const codAmount = Number(codResult[0]?.amount || 0);
      const codCount = Number(codResult[0]?.cnt || 0);

      return {
        range,
        currentRevenue: currentRevenueNum,
        lastRevenue: lastRevenueNum,
        revenueChange: this.pct(currentRevenueNum, lastRevenueNum),
        currentMonthOrders: currentOrders,
        invoiceCount: currentOrders,
        invoiceChange: this.pct(currentOrders, lastOrders),
        aov: currentOrders > 0 ? currentRevenueNum / currentOrders : 0,
        aovChange: this.pct(
          currentOrders > 0 ? currentRevenueNum / currentOrders : 0,
          lastOrders > 0 ? lastRevenueNum / lastOrders : 0,
        ),
        profit,
        profitChange: this.pct(profit, prevProfit),
        marginAvg: Number(marginAvg.toFixed(4)),
        totalCustomerDebt: Number(totalCustomerDebt._sum.totalDebt || 0),
        totalSupplierDebt: Number(totalSupplierDebt._sum.debt || 0),
        unpaidInvoices: unpaidResult._count || 0,
        unpaidAmount: Number(unpaidResult._sum.debtAmount || 0),
        codAmount,
        codCount,
        lowStockProducts: Number(lowStockResult[0].count),
        outOfStockProducts: Number(outOfStockResult[0].count),
        negativeStock: Number(negativeStockResult[0].count),
      };
    } catch (error) {
      throw error;
    }
  }

  async getRevenueChart(months: number = 6) {
    const now = new Date();
    const chartData: any[] = [];

    for (let i = months - 1; i >= 0; i--) {
      const monthDate = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const nextMonthDate = new Date(
        now.getFullYear(),
        now.getMonth() - i + 1,
        1,
      );

      const revenue = await this.prisma.order
        .aggregate({
          where: {
            orderDate: {
              gte: monthDate,
              lt: nextMonthDate,
            },
            orderStatus: { not: 'cancelled' },
          },
          _sum: { grandTotal: true },
        })
        .catch(() => ({ _sum: { grandTotal: 0 } }));

      chartData.push({
        month: monthDate.toLocaleDateString('vi-VN', {
          month: '2-digit',
          year: 'numeric',
        }),
        revenue: Number(revenue._sum.grandTotal || 0),
      });
    }

    return chartData;
  }

  /**
   * Top khách trong kỳ, xếp theo doanh thu thuần hoặc lợi nhuận — cùng công thức thẻ KPI
   * (netSalesCtes; hàng trả trừ vào khách của phiếu trả). Bỏ khách vãng lai.
   */
  async getTopBuyers(
    limit: number = 10,
    range: RangeKey = 'month',
    branchId?: number,
    custom?: CustomRange,
    metric: 'rev' | 'profit' = 'rev',
  ) {
    const w = this.getRangeWindow(range, custom);
    const orderCol =
      metric === 'profit'
        ? Prisma.sql`"totalProfit"`
        : Prisma.sql`"totalRevenue"`;
    const rows = await this.prisma.$queryRaw<any[]>`
      WITH ${this.netSalesCtes(w.start, w.end, branchId)}
      SELECT
        c.id,
        c.code,
        c.name,
        SUM(m.net)::float8 AS "totalRevenue",
        SUM(m.net - m.cost)::float8 AS "totalProfit",
        COUNT(DISTINCT m.invoice_id)::int AS "invoiceCount"
      FROM ds_mv m
      INNER JOIN customers c ON c.id = m.customer_id
      GROUP BY c.id, c.code, c.name
      ORDER BY ${orderCol} DESC
      LIMIT ${limit}
    `;
    return rows.map((r) => ({
      id: Number(r.id),
      code: r.code,
      name: r.name,
      totalRevenue: Number(r.totalRevenue || 0),
      totalProfit: Number(r.totalProfit || 0),
      invoiceCount: Number(r.invoiceCount || 0),
    }));
  }

  async getTopCustomers(limit: number = 10) {
    const customers = await this.prisma.customer
      .findMany({
        where: {
          isActive: true,
        },
        orderBy: {
          totalPurchased: 'desc',
        },
        take: limit,
        include: {
          customerType: true,
          _count: {
            select: { orders: true },
          },
        },
      })
      .catch(() => []);

    return customers.map((customer) => ({
      id: customer.id,
      code: customer.code,
      name: customer.name,
      phone: customer.phone,
      totalPurchased: customer.totalPurchased,
      totalDebt: customer.totalDebt,
      orderCount: customer._count.orders,
      customerType: customer.customerType?.name,
    }));
  }

  async getLowStockProducts(limit: number = 20) {
    const inventories = await this.prisma.$queryRaw<any[]>`
    SELECT 
      i.id,
      i."productId",
      i."branchId",
      i."onHand",
      i."minQuality",
      i."maxQuality",
      p.code as "productCode",
      p.name as "productName",
      p."basePrice",
      p.unit,
      b.name as "branchName"
    FROM inventories i
    INNER JOIN products p ON i."productId" = p.id
    INNER JOIN branches b ON i."branchId" = b.id
    WHERE p."isActive" = true
    AND i."onHand" <= i."minQuality"
    ORDER BY i."onHand" ASC
    LIMIT ${limit}
  `;

    return inventories.map((inv) => ({
      id: inv.id,
      productId: inv.productId,
      productCode: inv.productCode,
      productName: inv.productName,
      branchId: inv.branchId,
      branchName: inv.branchName,
      onHand: Number(inv.onHand),
      minQuality: Number(inv.minQuality),
      maxQuality: Number(inv.maxQuality),
      basePrice: Number(inv.basePrice),
      unit: inv.unit,
    }));
  }

  async getRecentOrders(limit: number = 10) {
    const orders = await this.prisma.order.findMany({
      where: { orderStatus: { not: 'cancelled' } },
      take: limit,
      orderBy: { orderDate: 'desc' },
      include: {
        customer: { select: { name: true, code: true } },
      },
    });

    return orders.map((order) => ({
      id: order.id,
      code: order.code,
      customerName: order.customer?.name || 'Khách vãng lai',
      orderDate: order.orderDate,
      grandTotal: Number(order.grandTotal),
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
    }));
  }

  // ======== THÊM MỚI: 3 methods bên dưới ========

  async getTodayStats() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [todayRevenue, todayOrders, todayReturns, todayInvoices] =
      await Promise.all([
        this.prisma.order.aggregate({
          where: {
            orderDate: { gte: today },
            orderStatus: { not: 'cancelled' },
          },
          _sum: { grandTotal: true },
        }),
        this.prisma.order.count({
          where: {
            orderDate: { gte: today },
            orderStatus: { not: 'cancelled' },
          },
        }),
        this.prisma.returnOrder.aggregate({
          where: {
            createdAt: { gte: today },
            status: { not: 0 },
          },
          _sum: { refundAmount: true },
          _count: true,
        }),
        this.prisma.invoice.aggregate({
          where: {
            purchaseDate: { gte: today },
            status: { not: 0 },
          },
          _sum: { grandTotal: true },
          _count: true,
        }),
      ]);

    const revenue = Number(todayRevenue._sum.grandTotal || 0);
    const returns = Number(todayReturns._sum.refundAmount || 0);
    const invoiceRevenue = Number(todayInvoices._sum.grandTotal || 0);

    return {
      todayRevenue: revenue,
      todayOrders,
      todayReturns: returns,
      todayReturnCount: todayReturns._count || 0,
      todayNetRevenue: revenue - returns,
      todayInvoiceRevenue: invoiceRevenue,
      todayInvoiceCount: todayInvoices._count || 0,
    };
  }

  async getTopProducts(
    limit: number = 10,
    range: RangeKey = 'month',
    branchId?: number,
    metric: TopMetric = 'rev',
    dimension?: CategoryDimension,
    categoryValue?: string,
    custom?: CustomRange,
  ) {
    const w = this.getRangeWindow(range, custom);

    // Lọc theo nhóm hàng (parent/middle/child) nếu có truyền.
    const dimCol =
      dimension === 'parent'
        ? Prisma.sql`p."parent_name"`
        : dimension === 'middle'
          ? Prisma.sql`p."middle_name"`
          : dimension === 'child'
            ? Prisma.sql`p."child_name"`
            : null;
    const catFilter =
      dimCol && categoryValue
        ? Prisma.sql`AND ${dimCol} = ${categoryValue}`
        : Prisma.empty;

    // Doanh thu thuần / lợi nhuận / số lượng (đã trừ hàng trả) theo sản phẩm — cùng công thức thẻ
    // KPI nên cộng mọi sản phẩm = thẻ Doanh thu thuần.
    const orderCol =
      metric === 'qty'
        ? Prisma.sql`SUM(m.qty)`
        : metric === 'profit'
          ? Prisma.sql`SUM(m.net - m.cost)`
          : Prisma.sql`SUM(m.net)`;

    const products = await this.prisma.$queryRaw<any[]>`
      WITH ${this.netSalesCtes(w.start, w.end, branchId)}
      SELECT
        p.id AS "productId",
        p.code AS "productCode",
        p.name AS "productName",
        SUM(m.qty)::float8 AS "totalQuantity",
        SUM(m.net)::float8 AS "totalRevenue",
        SUM(m.net - m.cost)::float8 AS "totalProfit"
      FROM ds_mv m
      INNER JOIN products p ON p.id = m.product_id
      WHERE true
        ${catFilter}
      GROUP BY p.id, p.code, p.name
      ORDER BY ${orderCol} DESC
      LIMIT ${limit}
    `;

    return products.map((p) => ({
      productId: Number(p.productId),
      code: p.productCode,
      name: p.productName,
      totalQuantity: Number(p.totalQuantity),
      totalRevenue: Number(p.totalRevenue),
      totalProfit: Number(p.totalProfit),
    }));
  }

  // ─────────────────────── Revenue / Profit trend ───────────────────────

  /**
   * Series doanh thu + lợi nhuận (tạm tính) theo trục thời gian.
   * today → theo giờ; week → theo ngày; month → theo tuần ISO.
   */
  async getRevenueTrend(
    range: RangeKey = 'today',
    branchId?: number,
    custom?: CustomRange,
  ) {
    const w = this.getRangeWindow(range, custom);

    // today/yesterday → theo giờ; week/month/lastMonth → theo ngày.
    // custom: ≤ 1 ngày → giờ, ≤ 92 ngày → ngày, dài hơn → tháng.
    let trunc: 'hour' | 'day' | 'month' =
      range === 'today' || range === 'yesterday' ? 'hour' : 'day';
    if (range === 'custom') {
      const days = this.spanDays(w.start, w.end);
      trunc = days <= 1 ? 'hour' : days <= 92 ? 'day' : 'month';
    }
    if (range === 'all') trunc = 'month';

    const rows = await this.prisma.$queryRaw<any[]>`
      WITH ${this.netSalesCtes(w.start, w.end, branchId)}
      SELECT
        date_trunc(${trunc}, ${this.vnTime(Prisma.sql`m.t`)}) AS bucket,
        SUM(m.net)::float8 AS revenue,
        SUM(m.cost)::float8 AS cogs
      FROM ds_mv m
      GROUP BY bucket
      ORDER BY bucket ASC
    `;

    const fmt = (d: Date): string => {
      const dt = new Date(d);
      if (trunc === 'hour') return String(dt.getUTCHours()).padStart(2, '0');
      if (trunc === 'month') {
        return `${String(dt.getUTCMonth() + 1).padStart(2, '0')}/${dt.getUTCFullYear()}`;
      }
      if (range === 'week') {
        return ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][dt.getUTCDay()];
      }
      // month → theo ngày: dd/MM
      return `${String(dt.getUTCDate()).padStart(2, '0')}/${String(
        dt.getUTCMonth() + 1,
      ).padStart(2, '0')}`;
    };

    // Đủ mốc của cả kỳ (mốc không có hóa đơn = 0) → trục thời gian không bị nhảy.
    const byLabel = new Map<string, { revenue: number; profit: number }>();
    for (const r of rows) {
      const revenue = Number(r.revenue || 0);
      byLabel.set(fmt(r.bucket), {
        revenue,
        profit: revenue - Number(r.cogs || 0),
      });
    }
    // Tất cả: điền từ tháng có hóa đơn đầu tiên (không phải từ 1970).
    const fillStart =
      range === 'all'
        ? rows.length
          ? vnWallToInstant(rows[0].bucket)
          : w.end
        : w.start;
    const labels = bucketStarts(fillStart, w.end, trunc).map(fmt);
    for (const l of byLabel.keys()) if (!labels.includes(l)) labels.push(l);
    return labels.map((label) => ({
      label,
      revenue: byLabel.get(label)?.revenue ?? 0,
      profit: byLabel.get(label)?.profit ?? 0,
    }));
  }

  // ───────────────────── Category breakdown (nhóm hàng) ─────────────────────

  async getCategoryBreakdown(
    range: RangeKey = 'month',
    branchId?: number,
    dimension: CategoryDimension = 'parent',
    custom?: CustomRange,
  ) {
    const w = this.getRangeWindow(range, custom);
    const dimCol =
      dimension === 'middle'
        ? Prisma.sql`p."middle_name"`
        : dimension === 'child'
          ? Prisma.sql`p."child_name"`
          : Prisma.sql`p."parent_name"`;

    // Doanh thu thuần theo nhóm (đã trừ hàng trả của nhóm) → tổng các nhóm = thẻ Doanh thu thuần;
    // dòng không có sản phẩm vào nhóm "Khác".
    const rows = await this.prisma.$queryRaw<any[]>`
      WITH ${this.netSalesCtes(w.start, w.end, branchId)}
      SELECT
        COALESCE(NULLIF(${dimCol}, ''), 'Khác') AS name,
        SUM(m.net)::float8 AS revenue
      FROM ds_mv m
      LEFT JOIN products p ON p.id = m.product_id
      GROUP BY COALESCE(NULLIF(${dimCol}, ''), 'Khác')
      ORDER BY revenue DESC
    `;

    const total = rows.reduce((s, r) => s + Number(r.revenue || 0), 0) || 1;
    return rows.map((r) => ({
      name: r.name,
      revenue: Number(r.revenue || 0),
      percent: Number(((Number(r.revenue || 0) / total) * 100).toFixed(1)),
    }));
  }

  // ──────────────────────── Branch comparison ────────────────────────

  /**
   * So sánh các chi nhánh theo trục thời gian (stacked bar); chi nhánh đã ngừng chỉ hiện khi có số
   * trong kỳ (nhãn "(ngừng hoạt động)").
   * Trả { labels, branches: [{ id, name, data[] }] }.
   */
  async getBranchComparison(
    period: PeriodKey = 'd7',
    metric: 'rev' | 'profit' = 'rev',
    custom?: CustomRange,
  ) {
    const w = this.getPeriodWindow(period, custom);
    let trunc: 'hour' | 'day' | 'week' | 'month' =
      period === 'today' || period === 'yesterday'
        ? 'hour'
        : period === 'd7' || period === 'thisWeek'
          ? 'day'
          : period === 'all'
            ? 'month'
            : 'week';
    if (period === 'custom') {
      // custom: ≤ 1 ngày → giờ, ≤ 14 ngày → ngày, ≤ 92 ngày → tuần, dài hơn → tháng.
      const days = this.spanDays(w.start, w.end);
      trunc =
        days <= 1 ? 'hour' : days <= 14 ? 'day' : days <= 92 ? 'week' : 'month';
    }

    const valueCol =
      metric === 'profit'
        ? Prisma.sql`SUM(m.net - m.cost)`
        : Prisma.sql`SUM(m.net)`;

    const rows = await this.prisma.$queryRaw<any[]>`
      WITH ${this.netSalesCtes(w.start, w.end)}
      SELECT
        m.branch_id AS "branchId",
        -- Chi nhánh đã ngừng chỉ hiện khi có số trong kỳ → cộng các chi nhánh = thẻ (Tất cả chi nhánh).
        CASE WHEN b."isActive" THEN b.name ELSE b.name || ' (ngừng hoạt động)' END AS "branchName",
        date_trunc(${trunc}, ${this.vnTime(Prisma.sql`m.t`)}) AS bucket,
        ${valueCol}::float8 AS value
      FROM ds_mv m
      INNER JOIN branches b ON b.id = m.branch_id
      GROUP BY m.branch_id, b.name, b."isActive", bucket
      ORDER BY bucket ASC
    `;

    const fmt = (d: Date): string => {
      const dt = new Date(d);
      if (trunc === 'hour') return String(dt.getUTCHours()).padStart(2, '0');
      if (trunc === 'month') {
        return `${String(dt.getUTCMonth() + 1).padStart(2, '0')}/${dt.getUTCFullYear()}`;
      }
      // Khoảng tùy chọn có thể dài hơn 1 tuần → nhãn ngày dd/MM để không trùng thứ.
      if (trunc === 'day' && period !== 'custom') {
        return ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][dt.getUTCDay()];
      }
      // Bucket tuần: nhãn = ngày thứ Hai đầu tuần (dd/MM) — tránh trùng nhãn
      // khi khoảng thời gian vắt qua 2 tháng (vd 30 ngày).
      return `${String(dt.getUTCDate()).padStart(2, '0')}/${String(
        dt.getUTCMonth() + 1,
      ).padStart(2, '0')}`;
    };

    // Đủ mốc của cả kỳ (mốc không có hóa đơn = 0) như biểu đồ doanh thu / lợi nhuận.
    const fillStart =
      period === 'all'
        ? rows.length
          ? vnWallToInstant(rows[0].bucket)
          : w.end
        : w.start;
    const labelSet: string[] = bucketStarts(fillStart, w.end, trunc).map(fmt);
    const branchMap = new Map<
      number,
      { id: number; name: string; map: Map<string, number> }
    >();
    for (const r of rows) {
      const label = fmt(r.bucket);
      if (!labelSet.includes(label)) labelSet.push(label);
      const id = Number(r.branchId);
      if (!branchMap.has(id)) {
        branchMap.set(id, { id, name: r.branchName, map: new Map() });
      }
      branchMap.get(id)!.map.set(label, Number(r.value || 0));
    }

    const branches = [...branchMap.values()].map((b) => ({
      id: b.id,
      name: b.name,
      data: labelSet.map((l) => b.map.get(l) || 0),
      total: labelSet.reduce((s, l) => s + (b.map.get(l) || 0), 0),
    }));

    return { labels: labelSet, branches };
  }

  // ──────────────────────── Finance (công nợ & COD & aging) ────────────────────────

  /**
   * Công nợ & COD. Tổng phải thu khớp trang Khách hàng (Σ Nợ hiện tại của khách
   * đang hoạt động). Phân tuổi nợ: với mỗi khách còn nợ, tiền đã trả coi như trừ
   * HĐ cũ nhất trước → phần nợ thực nằm ở các HĐ mới nhất (debtAmount trên HĐ
   * không phản ánh các khoản thu nợ chung / ứng trước / cấn trừ chưa gắn HĐ).
   * Nợ không gắn HĐ nào (vd số dư đầu kỳ) tính vào nhóm > 30 ngày.
   */
  async getFinance(
    period: PeriodKey | 'all' = 'all',
    branchId?: number,
    custom?: CustomRange,
  ) {
    const w = period === 'all' ? null : this.getPeriodWindow(period, custom);
    const filtered = !!branchId || !!w;

    const branchFilter = branchId
      ? Prisma.sql`AND i."branchId" = ${branchId}`
      : Prisma.empty;
    const windowFilter = w
      ? Prisma.sql`AND i."purchaseDate" >= ${utcTs(w.start)} AND i."purchaseDate" <= ${utcTs(w.end)}`
      : Prisma.empty;

    const [customerDebt, codResult, agingRows] = await Promise.all([
      this.prisma.customer.aggregate({
        where: { isActive: true },
        _sum: { totalDebt: true },
      }),
      // COD đang luân chuyển theo Hóa đơn — loại HĐ Hoàn thành/Hủy/Giao thành công.
      this.prisma.$queryRaw<[{ amount: number | null; cnt: bigint }]>`
        SELECT COALESCE(SUM(i."grandTotal" - i."paidAmount"), 0)::float8 AS amount,
               COUNT(*)::bigint AS cnt
        FROM invoices i
        WHERE i."usingCod" = true
          AND i.status NOT IN (1, 2, 7)
          ${branchFilter}
          ${windowFilter}
      `,
      this.prisma.$queryRaw<
        [
          {
            in_term: number;
            d30: number;
            over30: number;
            allocated: number;
            cnt: number;
            leftover: number;
          },
        ]
      >`
        WITH cust AS (
          SELECT id, "totalDebt" AS td
          FROM customers
          WHERE "isActive" = true AND "totalDebt" > 0
        ),
        inv AS (
          SELECT i.id, i."customerId" AS cid, i."branchId", i."purchaseDate",
                 i."debtAmount" AS d,
                 SUM(i."debtAmount") OVER (
                   PARTITION BY i."customerId"
                   ORDER BY i."purchaseDate" DESC, i.id DESC
                 ) AS cum
          FROM invoices i
          INNER JOIN cust c ON c.id = i."customerId"
          WHERE i."debtAmount" > 0 AND i.status NOT IN (2)
        ),
        alloc AS (
          SELECT inv.*, GREATEST(0, LEAST(inv.d, c.td - (inv.cum - inv.d))) AS a
          FROM inv
          INNER JOIN cust c ON c.id = inv.cid
        ),
        leftover AS (
          SELECT COALESCE(SUM(GREATEST(0, c.td - COALESCE(s.total, 0))), 0) AS amt
          FROM cust c
          LEFT JOIN (SELECT cid, SUM(d) AS total FROM inv GROUP BY cid) s
            ON s.cid = c.id
        )
        SELECT
          COALESCE(SUM(i.a) FILTER (WHERE ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - ${this.vnTime(Prisma.sql`i."purchaseDate"`)}::date) <= 0), 0)::float8 AS in_term,
          COALESCE(SUM(i.a) FILTER (WHERE ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - ${this.vnTime(Prisma.sql`i."purchaseDate"`)}::date) BETWEEN 1 AND 30), 0)::float8 AS d30,
          COALESCE(SUM(i.a) FILTER (WHERE ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - ${this.vnTime(Prisma.sql`i."purchaseDate"`)}::date) > 30), 0)::float8 AS over30,
          COALESCE(SUM(i.a), 0)::float8 AS allocated,
          COUNT(*)::int AS cnt,
          (SELECT amt FROM leftover)::float8 AS leftover
        FROM alloc i
        WHERE i.a > 0
          ${branchFilter}
          ${windowFilter}
      `,
    ]);

    const row = agingRows[0];
    // Nợ không gắn HĐ chỉ có ý nghĩa khi xem toàn bộ (không lọc CN/thời gian).
    const leftover = filtered ? 0 : Number(row?.leftover || 0);
    const aging = {
      inTerm: Number(row?.in_term || 0),
      d1to30: Number(row?.d30 || 0),
      over30: Number(row?.over30 || 0) + leftover,
    };
    const debt = filtered
      ? Number(row?.allocated || 0)
      : Number(customerDebt._sum.totalDebt || 0);

    return {
      finRange: period,
      debt,
      overdue: aging.d1to30 + aging.over30,
      unpaidCount: Number(row?.cnt || 0),
      codAmount: Number(codResult[0]?.amount || 0),
      codCount: Number(codResult[0]?.cnt || 0),
      aging,
    };
  }

  // ──────────────────────── Tasks (việc cần xử lý) ────────────────────────

  async getTasks(
    type: 'orders' | 'debt' | 'cod' | 'stock' = 'orders',
    branchId?: number,
    limit: number = 20,
    status?: string,
  ) {
    // limit = 0: lấy hết (trang Tổng quan phân trang / tìm / sắp xếp phía client)
    const take = limit > 0 ? limit : undefined;
    if (type === 'orders') {
      const orders = await this.prisma.order.findMany({
        where: {
          // Chỉ đơn cần xử lý: phiếu tạm / đã xác nhận / đã ra 1 phần HĐ.
          // Loại đã hủy + hoàn thành. Nếu lọc status cụ thể thì chỉ nhận
          // các trạng thái hợp lệ trong nhóm cần xử lý.
          orderStatus:
            status &&
            ['pending', 'confirmed', 'partially_invoiced'].includes(status)
              ? status
              : { in: ['pending', 'confirmed', 'partially_invoiced'] },
          // Chỉ khách đang hoạt động (loại vãng lai + KH ngừng hoạt động).
          customer: { is: { isActive: true } },
          branchId: branchId ?? { in: TASK_BRANCH_IDS },
        },
        take,
        orderBy: { orderDate: 'desc' },
        include: {
          customer: { select: { name: true } },
          branch: { select: { name: true } },
        },
      });
      return orders.map((o) => ({
        code: o.code,
        partner: o.customer?.name || 'Khách vãng lai',
        branchName: o.branch?.name || '',
        value: Number(o.grandTotal),
        time: o.orderDate,
        status: o.orderStatus,
        paymentStatus: o.paymentStatus,
        usingCod: o.usingCod,
      }));
    }

    if (type === 'debt') {
      // Công nợ đến hạn theo Hóa đơn — khách còn hoạt động, HĐ chưa hủy.
      // Lọc theo tuổi nợ (status): in_term | due | overdue.
      const now = new Date();
      const startToday = new Date(now);
      startToday.setHours(0, 0, 0, 0);
      const d30 = new Date(startToday);
      d30.setDate(d30.getDate() - 30);
      let ageFilter: Prisma.InvoiceWhereInput = {};
      if (status === 'in_term') {
        ageFilter = { purchaseDate: { gte: startToday } };
      } else if (status === 'due') {
        ageFilter = { purchaseDate: { gte: d30, lt: startToday } };
      } else if (status === 'overdue') {
        ageFilter = { purchaseDate: { lt: d30 } };
      }
      const invoices = await this.prisma.invoice.findMany({
        where: {
          debtAmount: { gt: 0 },
          status: { notIn: [2] },
          customer: { is: { isActive: true } },
          ...ageFilter,
          branchId: branchId ?? { in: TASK_BRANCH_IDS },
        },
        take,
        orderBy: { purchaseDate: 'asc' },
        include: {
          customer: { select: { name: true } },
          branch: { select: { name: true } },
        },
      });
      return invoices.map((inv) => {
        const ageDays = Math.floor(
          (Date.now() - new Date(inv.purchaseDate).getTime()) / 86400000,
        );
        return {
          code: inv.code,
          partner: inv.customer?.name || inv.customerName || 'Khách vãng lai',
          branchName: inv.branch?.name || '',
          value: Number(inv.debtAmount),
          ageDays,
          time: inv.purchaseDate,
          status: ageDays > 30 ? 'overdue' : ageDays > 0 ? 'due' : 'in_term',
        };
      });
    }

    if (type === 'cod') {
      // Cần giao (COD) theo Hóa đơn — loại HĐ Hoàn thành/Hủy/Giao thành công.
      // Lọc theo trạng thái HĐ cụ thể (status = số 3/4/5/6/8) nếu hợp lệ.
      const codStatuses = [3, 4, 5, 6, 8];
      const wantStatus = status ? Number(status) : NaN;
      const statusFilter =
        !isNaN(wantStatus) && codStatuses.includes(wantStatus)
          ? wantStatus
          : { notIn: [1, 2, 7] };
      const invoices = await this.prisma.invoice.findMany({
        where: {
          usingCod: true,
          status: statusFilter,
          customer: { is: { isActive: true } },
          branchId: branchId ?? { in: TASK_BRANCH_IDS },
        },
        take,
        orderBy: { purchaseDate: 'desc' },
        include: {
          customer: { select: { name: true } },
          branch: { select: { name: true } },
          delivery: { select: { status: true, statusValue: true } },
        },
      });
      return invoices.map((inv) => ({
        code: inv.code,
        partner: inv.customer?.name || inv.customerName || 'Khách vãng lai',
        branchName: inv.branch?.name || '',
        value: Number(inv.grandTotal) - Number(inv.paidAmount),
        time: inv.purchaseDate,
        // Trả số trạng thái hóa đơn (1-8) để FE map qua INVOICE_STATUS_LABELS
        // — đồng nhất với trang Hóa đơn. status để dạng string cho khớp type chung.
        status: String(inv.status),
        invoiceStatus: inv.status,
        deliveryStatus: inv.delivery?.status,
      }));
    }

    // stock — lọc theo loại tồn (status): negative | out | low.
    const stockFilter =
      status === 'negative'
        ? Prisma.sql`AND i."onHand" < 0`
        : status === 'out'
          ? Prisma.sql`AND i."onHand" = 0`
          : status === 'low'
            ? Prisma.sql`AND i."onHand" > 0 AND i."onHand" <= i."minQuality"`
            : Prisma.sql`AND i."onHand" <= i."minQuality"`;
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT
        i.id,
        p.code AS "productCode",
        p.name AS "productName",
        b.name AS "branchName",
        i."onHand"::float8 AS "onHand",
        i."minQuality"::float8 AS "minQuality",
        p.unit
      FROM inventories i
      INNER JOIN products p ON p.id = i."productId"
      INNER JOIN branches b ON b.id = i."branchId" AND b."isActive" = true
      WHERE p."isActive" = true
        AND p."parent_name" IN (${Prisma.join(STOCK_WARNING_PARENT_NAMES)})
        ${stockFilter}
        ${branchId ? Prisma.sql`AND i."branchId" = ${branchId}` : Prisma.sql`AND i."branchId" IN (${Prisma.join(TASK_BRANCH_IDS)})`}
      ORDER BY i."onHand" ASC
      ${take ? Prisma.sql`LIMIT ${take}` : Prisma.empty}
    `;
    return rows.map((r) => ({
      code: r.productCode,
      partner: r.productName,
      branchName: r.branchName,
      value: Number(r.onHand),
      minQuality: Number(r.minQuality),
      unit: r.unit,
      status:
        Number(r.onHand) < 0
          ? 'negative'
          : Number(r.onHand) === 0
            ? 'out'
            : 'low',
    }));
  }

  /**
   * Đếm tổng thật số bản ghi mỗi tab worklist (badge). Dùng count() — KHÔNG
   * giới hạn take như getTasks — để badge chính xác ở mọi quy mô.
   * Badge là tổng của tab (bỏ qua filter trạng thái), khớp điều kiện where
   * mặc định của từng nhánh trong getTasks.
   */
  async getTaskCounts(branchId?: number) {
    const [orders, debt, cod, stockRows] = await Promise.all([
      this.prisma.order.count({
        where: {
          orderStatus: { in: ['pending', 'confirmed', 'partially_invoiced'] },
          customer: { is: { isActive: true } },
          branchId: branchId ?? { in: TASK_BRANCH_IDS },
        },
      }),
      this.prisma.invoice.count({
        where: {
          debtAmount: { gt: 0 },
          status: { notIn: [2] },
          customer: { is: { isActive: true } },
          branchId: branchId ?? { in: TASK_BRANCH_IDS },
        },
      }),
      this.prisma.invoice.count({
        where: {
          usingCod: true,
          status: { notIn: [1, 2, 7] },
          customer: { is: { isActive: true } },
          branchId: branchId ?? { in: TASK_BRANCH_IDS },
        },
      }),
      this.prisma.$queryRaw<[{ count: bigint }]>`
        SELECT COUNT(*)::bigint AS count
        FROM inventories i
        INNER JOIN products p ON p.id = i."productId"
        INNER JOIN branches b ON b.id = i."branchId" AND b."isActive" = true
        WHERE p."isActive" = true
          AND p."parent_name" IN (${Prisma.join(STOCK_WARNING_PARENT_NAMES)})
          AND i."onHand" <= i."minQuality"
          ${branchId ? Prisma.sql`AND i."branchId" = ${branchId}` : Prisma.sql`AND i."branchId" IN (${Prisma.join(TASK_BRANCH_IDS)})`}
      `,
    ]);

    return {
      orders,
      debt,
      cod,
      stock: Number(stockRows[0]?.count || 0),
    };
  }

  /** Danh sách giá trị nhóm hàng (parent/middle/child) để đổ vào dropdown lọc. */
  async getCategoryOptions(dimension: CategoryDimension = 'parent') {
    const col =
      dimension === 'middle'
        ? Prisma.sql`p."middle_name"`
        : dimension === 'child'
          ? Prisma.sql`p."child_name"`
          : Prisma.sql`p."parent_name"`;
    const rows = await this.prisma.$queryRaw<{ value: string }[]>`
      SELECT DISTINCT ${col} AS value
      FROM products p
      WHERE p."isActive" = true AND COALESCE(${col}, '') <> ''
      ORDER BY value ASC
    `;
    return rows.map((r) => r.value);
  }

  async getRecentActivities(limit: number = 15) {
    const orders = await this.prisma.order.findMany({
      take: limit,
      orderBy: { createdAt: 'desc' },
      where: { orderStatus: { not: 'cancelled' } },
      select: {
        id: true,
        code: true,
        grandTotal: true,
        createdAt: true,
        customer: { select: { name: true } },
      },
    });

    return orders.map((order) => ({
      id: order.id,
      code: order.code,
      customerName: order.customer?.name || 'Khách vãng lai',
      grandTotal: Number(order.grandTotal),
      createdAt: order.createdAt,
    }));
  }

  // ─────────────── Báo cáo thêm cho trang chủ (app iPhone) ───────────────

  /** Giờ Việt Nam của một cột thời gian (DB lưu UTC, không kèm múi giờ). */
  private vnTime(col: Prisma.Sql): Prisma.Sql {
    return Prisma.sql`(${col} AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh')`;
  }

  /**
   * Thu chi sổ quỹ trong kỳ (giống Báo cáo tài chính: bỏ phiếu đã hủy, status 2):
   * tổng thu, tổng chi, chênh lệch, chuỗi theo giờ/ngày/tháng và 5 nhóm chi lớn nhất.
   */
  async getCashflowSummary(
    range: RangeKey = 'today',
    branchId?: number,
    custom?: CustomRange,
  ) {
    const w = this.getRangeWindow(range, custom);
    const trunc = trendTrunc(range, this.spanDays(w.start, w.end));
    const branchFilter = branchId
      ? Prisma.sql`AND cf."branchId" = ${branchId}`
      : Prisma.empty;
    const t = this.vnTime(Prisma.sql`cf."transDate"`);

    const [rows, groups] = await Promise.all([
      this.prisma.$queryRaw<
        {
          bucket: Date;
          receipt: number | null;
          payment: number | null;
          cnt: number;
        }[]
      >`
        SELECT
          date_trunc(${trunc}, ${t}) AS bucket,
          SUM(CASE WHEN cf."isReceipt" THEN cf.amount ELSE 0 END)::float8 AS receipt,
          SUM(CASE WHEN NOT cf."isReceipt" THEN cf.amount ELSE 0 END)::float8 AS payment,
          COUNT(*)::int AS cnt
        FROM cash_flows cf
        WHERE cf.status <> 2
          AND cf."transDate" >= ${utcTs(w.start)}
          AND cf."transDate" <= ${utcTs(w.end)}
          ${branchFilter}
        GROUP BY bucket
        ORDER BY bucket ASC
      `,
      this.prisma.$queryRaw<{ name: string; amount: number | null }[]>`
        SELECT
          COALESCE(g.name, 'Khác') AS name,
          SUM(cf.amount)::float8 AS amount
        FROM cash_flows cf
        LEFT JOIN cash_flow_groups g ON g.id = cf."cashFlowGroupId"
        WHERE cf.status <> 2
          AND cf."isReceipt" = false
          AND cf."transDate" >= ${utcTs(w.start)}
          AND cf."transDate" <= ${utcTs(w.end)}
          ${branchFilter}
        GROUP BY COALESCE(g.name, 'Khác')
        ORDER BY amount DESC
        LIMIT 5
      `,
    ]);

    const series = rows.map((r) => ({
      label: localBucketLabel(new Date(r.bucket), trunc),
      receipt: Number(r.receipt || 0),
      payment: Number(r.payment || 0),
    }));
    const receipt = series.reduce((s, r) => s + r.receipt, 0);
    const payment = series.reduce((s, r) => s + r.payment, 0);
    return {
      receipt,
      payment,
      net: receipt - payment,
      count: rows.reduce((s, r) => s + Number(r.cnt || 0), 0),
      series,
      topPayments: groups.map((g) => ({
        name: g.name,
        amount: Number(g.amount || 0),
      })),
    };
  }

  /** Doanh thu thuần theo nhân viên bán (hàng trả trừ vào người bán hóa đơn gốc), lớn trước. */
  async getSellers(
    limit: number = 10,
    range: RangeKey = 'month',
    branchId?: number,
    custom?: CustomRange,
  ) {
    const w = this.getRangeWindow(range, custom);
    const rows = await this.prisma.$queryRaw<NamedRevenueRow[]>`
      WITH ${this.netSalesCtes(w.start, w.end, branchId)}
      SELECT
        u.id AS id,
        COALESCE(u.name, 'Chưa gán nhân viên') AS name,
        SUM(m.net)::float8 AS revenue,
        COUNT(DISTINCT m.invoice_id)::int AS cnt
      FROM ds_mv m
      LEFT JOIN users u ON u.id = m.seller_id
      GROUP BY u.id, u.name
      ORDER BY revenue DESC
      LIMIT ${limit}
    `;
    return rows.map((r) => ({
      id: r.id === null ? null : Number(r.id),
      name: r.name,
      revenue: Number(r.revenue || 0),
      invoiceCount: Number(r.cnt || 0),
    }));
  }

  /** Doanh thu thuần theo kênh bán (hàng trả theo kênh hóa đơn gốc); không gắn kênh gộp "Bán trực tiếp". */
  async getSaleChannels(
    range: RangeKey = 'month',
    branchId?: number,
    custom?: CustomRange,
  ) {
    const w = this.getRangeWindow(range, custom);
    const rows = await this.prisma.$queryRaw<NamedRevenueRow[]>`
      WITH ${this.netSalesCtes(w.start, w.end, branchId)}
      SELECT
        sc.id AS id,
        COALESCE(sc.name, 'Bán trực tiếp') AS name,
        SUM(m.net)::float8 AS revenue,
        COUNT(DISTINCT m.invoice_id)::int AS cnt
      FROM ds_mv m
      LEFT JOIN sale_channels sc ON sc.id = m.channel_id
      GROUP BY sc.id, sc.name
      ORDER BY revenue DESC
    `;
    const total = rows.reduce((s, r) => s + Number(r.revenue || 0), 0);
    return rows.map((r) => ({
      id: r.id === null ? null : Number(r.id),
      name: r.name,
      revenue: Number(r.revenue || 0),
      invoiceCount: Number(r.cnt || 0),
      percent: ratePct(Number(r.revenue || 0), total),
    }));
  }

  /**
   * Khung giờ bán: doanh thu thuần + số hóa đơn theo thứ trong tuần × giờ (giờ Việt Nam; hàng
   * trả theo giờ nhận hàng trả). Mặc định 30 ngày gần nhất để đủ dữ liệu cho từng ô.
   */
  async getSalesHeatmap(
    period: PeriodKey = 'd30',
    branchId?: number,
    custom?: CustomRange,
  ) {
    const w = this.getPeriodWindow(period, custom);
    const t = this.vnTime(Prisma.sql`m.t`);
    const rows = await this.prisma.$queryRaw<
      { dow: number; hour: number; revenue: number | null; cnt: number }[]
    >`
      WITH ${this.netSalesCtes(w.start, w.end, branchId)}
      SELECT
        EXTRACT(DOW FROM ${t})::int AS dow,
        EXTRACT(HOUR FROM ${t})::int AS hour,
        SUM(m.net)::float8 AS revenue,
        COUNT(DISTINCT m.invoice_id)::int AS cnt
      FROM ds_mv m
      GROUP BY dow, hour
    `;
    return { cells: toHeatCells(rows) };
  }

  /**
   * Trả hàng trong kỳ (giống Báo cáo bán hàng › Trả hàng: phiếu đã nhận hàng
   * hoặc hoàn tất, theo ngày tạo phiếu): số phiếu, giá trị, tỷ lệ trên doanh
   * thu, số phiếu đang chờ nhận hàng và 5 mặt hàng bị trả nhiều nhất.
   */
  async getReturnsSummary(
    range: RangeKey = 'month',
    branchId?: number,
    custom?: CustomRange,
  ) {
    const w = this.getRangeWindow(range, custom);
    const done = [2, 4]; // STOCK_RECEIVED, COMPLETED (return-orders/dto)
    const roBranch = branchId
      ? Prisma.sql`AND ro."branchId" = ${branchId}`
      : Prisma.empty;

    const [totals, pending, revenue, products] = await Promise.all([
      this.prisma.$queryRaw<[{ cnt: number; amount: number | null }]>`
        SELECT COUNT(*)::int AS cnt, COALESCE(SUM(ro."totalReturnAmount"), 0)::float8 AS amount
        FROM return_orders ro
        WHERE ro.status IN (${Prisma.join(done)})
          AND ro."createdAt" >= ${utcTs(w.start)}
          AND ro."createdAt" <= ${utcTs(w.end)}
          ${roBranch}
      `,
      this.prisma.$queryRaw<[{ cnt: number }]>`
        SELECT COUNT(*)::int AS cnt
        FROM return_orders ro
        WHERE ro.status = 1
          ${roBranch}
      `,
      this.prisma.invoice.aggregate({
        where: this.invoiceWhere({ gte: w.start, lte: w.end }, branchId),
        _sum: { grandTotal: true },
      }),
      this.prisma.$queryRaw<
        {
          productId: number;
          code: string;
          name: string;
          quantity: number | null;
          amount: number | null;
        }[]
      >`
        SELECT
          d."productId" AS "productId",
          d."productCode" AS code,
          d."productName" AS name,
          SUM(d."confirmedQuantity")::float8 AS quantity,
          SUM(d."totalAmount")::float8 AS amount
        FROM return_order_details d
        INNER JOIN return_orders ro ON ro.id = d."returnOrderId"
        WHERE ro.status IN (${Prisma.join(done)})
          AND ro."createdAt" >= ${utcTs(w.start)}
          AND ro."createdAt" <= ${utcTs(w.end)}
          ${roBranch}
        GROUP BY d."productId", d."productCode", d."productName"
        ORDER BY amount DESC
        LIMIT 5
      `,
    ]);

    const amount = Number(totals[0]?.amount || 0);
    const revenueNum = Number(revenue._sum.grandTotal || 0);
    return {
      count: Number(totals[0]?.cnt || 0),
      amount,
      revenue: revenueNum,
      rate: ratePct(amount, revenueNum),
      pendingCount: Number(pending[0]?.cnt || 0),
      topProducts: products.map((p) => ({
        productId: Number(p.productId),
        code: p.code,
        name: p.name,
        quantity: Number(p.quantity || 0),
        amount: Number(p.amount || 0),
      })),
    };
  }
}
