import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AnalyticsReportsService,
  analyticsSettings,
} from '../analytics-reports.service';
import { AnalyticsPrismaService } from './analytics-prisma.service';
import {
  dkPeriods,
  dkTrendBuckets,
  type DkPeriods,
} from './analytics-bc-dinh-ki.service';
import type { BcDinhKiQueryDto } from './analytics-kinh-doanh.dto';
import { addDays, diffDays, type IsoDate } from './analytics-period';

// ═════════════════════════════════════════════════════════════════════════════
// Phân tích › Kinh Doanh › BC Định Kì › tab Kho — mỗi phần một quyền báo cáo gốc:
//   Tồn kho & xuất nhập (Xuất nhập tồn) · Hao hụt (Hàng huỷ) · Cảnh báo kho (Thu mua / Chuyển kho).
// Số lượng theo đơn vị cơ bản; giá trị theo giá vốn. Chỉ chi nhánh đang hoạt động.
// ═════════════════════════════════════════════════════════════════════════════

/** Ngày bắt đầu có ảnh chụp tồn mỗi đêm (inventory_daily_snapshot): mốc trước ngày này không có số. */
export const STOCK_SNAPSHOT_START: IsoDate = '2026-08-25';

/** Ngưỡng hàng chậm bán / sắp hết (ngày). */
export const STOCK_RULES = {
  /** Tồn đọng: còn tồn mà không bán được trong ngần này ngày. */
  deadDays: 90,
  /** Tồn nhiều: lượng tồn đủ bán hơn ngần này ngày (theo tốc độ bán deadDays ngày). */
  overstockDays: 180,
  /** Tốc độ bán để tính "sắp hết". */
  salesWindowDays: 30,
  /** Sắp hết: còn dưới ngần này ngày bán. */
  lowCoverDays: 14,
};

/** Ngày VN của cột TIMESTAMP lưu UTC. */
const vnd = (col: string) => Prisma.raw(`((${col}) + interval '7 hour')::date`);

/**
 * Dòng thẻ kho còn hiệu lực — cùng quy tắc getActiveLogKeys (common/inventory-onhand.util.ts):
 * chứng từ đã huỷ thì mọi dòng của nó (kể cả dòng đảo *_CANCEL) bị bỏ; loại lạ / không có
 * chứng từ thì giữ.
 */
export const ACTIVE_LOG = Prisma.sql`(l."refId" IS NULL OR l."refType" IS NULL OR CASE l."refType"
  WHEN 'invoice' THEN EXISTS (SELECT 1 FROM invoices d WHERE d.id = l."refId" AND d.status <> 2)
  WHEN 'return_order' THEN EXISTS (SELECT 1 FROM return_orders d WHERE d.id = l."refId" AND d.status <> 5)
  WHEN 'supplier_return' THEN EXISTS (SELECT 1 FROM supplier_returns d WHERE d.id = l."refId" AND d.status <> 4)
  WHEN 'stock_audit' THEN EXISTS (SELECT 1 FROM stock_audits d WHERE d.id = l."refId" AND d.status <> 3)
  WHEN 'purchase_order' THEN EXISTS (SELECT 1 FROM purchase_orders d WHERE d.id = l."refId" AND d.status <> 2)
  WHEN 'transfer' THEN EXISTS (SELECT 1 FROM transfers d WHERE d.id = l."refId" AND d.status <> 4)
  WHEN 'production' THEN EXISTS (SELECT 1 FROM productions d WHERE d.id = l."refId" AND d.status <> 3)
  WHEN 'production_receipt' THEN EXISTS (
    SELECT 1 FROM production_receipts d JOIN productions pr ON pr.id = d."productionId"
    WHERE d.id = l."refId" AND d.status = 1 AND pr.status <> 3)
  WHEN 'manufacturer_stock' THEN EXISTS (SELECT 1 FROM manufacturer_stock_slips d WHERE d.id = l."refId" AND d.status = 1)
  WHEN 'destruction' THEN EXISTS (SELECT 1 FROM destructions d WHERE d.id = l."refId" AND d.status <> 3)
  WHEN 'consignment_return' THEN EXISTS (SELECT 1 FROM consignment_returns d WHERE d.id = l."refId" AND d.status <> 5)
  WHEN 'internal_use' THEN EXISTS (SELECT 1 FROM internal_uses d WHERE d.id = l."refId" AND d.status = 2)
  WHEN 'internal_use_return' THEN EXISTS (SELECT 1 FROM internal_use_returns d WHERE d.id = l."refId" AND d.status <> 3)
  ELSE true END)`;

