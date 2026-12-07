import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** Bộ lọc trạng thái trên danh sách: Cần nhắc / Đã nhắc / Có đơn mở / Đối chứng (chỉ người xem tất cả) / Tất cả. */
export const LIST_FILTERS = [
  'due',
  'reminded',
  'open_order',
  'control',
  'all',
] as const;
export type ListFilter = (typeof LIST_FILTERS)[number];

/**
 * Sắp xếp danh sách: late = trễ nhất so với lượng hàng (mặc định), run_out = đã hết hàng lâu nhất, consumption =
 * tiêu thụ nhiều tiền hàng / ngày nhất, items = nhiều món cần nhắc nhất, last_purchase = lâu chưa mua nhất.
 */
export const LIST_SORTS = [
  'late',
  'run_out',
  'consumption',
  'items',
  'last_purchase',
] as const;
export type ListSort = (typeof LIST_SORTS)[number];

export class ReorderListQueryDto {
  @IsOptional()
  @IsIn(LIST_FILTERS)
  status?: ListFilter;

  @IsOptional()
  @IsIn(LIST_SORTS)
  sort?: ListSort;

  /** Sale phụ trách (chỉ người xem tất cả); 0 = khách chưa có Sale phụ trách. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  salePicId?: number;

  /** Chi nhánh của khách. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  branchId?: number;

  /** Nhóm khách hàng (khách thuộc nhóm này). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  customerGroupId?: number;

  /** Mã / tên / SĐT khách. */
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
  @Min(1)
  @Max(200)
  pageSize?: number;
}

export class ReorderMetricsQueryDto {
  @IsISO8601()
  from: string;

  @IsISO8601()
  to: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  salePicId?: number;
}

export const REMINDER_CHANNELS = ['pos_chat', 'salo', 'manual'] as const;
export type ReminderChannel = (typeof REMINDER_CHANNELS)[number];

export class MarkRemindedDto {
  @IsIn(REMINDER_CHANNELS)
  channel: ReminderChannel;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  pagePid?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[a-z]{2,4}[A-Za-z0-9_-]{3,64}$/)
  tid?: string;
}

export class BackfillQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(180)
  days: number;
}
