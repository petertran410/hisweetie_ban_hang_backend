import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

/** Kênh giao ghi trên hoá đơn: tận nơi / tới chành / chưa ghi. */
export const DELIVERY_MODES = ['direct', 'carrier', 'none'] as const;
export type DeliveryModeFilter = (typeof DELIVERY_MODES)[number];

export class KhoVanQueryDto {
  /** Ngày đầu (giờ VN), YYYY-MM-DD */
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from: string;

  /** Ngày cuối (giờ VN, gồm cả ngày này), YYYY-MM-DD */
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to: string;

  /** Chi nhánh của hoá đơn / phiếu (trong các chi nhánh người xem có quyền). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId?: number;

  @IsOptional()
  @IsIn(DELIVERY_MODES)
  mode?: DeliveryModeFilter;
}

/**
 * Danh sách hoá đơn của một mục "Cần xử lý": on_truck = đã lên xe quá 24 giờ chưa có phiếu giao; package_mismatch
 * = số kiện loading khác phiếu giao; direct_no_loading = giao tận nơi không có loading; loading_before_dong =
 * loading lập trước phiếu đóng; amended = hoá đơn sửa (HDxxx.01); no_dong = chưa được kiểm (không có phiếu đóng).
 */
export const ISSUE_TYPES = [
  'on_truck',
  'package_mismatch',
  'direct_no_loading',
  'loading_before_dong',
  'amended',
  'no_dong',
] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];

export class KhoVanIssueQueryDto extends KhoVanQueryDto {
  @IsIn(ISSUE_TYPES)
  type: IssueType;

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
