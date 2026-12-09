import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export const PROMOTION_TYPES = [
  'INVOICE_DISCOUNT',
  'PRODUCT_DISCOUNT',
  'BUY_X_GET_Y',
  'BUY_N_GET_M_SAME',
  'BUY_X_BUY_Y_PRICE',
  'GIFT_BY_INVOICE',
  'CATEGORY_DISCOUNT',
] as const;

export const REWARD_TYPES = [
  'discount_percent',
  'discount_amount',
  'gift',
  'discounted_buy',
] as const;

// Chế độ tính số lượng cho BUY_X_GET_Y / BUY_N_GET_M_SAME / BUY_X_BUY_Y_PRICE.
// unit  = gói/đơn lẻ (hành vi cũ). carton = thùng (quy đổi theo conversionValue).
export const UNIT_MODES = ['unit', 'carton'] as const;

// Nguồn trừ tồn của CTKM sinh quà.
// all       = hàng X + quà Y trừ tồn khuyến mãi (PROMO bucket)
// gift_only = chỉ quà Y trừ tồn khuyến mãi, hàng X trừ tồn thường
// none      = tất cả trừ tồn thường (không dùng tồn khuyến mãi)
export const PROMO_STOCK_MODES = ['all', 'gift_only', 'none'] as const;

export class PromotionProductRefDto {
  @IsOptional()
  @IsInt()
  productId?: number;

  @IsOptional()
  @IsString()
  categoryName?: string;

  // Chỉ áp dụng cho rewardItems (Y): trần lifetime riêng cho dòng quà này.
  @IsOptional()
  @IsNumber()
  @Min(0)
  rewardLimit?: number;

  // Tiêu chí lọc bổ sung (AND với categoryName) khi không chọn SP cụ thể.
  @IsOptional()
  @IsInt()
  tradeMarkId?: number;

  // Đơn vị cơ bản (Product.unit) — "dạng đóng gói" (Túi, Chai…).
  @IsOptional()
  @IsString()
  unitName?: string;
}

// Loại trừ: 1 SP cụ thể (productId) HOẶC 1 bộ lọc nhóm/TH/đơn vị (AND), ví dụ
// loại cả nhóm "Mẫu thử" khỏi điều kiện "Mứt · Lermao · Túi".
export class PromotionExcludeItemDto {
  @IsOptional()
  @IsInt()
  productId?: number;

  @IsOptional()
  @IsString()
  categoryName?: string;

  @IsOptional()
  @IsInt()
  tradeMarkId?: number;

  @IsOptional()
  @IsString()
  unitName?: string;
}

export class CreatePromotionRewardDto {
  @IsOptional()
  @IsInt()
  buyProductId?: number;

  @IsOptional()
  @IsString()
  buyCategoryName?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  buyQuantity?: number;

  @IsString()
  @IsIn(REWARD_TYPES as unknown as string[])
  rewardType: string;

  @IsOptional()
  @IsInt()
  rewardProductId?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  rewardQuantity?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  rewardValue?: number;

  // multi X/Y
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PromotionProductRefDto)
  buyItems?: PromotionProductRefDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PromotionProductRefDto)
  rewardItems?: PromotionProductRefDto[];

  // SP / nhóm hàng loại trừ khỏi mọi nhóm hàng/bộ lọc của CT (cả X lẫn Y).
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PromotionExcludeItemDto)
  excludeItems?: PromotionExcludeItemDto[];
}

export class CreatePromotionDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsString()
  @IsIn(PROMOTION_TYPES as unknown as string[])
  type: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsInt()
  priority?: number;

  @IsOptional()
  @IsBoolean()
  stackable?: boolean;

  // Chế độ tính: "unit" (gói) | "carton" (thùng). Mặc định "unit".
  @IsOptional()
  @IsString()
  @IsIn(UNIT_MODES as unknown as string[])
  unitMode?: string;

  // Cũ: tương đương promoStockMode 'all' (true) / 'gift_only' (false).
  // Chỉ dùng khi client không gửi promoStockMode.
  @IsOptional()
  @IsBoolean()
  deductPromoStock?: boolean;

  // Nguồn trừ tồn — xem PROMO_STOCK_MODES. Mặc định 'all'.
  @IsOptional()
  @IsString()
  @IsIn(PROMO_STOCK_MODES as unknown as string[])
  promoStockMode?: string;

  @IsOptional()
  @IsString()
  startDate?: string;

  @IsOptional()
  @IsString()
  endDate?: string;

  @IsOptional()
  @IsString()
  applyTimeFrom?: string;

  @IsOptional()
  @IsString()
  applyTimeTo?: string;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  applyWeekdays?: number[];

  @IsOptional()
  @IsBoolean()
  forAllBranch?: boolean;

  @IsOptional()
  @IsBoolean()
  forAllCustomer?: boolean;

  @IsOptional()
  @IsBoolean()
  forAllUser?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  minOrderValue?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  minQuantity?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  maxDiscountAmount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  maxRewardQuantity?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  usageLimit?: number;

  @IsOptional()
  @IsBoolean()
  autoApply?: boolean;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  branchIds?: number[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  customerIds?: number[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  customerGroupIds?: number[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  userIds?: number[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreatePromotionRewardDto)
  rewards: CreatePromotionRewardDto[];
}
