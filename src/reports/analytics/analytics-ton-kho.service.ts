import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  DEFAULT_PRICE_TARGET_NAMES,
  type PriceTargetKey,
} from '../../new-product-price/new-product-price.constants';
import { normalizePriceBookName } from '../../lark-sync/helpers/product-field-mapping';
import { analyticsSettings } from '../analytics-reports.service';
import { MisaStockService } from '../../misa-sync/misa-stock.service';
import { round4 } from '../../misa-sync/misa-stock.util';
import { MISA_UNIT_CONVERSIONS } from '../../misa-sync/misa-vat.util';
import { MISA_STOCK_CODE_BY_POS_BRANCH_ID } from '../../misa-sync/misa-voucher.service';
import { ACTIVE_LOG } from './analytics-bc-dinh-ki-kho.service';
import { addDays, todayVn, type IsoDate } from './analytics-period';
import { AnalyticsPrismaService } from './analytics-prisma.service';
import {
  gatherByMisaCode,
  matchesMisaCompare,
  misaTotals,
  MisaComparison,
  toMisaUnit,
  type MisaCell,
  type MisaItemInfo,
  type MisaOnlyRow,
  type MisaRow,
  type PosQty,
} from './analytics-ton-kho-misa';
import {
  TON_KHO_BLANK,
  type StockState,
  type TonKhoQueryDto,
} from './analytics-ton-kho.dto';

// ═════════════════════════════════════════════════════════════════════════════
// Phân tích › Tồn Kho Theo Ngày: tồn đang nằm tại từng chi nhánh đến HẾT ngày được chọn.
//   • Nguồn: thẻ kho (inventory_logs) của chứng từ còn hiệu lực, transactionDate trước 00:00
//     ngày kế tiếp (giờ VN) — cùng quy tắc với thẻ kho sản phẩm và previewStockAtDate.
//     KHÔNG dùng inventory_daily_snapshot: ảnh chụp không đổi khi có chứng từ lùi ngày / huỷ.
//   • Gồm hàng tốt + hư + cận date + khuyến mãi. Không gồm hàng đang chuyển giữa chi nhánh,
//     nguyên liệu gửi NSX, hàng khách đặt / đặt NCC.
//   • Giá bán là giá HIỆN TẠI (bảng giá không lưu lịch sử theo ngày).
//   • Sản phẩm đổi đơn vị khi đẩy Misa (BSA1) hiện tồn POS theo đơn vị Misa (bao × 25 = kg).
//   • Cột Misa: tồn trên Misa cùng ngày (MisaStockService), so theo mã Misa (analytics-ton-kho-misa).
// ═════════════════════════════════════════════════════════════════════════════

/** Tồn đầu kỳ được nhập bằng phiếu kiểm kho 31/05 – 01/06/2026: trước mốc này thẻ kho chưa đủ. */
export const STOCK_LOG_START: IsoDate = '2026-06-01';

/** Dưới ngưỡng này coi là 0 (nhiễu số lẻ). */
const EPS = 0.0001;

/** Cột "Bán, chưa đẩy Misa" chỉ xét hoá đơn bán trong số ngày này trước ngày xem. */
export const UNPUSHED_DAYS = 14;

export const PRICE_COLUMNS = [
  { key: 'wholesaleHcm', label: 'Bảng giá buôn HCM', target: 'SG_WHOLESALE' },
  { key: 'wholesaleHn', label: 'Bảng giá buôn HN', target: 'HN_WHOLESALE' },
  { key: 'retailHcm', label: 'Bảng giá lẻ HCM', target: 'SG_RETAIL' },
] as const satisfies readonly {
  key: string;
  label: string;
  target: PriceTargetKey;
}[];
type PriceKey = (typeof PRICE_COLUMNS)[number]['key'];

export interface TonKhoRow {
  code: string;
  misaCode: string | null;
  name: string;
  unit: string | null;
  brand: string | null;
  productType: string | null;
  origin: string | null;
  category: string | null;
  isActive: boolean;
  /** branchId → tồn (chỉ có khoá khi khác 0). */
  stock: Record<number, number>;
  total: number;
  /** Giá trong từng bảng giá (null = chưa có trong bảng) + giá chung của sản phẩm. */
  prices: Record<PriceKey, number | null> & { base: number };
  /** null = sản phẩm chưa có mã Misa, hoặc không có số Misa của ngày này. */
  misa: MisaRow | null;
}