/** Loại chứng từ thẻ kho → nhóm hiển thị. Chuyển kho (nội bộ, ra vào bằng nhau) không tính. */
const MOVE_GROUP_SQL = Prisma.sql`CASE l."refType"
  WHEN 'purchase_order' THEN 'purchase'
  WHEN 'production' THEN 'production' WHEN 'production_receipt' THEN 'production'
  WHEN 'manufacturer_stock' THEN 'production'
  WHEN 'return_order' THEN 'customer_return'
  WHEN 'invoice' THEN 'sale'
  WHEN 'supplier_return' THEN 'supplier_return'
  WHEN 'destruction' THEN 'destruction'
  WHEN 'internal_use' THEN 'internal_use' WHEN 'internal_use_return' THEN 'internal_use'
  WHEN 'stock_audit' THEN 'stock_audit'
  WHEN 'consignment' THEN 'consignment' WHEN 'consignment_return' THEN 'consignment'
  WHEN 'transfer' THEN 'transfer'
  ELSE 'other' END`;

const MOVE_GROUPS: { key: string; label: string }[] = [
  { key: 'purchase', label: 'Nhập mua' },
  { key: 'production', label: 'Sản xuất / gia công' },
  { key: 'customer_return', label: 'Khách trả hàng' },
  { key: 'sale', label: 'Bán hàng' },
  { key: 'supplier_return', label: 'Trả NCC' },
  { key: 'destruction', label: 'Xuất huỷ' },
  { key: 'internal_use', label: 'Dùng nội bộ' },
  { key: 'stock_audit', label: 'Chênh lệch kiểm kho' },
  { key: 'consignment', label: 'Ký gửi' },
  { key: 'other', label: 'Khác' },
];

interface Range {
  k: string;
  from: IsoDate;
  to: IsoDate;
}

const num = (v: unknown) => Number(v ?? 0);

@Injectable()
export class AnalyticsBcDinhKiStockService {
  constructor(
    private prisma: AnalyticsPrismaService,
    private base: AnalyticsReportsService,
  ) {}

  private async qr<T>(sql: Prisma.Sql): Promise<T> {
    const [, rows] = await this.prisma.$transaction([
      this.prisma.$queryRaw(analyticsSettings(sql)),
      this.prisma.$queryRaw<T>(sql),
    ]);
    return rows;
  }

  private setup(q: BcDinhKiQueryDto) {
    const p = dkPeriods(q.unit, q.refDate);
    const buckets = dkTrendBuckets(p);
    const R: Range[] = [
      { k: 'c', ...p.current },
      { k: 'p', ...p.previous },
      { k: 'y', ...p.lastYear },
    ];
    const T: Range[] = buckets.map((b, i) => ({ k: `t${i}`, ...b.cur }));
    return { p, buckets, R, T };
  }

  private head(q: BcDinhKiQueryDto, p: DkPeriods) {
    return {
      unit: q.unit,
      today: p.today,
      updatedAt: new Date().toISOString(),
    };
  }

  private rangeValues(ranges: Range[]): Prisma.Sql {
    return Prisma.join(
      ranges.map(
        (r) => Prisma.sql`(${r.k}::text, ${r.from}::date, ${r.to}::date)`,
      ),
    );
  }

  private triple<T>(get: (k: string) => T) {
    return { current: get('c'), previous: get('p'), lastYear: get('y') };
  }

