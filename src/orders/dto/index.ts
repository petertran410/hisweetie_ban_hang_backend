import {
  IsString,
  IsOptional,
  IsInt,
  IsDateString,
  IsArray,
  ValidateNested,
  IsNumber,
  IsDecimal,
  IsIn,
  IsBoolean,
  IsPositive,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { CreatePaymentNoteDto } from '../../payment-notes/create-payment-note.dto';
import {
  DELIVERY_MODES,
  type DeliveryMode,
} from '../../carriers/delivery-choice';

export class DeliveryInfoDto {
  @IsString()
  @IsOptional()
  receiver?: string;

  @IsString()
  @IsOptional()
  contactNumber?: string;

  @IsString()
  @IsOptional()
  address?: string;

  @IsString()
  @IsOptional()
  locationName?: string;

  @IsString()
  @IsOptional()
  wardName?: string;

  @IsNumber()
  @IsOptional()
  weight?: number;

  @IsString()
  @IsOptional()
  weightUnit?: string;

  @IsNumber()
  @IsOptional()
  length?: number;

  @IsNumber()
  @IsOptional()
  width?: number;

  @IsNumber()
  @IsOptional()
  height?: number;

  @IsString()
  @IsOptional()
  noteForDriver?: string;
}

export class OrderItemDto {
  @IsInt()
  productId: number;

  @IsNumber()
  quantity: number;

  @IsString()
  @IsOptional()
  @IsIn(['base', 'carton'])
  quantityUnit?: 'base' | 'carton';

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsOptional()
  @Min(1)
  conversionValueSnapshot?: number;

  @IsNumber()
  unitPrice: number;

  @IsNumber()
  @IsOptional()
  discount?: number;

  @IsNumber()
  @IsOptional()
  discountRatio?: number;

  // % GTGT chọn trên dòng POS (0 | 5). Chỉ để nhớ lựa chọn: unitPrice/discount
  // FE gửi lên ĐÃ gồm GTGT, BE không tính lại.
  @IsOptional()
  @Type(() => Number)
  @IsIn([0, 5])
  lineVatRate?: number;

  @IsString()
  @IsOptional()
  note?: string;

  @IsString()
  @IsOptional()
  @IsIn(['normal', 'damaged', 'near_expiry'])
  conditionType?: string; // "normal" | "damaged" | "near_expiry"

  // Lô cận date (ISO date) khi conditionType = near_expiry.
  @IsString()
  @IsOptional()
  soldExpiryDate?: string;

  @IsString()
  @IsOptional()
  serialNumbers?: string;

  @IsString()
  @IsOptional()
  @IsIn(['normal', 'gift', 'discounted_buy'])
  lineType?: string;

  @IsOptional()
  @IsBoolean()
  isGift?: boolean;

  @IsOptional()
  @IsInt()
  promotionId?: number;

  @IsOptional()
  @IsInt()
  triggerProductId?: number;

  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  enabledPromotionIds?: number[];
}

export class RewardSelectionDto {
  @IsInt()
  productId: number;

  // Số suất phân bổ cho SP quà này (mỗi suất = rewardQuantity của CT).
  @IsInt()
  rewardTimes: number;
}

export class AppliedPromotionDto {
  @IsInt()
  promotionId: number;

  // Mã SP điều kiện mua X đã kích hoạt lần áp dụng này.
  @IsOptional()
  @IsInt()
  triggerProductId?: number;

  // Lựa chọn quà (khi nhóm Y có nhiều SP, thu ngân chọn 1)
  @IsOptional()
  @IsInt()
  giftProductId?: number;

  @IsOptional()
  @IsNumber()
  giftQuantity?: number;

  // Lựa chọn mua kèm giá KM
  @IsOptional()
  @IsInt()
  discountedBuyProductId?: number;

  @IsOptional()
  @IsNumber()
  discountedBuyQuantity?: number;

  // KM cộng dồn: phân bổ quà theo nhiều SP (mỗi SP nhận n suất × rewardQuantity).
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RewardSelectionDto)
  rewardSelections?: RewardSelectionDto[];
}

