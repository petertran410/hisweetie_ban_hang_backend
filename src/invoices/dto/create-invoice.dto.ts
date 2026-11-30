import {
  IsInt,
  IsOptional,
  IsString,
  IsBoolean,
  IsDateString,
  IsArray,
  ValidateNested,
  IsNumber,
  IsIn,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  DELIVERY_MODES,
  type DeliveryMode,
} from '../../carriers/delivery-choice';

class CreateInvoiceDetailDto {
  @IsInt()
  productId: number;

  @IsString()
  productCode: string;

  @IsString()
  productName: string;

  @IsNumber()
  quantity: number;

  @IsOptional()
  @IsString()
  @IsIn(['base', 'carton'])
  quantityUnit?: 'base' | 'carton';

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(1)
  conversionValueSnapshot?: number;

  @IsNumber()
  price: number;

  @IsOptional()
  @IsNumber()
  discount?: number;

  @IsOptional()
  @IsNumber()
  discountRatio?: number;

  @IsNumber()
  totalPrice: number;

  // % GTGT chọn trên dòng POS (0 | 5). Chỉ để nhớ lựa chọn: price/discount/
  // totalPrice FE gửi lên ĐÃ gồm GTGT, BE không tính lại.
  @IsOptional()
  @Type(() => Number)
  @IsIn([0, 5])
  lineVatRate?: number;

  @IsOptional()
  @IsString()
  note?: string;

  @IsOptional()
  @IsString()
  @IsIn(['normal', 'damaged', 'near_expiry'])
  conditionType?: string; // "normal" | "damaged" | "near_expiry"

  // Lô cận date (ISO date) khi conditionType = near_expiry.
  @IsOptional()
  @IsString()
  soldExpiryDate?: string;

  @IsOptional()
  @IsString()
  @IsIn(['normal', 'gift', 'promo_discount', 'discounted_buy'])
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

class CreateInvoiceDeliveryDto {
  @IsString()
  receiver: string;

  @IsString()
  contactNumber: string;

  @IsString()
  address: string;

  @IsOptional()
  @IsString()
  locationName?: string;

  @IsOptional()
  @IsString()
  wardName?: string;

  @IsOptional()
  @IsNumber()
  weight?: number;

  @IsOptional()
  @IsString()
  weightUnit?: string;

  @IsOptional()
  @IsNumber()
  length?: number;

  @IsOptional()
  @IsNumber()
  width?: number;

  @IsOptional()
  @IsNumber()
  height?: number;

  @IsString()
  @IsOptional()
  noteForDriver?: string;
}

class CreateInvoicePaymentItemDto {
  @IsString()
  method: string;

  @IsNumber()
  amount: number;

  @IsOptional()
  @IsInt()
  accountId?: number;
}

class RewardSelectionDto {
  @IsInt()
  productId: number;

  // Số suất phân bổ cho SP quà này (mỗi suất = rewardQuantity của CT).
  @IsInt()
  rewardTimes: number;
}

class AppliedPromotionDto {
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

export class CreateInvoiceDto {
  @IsOptional()
  @IsInt()
  customerId?: number;

  @IsOptional()
  @IsInt()
  branchId?: number;

  @IsOptional()
  @IsInt()
  soldById?: number;

  @IsOptional()
  @IsInt()
  saleChannelId?: number;

  @IsOptional()
  @IsNumber()
  priceBookId?: number;

  @IsOptional()
  @IsDateString()
  purchaseDate?: string;

  @IsOptional()
  @IsBoolean()
  usingCod?: boolean;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsNumber()
  discountAmount?: number;

  @IsOptional()
  @IsNumber()
  discountRatio?: number;

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  shippingFee?: number;

  @IsOptional()
  @IsNumber()
  paidAmount?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateInvoicePaymentItemDto)
  payments?: CreateInvoicePaymentItemDto[];

  @IsOptional()
  @IsInt()
  status?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateInvoiceDetailDto)
  items: CreateInvoiceDetailDto[];

  @IsOptional()
  @IsString()
  @IsIn(['cash', 'transfer'])
  paymentNoteType?: 'cash' | 'transfer';

  @IsOptional()
  @IsString()
  @IsIn(['cash', 'transfer'])
  paymentType?: 'cash' | 'transfer';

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

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateInvoiceDeliveryDto)
  delivery?: CreateInvoiceDeliveryDto;

  /** Giao hàng: direct = tận nơi | carrier = tới chành deliveryCarrierId; null = chưa chọn (chứng từ cũ); không gửi = không đổi */
  @IsOptional()
  @IsIn(DELIVERY_MODES, { message: 'Kiểu giao hàng không hợp lệ' })
  deliveryMode?: DeliveryMode | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Chành xe không hợp lệ' })
  deliveryCarrierId?: number | null;
}

export class CreateInvoiceFromOrderDto {
  @IsNumber()
  @IsOptional()
  additionalPayment?: number;

  @IsOptional()
  @IsArray()
  payments?: Array<{ method: string; amount: number }>;

  @IsOptional()
  @IsNumber()
  soldById?: number;

  // Giảm giá cấp hóa đơn do user chỉnh ở màn "Tạo hóa đơn" (từ đơn hàng).

  @IsOptional()
  @IsString()
  @IsIn(['cash', 'transfer'])
  paymentNoteType?: 'cash' | 'transfer';

  @IsOptional()
  @IsString()
  @IsIn(['cash', 'transfer'])
  paymentType?: 'cash' | 'transfer';
  // Không gửi → BE giữ cơ chế kế thừa "giảm giá còn lại" của đơn gốc.
  // Có gửi → ưu tiên giá trị này (kể cả 0, nghĩa là bỏ giảm giá).
  // discountRatio > 0 ⇒ mode %, BE quy đổi ra tiền theo tổng tiền hàng của HĐ.
  @IsOptional()
  @IsNumber()
  discountAmount?: number;

  @IsOptional()
  @IsNumber()
  discountRatio?: number;

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  shippingFee?: number;

  // Khi đơn hàng có ít nhất 1 mã xuất thiếu so với số lượng đặt, FE hỏi người dùng
  // có muốn kết thúc đơn hàng không. true => ép hoàn thành (status 3) thay vì Ra 1 phần HĐ (status 6).
  @IsOptional()
  @IsBoolean()
  forceComplete?: boolean;

  @IsArray()
  @IsOptional()
  items?: {
    productId: number;
    productCode: string;
    productName: string;
    quantity: number;
    quantityUnit?: 'base' | 'carton';
    conversionValueSnapshot?: number;
    price: number;
    discount: number;
    discountRatio: number;
    totalPrice: number;
    lineVatRate?: number | null; // % GTGT dòng POS (0|5), giá đã gồm GTGT; null = dòng cũ
    note?: string;
    conditionType?: string; // "normal" | "damaged" | "near_expiry"
    soldExpiryDate?: string; // lô cận date khi conditionType = near_expiry
    lineType?: string; // normal | gift | discounted_buy
    isGift?: boolean;
    promotionId?: number;
    triggerProductId?: number;
    enabledPromotionIds?: number[];
  }[];

  // KM: cho phép FE gửi lựa chọn KM để BE re-validate + sinh lại dòng quà
  // (đặc biệt khi đơn gốc tạo trước tính năng KM, user áp KM lúc xuất HĐ).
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

  /** Giao hàng: không gửi = kế thừa từ đơn */
  @IsOptional()
  @IsIn(DELIVERY_MODES, { message: 'Kiểu giao hàng không hợp lệ' })
  deliveryMode?: DeliveryMode | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Chành xe không hợp lệ' })
  deliveryCarrierId?: number | null;
}
