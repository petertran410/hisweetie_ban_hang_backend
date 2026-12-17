import { OmitType, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/**
 * Địa chỉ giao hàng của khách. Cần mã tỉnh/thành theo 1 trong 2 bộ đơn vị hành
 * chính như màn POS: mới (2 cấp: `newCityCode` + `newWardCode`) hoặc cũ (3 cấp).
 */
export class PublicAddressDto {
  @IsOptional() @IsString() @MaxLength(100) label?: string;
  @IsOptional() @IsString() @MaxLength(255) receiver?: string;
  @IsOptional() @IsString() @MaxLength(30) contactNumber?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  address!: string;

  @IsOptional() @IsString() @MaxLength(20) newCityCode?: string;
  @IsOptional() @IsString() @MaxLength(255) newCityName?: string;
  @IsOptional() @IsString() @MaxLength(20) newWardCode?: string;
  @IsOptional() @IsString() @MaxLength(255) newWardName?: string;

  @ValidateIf((o) => !o.newCityCode)
  @IsNotEmpty({
    message: 'Cần newCityCode (đơn vị hành chính mới) hoặc cityCode (cũ)',
  })
  @IsString()
  @MaxLength(20)
  cityCode?: string;

  @IsOptional() @IsString() @MaxLength(255) cityName?: string;
  @IsOptional() @IsString() @MaxLength(20) districtCode?: string;
  @IsOptional() @IsString() @MaxLength(255) districtName?: string;
  @IsOptional() @IsString() @MaxLength(20) wardCode?: string;
  @IsOptional() @IsString() @MaxLength(255) wardName?: string;
  @IsOptional() @IsString() @MaxLength(255) locationName?: string;
  @IsOptional() @IsBoolean() isDefault?: boolean;
}

export class PublicUpdateAddressDto extends PartialType(PublicAddressDto) {}

/** Trường khách hàng đối tác được ghi. Không có CCCD, TK ngân hàng, Misa, Sale PIC. */
export class PublicCreateCustomerDto {
  /** Bỏ trống → POS tự sinh mã KHxxxxxx. */
  @IsOptional() @IsString() @MaxLength(50) code?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  /** true = nam, false = nữ. */
  @IsOptional() @IsBoolean() gender?: boolean;
  @IsOptional() @IsDateString() birthDate?: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsString() @MaxLength(30) contactNumber?: string;
  @IsOptional() @IsEmail() email?: string;

  /** Loại khách: 0 cá nhân, 1 công ty. */
  @IsOptional() @IsInt() type?: number;
  @IsOptional() @IsString() @MaxLength(255) organization?: string;
  @IsOptional() @IsString() @MaxLength(50) taxCode?: string;
  @IsOptional() @IsString() @MaxLength(2000) comments?: string;
  @IsOptional() @IsInt() @Min(1) branchId?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsInt({ each: true })
  groupIds?: number[];

  // Thông tin xuất hóa đơn GTGT
  @IsOptional() @IsString() @MaxLength(255) invoiceBuyerName?: string;
  @IsOptional() @IsString() @MaxLength(500) invoiceAddress?: string;
  @IsOptional() @IsString() @MaxLength(20) invoiceCityCode?: string;
  @IsOptional() @IsString() @MaxLength(255) invoiceCityName?: string;
  @IsOptional() @IsString() @MaxLength(20) invoiceWardCode?: string;
  @IsOptional() @IsString() @MaxLength(255) invoiceWardName?: string;
  @IsOptional() @IsEmail() invoiceEmail?: string;
  @IsOptional() @IsString() @MaxLength(30) invoicePhone?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PublicAddressDto)
  addresses?: PublicAddressDto[];
}

/**
 * Sửa khách: chỉ trường gửi lên mới đổi. Địa chỉ sửa qua
 * `/customers/{id}/addresses`, nhóm qua `/customers/{id}/groups`.
 */
export class PublicUpdateCustomerDto extends PartialType(
  OmitType(PublicCreateCustomerDto, ['addresses'] as const),
) {}

export class PublicCustomerGroupsDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsInt({ each: true })
  @Type(() => Number)
  groupIds!: number[];
}
