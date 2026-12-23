import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

import { SalesScopeQueryDto } from './sales-scope.dto';

// Trục thời gian của biểu đồ theo kỳ (field parameter auto_period).
export const ANALYTICS_AXES = ['month', 'day', 'weekday'] as const;
export type AnalyticsAxis = (typeof ANALYTICS_AXES)[number];

const toIntArray = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const arr: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string' || typeof value === 'number'
      ? String(value).split(',')
      : [];
  return arr.map((v) => Number(v)).filter((n) => Number.isInteger(n));
};

/** "a,b" | ["a","b"] → ["a","b"] (bỏ rỗng); không có giá trị → undefined. */
export const toStringArray = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const arr: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const out = arr
    .filter(
      (v): v is string | number =>
        typeof v === 'string' || typeof v === 'number',
    )
    .map((v) => String(v).trim())
    .filter(Boolean);
  return out.length ? out : undefined;
};

/** Chọn nhiều theo tên: giữ nguyên từng giá trị (không tách dấu phẩy — tên có thể chứa dấu phẩy). */
export const toNameList = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const arr: unknown[] = Array.isArray(value) ? value : [value];
  const out = arr
    .filter(
      (v): v is string | number =>
        typeof v === 'string' || typeof v === 'number',
    )
    .map((v) => String(v).trim())
    .filter(Boolean);
  return out.length ? out : undefined;
};

/** "true" / "1" / true → true; "false" / "0" → false; không có giá trị → undefined. */
export const toBool = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  return value === 'true' || value === '1' || value === 1;
};

/** Nhóm kênh bán (dim_sale_channel của Quản Trị). */
export const SALE_CHANNEL_GROUPS = [
  'Direct Selling',
  'Online',
  'Other',
] as const;
export type SaleChannelGroup = (typeof SALE_CHANNEL_GROUPS)[number];

export class AnalyticsBusinessQueryDto extends SalesScopeQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(2022)
  @Max(2100)
  year!: number;

  @IsOptional()
  @Transform(toIntArray)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(12, { each: true })
  months?: number[];

  @IsOptional()
  @IsIn(ANALYTICS_AXES)
  axis?: AnalyticsAxis;

  // Các bộ lọc dưới đây chọn 1 giá trị như slicer của Power BI.
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  saleTeamId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  customerGroupId?: number;

  @IsOptional()
  @IsString()
  productGroup?: string;

  @IsOptional()
  @IsString()
  visualProductGroup?: string;

  @IsOptional()
  @IsString()
  parentName?: string;

  @IsOptional()
  @IsString()
  region?: string;

  // ── Phạm vi của "sổ bán hàng" (baseCtes ledger) ──
  /** Chỉ tính các loại hàng (ngành hàng) này; bỏ trống = mọi loại hàng. */
  @IsOptional()
  @Transform(toStringArray)
  @IsString({ each: true })
  productTypes?: string[];

  /** Bỏ khách / nhân viên trong danh sách loại trừ nội bộ (mặc định: bỏ). */
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  excludeInternal?: boolean;

  /** Kênh bán: Direct Selling / Online / Other. */
  @IsOptional()
  @IsIn(SALE_CHANNEL_GROUPS)
  channel?: SaleChannelGroup;

  // ── Lọc sản phẩm chọn nhiều (lọc dòng hàng của sổ; số cấp hoá đơn như AOV / ARPC giữ nguyên) ──
  @IsOptional()
  @Transform(toNameList)
  @IsString({ each: true })
  brands?: string[];

  @IsOptional()
  @Transform(toNameList)
  @IsString({ each: true })
  categories?: string[];

  /** Nguồn gốc hàng hoá (products.middle_name — danh mục cấp 2). */
  @IsOptional()
  @Transform(toNameList)
  @IsString({ each: true })
  origins?: string[];

  /** Mã hàng. */
  @IsOptional()
  @Transform(toNameList)
  @IsString({ each: true })
  productCodes?: string[];
}

// ===== Cấu hình =====

export const PARENT_RULE_MATCH_TYPES = ['code', 'name_contains'] as const;

export class AnalyticsParentRuleDto {
  @IsIn(PARENT_RULE_MATCH_TYPES)
  matchType!: (typeof PARENT_RULE_MATCH_TYPES)[number];

  @IsString()
  @IsNotEmpty()
  pattern!: string;

  @IsString()
  @IsNotEmpty()
  parentName!: string;

  @Type(() => Number)
  @IsInt()
  priority!: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class AnalyticsParentRuleUpdateDto {
  @IsOptional()
  @IsIn(PARENT_RULE_MATCH_TYPES)
  matchType?: (typeof PARENT_RULE_MATCH_TYPES)[number];

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  pattern?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  parentName?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  priority?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class AnalyticsSaleTeamDto {
  @IsString()
  @IsNotEmpty()
  code!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsBoolean()
  isSale?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  sortOrder?: number;
}

export class AnalyticsSaleTeamUpdateDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsBoolean()
  isSale?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  sortOrder?: number;
}

export class AnalyticsTeamMemberDto {
  @Type(() => Number)
  @IsInt()
  userId!: number;

  @Type(() => Number)
  @IsInt()
  teamId!: number;
}

export class AnalyticsProductGroupDto {
  @IsString()
  @IsNotEmpty()
  productCode!: string;

  @IsString()
  @IsNotEmpty()
  groupName!: string;
}

export class AnalyticsProductGroupUpdateDto {
  @IsString()
  @IsNotEmpty()
  groupName!: string;
}

/** Nhóm hàng hiển thị (dim_product[visual_product_group]); "Khác" = không thuộc nhóm nào. */
export const ANALYTICS_VISUAL_GROUPS = [
  '1.Boduo',
  '2.Trong nước',
  '3.Nhập khẩu',
  '4.Lermao',
  '5.Phượng Hoàng',
  '6.Sữa tươi',
  '8.OEM - Khác',
  'Khác',
];

export class AnalyticsConfigListQueryDto {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class AnalyticsMemberUpdateDto {
  // null / bỏ trống = bỏ nhân viên khỏi team
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  teamId?: number | null;
}

export class AnalyticsPreviewParentQueryDto {
  @IsString()
  @IsNotEmpty()
  search!: string;
}

/**
 * Quy tắc nhóm hàng hiển thị (Cấu hình › Nhóm hàng hiển thị). Điều kiện để trống = không xét;
 * PATCH gửi lại đủ các trường như POST.
 */
export class AnalyticsVisualGroupRuleDto {
  @Type(() => Number)
  @IsInt()
  priority!: number;

  @IsOptional()
  @IsString()
  productCode?: string | null;

  @IsOptional()
  @IsString()
  productType?: string | null;

  @IsOptional()
  @IsString()
  origin?: string | null;

  @IsOptional()
  @IsString()
  brand?: string | null;

  @IsOptional()
  @IsString()
  category?: string | null;

  @IsOptional()
  @IsString()
  nameContains?: string | null;

  /** null = mọi báo cáo; 'sale' = Kinh Doanh, Định Kì…; 'purchasing' = Thu Mua, Chuyển Kho. */
  @IsOptional()
  @IsIn(['sale', 'purchasing'])
  reportScope?: 'sale' | 'purchasing' | null;

  @IsIn(ANALYTICS_VISUAL_GROUPS)
  visualGroup!: string;
}
