import { Type } from 'class-transformer';
import {
  IsDate,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class PositionsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId?: number;
}

export class TrailQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  vehicleId!: number;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;
}

export const RUNTIME_ACTIONS = [
  'pause',
  'resume',
  'set_token',
  'refresh_token',
] as const;

/** POST /vehicle-tracking/runtime — TrackingRuntimeAction */
export class RuntimeActionDto {
  @IsIn(RUNTIME_ACTIONS)
  action!: (typeof RUNTIME_ACTIONS)[number];

  @ValidateIf((o: RuntimeActionDto) => o.action === 'set_token')
  @IsString()
  @MinLength(8)
  @MaxLength(512)
  @Matches(/^[A-Za-z0-9._~+/=-]+$/, { message: 'Token không hợp lệ' })
  token?: string;
}

/** POST /vehicle-tracking/devices/assign — vehicleId null = bỏ gán */
export class AssignDeviceDto {
  @IsString()
  @Matches(/^\d{6,20}$/, { message: 'IMEI không hợp lệ' })
  imei!: string;

  @ValidateIf((o: AssignDeviceDto) => o.vehicleId !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  vehicleId!: number | null;
}

/** POST /vehicle-tracking/vehicles/color — màu xe trên bản đồ; null = về màu mặc định */
export class VehicleColorDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  vehicleId!: number;

  @ValidateIf((o: VehicleColorDto) => o.color !== null)
  @IsString()
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'Màu phải dạng #rrggbb' })
  color!: string | null;
}
