import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class DeliveryTripQueryDto {
  @Type(() => Number)
  @IsInt()
  branchId: number;

  /** Ngày theo giờ VN của plannedDepartAt (mặc định hôm nay) */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date phải dạng YYYY-MM-DD' })
  date?: string;

  @IsOptional()
  @IsIn(['planned', 'running', 'done', 'cancelled'])
  status?: string;
}

export class MissingCarriersQueryDto {
  @Type(() => Number)
  @IsInt()
  branchId: number;
}

export class ReorderStopsDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsInt({ each: true })
  stopIds: number[];
}

export class StopLocationDto {
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  lng: number;
}

export class SkipStopDto {
  @IsBoolean()
  skipped: boolean;
}

/** POST /delivery-trips/stops/:stopId/carrier — chuyển điểm sang giao chành */
export class StopCarrierDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  carrierId: number;
}
