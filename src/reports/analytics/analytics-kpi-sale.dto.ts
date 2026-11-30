import { PartialType } from '@nestjs/mapped-types';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

// Query & body cho Phân tích › KPI Sale (route reports/analytics/kpi-sale).

const toIntArray = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const arr: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string' || typeof value === 'number'
      ? String(value).split(',')
      : [];
  return arr.map((v) => Number(v)).filter((n) => Number.isInteger(n));
};

/** "a,b" hoặc ?x=a&x=b → ['a','b'] (bỏ phần tử rỗng). */
const toStrArray = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const arr: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return arr
    .filter((v): v is string | number =>
      ['string', 'number'].includes(typeof v),
    )
    .map((v) => String(v).trim())
    .filter((v) => v.length > 0);
};

/** "a|b" → ['a','b'] — chuỗi người dùng tự điền có thể chứa dấu phẩy. */
const toTextArray = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const arr: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split('|')
      : [];
  return arr
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Bộ lọc chung: Năm (dim_month[year]), Tháng (dim_month[vie_month]), Nhân viên (dim_user). */
export class KpiSaleQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(2024)
  @Max(2100)
  year!: number;

  @IsOptional()
  @Transform(toIntArray)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(12, { each: true })
  months?: number[];

  /** Mã nhân viên (phần trước @ của email) — dim_user[user_key]. */
  @IsOptional()
  @Transform(toStrArray)
  @IsString({ each: true })
  users?: string[];
}

/** Trang Theo Ngày: thêm Ngày mua, Người bán, Nhóm hàng, Mã hoá đơn, phân trang bảng chi tiết. */
export class KpiSaleDailyQueryDto extends KpiSaleQueryDto {
  @IsOptional()
  @Matches(ISO_DATE)
  from?: string;

  @IsOptional()
  @Matches(ISO_DATE)
  to?: string;

  /** users.id của người bán (invoice[sold_by_name]). 0 = không có người bán. */
  @IsOptional()
  @Transform(toIntArray)
  @IsInt({ each: true })
  sellers?: number[];

  @IsOptional()
  @Transform(toStrArray)
  @IsString({ each: true })
  groups?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(60)
  invoiceCode?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(10)
  @Max(500)
  pageSize?: number;
}

/** Trang Lên Đơn Hộ: thêm Người PIC (dim_customers[sale_pic]). */
export class KpiSaleOrderQueryDto extends KpiSaleQueryDto {
  /** Tên nhóm sale_pic; "__none__" = khách không thuộc nhóm sale nào. */
  @IsOptional()
  @Transform(toStrArray)
  @IsString({ each: true })
  salePics?: string[];

  /** Bảng khách: tìm theo mã / tên khách, phân trang. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(10)
  @Max(500)
  pageSize?: number;
}

// ===== Cấu hình =====

export class KpiConfigListQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  year?: number;
}

export class KpiRevenueTargetDto {
  @Type(() => Number)
  @IsInt()
  @Min(2024)
  @Max(2100)
  year!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  saleCode!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  kpiValue!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  basicSalary?: number;
}

export class KpiProductTargetDto {
  @Type(() => Number)
  @IsInt()
  @Min(2024)
  @Max(2100)
  year!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  saleCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  productGroup!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  kpiValue!: number;
}

export class KpiIncomeRuleDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  saleCode!: string;

  @IsArray()
  @IsString({ each: true })
  customerTypes!: string[];

  @IsArray()
  @IsString({ each: true })
  productTypes!: string[];

  @IsArray()
  @IsString({ each: true })
  productGroups!: string[];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class KpiProductMapDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  fromCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  toCode!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class KpiRevenueTargetUpdateDto extends PartialType(
  KpiRevenueTargetDto,
) {}
export class KpiProductTargetUpdateDto extends PartialType(
  KpiProductTargetDto,
) {}
export class KpiIncomeRuleUpdateDto extends PartialType(KpiIncomeRuleDto) {}
export class KpiProductMapUpdateDto extends PartialType(KpiProductMapDto) {}

// ── Quy tắc tính KPI ────────────────────────────────────────────────────────
/** Dòng KPI: tên hiển thị + nhân viên gắn chỉ tiêu. */
export class KpiUnitDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsInt()
  userId!: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class KpiUnitUpdateDto extends PartialType(KpiUnitDto) {}

export class KpiUnitOrderDto {
  @IsArray()
  @IsInt({ each: true })
  ids!: number[];
}

/** Điều kiện của dòng KPI: các ô phải cùng đúng, ô trống = không xét. */
export class KpiRuleDto {
  @IsInt()
  unitId!: number;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  sellerIds?: number[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  salePicIds?: number[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  customerGroupIds?: number[];

  /** Chuỗi trong tên nhóm khách (nguyên cụm). */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  groupNameContains?: string[];

  /** Chuỗi trong tên khách (nguyên cụm, vd A2). */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  nameContains?: string[];

  @IsOptional()
  @Matches(ISO_DATE)
  validFrom?: string | null;

  @IsOptional()
  @Matches(ISO_DATE)
  validTo?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class KpiRuleUpdateDto extends PartialType(KpiRuleDto) {}

export class KpiMonthDto {
  @Type(() => Number)
  @IsInt()
  @Min(2026)
  @Max(2100)
  year!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;
}

export class KpiTargetYearDto {
  @Type(() => Number)
  @IsInt()
  @Min(2026)
  @Max(2100)
  year!: number;
}

/** Một ô chỉ tiêu: productGroup trống = KPI doanh số. */
export class KpiTargetValueDto {
  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  productGroup?: string | null;

  @IsNumber()
  @Min(0)
  kpiValue!: number;
}

export class KpiUnitTargetsDto extends KpiTargetYearDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => KpiTargetValueDto)
  values!: KpiTargetValueDto[];
}

/** "Xem thử": số ngăn bằng dấu phẩy, chuỗi ngăn bằng "|"; đếm hoá đơn của tháng year/month. */
export class KpiRulePreviewQueryDto extends KpiMonthDto {
  @IsOptional()
  @Transform(toIntArray)
  @IsInt({ each: true })
  sellerIds?: number[];

  @IsOptional()
  @Matches(ISO_DATE)
  validFrom?: string;

  @IsOptional()
  @Matches(ISO_DATE)
  validTo?: string;

  @IsOptional()
  @Transform(toIntArray)
  @IsInt({ each: true })
  salePicIds?: number[];

  @IsOptional()
  @Transform(toIntArray)
  @IsInt({ each: true })
  customerGroupIds?: number[];

  @IsOptional()
  @Transform(toTextArray)
  @IsString({ each: true })
  groupNameContains?: string[];

  @IsOptional()
  @Transform(toTextArray)
  @IsString({ each: true })
  nameContains?: string[];
}
