import {
  IsOptional,
  IsBoolean,
  IsArray,
  ArrayMaxSize,
  IsInt,
  Min,
  Max,
} from 'class-validator';

export class UpdateSettingsDto {
  @IsOptional()
  @IsBoolean()
  managerCustomerByBranch?: boolean;

  @IsOptional()
  @IsBoolean()
  allowOrderWhenOutStock?: boolean;

  @IsOptional()
  @IsBoolean()
  allowSellWhenOrderOutStock?: boolean;

  @IsOptional()
  @IsBoolean()
  allowSellWhenOutStock?: boolean;

  @IsOptional()
  @IsBoolean()
  syncKiotEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  sepayFilterByAccount?: boolean;

  @IsOptional()
  @IsBoolean()
  larkProductRetryCronEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  misaDictionaryCronEnabled?: boolean;

  /** Tự đẩy phiếu chuyển hàng (Đã nhận) lên MISA. */
  @IsOptional()
  @IsBoolean()
  misaTransferAutoPushEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  contractDocumensoSyncCronEnabled?: boolean;

  /** User nhận tin Lark khi KH đổi mã số thuế (rỗng = tắt). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsInt({ each: true })
  @Min(1, { each: true })
  larkTaxCodeNotifyUserIds?: number[];

  /** User được giao task Lark khi có KH mới (rỗng = tắt). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsInt({ each: true })
  @Min(1, { each: true })
  larkNewCustomerTaskUserIds?: number[];

  /** Hạn task KH mới = lúc tạo + N ngày. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30)
  larkNewCustomerTaskDueDays?: number;

  /**
   * Phiếu xăng Kho HN trừ vào tiền ứng xăng (bật) hay vào Approval tuần (tắt),
   * áp dụng cho phiếu có ngày giờ đổ từ lúc đổi.
   */
  @IsOptional()
  @IsBoolean()
  fuelAdvanceEnabled?: boolean;

  /**
   * Xe Kho HN trừ vào tiền ứng xăng; xe khác vào Approval tuần. Đang bật thì
   * áp dụng cho phiếu có ngày giờ đổ từ lúc lưu; đang tắt thì dùng khi bật lại.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @Min(1, { each: true })
  fuelAdvanceVehicleIds?: number[];
}
