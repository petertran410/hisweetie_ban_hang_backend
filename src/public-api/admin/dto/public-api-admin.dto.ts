import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreatePublicApiClientDto {
  @IsString() @MinLength(1) @MaxLength(120) name!: string;

  @IsOptional() @IsString() @MaxLength(1000) description?: string;

  /** Giây. Token phải đủ ngắn để tắt/xoay secret có hiệu lực sớm. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(300) @Max(86400)
  accessTokenTtl?: number;

  /** Kiểm tra theo danh mục ở service (trả danh sách scope sai). */
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true })
  scopes?: string[];

  /** Rỗng = mọi chi nhánh. */
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsInt({ each: true }) @Min(1, { each: true })
  allowedBranchIds?: number[];

  /** IP hoặc CIDR. Rỗng = mọi IP. */
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(50, { each: true })
  ipAllowlist?: string[];

  @IsOptional() @Type(() => Number) @IsInt() @Min(60) @Max(100000)
  rateLimitPerHour?: number;

  /** User POS đứng tên thao tác ghi. `null` = dùng user mặc định của hệ thống. */
  @IsOptional() @IsInt() @Min(1)
  actingUserId?: number | null;
}

export class UpdatePublicApiClientDto extends PartialType(CreatePublicApiClientDto) {}

export class PublicApiUsageQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @IsIn([1, 7, 30]) days = 7;
}

export class PublicApiLogsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;

  @IsOptional() @IsIn(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) method?: string;

  /** `2xx`, `4xx`, `5xx` hoặc mã cụ thể như `429`. */
  @IsOptional() @IsString() @MaxLength(3) status?: string;

  /** Đường dẫn chứa chuỗi này. */
  @IsOptional() @IsString() @MaxLength(200) path?: string;

  @IsOptional() @IsString() @MaxLength(64) requestId?: string;

  @IsOptional() @IsDateString() from?: string;

  @IsOptional() @IsDateString() to?: string;
}
