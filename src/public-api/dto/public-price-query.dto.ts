import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

/**
 * `GET /prices` — giá bán đã áp bảng giá cho từng sản phẩm, đúng như màn bán
 * hàng POS chọn (bảng giá ưu tiên cao nhất mà chi nhánh/khách/người dùng được
 * dùng; không có thì giá gốc `basePrice`).
 */
export class PublicPriceQueryDto {
  /** Danh sách id sản phẩm, phân tách dấu phẩy. Cùng `productCodes` tối đa 100. */
  @IsOptional()
  @IsString()
  productIds?: string;

  @IsOptional()
  @IsString()
  productCodes?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  customerId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  customerCode?: string;

  /** Chỉ lấy giá trong bảng giá này (không có SP thì về giá gốc), như POS khi chọn tay. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  priceBookId?: number;
}
