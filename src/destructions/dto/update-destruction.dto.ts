import {
  IsOptional,
  IsInt,
  IsString,
  IsArray,
  ValidateNested,
  IsNumber,
  IsDateString,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

class UpdateDestructionDetailDto {
  @IsInt()
  productId: number;

  @IsString()
  productName: string;

  @IsString()
  productCode: string;

  @IsNumber()
  quantity: number;

  // Bỏ trống khi user thiếu quyền xem giá vốn → service tự lấy giá vốn.
  @IsOptional()
  @IsNumber()
  price?: number;

  // Phần hàng bục rách / cận date nằm TRONG quantity (còn lại là hàng thường).
  @IsOptional()
  @IsNumber()
  @Min(0)
  damagedQuantity?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  nearExpiryQuantity?: number;

  // Lô NSX của phần cận date (null = chưa xác định NSX).
  @IsOptional()
  @IsDateString()
  soldExpiryDate?: string | null;
}

export class UpdateDestructionDto {
  @IsOptional()
  @IsInt()
  branchId?: number;

  @IsOptional()
  @IsString()
  note?: string;

  @IsOptional()
  @IsInt()
  status?: number;

  @IsOptional()
  @IsInt()
  createdById?: number;

  @IsOptional()
  @IsString()
  destructionDate?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateDestructionDetailDto)
  destructionDetails?: UpdateDestructionDetailDto[];

  @IsOptional()
  isDraft?: boolean;
}
