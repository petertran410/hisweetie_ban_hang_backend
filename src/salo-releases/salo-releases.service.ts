import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { promises as fs } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import {
  MAX_NOTES_LENGTH,
  RELEASE_FILE_RE,
  SALO_MANIFEST_FILE,
  SALO_RELEASES_SUBDIR,
  SaloRelease,
  buildAppcast,
  looksLikeDmg,
  looksLikeZip,
  parseReleaseDescriptor,
} from './salo-releases.util';

/** Ghi đè thư mục lưu (test). Mặc định uploads/salo-releases cạnh uploads của main.ts. */
export const SALO_RELEASES_DIR = 'SALO_RELEASES_DIR';

export interface UploadedReleaseFile {
  originalname: string;
  size: number;
  buffer: Buffer;
}

@Injectable()
export class SaloReleasesService {
  private readonly logger = new Logger(SaloReleasesService.name);
  readonly dir: string;
  /** Mỗi lần chỉ một bản được ghi (đọc → kiểm build → ghi file → ghi releases.json). */
  private publishing: Promise<unknown> = Promise.resolve();

  constructor(@Optional() @Inject(SALO_RELEASES_DIR) dir?: string) {
    this.dir = dir ?? join(process.cwd(), 'uploads', SALO_RELEASES_SUBDIR);
  }

  /** Các phiên bản, mới nhất trước. Chưa có bản nào → []. */
  async list(): Promise<SaloRelease[]> {
    let raw: string;
    try {
      raw = await fs.readFile(join(this.dir, SALO_MANIFEST_FILE), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const releases = JSON.parse(raw) as SaloRelease[];
    return releases.sort((a, b) => b.build - a.build);
  }

  async appcast(): Promise<string> {
    return buildAppcast(await this.list());
  }

  /** Đường dẫn file app (zip/dmg) để tải; tên lạ hoặc không có → 404. */
  async filePath(name: string): Promise<string> {
    if (!RELEASE_FILE_RE.test(name))
      throw new NotFoundException('Không có file này');
    const path = join(this.dir, name);
    try {
      await fs.access(path);
    } catch {
      throw new NotFoundException('Không có file này');
    }
    return path;
  }

  /**
   * Nhận 3 file từ thư mục dist/Salo-<phiên bản>-<build>/ của script phát hành: release.json, .zip, .dmg.
   * Kiểm tra tên, kích thước, định dạng và build phải lớn hơn bản mới nhất, rồi mới ghi.
   */
  publish(input: {
    files: UploadedReleaseFile[];
    notes?: string;
    user?: { id: number; name?: string | null; email?: string | null } | null;
  }): Promise<SaloRelease> {
    const run = this.publishing.then(() => this.doPublish(input));
    this.publishing = run.catch(() => undefined);
    return run;
  }

  private async doPublish(input: {
    files: UploadedReleaseFile[];
    notes?: string;
    user?: { id: number; name?: string | null; email?: string | null } | null;
  }): Promise<SaloRelease> {
    const files = input.files ?? [];
    const byName = (predicate: (name: string) => boolean) =>
      files.filter((f) => predicate(f.originalname.toLowerCase()));
    const jsons = byName((n) => n.endsWith('.json'));
    const zips = byName((n) => n.endsWith('.zip'));
    const dmgs = byName((n) => n.endsWith('.dmg'));
    if (
      files.length !== 3 ||
      jsons.length !== 1 ||
      zips.length !== 1 ||
      dmgs.length !== 1
    ) {
      throw new BadRequestException(
        'Cần đúng 3 file trong thư mục script tạo ra: release.json, Salo-….zip và Salo-….dmg',
      );
    }
    const descriptor = parseReleaseDescriptor(jsons[0].buffer.toString('utf8'));
    const [zip, dmg] = [zips[0], dmgs[0]];

    if (
      zip.originalname !== descriptor.archive.file ||
      dmg.originalname !== descriptor.dmg.file
    ) {
      throw new BadRequestException(
        `Tên file không khớp release.json (cần ${descriptor.archive.file} và ${descriptor.dmg.file})`,
      );
    }
    if (
      zip.size !== descriptor.archive.length ||
      zip.buffer.length !== descriptor.archive.length
    ) {
      throw new BadRequestException(
        `${zip.originalname} không đủ dung lượng (tải lên bị lỗi?)`,
      );
    }
    if (
      dmg.size !== descriptor.dmg.length ||
      dmg.buffer.length !== descriptor.dmg.length
    ) {
      throw new BadRequestException(
        `${dmg.originalname} không đủ dung lượng (tải lên bị lỗi?)`,
      );
    }
    if (!looksLikeZip(zip.buffer))
      throw new BadRequestException(`${zip.originalname} không phải file zip`);
    if (!looksLikeDmg(dmg.buffer))
      throw new BadRequestException(`${dmg.originalname} không phải file dmg`);

    const notes = (input.notes ?? '').trim();
    if (notes.length > MAX_NOTES_LENGTH) {
      throw new BadRequestException(`Ghi chú tối đa ${MAX_NOTES_LENGTH} ký tự`);
    }

    const existing = await this.list();
    const latest = existing[0];
    if (latest && descriptor.build <= latest.build) {
      throw new BadRequestException(
        `Build ${descriptor.build} phải lớn hơn bản mới nhất (${latest.version}, build ${latest.build})`,
      );
    }

    const release: SaloRelease = {
      ...descriptor,
      notes,
      publishedAt: new Date().toISOString(),
      uploadedBy: input.user
        ? {
            id: input.user.id,
            name: input.user.name || input.user.email || `#${input.user.id}`,
          }
        : null,
    };

    await fs.mkdir(this.dir, { recursive: true });
    // App trước, danh sách sau: Salo chỉ thấy bản mới khi file của nó đã nằm sẵn trên đĩa.
    await this.writeAtomic(zip.originalname, zip.buffer);
    await this.writeAtomic(dmg.originalname, dmg.buffer);
    await this.writeAtomic(
      SALO_MANIFEST_FILE,
      Buffer.from(JSON.stringify([release, ...existing], null, 2)),
    );
    this.logger.log(
      `Salo ${release.version} (build ${release.build}) phát hành bởi ${release.uploadedBy?.name ?? '?'}`,
    );
    return release;
  }

  /** Ghi ra file tạm cùng thư mục rồi đổi tên: người đang tải không bao giờ thấy file dở dang. */
  private async writeAtomic(name: string, data: Buffer): Promise<void> {
    const temp = join(this.dir, `.${name}.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temp, data);
      await fs.rename(temp, join(this.dir, name));
    } catch (error) {
      await fs.rm(temp, { force: true });
      throw error;
    }
  }
}
