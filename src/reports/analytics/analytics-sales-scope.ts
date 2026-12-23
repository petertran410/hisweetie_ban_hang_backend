import { Prisma } from '@prisma/client';
import type { SalesScopeQueryDto } from '../dto/sales-scope.dto';

// ═══════════════════════════════════════════════════════════════════════════
// Bộ lọc khách / người bán dùng chung của Phân tích › Kinh Doanh:
//   • customerGroupIds — khách thuộc ít nhất 1 nhóm khách đã chọn.
//   • customerIds      — đích danh khách, tính cả tài khoản chính + phụ cùng mã gốc.
//   • sellerIds        — người bán ghi trên hoá đơn (invoices.soldById), không phải người
//                        được tính KPI.
//   • keyCustomer      — khách key = khách thuộc nhóm có chữ KEY / VIP (như tab Key PerSale).
//   • debtState / debtStatus — công nợ HIỆN TẠI của khách, cộng tài khoản chính + phụ cùng mã
//                        gốc (KH005032 ↔ KH005032.1); xem AnalyticsDebtService.
// Sổ bán hàng (AnalyticsReportsService.ledgerCtes) áp mọi điều kiện này, nên hoá đơn, dòng hàng
// và hàng trả của mọi trang cùng một phạm vi.
// ═══════════════════════════════════════════════════════════════════════════

export type SalesScope = Pick<
  SalesScopeQueryDto,
  | 'customerGroupIds'
  | 'customerIds'
  | 'sellerIds'
  | 'debtState'
  | 'debtStatus'
  | 'keyCustomer'
>;

/** Nhóm khách bỏ khỏi phân nhóm báo cáo (dim_customer_group của Power BI). */
export const EXCLUDED_CUSTOMER_GROUP_IDS = [
  14, 20, 7, 4, 15, 31, 5, 17, 18, 19, 13, 21, 6,
];

/** Mã gốc theo công nợ: chỉ lấy (include) hoặc bỏ (exclude) các mã gốc này. */
export interface DebtBases {
  include?: string[];
  exclude?: string[];
}

export function pickSalesScope(q: SalesScope): SalesScope {
  return {
    customerGroupIds: q.customerGroupIds,
    customerIds: q.customerIds,
    sellerIds: q.sellerIds,
    debtState: q.debtState,
    debtStatus: q.debtStatus,
    keyCustomer: q.keyCustomer,
  };
}

export const hasDebtFilter = (q: SalesScope): boolean =>
  !!(q.debtState || q.debtStatus?.length);

/** Đang lọc theo khách (nhóm / đích danh / công nợ / khách key) → số không còn là của cả team. */
export const hasCustomerScope = (q: SalesScope): boolean =>
  !!(
    q.customerGroupIds?.length ||
    q.customerIds?.length ||
    q.keyCustomer ||
    hasDebtFilter(q)
  );

/** Đang lọc theo khách hoặc người bán → chỉ tiêu cả công ty / cả nhóm hàng không so được. */
export const hasSalesScope = (q: SalesScope): boolean =>
  hasCustomerScope(q) || !!q.sellerIds?.length;

/** Mã gốc của 1 mã khách: bỏ đuôi ".N" của tài khoản phụ. */
export const baseCodeSql = (code: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`regexp_replace(${code}, '\\.[0-9]+$', '')`;

/** Khách (customers.id) thuộc nhóm có chữ KEY / VIP trong tên. */
export const keyCustomerCond = (customerId: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`EXISTS (
    SELECT 1 FROM customer_group_details kg
    JOIN customer_groups kcg ON kcg.id = kg."customerGroupId"
    WHERE kg."customerId" = ${customerId}
      AND kcg.id <> ALL(${EXCLUDED_CUSTOMER_GROUP_IDS}::int[])
      AND (strpos(lower(kcg.name), 'key') > 0 OR strpos(lower(kcg.name), 'vip') > 0))`;

/**
 * Điều kiện khách của bộ lọc (chưa gồm người bán). id / code: biểu thức customers.id / code —
 * NULL khi hoá đơn không có khách: khách lẻ không tài khoản tính là khách thường, không nợ.
 */
export function customerScopeConds(
  q: SalesScope,
  col: { id: Prisma.Sql; code: Prisma.Sql },
  debt?: DebtBases | null,
): Prisma.Sql[] {
  const out: Prisma.Sql[] = [];
  if (q.customerGroupIds?.length)
    out.push(Prisma.sql`EXISTS (SELECT 1 FROM customer_group_details sg
      WHERE sg."customerId" = ${col.id} AND sg."customerGroupId" IN (${Prisma.join(q.customerGroupIds)}))`);
  if (q.customerIds?.length)
    out.push(Prisma.sql`${baseCodeSql(col.code)} IN (
      SELECT ${baseCodeSql(Prisma.raw('pc.code'))} FROM customers pc
      WHERE pc.id IN (${Prisma.join(q.customerIds)}))`);
  if (q.keyCustomer === 'key') out.push(keyCustomerCond(col.id));
  if (q.keyCustomer === 'normal')
    out.push(Prisma.sql`NOT ${keyCustomerCond(col.id)}`);
  if (debt?.include)
    out.push(
      Prisma.sql`${baseCodeSql(col.code)} IN (SELECT unnest(${debt.include}::text[]))`,
    );
  if (debt?.exclude)
    out.push(
      Prisma.sql`(${col.code} IS NULL OR ${baseCodeSql(col.code)} NOT IN (SELECT unnest(${debt.exclude}::text[])))`,
    );
  return out;
}

/**
 * Khách từng mua của người bán (mọi thời gian, tài khoản chính / phụ tính chung) — cho các danh
 * sách khách không dựng từ hoá đơn trong kỳ (công nợ, demand, khách phụ trách).
 */
export const boughtFromCond = (
  code: Prisma.Sql,
  sellerIds: number[],
): Prisma.Sql => Prisma.sql`${baseCodeSql(code)} IN (
    SELECT ${baseCodeSql(Prisma.raw('bc.code'))}
    FROM invoices bi JOIN customers bc ON bc.id = bi."customerId"
    WHERE bi.status <> 2 AND bc.code IS NOT NULL AND bi."soldById" IN (${Prisma.join(sellerIds)}))`;
