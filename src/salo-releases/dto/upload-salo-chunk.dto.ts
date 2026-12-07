import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { MAX_NOTES_LENGTH, RELEASE_FILE_RE } from '../salo-releases.util';

/** Trường chữ đi kèm một đoạn file (multipart field `chunk`). */
export class UploadSaloChunkDto {
  @ApiProperty({ example: 'Salo-1.3-4.zip' })
  @IsString()
  @Matches(RELEASE_FILE_RE, {
    message: 'Tên file phải là Salo-<phiên bản>-<build>.zip hoặc .dmg',
  })
  file: string;

  @ApiProperty({
    description: 'Vị trí byte của đoạn này trong file (0 = bắt đầu lại)',
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number;
}

/** Hoàn tất bản đã tải lên từng phần. */
export class CommitSaloReleaseDto {
  @ApiProperty({
    description: 'Nội dung release.json do scripts/release-update.sh tạo',
  })
  @IsString()
  @MaxLength(10000)
  release: string;

  @ApiPropertyOptional({ description: 'Ghi chú thay đổi (Markdown)' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_NOTES_LENGTH)
  notes?: string;
}
