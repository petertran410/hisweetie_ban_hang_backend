import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ED25519_SIG_RE,
  INSTALLERS,
  Installer,
  MAX_FILES_PER_RELEASE,
  MAX_NOTES_LENGTH,
  SALO2_FILE_RE,
  SALO2_VERSION_MAX_LENGTH,
  SALO2_VERSION_RE,
  SHA256_HEX_RE,
  UPDATE_PLATFORMS,
  UpdatePlatform,
} from '../salo2-releases.util';

const VERSION_MESSAGE = 'Phiên bản phải theo semver, vd. 1.0.2 hoặc 1.1.0-rc.1';
const FILE_MESSAGE =
  'Tên file không hợp lệ (chữ, số, . _ -; đuôi .tar.gz, .zip, .dmg, .exe hoặc .AppImage)';

/** Trường chữ đi kèm một đoạn file (multipart field `chunk`). */
export class UploadSalo2ChunkDto {
  @ApiProperty({ example: '1.0.2' })
  @IsString()
  @MaxLength(SALO2_VERSION_MAX_LENGTH)
  @Matches(SALO2_VERSION_RE, { message: VERSION_MESSAGE })
  version: string;

  @ApiProperty({ example: 'Salo2-macos-arm64.app.tar.gz' })
  @IsString()
  @Matches(SALO2_FILE_RE, { message: FILE_MESSAGE })
  file: string;

  @ApiProperty({
    description: 'Vị trí byte của đoạn này trong file (0 = bắt đầu lại)',
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number;
}

/** Một file của bản phát hành, lấy từ salo2-release.json do script của Salo2 tạo. */
export class Salo2CommitFileDto {
  @ApiProperty({ example: 'Salo2-macos-arm64.app.tar.gz' })
  @IsString()
  @Matches(SALO2_FILE_RE, { message: FILE_MESSAGE })
  name: string;

  @ApiPropertyOptional({ enum: UPDATE_PLATFORMS, nullable: true })
  @IsOptional()
  @IsIn(UPDATE_PLATFORMS, { message: 'Nền tảng cập nhật không hợp lệ' })
  platform?: UpdatePlatform | null;

  @ApiPropertyOptional({ enum: INSTALLERS, nullable: true })
  @IsOptional()
  @IsIn(INSTALLERS, { message: 'Loại bộ cài không hợp lệ' })
  installer?: Installer | null;

  /** Server tự tính lại; gửi kèm thì phải khớp. */
  @ApiPropertyOptional({ description: 'SHA-256 (hex) để đối chiếu' })
  @IsOptional()
  @IsString()
  @Matches(SHA256_HEX_RE, { message: 'sha256 phải là 64 ký tự hex' })
  sha256?: string | null;

  @ApiPropertyOptional({
    description: 'Chữ ký Ed25519 (base64) của chuỗi sha256 hex thường',
  })
  @IsOptional()
  @IsString()
  @Matches(ED25519_SIG_RE, {
    message: 'Chữ ký Ed25519 phải là 64 byte mã hoá base64',
  })
  sig?: string | null;

  /** salo2-release.json có ghi dung lượng; server tự đo, trường này chỉ để không bị từ chối khi gửi nguyên. */
  @ApiPropertyOptional({ description: 'Bỏ qua: server tự đo dung lượng' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  size?: number;
}

/** Hoàn tất bản đã tải lên từng đoạn. */
export class CommitSalo2ReleaseDto {
  @ApiProperty({ example: '1.0.2' })
  @IsString()
  @MaxLength(SALO2_VERSION_MAX_LENGTH)
  @Matches(SALO2_VERSION_RE, { message: VERSION_MESSAGE })
  version: string;

  @ApiPropertyOptional({ description: 'Ghi chú thay đổi (Markdown)' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_NOTES_LENGTH)
  notes?: string;

  @ApiProperty({ type: [Salo2CommitFileDto] })
  @IsArray()
  @ArrayMinSize(1, { message: 'Cần ít nhất 1 file' })
  @ArrayMaxSize(MAX_FILES_PER_RELEASE, {
    message: `Tối đa ${MAX_FILES_PER_RELEASE} file mỗi bản`,
  })
  @ValidateNested({ each: true })
  @Type(() => Salo2CommitFileDto)
  files: Salo2CommitFileDto[];
}
