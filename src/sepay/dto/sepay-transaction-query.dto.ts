import { Transform } from 'class-transformer';
import {
  IsArray,
  IsOptional,
  IsString,
  IsIn,
  IsNumberString,
} from 'class-validator';

/**
 * Query filter cho danh sách giao dịch Sepay (GET /sepay/transactions).
 * Tất cả optional — không truyền thì lấy toàn bộ (có phân trang).
 */
export class SepayTransactionQueryDto {
  @IsOptional()
  @IsNumberString()
  page?: string;

  @IsOptional()
  @IsNumberString()
  limit?: string;

  /** Tìm trong nội dung giao dịch, mã tham chiếu và khách hàng đã gắn */
  @IsOptional()
  @IsString()
  search?: string;

  /**
   * Lọc theo số tài khoản ngân hàng nhận — một hoặc nhiều tài khoản
   * (`?accountNumber=a&accountNumber=b` hoặc `?accountNumber=a,b`).
   */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null) return undefined;
    const list: unknown[] = Array.isArray(value)
      ? value
      : typeof value === 'string'
        ? value.split(',')
        : [];
    return list
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim())
      .filter(Boolean);
  })
  accountNumber?: string[];

  /** Lọc theo loại: 'in' (tiền vào) | 'out' (tiền ra) */
  @IsOptional()
  @IsIn(['in', 'out'])
  transferType?: 'in' | 'out';

  /** Lọc số tiền vào tối thiểu (amountIn >=). Bằng amountMax → lọc chính xác. */
  @IsOptional()
  @IsNumberString()
  amountMin?: string;

  /** Lọc số tiền vào tối đa (amountIn <=). */
  @IsOptional()
  @IsNumberString()
  amountMax?: string;

  /** Từ ngày (ISO date hoặc yyyy-mm-dd), lọc theo transactionDate >= */
  @IsOptional()
  @IsString()
  dateFrom?: string;

  /** Đến ngày (ISO date hoặc yyyy-mm-dd), lọc theo transactionDate <= */
  @IsOptional()
  @IsString()
  dateTo?: string;

  /** Lọc theo trạng thái đối soát: processing | assigned | completed */
  @IsOptional()
  @IsIn(['processing', 'assigned', 'completed'])
  status?: 'processing' | 'assigned' | 'completed';

  /**
   * Lọc theo trạng thái ẩn:
   *   - không truyền / 'false' → chỉ giao dịch CHƯA ẩn (mặc định)
   *   - 'true'                 → chỉ giao dịch ĐÃ ẩn (để xem lại / bỏ ẩn)
   */
  @IsOptional()
  @IsIn(['true', 'false'])
  hidden?: 'true' | 'false';
}
