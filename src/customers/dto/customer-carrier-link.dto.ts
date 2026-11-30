import { IsBoolean, IsInt, IsOptional, Min } from 'class-validator';
import { Type } from 'class-transformer';

/** 1 chành gắn với khách; isDefault = chành mặc định ★ (gợi ý khi lập đơn / hoá đơn) */
export class CustomerCarrierLinkDto {
  @Type(() => Number)
  @IsInt({ message: 'Chành xe không hợp lệ' })
  @Min(1, { message: 'Chành xe không hợp lệ' })
  carrierId!: number;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}
