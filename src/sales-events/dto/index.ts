import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateSalesEventDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @IsInt()
  customerId!: number;

  @IsInt()
  branchId!: number;

  @IsArray()
  @ArrayMinSize(1)
  @IsInt({ each: true })
  transferIds!: number[];

  @IsOptional()
  @IsInt()
  bankAccountId?: number | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

export class UpdateSalesEventDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsInt()
  customerId?: number;

  @IsOptional()
  @IsInt()
  branchId?: number;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsInt({ each: true })
  transferIds?: number[];

  @IsOptional()
  @IsInt()
  bankAccountId?: number | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

export class ActiveSalesEventQueryDto {
  @Type(() => Number)
  @IsInt()
  customerId!: number;

  @Type(() => Number)
  @IsInt()
  branchId!: number;
}

export class TransferOptionsQueryDto {
  @Type(() => Number)
  @IsInt()
  branchId!: number;
}

export class SalesEventStockQueryDto {
  /** Đang sửa đơn này: bỏ phần đơn đang giữ (cũng dùng khi tạo HĐ từ đơn) */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  excludeOrderId?: number;

  /** Đang sửa hóa đơn này: bỏ SL cũ của chính nó */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  excludeInvoiceId?: number;
}
