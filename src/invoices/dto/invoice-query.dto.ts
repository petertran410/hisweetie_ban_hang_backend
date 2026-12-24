import {
  IsOptional,
  IsInt,
  IsString,
  IsDateString,
  IsArray,
  IsIn,
  IsBoolean,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';

export class InvoiceQueryDto {
  @IsOptional()
  @IsInt()
  @Type(() => Number)
  page?: number;

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  pageSize?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  currentItem?: number;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsArray()
  @Transform(({ value }) => {
    if (typeof value === 'string') return value.split(',').map(Number);
    if (Array.isArray(value)) return value.map(Number);
    return value;
  })
  customerIds?: number[];

  @IsOptional()
  @IsArray()
  @Transform(({ value }) => {
    if (typeof value === 'string')
      return value.split(',').map(Number).filter(Boolean);
    if (Array.isArray(value)) return value.map(Number);
    return value;
  })
  customerGroupIds?: number[];

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  branchId?: number;

  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map(Number)
      : typeof value === 'string'
        ? value.split(',').map(Number).filter(Boolean)
        : [],
  )
  @IsArray()
  @IsInt({ each: true })
  branchIds?: number[];

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  parentCustomerId?: number;

  @IsOptional()
  @Transform(({ value }) => {
    if (Array.isArray(value)) return value.map(Number);
    if (typeof value === 'string') return value.split(',').map(Number);
    if (typeof value === 'number') return [value];
    return value;
  })
  @IsArray()
  @IsInt({ each: true })
  statusIds?: number[];

  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;

  @IsOptional()
  @IsString()
  @IsIn(['none', 'pending', 'delivered'])
  deliveryStatus?: 'none' | 'pending' | 'delivered';

  @IsOptional()
  @IsString()
  paymentMethod?: string;

  @IsOptional()
  @IsArray()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.split(',').map(Number) : value,
  )
  bankAccountIds?: number[];

  @IsOptional()
  @IsDateString()
  fromPurchaseDate?: string;

  @IsOptional()
  @IsDateString()
  toPurchaseDate?: string;

  @IsOptional()
  @IsDateString()
  fromCreatedDate?: string;

  @IsOptional()
  @IsDateString()
  toCreatedDate?: string;

  @IsOptional()
  @IsDateString()
  fromUpdatedDate?: string;

  @IsOptional()
  @IsDateString()
  toUpdatedDate?: string;

  /** Lọc theo thời gian hóa đơn được đẩy lên Misa (misaSyncedAt) */
  @IsOptional()
  @IsDateString()
  fromMisaSyncedDate?: string;

  @IsOptional()
  @IsDateString()
  toMisaSyncedDate?: string;

  @IsOptional()
  @IsString()
  invoiceCodeSearch?: string;

  @IsOptional()
  @IsString()
  productSearch?: string;

  @IsOptional()
  @IsString()
  customerSearch?: string;

  @IsOptional()
  @IsString()
  @IsIn([
    'purchaseDate',
    'createdAt',
    'updatedAt',
    'grandTotal',
    'paidAmount',
    'returnOrderAmount',
    'cashRefundAmount',
    'debtOffsetAmount',
    'remainingAmount',
  ])
  orderBy?: string;

  @IsOptional()
  @IsString()
  @IsIn(['asc', 'desc'])
  orderDirection?: string;

  @IsOptional()
  @IsString()
  deliveryCodeSearch?: string;

  @IsOptional()
  @IsString()
  orderCodeSearch?: string;

  @IsOptional()
  @IsString()
  descriptionSearch?: string;

  @IsOptional()
  @IsString()
  productNoteSearch?: string;

  @IsOptional()
  @IsString()
  columns?: string;

  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map(Number)
      : typeof value === 'string'
        ? value.split(',').map(Number).filter(Boolean)
        : value !== undefined
          ? [Number(value)]
          : undefined,
  )
  @IsArray()
  @IsInt({ each: true })
  createdByIds?: number[];

  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map(Number)
      : typeof value === 'string'
        ? value.split(',').map(Number).filter(Boolean)
        : value !== undefined
          ? [Number(value)]
          : undefined,
  )
  @IsArray()
  @IsInt({ each: true })
  soldByIds?: number[];

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  saleChannelId?: number;

  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value
      : typeof value === 'string'
        ? value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : value,
  )
  @IsArray()
  @IsIn(['PENDING', 'SYNCED', 'FAILED', 'SKIP'], { each: true })
  misaSyncStatus?: ('PENDING' | 'SYNCED' | 'FAILED' | 'SKIP')[];

  // Lọc theo Misa của hóa đơn (1 | 2): đã đẩy thì theo nơi đã đẩy, chưa đẩy thì theo sản phẩm
  @IsOptional()
  @Type(() => Number)
  @IsIn([1, 2])
  misaCompany?: 1 | 2;

  // Lọc theo nhân viên phụ trách (Misa) — khớp customer.misaEmployeeCode
  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value
      : typeof value === 'string'
        ? value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : value,
  )
  @IsArray()
  @IsString({ each: true })
  misaEmployeeCodes?: string[];

  // Lọc theo trạng thái mã số thuế của khách hàng:
  // 'empty' = trống cả taxCode lẫn identificationNumber,
  // 'filled' = có ít nhất một trong hai.
  @IsOptional()
  @IsString()
  @IsIn(['empty', 'filled'])
  taxCodeStatus?: 'empty' | 'filled';

  // Chỉ lấy hóa đơn có cảnh báo lệch giá bảng giá 2/3:
  // hóa đơn chưa hủy, dùng bảng giá 2 hoặc 3, và có ít nhất 1 dòng sản phẩm
  // bán thực (price - discount) thấp hơn giá niêm yết trong chính bảng giá đó.
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  priceWarning?: boolean;

  // Chỉ lấy hóa đơn lệch số lượng so với đơn đặt hàng (đơn tách giao: so với SL còn lại).
  // Bật cùng priceWarning → hóa đơn có cả hai cảnh báo.
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  quantityWarning?: boolean;

  // Cùng điều kiện với biểu tượng cảnh báo: lệch giá hoặc lệch số lượng.
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  hasWarning?: boolean;

  // Hóa đơn đã hủy vẫn còn phiếu giao hàng chưa được chuyển sang
  // hóa đơn kế tiếp cùng gốc (.xx). Không xét đóng hàng hay loading.
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  orphanedPacking?: boolean;

  // Chỉ lấy hóa đơn có ít nhất một sản phẩm hàng lạnh (Product.cargoType=COLD).
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  hasColdItems?: boolean;

  // Chỉ lấy hóa đơn có phí ship (shippingFee > 0).
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  hasShippingFee?: boolean;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  includeStatusCounts?: boolean;
}