export class CreateOrderDto {
  @IsInt()
  customerId: number;

  @IsInt()
  @IsOptional()
  branchId?: number;

  @IsInt()
  @IsOptional()
  priceBookId?: number;

  @IsDateString()
  @IsOptional()
  orderDate?: string;

  @IsNumber()
  @IsOptional()
  discountAmount?: number;

  @IsNumber()
  @IsOptional()
  discountRatio?: number;

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  shippingFee?: number;

  @IsNumber()
  @IsOptional()
  paidAmount?: number;

  @IsNumber()
  @IsOptional()
  depositAmount?: number;

  @IsNumber()
  @IsOptional()
  saleChannelId?: number;

  @IsNumber()
  @IsOptional()
  soldById?: number;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  orderStatus?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];

  @IsOptional()
  @IsBoolean()
  skipPromotions?: boolean;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  appliedPromotionIds?: number[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AppliedPromotionDto)
  appliedPromotions?: AppliedPromotionDto[];

  @ValidateNested()
  @Type(() => DeliveryInfoDto)
  @IsOptional()
  delivery?: DeliveryInfoDto;

  /** Giao hàng: direct = tận nơi | carrier = tới chành deliveryCarrierId; null = chưa chọn (chứng từ cũ); không gửi = không đổi */
  @IsOptional()
  @IsIn(DELIVERY_MODES, { message: 'Kiểu giao hàng không hợp lệ' })
  deliveryMode?: DeliveryMode | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Chành xe không hợp lệ' })
  deliveryCarrierId?: number | null;
}

/** 1 khoản "Khách thanh toán" gửi kèm PUT /orders/:id (orderId lấy từ URL). */
export class UpdateOrderPaymentDto {
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsPositive()
  amount: number;

  @IsString()
  @IsOptional()
  paymentMethod?: string;

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  accountId?: number;
}

export class UpdateOrderDto {
  @IsInt()
  @IsOptional()
  customerId?: number;

  @IsInt()
  @IsOptional()
  branchId?: number;

  @IsInt()
  @IsOptional()
  priceBookId?: number;

  @IsDateString()
  @IsOptional()
  orderDate?: string;

  @IsNumber()
  @IsOptional()
  paidAmount?: number;

  @IsNumber()
  @IsOptional()
  soldById?: number;

  @IsNumber()
  @IsOptional()
  discountAmount?: number;

  @IsNumber()
  @IsOptional()
  discountRatio?: number;

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  shippingFee?: number;

  @IsNumber()
  @IsOptional()
  depositAmount?: number;

  @IsNumber()
  @IsOptional()
  saleChannelId?: number;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  orderStatus?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  @IsOptional()
  items?: OrderItemDto[];

  @IsOptional()
  @IsBoolean()
  skipPromotions?: boolean;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  appliedPromotionIds?: number[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AppliedPromotionDto)
  appliedPromotions?: AppliedPromotionDto[];

  @ValidateNested()
  @Type(() => DeliveryInfoDto)
  @IsOptional()
  delivery?: DeliveryInfoDto;

  /** Giao hàng: direct = tận nơi | carrier = tới chành deliveryCarrierId; null = chưa chọn (chứng từ cũ); không gửi = không đổi */
  @IsOptional()
  @IsIn(DELIVERY_MODES, { message: 'Kiểu giao hàng không hợp lệ' })
  deliveryMode?: DeliveryMode | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Chành xe không hợp lệ' })
  deliveryCarrierId?: number | null;

  // Tiền khách trả của lần lưu này (Bán hàng → Sửa ĐH). Ghi trong CÙNG
  // transaction với đơn: lưu đơn lỗi thì không để lại phiếu thu.
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateOrderPaymentDto)
  payments?: UpdateOrderPaymentDto[];

  // Phương thức thanh toán (CK/TM) của lần lưu này. Ghi trước bước kiểm tra
  // công nợ để "thu tiền mặt khi giao" được tính đúng ngay lần lưu này.
  @IsOptional()
  @ValidateNested()
  @Type(() => CreatePaymentNoteDto)
  paymentNote?: CreatePaymentNoteDto;
}

