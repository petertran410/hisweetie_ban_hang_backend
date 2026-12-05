import {
  IsOptional,
  IsString,
  IsNumber,
  IsBoolean,
  IsArray,
  IsInt,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class PriceBookQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  limit?: number = 10;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  branchId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  customerId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  userId?: number;
}

export class ProductsWithPricesQueryDto {
  @Transform(({ value }) => {
    if (Array.isArray(value)) {
      const result = value
        .map((id) => {
          const num = typeof id === 'string' ? parseInt(id, 10) : Number(id);
          return isNaN(num) ? null : num;
        })
        .filter((id) => id !== null && id >= 0);
      return result;
    }

    if (typeof value === 'string') {
      const result = value
        .split(',')
        .map((id) => parseInt(id.trim(), 10))
        .filter((id) => !isNaN(id) && id >= 0);
      return result;
    }

    if (typeof value === 'number' && !isNaN(value)) {
      return [value];
    }

    return [];
  })
  @IsArray()
  priceBookIds: number[];

  @IsOptional()
  @IsString()
  @Transform(({ value }) => (value && value.trim() !== '' ? value : undefined))
  search?: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => (value && value.trim() !== '' ? value : undefined))
  categoryIds?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  branchId?: number;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => (value && value.trim() !== '' ? value : undefined))
  parentName?: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => (value && value.trim() !== '' ? value : undefined))
  middleName?: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => (value && value.trim() !== '' ? value : undefined))
  childName?: string;

  // ── Multi-select (sidebar Thiết lập giá) ──
  // Gửi dạng lặp key (?parentNames=A&parentNames=B). Một giá trị lẻ đến dưới
  // dạng string → bọc thành mảng, KHÔNG tách theo dấu phẩy vì tên có thể chứa ",".
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Transform(({ value }) => toNameArray(value))
  parentNames?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Transform(({ value }) => toNameArray(value))
  middleNames?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Transform(({ value }) => toNameArray(value))
  childNames?: string[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  @Transform(({ value }) => {
    if (value === undefined || value === null || value === '') return undefined;
    const raw = Array.isArray(value) ? value : String(value).split(',');
    return raw
      .map((v) => Number(String(v).trim()))
      .filter((n) => Number.isInteger(n));
  })
  tradeMarkIds?: number[];

  @IsOptional()
  @IsString()
  @Transform(({ value }) => (value && value.trim() !== '' ? value : undefined))
  stockStatus?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  limit?: number = 15;
}

function toNameArray(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = Array.isArray(value) ? value : [value];
  const names = raw.map((v) => String(v).trim()).filter(Boolean);
  return names.length > 0 ? names : undefined;
}

export class ApplicablePriceBooksDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  branchId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  customerId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  userId?: number;

  @IsOptional()
  @IsString()
  date?: string;

  // true → bỏ qua phạm vi khách, liệt kê mọi bảng giá chọn được (dropdown POS).
  @IsOptional()
  // Đọc giá trị gốc: implicit conversion sẽ biến chuỗi "false" thành true.
  @Transform(
    ({ obj }: { obj: Record<string, unknown> }) =>
      obj.anyCustomer === true || obj.anyCustomer === 'true',
  )
  @IsBoolean()
  anyCustomer?: boolean;
}

export class ProductPriceDto {
  @IsNumber()
  @Type(() => Number)
  productId: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  branchId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  customerId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  userId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  priceBookId?: number;
}
