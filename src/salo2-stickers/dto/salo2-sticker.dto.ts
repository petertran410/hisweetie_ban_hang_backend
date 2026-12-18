import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  MAX_PACKS,
  MAX_STICKERS_PER_PACK,
  PACK_NAME_MAX,
} from '../salo2-stickers.util';

/** Tên bộ sticker (tạo / đổi tên). */
export class StickerPackNameDto {
  @IsString()
  @MinLength(1)
  @MaxLength(PACK_NAME_MAX)
  name: string;
}

/** Thứ tự mới: danh sách id theo thứ tự hiển thị. */
export class StickerPackOrderDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PACKS)
  @IsInt({ each: true })
  @Min(1, { each: true })
  ids: number[];
}

export class StickerOrderDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_STICKERS_PER_PACK)
  @IsInt({ each: true })
  @Min(1, { each: true })
  ids: number[];
}
