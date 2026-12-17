import { Type } from 'class-transformer';
import {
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

  /** Phiếu chuyển cấp hàng; cần ít nhất 1 phiếu chuyển hoặc 1 hóa đơn */
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  transferIds?: number[];

  /** Hóa đơn cấp hàng (chưa hủy) */
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  invoiceIds?: number[];

  /** TK QR nhập tay (dùng khi không chọn bankAccountId) */
  @IsOptional()
  @IsString()
  @MaxLength(50)
  qrBankCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  qrBankName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  qrAccountNumber?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  qrAccountHolder?: string | null;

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
  @IsInt({ each: true })
  transferIds?: number[];

  /** Hóa đơn cấp hàng (chưa hủy) */
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  invoiceIds?: number[];

  /** TK QR nhập tay (dùng khi không chọn bankAccountId) */
  @IsOptional()
  @IsString()
  @MaxLength(50)
  qrBankCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  qrBankName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  qrAccountNumber?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  qrAccountHolder?: string | null;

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

export class InvoiceOptionsQueryDto {
  /** Mã hóa đơn (tìm gần đúng) */
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  search!: string;
}