export interface TonKhoMisa {
  status: 'ok' | 'none' | 'error';
  /** Lúc đọc tồn hiện tại trên Misa (ISO); null = số đã lưu cuối ngày. */
  takenAt: string | null;
  /** Chi nhánh đang xem có kho trên Misa. */
  branches: { id: number; name: string }[];
  totals: Record<number, MisaCell>;
  /** Mã còn tồn trên Misa nhưng chưa gắn với sản phẩm POS nào. */
  unlinked: MisaOnlyRow[];
}

export interface TonKhoReport {
  date: IsoDate;
  today: IsoDate;
  minDate: IsoDate;
  branches: { id: number; name: string }[];
  rows: TonKhoRow[];
  totals: { stock: Record<number, number>; total: number };
  misa: TonKhoMisa;
  updatedAt: string;
}

interface RawRow {
  id: number;
  code: string;
  misa_code: string | null;
  name: string;
  unit: string | null;
  brand: string | null;
  product_type: string | null;
  origin: string | null;
  category: string | null;
  is_active: boolean;
  base_price: number;
  branch_id: number | null;
  qty: number | null;
}

/** Ngày xem: trong khoảng [STOCK_LOG_START, hôm nay]; bỏ trống = hôm nay. */
export function resolveStockDate(
  date: string | undefined,
  today: IsoDate,
): IsoDate {
  if (!date || date > today) return today;
  return date < STOCK_LOG_START ? STOCK_LOG_START : date;
}

/** Sản phẩm có khớp bộ lọc "Tồn kho" không, xét trên các chi nhánh đang xem. */
export function matchesStockState(
  quantities: number[],
  state: StockState = 'nonzero',
): boolean {
  switch (state) {
    case 'all':
      return true;
    case 'zero':
      return quantities.every((v) => v === 0);
    case 'positive':
      return quantities.some((v) => v > 0);
    case 'negative':
      return quantities.some((v) => v < 0);
    default:
      return quantities.some((v) => v !== 0);
  }
}

/** Cột chữ của sản phẩm: bỏ khoảng trắng thừa, rỗng → NULL. */
const text = (col: string) => Prisma.raw(`NULLIF(btrim(${col}), '')`);
const PRODUCT_TYPE = text('p.parent_name');
const ORIGIN = text('p.middle_name');
const CATEGORY = text('p.child_name');
const BRAND = text('tm.name');
const MISA_CODE = text('p.misa_code');

/** Cột thuộc danh sách đã chọn (không phân biệt hoa thường); TON_KHO_BLANK = ô trống. */
function inList(col: Prisma.Sql, values?: string[]): Prisma.Sql | null {
  if (!values?.length) return null;
  const named = values.filter((v) => v !== TON_KHO_BLANK);
  const parts: Prisma.Sql[] = [];
  if (named.length)
    parts.push(
      Prisma.sql`lower(${col}) IN (SELECT lower(v) FROM unnest(${named}::text[]) v)`,
    );
  if (named.length !== values.length) parts.push(Prisma.sql`${col} IS NULL`);
  return Prisma.sql`(${Prisma.join(parts, ' OR ')})`;
}

@Injectable()
export class AnalyticsTonKhoService {
  constructor(
    private prisma: AnalyticsPrismaService,
    private misaStock: MisaStockService,
  ) {}

