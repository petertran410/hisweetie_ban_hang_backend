import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional } from 'class-validator';

// Bộ lọc khách / người bán dùng chung cho mọi trang Phân tích › Kinh Doanh (Tổng Quan, BC Định Kì,
// Khách Hàng, Sản Phẩm, Lợi Nhuận, Đối Thủ). Điều kiện SQL: analytics/analytics-sales-scope.ts.

/** Công nợ hiện tại của khách (cộng tài khoản chính + phụ): còn nợ / không nợ. */
export const DEBT_STATES = ['owing', 'none'] as const;
export type DebtState = (typeof DEBT_STATES)[number];

/** Tình trạng nợ như trang Theo dõi công nợ; NO_TERM = còn nợ nhưng chưa đặt hạn nợ. */
export const DEBT_STATUS_FILTERS = [
  'OVERDUE',
  'DUE',
  'NORMAL',
  'NO_TERM',
] as const;
export type DebtStatusFilter = (typeof DEBT_STATUS_FILTERS)[number];

/** Khách key = khách thuộc nhóm có chữ KEY / VIP trong tên; normal = mọi khách còn lại. */
export const KEY_CUSTOMER_KINDS = ['key', 'normal'] as const;
export type KeyCustomerKind = (typeof KEY_CUSTOMER_KINDS)[number];

/** "1,2" | ["1","2"] | 1 → các phần tử dạng chuỗi (bỏ rỗng, bỏ trùng). */
const splitList = (value: unknown): string[] => {
  const arr: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [value];
  const out = arr
    .filter(
      (v): v is string | number =>
        typeof v === 'string' || typeof v === 'number',
    )
    .map((v) => String(v).trim())
    .filter(Boolean);
  return [...new Set(out)];
};

/** Danh sách id: bỏ giá trị không phải số nguyên dương; rỗng → undefined (không lọc). */
const toIdList = ({ value }: { value: unknown }) => {
  const ids = splitList(value)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  return ids.length ? ids : undefined;
};

const toTextList = ({ value }: { value: unknown }) => {
  const list = splitList(value);
  return list.length ? list : undefined;
};

export class SalesScopeQueryDto {
  /** Nhóm khách hàng (customer_groups.id), chọn nhiều: khách thuộc ít nhất 1 nhóm. */
  @IsOptional()
  @Transform(toIdList)
  @IsInt({ each: true })
  customerGroupIds?: number[];

  /** Đích danh khách (customers.id), chọn nhiều: tính cả tài khoản chính + phụ của khách đó. */
  @IsOptional()
  @Transform(toIdList)
  @IsInt({ each: true })
  customerIds?: number[];

  /** Người bán ghi trên hoá đơn (users.id), chọn nhiều. */
  @IsOptional()
  @Transform(toIdList)
  @IsInt({ each: true })
  sellerIds?: number[];

  @IsOptional()
  @IsIn(DEBT_STATES)
  debtState?: DebtState;

  @IsOptional()
  @Transform(toTextList)
  @IsIn(DEBT_STATUS_FILTERS, { each: true })
  debtStatus?: DebtStatusFilter[];

  @IsOptional()
  @IsIn(KEY_CUSTOMER_KINDS)
  keyCustomer?: KeyCustomerKind;
}
