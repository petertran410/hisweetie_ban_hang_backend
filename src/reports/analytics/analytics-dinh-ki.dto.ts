import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

// DTO của báo cáo Phân tích › Hằng Tuần + cấu hình người bán Hằng Tuần (các trang Định Kì
// đã gộp vào Kinh Doanh › BC Định Kì).

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const toIntArray = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const arr: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string' || typeof value === 'number'
      ? String(value).split(',')
      : [];
  return arr.map((v) => Number(v)).filter((n) => Number.isInteger(n));
};

const toStringArray = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const arr: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split('|')
      : [];
  return arr.map((v) => String(v).trim()).filter((s) => s.length > 0);
};

/** Hằng Tuần: Năm (filter report) + slicer Tháng, Tuần, Nhóm Bán, Người Bán. */
export class HangTuanQueryDto {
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

  // Ngày thứ 2 đầu tuần, nối bằng "|".
  @IsOptional()
  @Transform(toStringArray)
  @Matches(ISO_DATE, { each: true })
  weeks?: string[];

  @IsOptional()
  @Transform(toIntArray)
  @IsInt({ each: true })
  saleTeamIds?: number[];

  // Tên nhóm "Người Bán", nối bằng "|".
  @IsOptional()
  @Transform(toStringArray)
  @IsString({ each: true })
  sellerGroups?: string[];
}

// ===== Cấu hình: người bán Hằng Tuần =====

export class DkWeeklySellerDto {
  @IsString()
  @IsNotEmpty()
  sellerGroup!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  sortOrder?: number;
}
