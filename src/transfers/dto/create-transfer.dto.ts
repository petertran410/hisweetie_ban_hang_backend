import {
  IsInt,
  IsString,
  IsOptional,
  IsArray,
  ValidateNested,
  IsNumber,
  IsBoolean,
  IsDateString,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class TransferDetailDto {
  @IsString()
  productCode: string;

  @IsInt()
  productId: number;

  @IsNumber()
  sendQuantity: number;

  @IsNumber()
  @IsOptional()
  receivedQuantity?: number;

  // Client được bỏ trống → service điền giá vốn tại chi nhánh chuyển
  // (fillMissingPrices) trước khi dùng, nên phía sau luôn là number.
  @IsNumber()
  @IsOptional()
  price: number;

  // Phần hàng bục rách / cận date / KM nằm TRONG sendQuantity /
  // receivedQuantity (phần còn lại là hàng thường). Bỏ trống cả 6 khi sửa →
  // giữ phân loại của dòng hiện có.
  @IsOptional()
  @IsNumber()
  @Min(0)
  damagedQuantity?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  nearExpiryQuantity?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  promoQuantity?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  damagedReceived?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  nearExpiryReceived?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  promoReceived?: number;

  // Lô NSX của phần cận date (null = chưa xác định NSX).
  @IsOptional()
  @IsDateString()
  soldExpiryDate?: string | null;
}

export class CreateTransferDto {
  @IsInt()
  fromBranchId: number;

  @IsInt()
  toBranchId: number;

  @IsBoolean()
  @IsOptional()
  isDraft?: boolean;

  @IsString()
  @IsOptional()
  code?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  destination_description?: string;

  @IsInt()
  @IsOptional()
  status?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TransferDetailDto)
  transferDetails: TransferDetailDto[];
}