export class OrderQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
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

  // ── Tìm kiếm nâng cao ──
  @IsOptional()
  @IsString()
  orderCodeSearch?: string;

  @IsOptional()
  @IsString()
  productSearch?: string;

  // Mã vận đơn / mã hóa đơn của hóa đơn xử lý từ đơn (đơn không có mã vận đơn riêng)
  @IsOptional()
  @IsString()
  deliveryCodeSearch?: string;

  @IsOptional()
  @IsString()
  invoiceCodeSearch?: string;

  @IsOptional()
  @IsString()
  descriptionSearch?: string;

  @IsOptional()
  @IsString()
  productNoteSearch?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @Transform(({ value }) => {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') return value.split(',');
    return [];
  })
  @IsArray()
  statuses?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  customerId?: number;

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
  customerGroupIds?: number[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  branchId?: number;

  @IsOptional()
  @Transform(({ value }) => {
    if (Array.isArray(value)) return value.map(Number);
    if (typeof value === 'string') return value.split(',').map(Number);
    return [];
  })
  @IsArray()
  branchIds?: number[];

  @IsOptional()
  @IsString()
  fromDate?: string;

  @IsOptional()
  @IsString()
  toDate?: string;

  @IsOptional()
  @IsString()
  fromCreatedDate?: string;

  @IsOptional()
  @IsString()
  toCreatedDate?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  soldById?: number;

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
  @Type(() => Number)
  @IsInt()
  saleChannelId?: number;

  // Theo tiền đã thu so với khách cần trả (không dùng cột Order.paymentStatus)
  @IsOptional()
  @IsIn(['unpaid', 'partial', 'paid'])
  paymentStatus?: 'unpaid' | 'partial' | 'paid';

  @IsOptional()
  @IsString()
  paymentMethod?: string;

  @IsOptional()
  @Transform(({ value }) => {
    if (Array.isArray(value)) return value.map(Number);
    if (typeof value === 'string') return value.split(',').map(Number);
    return [];
  })
  @IsArray()
  bankAccountIds?: number[];

  // Nhóm "Cảnh báo đơn hàng": chọn nhiều ô → đơn thỏa ít nhất 1 ô (OR)
  // Lệch giá: đơn có dòng bán thấp hơn giá bảng giá buôn 2/3 (như icon cảnh báo)
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  priceWarning?: boolean;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  hasShippingFee?: boolean;

  // Có ít nhất 1 sản phẩm hàng lạnh (Product.cargoType=COLD)
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  hasColdItems?: boolean;

  @IsOptional()
  @IsString()
  @IsIn([
    'orderDate',
    'createdAt',
    'updatedAt',
    'grandTotal',
    'paidAmount',
    'debtAmount',
    'totalAmount',
    'status',
  ])
  orderBy?: string;

  @IsOptional()
  @IsString()
  @IsIn(['asc', 'desc'])
  orderDirection?: string;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  includeStatusCounts?: boolean;
}

export class CreateOrderPaymentDto {
  @IsInt()
  @Type(() => Number)
  orderId: number;

  @IsDateString()
  @IsOptional()
  paymentDate?: string;

  @IsNumber()
  amount: number;

  @IsString()
  @IsOptional()
  paymentMethod?: string;

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  accountId?: number;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  sepayTransactionId?: string;

  @IsString()
  @IsOptional()
  sepayReferenceCode?: string;
}

export class ProductPriceHistoryDto {
  @IsInt()
  @Type(() => Number)
  customerId: number;

  @IsInt()
  @Type(() => Number)
  productId: number;

  @IsOptional()
  @IsInt()
  @Type(() => Number)
  branchId?: number;

  @IsOptional()
  @IsString()
  @IsIn(['order', 'invoice'])
  type?: 'order' | 'invoice';
}
