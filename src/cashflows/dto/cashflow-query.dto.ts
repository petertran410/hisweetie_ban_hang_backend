import {
  IsOptional,
  IsInt,
  IsString,
  IsDateString,
  IsBoolean,
  IsArray,
  IsNumber,
  Min,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';

export class CashFlowQueryDto {
  @IsOptional()
  @IsArray()
  @Transform(({ value }) => {
    if (value === undefined || value === null) return value;
    const arr = Array.isArray(value) ? value : String(value).split(',');
    return arr.map(Number);
  })
  branchIds?: number[];

  @IsOptional()
  @IsArray()
  @Transform(({ value }) => {
    if (value === undefined || value === null) return value;
    return Array.isArray(value) ? value : String(value).split(',');
  })
  code?: string[];

  @IsOptional()
  @IsArray()
  @Transform(({ value }) => {
    if (value === undefined || value === null) return value;
    const arr = Array.isArray(value) ? value : String(value).split(',');
    return arr.map(Number);
  })
  userIds?: number[];

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  accountId?: number;

  @IsOptional()
  @IsArray()
  @Transform(({ value }) => {
    if (value === undefined || value === null) return value;
    const arr = Array.isArray(value) ? value : String(value).split(',');
    return arr.map(Number);
  })
  accountIds?: number[];

  @IsOptional()
  @IsString()
  partnerType?: string;

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  partnerId?: number;

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  invoiceId?: number;

  @IsOptional()
  @IsArray()
  @Transform(({ value }) => {
    if (value === undefined || value === null) return value;
    return Array.isArray(value) ? value : String(value).split(',');
  })
  method?: string[];

  @IsOptional()
  @IsArray()
  @Transform(({ value }) => {
    if (value === undefined || value === null) return value;
    const arr = Array.isArray(value) ? value : String(value).split(',');
    return arr.map(Number);
  })
  cashFlowGroupId?: number[];

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  usedForFinancialReporting?: number;

  @IsOptional()
  @IsString()
  partnerName?: string;

  @IsOptional()
  @IsString()
  contactNumber?: string;

  @IsOptional()
  @Transform(({ value, obj }) => {
    const raw = obj?.isReceipt;
    if (raw === 'true' || raw === true) return true;
    if (raw === 'false' || raw === false) return false;
    return value;
  })
  @IsBoolean()
  isReceipt?: boolean;

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  /** Số tiền (VND, cột `amount`) từ — tính cả mốc. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minAmount?: number;

  /** Số tiền (VND, cột `amount`) đến — tính cả mốc. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxAmount?: number;

  /**
   * Lọc theo ô "Thông tin xuất hóa đơn" của người nộp/nhận: true = có thông
   * tin, false = không có (gồm cả phiếu không gắn khách / NCC).
   * Đọc giá trị thô như `isReceipt`: enableImplicitConversion đã biến chuỗi
   * "false" thành `true` (Boolean("false")) trước khi tới đây.
   */
  @IsOptional()
  @Transform(({ value, obj }) => {
    const raw = obj?.hasInvoiceInfo;
    if (raw === 'true' || raw === true) return true;
    if (raw === 'false' || raw === false) return false;
    return value;
  })
  @IsBoolean()
  hasInvoiceInfo?: boolean;

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  status?: number;

  @IsOptional()
  @IsArray()
  @Transform(({ value }) => {
    if (value === undefined || value === null) return value;
    const arr = Array.isArray(value) ? value : String(value).split(',');
    return arr.map(Number);
  })
  ids?: number[];

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  pageSize?: number;

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  currentItem?: number;

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  limit?: number;

  @IsOptional()
  @IsString()
  sortOrder?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  includeSummary?: boolean;

  /** Kèm mã chứng từ liên quan (HĐ, đơn hàng, PN, PDN, phiếu SX) cho từng phiếu trong trang. */
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  includeRelatedCodes?: boolean;
}
