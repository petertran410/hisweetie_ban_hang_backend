import { PartialType, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Max,
  MaxLength,
  Min,
  Matches,
} from 'class-validator';

export class RegisterWebhookDto {
  /** Resource cần theo dõi, vd `invoices` (client phải có `<resource>:read`). */
  @IsString()
  @MaxLength(50)
  resource!: string;

  /** Bắt buộc HTTPS: payload chứa dữ liệu khách hàng và đơn hàng. */
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(2000)
  url!: string;

  /**
   * Lọc sự kiện: `<resource>.created`, `<resource>.updated`. Bỏ trống = tất cả.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @Matches(/^[a-z-]+\.(created|updated)$/, { each: true })
  events?: string[];

  /**
   * Khóa ký HMAC tự đặt (16–255 ký tự). Bỏ trống → máy chủ sinh `whsec_…` và
   * trả về MỘT lần trong phản hồi.
   */
  @IsOptional()
  @IsString()
  @Length(16, 255)
  secret?: string;

  @IsOptional() @IsString() @MaxLength(500) description?: string;

  @IsOptional()
  // Đọc giá trị gốc: implicit conversion biến chuỗi "false" thành true.
  @Transform(({ obj }) => obj.isActive === true || obj.isActive === 'true')
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateWebhookDto extends PartialType(
  PickType(RegisterWebhookDto, ['url', 'events', 'description', 'isActive'] as const),
) {}

export class WebhookDeliveriesQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;

  /** Lấy các lần gửi có id nhỏ hơn giá trị này (phân trang lùi theo thời gian). */
  @IsOptional() @IsString() @Matches(/^\d+$/) before?: string;
}
