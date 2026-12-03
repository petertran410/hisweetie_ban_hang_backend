import {
  IsInt,
  IsString,
  IsOptional,
  IsArray,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/** Số kiện của 1 hoá đơn hoặc 1 phiếu ký gửi trên phiếu loading */
export class LoadingDocPackagesDto {
  @IsOptional()
  @IsInt()
  invoiceId?: number;

  @IsOptional()
  @IsInt()
  consignmentId?: number;

  @IsInt()
  @Min(1)
  numberOfPackages: number;
}

export class CreatePackingLoadingDto {
  @IsInt()
  branchId: number;

  @IsInt()
  loadingById: number;

  /** Xe chở hàng: xe đang dùng của cùng chi nhánh phiếu */
  @IsInt()
  vehicleId: number;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  invoiceIds?: number[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  consignmentIds?: number[];

  /** Tổng số kiện; có `packages` thì server tính lại = tổng số kiện từng chứng từ */
  @IsInt()
  numberOfPackages: number;

  /** Số kiện từng hoá đơn / phiếu ký gửi — có thì phải đủ mọi chứng từ của phiếu */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LoadingDocPackagesDto)
  packages?: LoadingDocPackagesDto[];

  @IsOptional()
  @IsString()
  note?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  imageUrls?: string[];
}
