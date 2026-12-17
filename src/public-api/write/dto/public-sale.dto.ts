import { OmitType, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PublicAddressDto } from './public-customer.dto';

const MONEY = { allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 };

/**
 * 1 dòng hàng. Sản phẩm theo `productId` HOẶC `productCode`. Số lượng theo đơn
 * vị cơ bản của sản phẩm. Thành tiền = (price − discount) × quantity − price ×
 * quantity × discountRatio / 100 (giống POS), máy chủ tự tính.
 */
export class PublicSaleLineDto {
  @IsOptional() @IsInt() @Min(1) productId?: number;
  @IsOptional() @IsString() @MaxLength(50) productCode?: string;

  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 3 })
  @IsPositive()
  quantity!: number;

  /** Đơn giá đã gồm GTGT. Bỏ trống → giá theo bảng giá (như `GET /prices`). */
  @IsOptional() @IsNumber(MONEY) @Min(0) price?: number;
  /** Giảm giá trên 1 đơn vị (tiền). */
  @IsOptional() @IsNumber(MONEY) @Min(0) discount?: number;
  /** Giảm giá % trên dòng. */
  @IsOptional() @IsNumber(MONEY) @Min(0) @Max(100) discountRatio?: number;
  /** % GTGT của dòng (chỉ ghi nhận, giá đã gồm thuế). */
  @IsOptional() @IsIn([0, 5]) lineVatRate?: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

/**
 * Khách chưa có mã trong POS: tìm theo số điện thoại (chuẩn hóa), không có thì
 * tạo mới. Trùng nhiều khách → lỗi `customer_ambiguous` kèm danh sách mã.
 */
export class PublicSaleCustomerDto {
  @IsString() @IsNotEmpty() @MaxLength(255) name!: string;
  @IsString() @IsNotEmpty() @MaxLength(30) phone!: string;
  @IsOptional() @IsEmail() email?: string;

  /** Chỉ dùng khi phải tạo khách mới. */
  @IsOptional()
  @ValidateNested()
  @Type(() => PublicAddressDto)
  address?: PublicAddressDto;
}

export class PublicDeliveryDto {
  @IsString() @IsNotEmpty() @MaxLength(255) receiver!: string;
  @IsString() @IsNotEmpty() @MaxLength(30) contactNumber!: string;
  @IsString() @IsNotEmpty() @MaxLength(500) address!: string;
  @IsOptional() @IsString() @MaxLength(255) locationName?: string;
  @IsOptional() @IsString() @MaxLength(255) wardName?: string;
  @IsOptional() @IsNumber() @Min(0) weight?: number;
  @IsOptional() @IsString() @MaxLength(10) weightUnit?: string;
  @IsOptional() @IsNumber() @Min(0) length?: number;
  @IsOptional() @IsNumber() @Min(0) width?: number;
  @IsOptional() @IsNumber() @Min(0) height?: number;
  @IsOptional() @IsString() @MaxLength(1000) noteForDriver?: string;
}

export class PublicPaymentItemDto {
  @IsIn(['cash', 'transfer'])
  method!: 'cash' | 'transfer';

  @IsNumber(MONEY)
  @IsPositive()
  amount!: number;

  /** Bắt buộc khi `transfer`: id tài khoản ngân hàng (`GET /bank-accounts`). */
  @IsOptional() @IsInt() @Min(1) accountId?: number;
}

class PublicSaleBaseDto {
  /** Chi nhánh theo id hoặc mã. Client chỉ được 1 chi nhánh thì có thể bỏ trống. */
  @IsOptional() @IsInt() @Min(1) branchId?: number;
  @IsOptional() @IsString() @MaxLength(50) branchCode?: string;

