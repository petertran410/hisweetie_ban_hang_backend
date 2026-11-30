import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const CARRIER_TYPES = [
  'xe_tai',
  'xe_khach',
  'xe_dong',
  'xe_mat',
] as const;

const FEE_MAX = 100_000_000;

/** Thêm / sửa chành xe: các trường bắt buộc theo yêu cầu nghiệp vụ; mã để trống thì tự sinh. */
export class CarrierDto {
  @IsOptional()
  @IsString()
  @MaxLength(30)
  @Matches(/^[A-Za-z0-9_.-]*$/, {
    message: 'Mã chành xe chỉ gồm chữ, số, dấu chấm, gạch ngang, gạch dưới',
  })
  code?: string;

  /** Chi nhánh POS (Kho Sài Gòn / Kho Hà Nội…) */
  @Type(() => Number)
  @IsInt({ message: 'Chọn chi nhánh' })
  branchId!: number;

  @IsIn(CARRIER_TYPES, { message: 'Chọn loại chành' })
  type!: (typeof CARRIER_TYPES)[number];

  @IsString()
  @IsNotEmpty({ message: 'Nhập khu vực đến' })
  @MaxLength(255)
  destinationArea!: string;

  @IsString()
  @IsNotEmpty({ message: 'Nhập tên chành' })
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  yard?: string;

  @IsString()
  @IsNotEmpty({ message: 'Nhập địa chỉ nhận hàng' })
  @MaxLength(500)
  pickupAddress!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  destinationAddress?: string;

  @IsString()
  @IsNotEmpty({ message: 'Nhập SĐT chành' })
  @MaxLength(100)
  phone!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  cutoff?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(FEE_MAX)
  feeBanTai?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(FEE_MAX)
  feeTaiNho?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(FEE_MAX)
  feeTaiLon?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(FEE_MAX)
  feeXeMay?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class CarrierQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  branchId?: number;

  @IsOptional()
  @IsIn([...CARRIER_TYPES, 'none'])
  type?: string;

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