  private async qr<T>(sql: Prisma.Sql): Promise<T> {
    const [, rows] = await this.prisma.$transaction([
      this.prisma.$queryRaw(analyticsSettings(sql)),
      this.prisma.$queryRaw<T>(sql),
    ]);
    return rows;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Danh sách cho bộ lọc
  // ───────────────────────────────────────────────────────────────────────────
  async getFilterOptions() {
    const distinct = (col: Prisma.Sql) =>
      this.prisma.$queryRaw<{ v: string | null }[]>(Prisma.sql`
        SELECT v FROM (
          SELECT DISTINCT ON (lower(${col})) ${col} AS v
          FROM products p LEFT JOIN trade_marks tm ON tm.id = p."tradeMarkId"
          ORDER BY lower(${col}), ${col}
        ) x ORDER BY v NULLS LAST`);
    const [branches, productTypes, origins, categories, brands, products] =
      await Promise.all([
        // Chi nhánh đang hoạt động, hoặc đã ngừng nhưng từng có giao dịch kho.
        this.prisma.$queryRaw<{ id: number; name: string }[]>`
          SELECT b.id, b.name FROM branches b
          WHERE b."isActive"
             OR EXISTS (SELECT 1 FROM inventory_logs l WHERE l."branchId" = b.id)
          ORDER BY b.id`,
        distinct(PRODUCT_TYPE),
        distinct(ORIGIN),
        distinct(CATEGORY),
        distinct(BRAND),
        this.prisma.$queryRaw<
          { code: string; name: string; is_active: boolean }[]
        >`
          SELECT code, btrim(name) AS name, "isActive" AS is_active
          FROM products ORDER BY "isActive" DESC, 2, 1`,
      ]);
    const list = (rows: { v: string | null }[]) =>
      rows.map((r) => r.v ?? TON_KHO_BLANK);
    return {
      blank: TON_KHO_BLANK,
      branches,
      productTypes: list(productTypes),
      origins: list(origins),
      categories: list(categories),
      brands: list(brands),
      products: products.map((p) => ({
        code: p.code,
        name: p.name,
        isActive: p.is_active,
      })),
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Số liệu (màn hình và file Excel dùng chung)
  // ───────────────────────────────────────────────────────────────────────────
  async getReport(
    q: TonKhoQueryDto,
    today: IsoDate = todayVn(),
  ): Promise<TonKhoReport> {
    const date = resolveStockDate(q.date, today);
    const [raw, branchNames, prices, misaStock] = await Promise.all([
      this.stockRows(q, date),
      this.prisma.$queryRaw<
        { id: number; name: string }[]
      >`SELECT id, name FROM branches ORDER BY id`,
      this.priceMap(),
      this.misaStock.getStockAt(date, today),
    ]);
    const misaBranches = branchNames.flatMap((b) => {
      const stockCode = MISA_STOCK_CODE_BY_POS_BRANCH_ID[b.id];
      const shown = !q.branchIds?.length || q.branchIds.includes(b.id);
      return stockCode && shown ? [{ ...b, stockCode }] : [];
    });
    const comparison =
      misaStock.status === 'ok' && misaBranches.length
        ? new MisaComparison({
            branches: misaBranches,
            misa: misaStock.quantities,
            misaItems: misaStock.items,
            ...(await this.posForMisa(q, date, raw, misaBranches)),
          })
        : null;

    const byProduct = new Map<number, TonKhoRow>();
    for (const r of raw) {
      let row = byProduct.get(r.id);
      if (!row) {
        const price = prices.get(r.id);
        row = {
          code: r.code,
          misaCode: r.misa_code,
          name: r.name,
          unit: MISA_UNIT_CONVERSIONS[r.code]?.unitName ?? r.unit,
          brand: r.brand,
          productType: r.product_type,
          origin: r.origin,
          category: r.category,
          isActive: r.is_active,
          stock: {},
          total: 0,
          prices: {
            wholesaleHcm: price?.wholesaleHcm ?? null,
            wholesaleHn: price?.wholesaleHn ?? null,
            retailHcm: price?.retailHcm ?? null,
            base: Number(r.base_price),
          },
          misa:
            r.misa_code && comparison
              ? comparison.row(r.code, r.misa_code, r.unit)
              : null,
        };
        byProduct.set(r.id, row);
      }
      const qty = round4(toMisaUnit(r.code, Number(r.qty ?? 0)));
      if (r.branch_id !== null && qty !== 0) row.stock[r.branch_id] = qty;
    }

    const all = [...byProduct.values()];
    const shown = new Set(
      all.filter((r) => matchesStockState(Object.values(r.stock), q.stock)),
    );
    // "Khác 0" tính cả mã POS đã hết mà Misa còn: mã Misa đó phải có 1 dòng để thấy lệch.
    if (comparison && (q.stock ?? 'nonzero') === 'nonzero') {
      const codes = new Set([...shown].map((r) => r.misaCode));
      for (const r of all) {
        if (!r.misaCode || codes.has(r.misaCode)) continue;
        if (!comparison.onlyOnMisa(r.misaCode)) continue;
        codes.add(r.misaCode);
        shown.add(r);
      }
    }
    const rows = gatherByMisaCode(
      all.filter(
        (r) =>
          shown.has(r) && (!comparison || matchesMisaCompare(r.misa, q.misa)),
      ),
    );
    const totals: TonKhoReport['totals'] = { stock: {}, total: 0 };
    for (const r of rows) {
      for (const [id, qty] of Object.entries(r.stock)) {
        r.total += qty;
        totals.stock[Number(id)] = (totals.stock[Number(id)] ?? 0) + qty;
      }
      r.total = round4(r.total);
      totals.total += r.total;
    }
    for (const id of Object.keys(totals.stock))
      totals.stock[Number(id)] = round4(totals.stock[Number(id)]);
    totals.total = round4(totals.total);

    // Cột chi nhánh: các chi nhánh đang lọc, không lọc thì những chi nhánh có tồn.
    const branches = branchNames.filter((b) =>
      q.branchIds?.length ? q.branchIds.includes(b.id) : b.id in totals.stock,
    );

    return {
      date,
      today,
      minDate: STOCK_LOG_START,
      branches,
      rows,
      totals,
      misa: {
        status: misaStock.status,
        takenAt: misaStock.takenAt,
        branches: misaBranches.map(({ id, name }) => ({ id, name })),
        totals: misaTotals(rows),
        unlinked: comparison?.unlinked() ?? [],
      },
      updatedAt: new Date().toISOString(),
    };
  }

  /** Dữ liệu POS để so với Misa: tính trên mọi sản phẩm có mã Misa, không theo bộ lọc. */
  private async posForMisa(
    q: TonKhoQueryDto,
    date: IsoDate,
    raw: RawRow[],
    branches: { id: number }[],
  ): Promise<{
    pos: PosQty[];
    unpushed: PosQty[];
    info: Map<string, MisaItemInfo>;
  }> {
    // Không lọc gì thì `raw` đã là toàn bộ sản phẩm, khỏi tính lại.
    const filtered =
      [
        q.branchIds,
        q.productTypes,
        q.origins,
        q.categories,
        q.brands,
        q.productCodes,
      ].some((v) => v?.length) ||
      q.status ||
      q.hasMisaCode;
    const branchIds = branches.map((b) => b.id);
    const [all, unpushed, items] = await Promise.all([
      // Lấy mọi chi nhánh đang xem, vì chênh lệch tổng tính cả nơi không có kho Misa.
      filtered
        ? this.stockRows({ hasMisaCode: 'yes', branchIds: q.branchIds }, date)
        : raw,
      this.qr<
        { code: string; misa_code: string; branch_id: number; qty: number }[]
      >(Prisma.sql`
        SELECT p.code, ${MISA_CODE} AS misa_code, l."branchId" AS branch_id,
               SUM(-l.quantity)::float8 AS qty
        FROM inventory_logs l
        JOIN invoices i ON i.id = l."refId"
        JOIN products p ON p.id = l."productId"
        WHERE l."refType" = 'invoice' AND i.status <> 2
          AND l."branchId" = ANY(${branchIds}::int[])
          AND l."transactionDate" >= (${addDays(date, 1 - UNPUSHED_DAYS)}::date::timestamp - interval '7 hour')
          AND l."transactionDate" < (${addDays(date, 1)}::date::timestamp - interval '7 hour')
          AND (i."misaSyncStatus" <> 'SYNCED'
               OR i."misaSyncedAt" >= (${addDays(date, 1)}::date::timestamp - interval '7 hour'))
          AND ${MISA_CODE} IS NOT NULL
        GROUP BY 1, 2, 3`),
      this.prisma.misaInventoryItem.findMany({
        select: {
          inventoryItemCode: true,
          inventoryItemName: true,
          unitName: true,
        },
      }),
    ]);
    const toPos = (r: {
      code: string;
      misa_code: string | null;
      branch_id: number | null;
      qty: number | null;
    }): PosQty => ({
      code: r.code,
      misaCode: r.misa_code,
      branchId: r.branch_id,
      qty: r.qty,
    });
    return {
      pos: all.map(toPos),
      unpushed: unpushed.map(toPos),
      info: new Map(
        items.map((i) => [
          i.inventoryItemCode.trim().toUpperCase(),
          { name: i.inventoryItemName, unit: i.unitName },
        ]),
      ),
    };
  }

  /**
   * Tồn đến hết ngày của sản phẩm đang kinh doanh: mã hàng → chi nhánh → tồn (đơn vị như trên báo cáo).
   * Dùng cho Kế Toán › Mapping Misa để hai báo cáo luôn cùng một số.
   */
  async stockByCode(
    date: IsoDate,
    branchIds: number[],
  ): Promise<Map<string, Map<number, number>>> {
    const out = new Map<string, Map<number, number>>();
    for (const r of await this.stockRows(
      { branchIds, status: 'active' },
      date,
    )) {
      if (r.branch_id === null || !r.qty) continue;
      const stock = out.get(r.code) ?? new Map<number, number>();
      stock.set(r.branch_id, round4(toMisaUnit(r.code, r.qty)));
      out.set(r.code, stock);
    }
    return out;
  }

  /** Mỗi dòng = sản phẩm (đã lọc) × chi nhánh có tồn; sản phẩm không có tồn ra 1 dòng qty NULL. */
  private stockRows(q: TonKhoQueryDto, date: IsoDate): Promise<RawRow[]> {
    const conds: Prisma.Sql[] = [];
    for (const c of [
      inList(PRODUCT_TYPE, q.productTypes),
      inList(ORIGIN, q.origins),
      inList(CATEGORY, q.categories),
      inList(BRAND, q.brands),
    ])
      if (c) conds.push(c);
    if (q.productCodes?.length)
      conds.push(Prisma.sql`p.code = ANY(${q.productCodes}::text[])`);
    if (q.status)
      conds.push(Prisma.sql`p."isActive" = ${q.status === 'active'}`);
    if (q.hasMisaCode)
      conds.push(
        q.hasMisaCode === 'yes'
          ? Prisma.sql`${MISA_CODE} IS NOT NULL`
          : Prisma.sql`${MISA_CODE} IS NULL`,
      );
    const where = conds.length
      ? Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}`
      : Prisma.empty;
    const branchCond = q.branchIds?.length
      ? Prisma.sql`AND l."branchId" = ANY(${q.branchIds}::int[])`
      : Prisma.empty;

    return this.qr<RawRow[]>(Prisma.sql`
      WITH pf AS MATERIALIZED (
        SELECT p.id, p.code, btrim(p.name) AS name, p.unit, p."isActive" AS is_active,
               ${MISA_CODE} AS misa_code, ${PRODUCT_TYPE} AS product_type,
               ${ORIGIN} AS origin, ${CATEGORY} AS category, ${BRAND} AS brand,
               p."basePrice"::float8 AS base_price
        FROM products p
        LEFT JOIN trade_marks tm ON tm.id = p."tradeMarkId"
        ${where}
      ),
      st AS (
        SELECT l."productId" AS product_id, l."branchId" AS branch_id,
               SUM(l.quantity)::float8 AS qty
        FROM inventory_logs l
        JOIN pf ON pf.id = l."productId"
        WHERE l."transactionDate" < (${addDays(date, 1)}::date::timestamp - interval '7 hour')
          ${branchCond}
          AND ${ACTIVE_LOG}
        GROUP BY 1, 2
        HAVING ABS(SUM(l.quantity)) >= ${String(EPS)}::numeric
      )
      SELECT pf.*, st.branch_id, st.qty
      FROM pf LEFT JOIN st ON st.product_id = pf.id
      ORDER BY pf.code, st.branch_id`);
  }

  /** productId → giá đang áp dụng trong 3 bảng giá (dò bảng theo tên như luồng Bảng giá SP mới). */
  private async priceMap() {
    const books = await this.prisma.priceBook.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    });
    const keyOfBook = new Map<number, PriceKey>();
    for (const c of PRICE_COLUMNS) {
      const wanted = normalizePriceBookName(
        DEFAULT_PRICE_TARGET_NAMES[c.target],
      );
      const book = books.find((b) => normalizePriceBookName(b.name) === wanted);
      if (book) keyOfBook.set(book.id, c.key);
    }
    const out = new Map<number, Partial<Record<PriceKey, number>>>();
    if (!keyOfBook.size) return out;
    const details = await this.prisma.priceBookDetail.findMany({
      where: { isActive: true, priceBookId: { in: [...keyOfBook.keys()] } },
      select: { priceBookId: true, productId: true, price: true },
    });
    for (const d of details) {
      const row = out.get(d.productId) ?? {};
      row[keyOfBook.get(d.priceBookId)!] = Number(d.price);
      out.set(d.productId, row);
    }
    return out;
  }
}