  /**
   * Tồn tại cuối ngày d (theo sản phẩm × chi nhánh, chi nhánh đang hoạt động):
   * d ≥ hôm nay → tồn hiện tại × giá vốn hiện tại; d có ảnh chụp → số lượng ảnh chụp × giá
   * vốn tại thời điểm (giá trên thẻ kho gần nhất tới hết ngày d, không có thì giá hiện tại).
   * CTE "st" (k, product_id, branch_id, qty, cost); mốc không có số không xuất hiện.
   */
  private stockAt(points: { k: string; d: IsoDate }[], today: IsoDate) {
    const live = points.filter((x) => x.d >= today);
    const snap = points.filter(
      (x) => x.d < today && x.d >= STOCK_SNAPSHOT_START,
    );
    const parts: Prisma.Sql[] = [];
    if (live.length)
      parts.push(Prisma.sql`
        SELECT lv.k, i."productId" AS product_id, i."branchId" AS branch_id,
               i."onHand"::float8 AS qty, COALESCE(i.cost, 0)::float8 AS cost
        FROM inventories i
        JOIN branches b ON b.id = i."branchId" AND b."isActive"
        CROSS JOIN (VALUES ${Prisma.join(live.map((x) => Prisma.sql`(${x.k}::text)`))}) lv(k)
        WHERE i."onHand" <> 0`);
    if (snap.length)
      parts.push(Prisma.sql`
        SELECT sp.k, s.product_id, s.branch_id, s.on_hand::float8 AS qty,
               COALESCE(lc.cost, i.cost, 0)::float8 AS cost
        FROM (VALUES ${Prisma.join(snap.map((x) => Prisma.sql`(${x.k}::text, ${x.d}::date)`))}) sp(k, d)
        JOIN inventory_daily_snapshot s ON s.date = sp.d
        JOIN branches b ON b.id = s.branch_id AND b."isActive"
        LEFT JOIN inventories i ON i."productId" = s.product_id AND i."branchId" = s.branch_id
        LEFT JOIN LATERAL (
          SELECT g."costPrice" AS cost FROM inventory_logs g
          WHERE g."productId" = s.product_id AND g."branchId" = s.branch_id AND g."costPrice" > 0
            AND g."transactionDate" < ((sp.d + 1)::timestamp - interval '7 hour')
          ORDER BY g."transactionDate" DESC, g.id DESC LIMIT 1
        ) lc ON true
        WHERE s.on_hand <> 0`);
    return parts.length
      ? Prisma.sql`st AS (${Prisma.join(parts, ' UNION ALL ')})`
      : Prisma.sql`st AS (SELECT NULL::text AS k, NULL::int AS product_id, NULL::int AS branch_id,
                                NULL::float8 AS qty, NULL::float8 AS cost WHERE false)`;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 1. Tồn kho & xuất nhập
  // ───────────────────────────────────────────────────────────────────────────
  async getStock(q: BcDinhKiQueryDto) {
    const { p, buckets, R, T } = this.setup(q);
    const today = p.today;
    // Mốc số dư: đầu kỳ (cuối ngày trước đầu kỳ) / cuối kỳ của c, p, y + cuối mỗi mốc xu hướng.
    const points = [
      ...R.flatMap((r) => [
        { k: `${r.k}_open`, d: addDays(r.from, -1) },
        { k: `${r.k}_close`, d: r.to },
      ]),
      ...T.map((t) => ({ k: `${t.k}_close`, d: t.to })),
    ];
    const asOf = p.current.to;
    const { deadDays, overstockDays } = STOCK_RULES;
    const salesFrom = addDays(asOf, 1 - deadDays);

    const [values, moves, perProduct] = await Promise.all([
      // Giá trị tồn theo mốc × chi nhánh × loại hàng × danh mục.
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH ${this.stockAt(points, today)}, ${this.base.prodCte()}
        SELECT st.k, st.branch_id, b.name AS branch, pr.product_type, pr.category,
               SUM(st.qty * st.cost)::float8 AS value
        FROM st
        JOIN branches b ON b.id = st.branch_id
        LEFT JOIN products pd ON pd.id = st.product_id
        LEFT JOIN prod pr ON pr.code = pd.code
        GROUP BY 1, 2, 3, 4, 5`),
      // Xuất nhập theo loại chứng từ trong c / p / y (thẻ kho còn hiệu lực).
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH rr AS (SELECT * FROM (VALUES ${this.rangeValues(R)}) v(k, f, t))
        SELECT rr.k, ${MOVE_GROUP_SQL} AS grp,
               COALESCE(SUM(l.quantity) FILTER (WHERE l.quantity > 0), 0)::float8 AS in_qty,
               COALESCE(SUM(-l.quantity) FILTER (WHERE l.quantity < 0), 0)::float8 AS out_qty,
               COALESCE(SUM(l.quantity * COALESCE(NULLIF(l."costPrice", 0), i.cost, 0)) FILTER (WHERE l.quantity > 0), 0)::float8 AS in_val,
               COALESCE(SUM(-l.quantity * COALESCE(NULLIF(l."costPrice", 0), i.cost, 0)) FILTER (WHERE l.quantity < 0), 0)::float8 AS out_val
        FROM inventory_logs l
        JOIN rr ON ${vnd('l."transactionDate"')} BETWEEN rr.f AND rr.t
        JOIN branches b ON b.id = l."branchId" AND b."isActive"
        LEFT JOIN inventories i ON i."productId" = l."productId" AND i."branchId" = l."branchId"
        WHERE ${ACTIVE_LOG}
        GROUP BY 1, 2`),
      // Hàng chậm bán tại cuối kỳ: tồn theo sản phẩm + lượng bán deadDays ngày gần nhất.
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH ${this.stockAt([{ k: 'a', d: asOf }], today)},
        stock AS (
          SELECT product_id, SUM(qty)::float8 AS qty, SUM(qty * cost)::float8 AS value
          FROM st GROUP BY product_id HAVING SUM(qty) > 0
        ),
        sold AS (
          SELECT l."productId" AS product_id, SUM(-l.quantity)::float8 AS qty
          FROM inventory_logs l
          JOIN branches b ON b.id = l."branchId" AND b."isActive"
          WHERE l."refType" = 'invoice' AND l.quantity < 0
            AND ${vnd('l."transactionDate"')} BETWEEN ${salesFrom}::date AND ${asOf}::date
            AND ${ACTIVE_LOG}
          GROUP BY 1
        )
        SELECT pd.code, pd.name, stock.qty, stock.value, COALESCE(sold.qty, 0)::float8 AS sold
        FROM stock
        JOIN products pd ON pd.id = stock.product_id
        LEFT JOIN sold ON sold.product_id = stock.product_id`),
    ]);

    const total = (k: string): number | null => {
      const rows = values.filter((r) => r.k === k);
      return rows.length ? rows.reduce((t, r) => t + num(r.value), 0) : null;
    };
    const groupBy = (k: string, col: string) => {
      const m = new Map<string, number>();
      for (const r of values.filter((x) => x.k === k)) {
        const key = (r[col] as string | null) ?? '(Chưa rõ)';
        m.set(key, (m.get(key) ?? 0) + num(r.value));
      }
      return m;
    };
    const days = (r: Range) => diffDays(r.from, r.to) + 1;
    const moveOf = (k: string, grp: string) =>
      moves.find((x) => x.k === k && x.grp === grp);
    const per = (r: Range) => {
      const opening = total(`${r.k}_open`);
      const closing = total(`${r.k}_close`);
      const cogs = num(moveOf(r.k, 'sale')?.out_val);
      const avg =
        opening !== null && closing !== null ? (opening + closing) / 2 : null;
      return {
        opening,
        closing,
        cogs,
        /** Số ngày tồn kho = tồn bình quân ÷ giá vốn xuất bán mỗi ngày. */
        dio: avg !== null && cogs > 0 ? avg / (cogs / days(r)) : null,
      };
    };

    // Theo kho (cuối kỳ c, so cuối kỳ p) / loại hàng / top danh mục (cuối kỳ c).
    const byBranchC = groupBy('c_close', 'branch');
    const byBranchP = groupBy('p_close', 'branch');
    const branches = [...new Set([...byBranchC.keys(), ...byBranchP.keys()])]
      .map((key) => ({
        key,
        current: byBranchC.get(key) ?? 0,
        previous: byBranchP.has(key) ? (byBranchP.get(key) ?? 0) : null,
      }))
      .sort((a, b) => b.current - a.current);
    const listOf = (m: Map<string, number>, limit?: number) =>
      [...m.entries()]
        .map(([key, value]) => ({ key, value }))
        .sort((a, b) => b.value - a.value)
        .slice(0, limit ?? m.size);

    // Chậm bán.
    const items = perProduct.map((r) => {
      const qty = num(r.qty);
      const sold = num(r.sold);
      const daily = sold / deadDays;
      return {
        key: (r.code as string | null) ?? '',
        name: (r.name as string | null) ?? null,
        qty,
        value: num(r.value),
        sold,
        coverDays: daily > 0 ? qty / daily : null,
      };
    });
    const dead = items.filter((x) => x.sold <= 0);
    const over = items.filter(
      (x) => x.coverDays !== null && x.coverDays > overstockDays,
    );
    const sumV = (l: typeof items) => l.reduce((t, x) => t + x.value, 0);
    const stockTotal = sumV(items);
    const topBy = (l: typeof items) =>
      [...l].sort((a, b) => b.value - a.value).slice(0, 10);

    return {
      ...this.head(q, p),
      snapshotStart: STOCK_SNAPSHOT_START,
      rules: STOCK_RULES,
      current: per(R[0]),
      previous: per(R[1]),
      lastYear: per(R[2]),
      trend: buckets.map((bk, i) => ({
        key: bk.key,
        label: bk.label,
        value: total(`t${i}_close`),
      })),
      branches,
      productTypes: listOf(groupBy('c_close', 'product_type')),
      categories: listOf(groupBy('c_close', 'category'), 10),
      movements: MOVE_GROUPS.map((g) => ({
        ...g,
        ...this.triple((k) => {
          const x = moveOf(k, g.key);
          return {
            inQty: num(x?.in_qty),
            outQty: num(x?.out_qty),
            inValue: num(x?.in_val),
            outValue: num(x?.out_val),
          };
        }),
      })),
      // null: cuối kỳ không có số tồn (trước ngày có ảnh chụp / chưa chụp).
      slow: items.length
        ? {
            asOf,
            stockValue: stockTotal,
            dead: { count: dead.length, value: sumV(dead), top: topBy(dead) },
            overstock: {
              count: over.length,
              value: sumV(over),
              top: topBy(over),
            },
          }
        : null,
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 2. Hao hụt: kiểm kho (thiếu / thừa) + hàng huỷ
  // ───────────────────────────────────────────────────────────────────────────
  async getLosses(q: BcDinhKiQueryDto) {
    const { p, buckets, R, T } = this.setup(q);
    const ranges = [...R, ...T];
    const [rows, top] = await Promise.all([
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH rr AS (SELECT * FROM (VALUES ${this.rangeValues(ranges)}) v(k, f, t)),
        au AS (
          SELECT rr.k,
                 COALESCE(SUM(-d."differenceValue") FILTER (WHERE d.difference < 0), 0)::float8 AS shortage,
                 COALESCE(SUM(d."differenceValue") FILTER (WHERE d.difference > 0), 0)::float8 AS surplus,
                 COUNT(DISTINCT a.id)::int AS audits
          FROM stock_audits a
          JOIN stock_audit_details d ON d."stockAuditId" = a.id
          JOIN rr ON ${vnd('a."checkDate"')} BETWEEN rr.f AND rr.t
          WHERE a.status = 2
          GROUP BY rr.k
        ),
        de AS (
          SELECT rr.k, COALESCE(SUM(x."totalValue"), 0)::float8 AS destroyed, COUNT(*)::int AS destructions
          FROM destructions x
          JOIN rr ON ${vnd('COALESCE(x."destructionDate", x."createdAt")')} BETWEEN rr.f AND rr.t
          WHERE x.status = 2
          GROUP BY rr.k
        )
        SELECT rr.k, COALESCE(au.shortage, 0)::float8 AS shortage, COALESCE(au.surplus, 0)::float8 AS surplus,
               COALESCE(au.audits, 0)::int AS audits, COALESCE(de.destroyed, 0)::float8 AS destroyed,
               COALESCE(de.destructions, 0)::int AS destructions
        FROM rr LEFT JOIN au ON au.k = rr.k LEFT JOIN de ON de.k = rr.k`),
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        SELECT pd.code, pd.name, SUM(-d.difference)::float8 AS qty, SUM(-d."differenceValue")::float8 AS value
        FROM stock_audits a
        JOIN stock_audit_details d ON d."stockAuditId" = a.id
        JOIN products pd ON pd.id = d."productId"
        WHERE a.status = 2 AND d.difference < 0
          AND ${vnd('a."checkDate"')} BETWEEN ${p.current.from}::date AND ${p.current.to}::date
        GROUP BY 1, 2 ORDER BY 4 DESC LIMIT 10`),
    ]);
    const at = (k: string) => {
      const r = rows.find((x) => x.k === k);
      const shortage = num(r?.shortage);
      const destroyed = num(r?.destroyed);
      return {
        shortage,
        surplus: num(r?.surplus),
        audits: num(r?.audits),
        destroyed,
        destructions: num(r?.destructions),
        /** Hao hụt = kiểm kho thiếu + hàng huỷ (không trừ phần thừa). */
        loss: shortage + destroyed,
      };
    };
    return {
      ...this.head(q, p),
      ...this.triple(at),
      trend: buckets.map((bk, i) => {
        const x = at(`t${i}`);
        return {
          key: bk.key,
          label: bk.label,
          shortage: x.shortage,
          destroyed: x.destroyed,
        };
      }),
      topShortage: top.map((r) => ({
        key: (r.code as string | null) ?? '',
        name: (r.name as string | null) ?? null,
        qty: num(r.qty),
        value: num(r.value),
      })),
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 3. Cảnh báo kho: hàng loại B / cận date / khuyến mãi, đang chuyển kho, sắp hết hàng
  // ───────────────────────────────────────────────────────────────────────────
  async getAlerts(q: BcDinhKiQueryDto) {
    const { p, R } = this.setup(q);
    const today = p.today;
    const { salesWindowDays, lowCoverDays } = STOCK_RULES;
    const salesFrom = addDays(today, 1 - salesWindowDays);
    const [buckets, newB, transit, cover] = await Promise.all([
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        SELECT
          COALESCE(SUM(i."damagedQuantity"), 0)::float8 AS damaged_qty,
          COALESCE(SUM(i."damagedQuantity" * COALESCE(i.cost, 0)), 0)::float8 AS damaged_val,
          COUNT(*) FILTER (WHERE i."damagedQuantity" > 0)::int AS damaged_sku,
          COALESCE(SUM(i."nearExpiryQuantity"), 0)::float8 AS near_qty,
          COALESCE(SUM(i."nearExpiryQuantity" * COALESCE(i.cost, 0)), 0)::float8 AS near_val,
          COUNT(*) FILTER (WHERE i."nearExpiryQuantity" > 0)::int AS near_sku,
          COALESCE(SUM(i."promoQuantity"), 0)::float8 AS promo_qty,
          COALESCE(SUM(i."promoQuantity" * COALESCE(i.cost, 0)), 0)::float8 AS promo_val,
          COUNT(*) FILTER (WHERE i."promoQuantity" > 0)::int AS promo_sku
        FROM inventories i JOIN branches b ON b.id = i."branchId" AND b."isActive"`),
      // Hàng loại B mới trong kỳ: phiếu chuyển loại tồn đã duyệt, chiều vào Bục rách.
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH rr AS (SELECT * FROM (VALUES ${this.rangeValues(R)}) v(k, f, t))
        SELECT rr.k, COALESCE(SUM(d.quantity), 0)::float8 AS qty,
               COALESCE(SUM(d.quantity * COALESCE(d."costAtTransfer", 0)), 0)::float8 AS value
        FROM rr
        LEFT JOIN stock_condition_transfers t ON t.status = 2
          AND ${vnd('t."transferDate"')} BETWEEN rr.f AND rr.t
        LEFT JOIN stock_condition_transfer_details d ON d."transferId" = t.id
          AND d.direction = 'IN' AND d."toBucket" = 'DAMAGED'
        GROUP BY rr.k`),
      // Đang chuyển kho (bỏ chi nhánh 2 "Kho Hà Nội 2" đã ngừng, còn phiếu treo cũ).
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        SELECT COUNT(*)::int AS n, COALESCE(SUM(t."totalTransfer"), 0)::float8 AS value
        FROM transfers t
        WHERE t.status = 2 AND t."fromBranchId" <> 2 AND t."toBranchId" <> 2`),
      // Sắp hết: tồn hiện tại (mọi chi nhánh đang hoạt động) so với bình quân bán salesWindowDays ngày.
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH stock AS (
          SELECT i."productId" AS product_id, SUM(i."onHand")::float8 AS qty
          FROM inventories i JOIN branches b ON b.id = i."branchId" AND b."isActive"
          GROUP BY 1
        ),
        sold AS (
          SELECT l."productId" AS product_id, SUM(-l.quantity)::float8 AS qty
          FROM inventory_logs l
          JOIN branches b ON b.id = l."branchId" AND b."isActive"
          WHERE l."refType" = 'invoice' AND l.quantity < 0
            AND ${vnd('l."transactionDate"')} BETWEEN ${salesFrom}::date AND ${today}::date
            AND ${ACTIVE_LOG}
          GROUP BY 1 HAVING SUM(-l.quantity) > 0
        )
        SELECT pd.code, pd.name, COALESCE(stock.qty, 0)::float8 AS stock, sold.qty AS sold
        FROM sold
        JOIN products pd ON pd.id = sold.product_id AND pd."isActive"
        LEFT JOIN stock ON stock.product_id = sold.product_id`),
    ]);

    const bk = buckets[0] ?? {};
    const bucket = (qc: string, vc: string, nc: string) => ({
      qty: num(bk[qc]),
      value: num(bk[vc]),
      sku: num(bk[nc]),
    });
    const items = cover.map((r) => {
      const stock = num(r.stock);
      const daily = num(r.sold) / salesWindowDays;
      return {
        key: (r.code as string | null) ?? '',
        name: (r.name as string | null) ?? null,
        stock,
        dailySales: daily,
        coverDays: daily > 0 ? stock / daily : null,
      };
    });
    const out = items
      .filter((x) => x.stock <= 0)
      .sort((a, b) => b.dailySales - a.dailySales);
    const low = items
      .filter(
        (x) =>
          x.stock > 0 && x.coverDays !== null && x.coverDays < lowCoverDays,
      )
      .sort((a, b) => (a.coverDays ?? 0) - (b.coverDays ?? 0));
    return {
      ...this.head(q, p),
      rules: STOCK_RULES,
      damaged: bucket('damaged_qty', 'damaged_val', 'damaged_sku'),
      nearExpiry: bucket('near_qty', 'near_val', 'near_sku'),
      promo: bucket('promo_qty', 'promo_val', 'promo_sku'),
      newDamaged: this.triple((k) => {
        const r = newB.find((x) => x.k === k);
        return { qty: num(r?.qty), value: num(r?.value) };
      }),
      inTransit: { count: num(transit[0]?.n), value: num(transit[0]?.value) },
      outOfStock: { count: out.length, top: out.slice(0, 10) },
      lowStock: { count: low.length, top: low.slice(0, 10) },
    };
  }
}
