import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Tham số truy vấn dùng chung cho mọi resource của Public API.
 *
 * Đặt tên bám theo tài liệu KiotViet Public API để đối tác đã quen KiotViet có
 * thể dùng lại client sẵn có:
 *  - `lastModifiedFrom` : mốc đồng bộ tăng dần (delta sync), đọc cột `updatedAt`.
 *  - `pageSize`         : mặc định 20, tối đa 100.
 *  - `currentItem`      : bỏ qua bao nhiêu bản ghi (offset), mặc định 0.
 *  - `orderBy` / `orderDirection` : sắp xếp, mặc định tăng dần.
 *
 * ⚠ Các tham số có từ bản trước (tên, mặc định, cách parse) phải giữ nguyên —
 * đối tác đang gọi `products`/`price-books` bằng chúng. Chỉ THÊM tham số mới.
 */
export class PublicApiListQueryDto {
  @IsOptional()
  @IsDateString()
  lastModifiedFrom?: string;

  /** Cận trên của mốc thời gian. Không có trong KiotViet, thêm để lấy theo khoảng. */
  @IsOptional()
  @IsDateString()
  lastModifiedTo?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 20;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  currentItem: number = 0;

  @IsOptional()
  @IsIn([
    'createdAt',
    'updatedAt',
    'purchaseDate',
    'orderDate',
    'transDate',
    'id',
    'code',
    'name',
  ])
  orderBy?: string;

  @IsOptional()
  @Transform(({ value }) => String(value).toLowerCase())
  @IsIn(['asc', 'desc'])
  orderDirection?: 'asc' | 'desc';

  /**
   * Giữ NGUYÊN cách parse của bản cũ để không đổi dữ liệu đối tác đang nhận:
   * ValidationPipe bật `enableImplicitConversion` nên chuỗi bất kỳ khác rỗng
   * (kể cả "false") đã thành `true` trước khi tới đây. Tài liệu chỉ hướng dẫn
   * dùng `includeInactive=true`.
   */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  includeInactive?: boolean;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  branchIds?: string;

  @IsOptional()
  @IsString()
  customerIds?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  include?: string;

  // ── Thêm mới ────────────────────────────────────────────────────────────

  /** Danh sách mã, phân tách dấu phẩy (tối đa 100). */
  @IsOptional()
  @IsString()
  codes?: string;

  /** Khách hàng: tìm theo số điện thoại (chỉ so phần chữ số). */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  /** Tồn kho: lọc theo sản phẩm. */
  @IsOptional()
  @IsString()
  productIds?: string;

  @IsOptional()
  @IsString()
  productCodes?: string;

  // ── Nhóm Smax / chat: danh sách giá trị, phân tách dấu phẩy (tối đa 100) ──

  /** Kênh Smax (`pagePid`). */
  @IsOptional()
  @IsString()
  pagePids?: string;

  /** Hội thoại Smax (`tid`). */
  @IsOptional()
  @IsString()
  tids?: string;

  /** Tin nhắn Smax (`msgPid`). */
  @IsOptional()
  @IsString()
  msgPids?: string;

  /** Khách tiềm năng (`leadId`). */
  @IsOptional()
  @IsString()
  leadIds?: string;

  /** Form thu khách tiềm năng (`formId`). */
  @IsOptional()
  @IsString()
  formIds?: string;

  /** Nhân viên: Sale PIC của lead, người được gắn kênh, người nhận nhắc… */
  @IsOptional()
  @IsString()
  userIds?: string;

  /** `price-book-details`: chỉ dòng giá của các bảng giá này (`priceBookId`). */
  @IsOptional()
  @IsString()
  priceBookIds?: string;

  /** Lọc theo ngày nghiệp vụ (ngày bán, ngày đặt, ngày thu chi…), không phải `updatedAt`. */
  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;

  /**
   * Phân trang theo con trỏ (keyset `updatedAt, id`), không đếm tổng — dùng
   * cho đồng bộ khối lớn. Trang đầu gửi `mode=cursor`, các trang sau gửi
   * `cursor=<nextCursor>`.
   */
  @IsOptional()
  @IsIn(['offset', 'cursor'])
  mode?: 'offset' | 'cursor';

  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}
