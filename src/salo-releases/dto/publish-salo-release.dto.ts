import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { MAX_NOTES_LENGTH } from '../salo-releases.util';

/** Trường chữ đi kèm 3 file khi tải bản Salo mới lên. */
export class PublishSaloReleaseDto {
  @ApiPropertyOptional({
    description:
      'Ghi chú thay đổi (Markdown), hiện trong cửa sổ cập nhật của Salo',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_NOTES_LENGTH)
  notes?: string;
}