  /** Khách theo id, mã, hoặc `customer` (tìm theo SĐT / tạo mới). */
  @IsOptional() @IsInt() @Min(1) customerId?: number;
  @IsOptional() @IsString() @MaxLength(50) customerCode?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => PublicSaleCustomerDto)
  customer?: PublicSaleCustomerDto;

  /** Bảng giá: bỏ trống = tự chọn như POS; 0 = bảng giá chung (giá gốc). */
  @IsOptional() @IsInt() @Min(0) priceBookId?: number;
  @IsOptional() @IsInt() @Min(1) saleChannelId?: number;

  /** Giảm giá cả phiếu: tiền (`discount`) hoặc % (`discountRatio`, ưu tiên nếu > 0). */
  @IsOptional() @IsNumber(MONEY) @Min(0) discount?: number;
  @IsOptional() @IsNumber(MONEY) @Min(0) @Max(100) discountRatio?: number;
  /** Phí giao hàng thu của khách. */
  @IsOptional() @IsNumber(MONEY) @Min(0) shippingFee?: number;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PublicSaleLineDto)
  items!: PublicSaleLineDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => PublicDeliveryDto)
  delivery?: PublicDeliveryDto;
}

export class PublicCreateOrderDto extends PublicSaleBaseDto {
  @IsOptional() @IsDateString() orderDate?: string;

  /** Trạng thái ban đầu: phiếu tạm (mặc định) hoặc đã xác nhận. */
  @IsOptional()
  @IsIn(['pending', 'confirmed'])
  orderStatus?: 'pending' | 'confirmed';
}

/** Sửa đơn: gửi `items` là THAY TOÀN BỘ dòng hàng. Không đổi chi nhánh/khách. */
export class PublicUpdateOrderDto extends PartialType(
  OmitType(PublicCreateOrderDto, [
    'branchId',
    'branchCode',
    'customerId',
    'customerCode',
    'customer',
  ] as const),
) {}

export class PublicCreateInvoiceDto extends PublicSaleBaseDto {
  @IsOptional() @IsDateString() purchaseDate?: string;
  /** Thu hộ COD qua đơn vị vận chuyển. */
  @IsOptional() @IsBoolean() usingCod?: boolean;

  /** Tiền khách trả ngay khi lập hóa đơn (tạo phiếu thu). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => PublicPaymentItemDto)
  payments?: PublicPaymentItemDto[];
}

/** Sửa hóa đơn: `items` thay toàn bộ dòng hàng. Thu thêm tiền qua `/invoices/{id}/payments`. */
export class PublicUpdateInvoiceDto extends PartialType(
  OmitType(PublicCreateInvoiceDto, [
    'branchId',
    'branchCode',
    'customerId',
    'customerCode',
    'customer',
    'payments',
  ] as const),
) {}

export class PublicCancelDto {
  /** true → hủy luôn phiếu thu/dòng tiền đã ghi. Mặc định giữ tiền đã thu. */
  @IsOptional() @IsBoolean() cancelPayments?: boolean;
}

export class PublicCreatePaymentDto extends PublicPaymentItemDto {
  @IsOptional() @IsDateString() paymentDate?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

/**
 * Đơn vị vận chuyển cập nhật hóa đơn. `status` theo trạng thái POS:
 * packed (Đóng hàng), loading (Lấy hàng), delivered (Giao thành công),
 * failed_delivery (Không giao được).
 */
export class PublicDeliveryUpdateDto {
  @IsOptional()
  @IsIn(['packed', 'loading', 'delivered', 'failed_delivery'])
  status?: 'packed' | 'loading' | 'delivered' | 'failed_delivery';

  /** Mã vận đơn của hãng vận chuyển. */
  @IsOptional() @IsString() @MaxLength(100) trackingCode?: string;

  /** Phí hãng vận chuyển thu (không đổi tiền khách phải trả). */
  @IsOptional() @IsNumber(MONEY) @Min(0) carrierFee?: number;
}

export class PublicCategoryDto {
  @IsString() @IsNotEmpty() @MaxLength(255) name!: string;
  @IsOptional() @IsIn(['parent', 'middle', 'child']) type?: 'parent' | 'middle' | 'child';
}

export class PublicUpdateCategoryDto extends PartialType(PublicCategoryDto) {}
