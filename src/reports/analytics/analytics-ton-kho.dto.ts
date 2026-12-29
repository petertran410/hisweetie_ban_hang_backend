import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches } from 'class-validator';

// Query cho Phân tích › Tồn Kho Theo Ngày.
// Mảng truyền dạng key lặp lại (?brands=A&brands=B); 1 giá trị thì nhận chuỗi.

/** Giá trị đại diện cho ô trống trong bộ lọc (vd. sản phẩm chưa có thương hiệu). */
export const TON_KHO_BLANK = '__blank__';

export const PRODUCT_STATUSES = ['active', 'inactive'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

/**
 * nonzero: tồn khác 0 (mặc định) · positive: còn hàng · negative: tồn âm ·
 * zero: hết hàng (mọi chi nhánh bằng 0) · all: mọi sản phẩm.
 */
export const STOCK_STATES = [
  'nonzero',
  'positive',
  'negative',
  'zero',
  'all',
] as const;
export type StockState = (typeof STOCK_STATES)[number];

/** So với tồn trên Misa — diff: có kho lệch · match: khớp ở mọi kho. */
export const MISA_COMPARES = ['diff', 'match'] as const;
export type MisaCompare = (typeof MISA_COMPARES)[number];

export const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

type Raw = { value: unknown; obj?: Record<string, unknown>; key?: string };

// Đọc giá trị gốc trong obj: enableImplicitConversion đã đổi kiểu `value` trước @Transform.
const rawList = ({ value, obj, key }: Raw): unknown[] | undefined => {
  const v = obj && key && key in obj ? obj[key] : value;
  if (v === undefined || v === null || v === '') return undefined;
  return Array.isArray(v) ? (v as unknown[]) : [v];
};
const toStrArray = (p: Raw) =>
  rawList(p)
    ?.map((x) => String(x))
    .filter((x) => x !== '');
const toIntArray = (p: Raw) => rawList(p)?.map((x) => Number(x));

export class TonKhoQueryDto {
  /** Tồn đến hết ngày (giờ VN), YYYY-MM-DD. Bỏ trống = hôm nay. */
  @IsOptional()
  @Matches(ISO_DATE, { message: 'Ngày không hợp lệ' })
  date?: string;

  @IsOptional()
  @Transform(toIntArray)
  @IsInt({ each: true })
  branchIds?: number[];

  /** products.parent_name */
  @IsOptional()
  @Transform(toStrArray)
  @IsString({ each: true })
  productTypes?: string[];

  /** products.middle_name */
  @IsOptional()
  @Transform(toStrArray)
  @IsString({ each: true })
  origins?: string[];

  /** products.child_name */
  @IsOptional()
  @Transform(toStrArray)
  @IsString({ each: true })
  categories?: string[];

  @IsOptional()
  @Transform(toStrArray)
  @IsString({ each: true })
  brands?: string[];

  @IsOptional()
  @Transform(toStrArray)
  @IsString({ each: true })
  productCodes?: string[];

  @IsOptional()
  @IsIn(PRODUCT_STATUSES)
  status?: ProductStatus;

  @IsOptional()
  @IsIn(['yes', 'no'])
  hasMisaCode?: 'yes' | 'no';

  @IsOptional()
  @IsIn(STOCK_STATES)
  stock?: StockState;
  @IsOptional()
  @IsIn(MISA_COMPARES)
  misa?: MisaCompare;
}
