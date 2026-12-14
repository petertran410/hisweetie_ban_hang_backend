import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const SALO_APPS = ['salo-rs', 'salo', 'salo2'] as const;

/** Salo báo tài khoản Zalo đang đăng nhập (đã kết nối POS). Mã máy lấy từ header X-Device-Id. */
export class ReportSaloLinkDto {
  /** userId Zalo (chỉ số). */
  @IsString()
  @Matches(/^\d{1,32}$/)
  zaloUserId: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  zaloName?: string;

  @IsIn(SALO_APPS)
  app: (typeof SALO_APPS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(40)
  appVersion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  os?: string;
}

export class SaloLinksQueryDto {
  /** Tên / email người dùng POS, tên / ID Zalo. */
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
