import {
  BadRequestException,
  ConflictException,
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
  MAX_CHUNK_BYTES,
  MAX_NOTES_LENGTH,
  MAX_RELEASE_FILE_BYTES,
  RELEASE_FILE_RE,
  SALO_INCOMING_DIR,
  SALO_MANIFEST_FILE,
  SALO_RELEASES_SUBDIR,
  SALO_WATCH_INTERVAL_MS,
  SaloRelease,
  SaloReleaseDescriptor,
  SaloReleaseNotice,
  buildAppcast,
  looksLikeDmg,
  looksLikeZip,
  parseReleaseDescriptor,
  releaseLabel,
} from './salo-releases.util';

type Uploader = { id: number; name?: string | null; email?: string | null };

/** Phần tải dở bỏ quá lâu (người tải bỏ ngang) được dọn khi có bản mới phát hành. */
const STALE_INCOMING_MS = 24 * 60 * 60 * 1000;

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
  /** Đoạn đang ghi theo tên file trong .incoming (xem lockIncoming). */
  private readonly incomingLocks = new Map<string, Promise<unknown>>();
  /** Salo đang nghe /salo-releases/events trên tiến trình này. */
  private readonly watchers = new Set<(notice: SaloReleaseNotice) => void>();
  private watchTimer: NodeJS.Timeout | null = null;
  /** Build đã báo gần nhất (undefined khi chưa có ai nghe). */
  private announcedBuild: number | undefined;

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

  // MARK: Báo bản mới cho Salo

  /**
   * Gọi `listener` ngay với bản mới nhất, rồi mỗi khi có bản mới hơn: tức thì khi phát hành ở tiến trình này, chậm
   * nhất SALO_WATCH_INTERVAL_MS khi phát hành ở tiến trình khác. Trả về hàm huỷ; hết người nghe thì thôi đọc file.
   */
  watchLatest(listener: (notice: SaloReleaseNotice) => void): () => void {
    this.watchers.add(listener);
    this.latestNotice()
      .then((notice) => {
        if (!this.watchers.has(listener)) return;
        this.announcedBuild ??= notice.build;
        listener(notice);
      })
      .catch((error: unknown) =>
        this.logger.warn(`Không đọc được releases.json: ${String(error)}`),
      );
    if (!this.watchTimer) {
      this.watchTimer = setInterval(
        () => void this.announceIfNew(),
        SALO_WATCH_INTERVAL_MS,
      );
      this.watchTimer.unref();
    }
    return () => {
      this.watchers.delete(listener);
      if (this.watchers.size === 0 && this.watchTimer) {
        clearInterval(this.watchTimer);
        this.watchTimer = null;
        this.announcedBuild = undefined;
      }
    };
  }

  /** Có bản mới hơn bản đã báo → báo cho mọi Salo đang nghe. Không bao giờ ném lỗi. */
  async announceIfNew(): Promise<void> {
    if (this.watchers.size === 0) return;
    let notice: SaloReleaseNotice;
    try {
      notice = await this.latestNotice();
    } catch (error) {
      this.logger.warn(`Không đọc được releases.json: ${String(error)}`);
      return;
    }
    if (
      this.announcedBuild !== undefined &&
      notice.build <= this.announcedBuild
    )
      return;
    this.announcedBuild = notice.build;
    for (const listener of [...this.watchers]) {
      try {
        listener(notice);
      } catch {
        // Một kết nối hỏng không được chặn các máy khác.
      }
    }
  }

  private async latestNotice(): Promise<SaloReleaseNotice> {
    const [latest] = await this.list();
    return { version: latest?.version ?? null, build: latest?.build ?? 0 };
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
   * Nhận 3 file từ thư mục dist/Salo-<phiên bản>/ của script phát hành (vd. dist/Salo-1.4.1/): release.json, .zip, .dmg.
   * Kiểm tra tên, kích thước, định dạng và build phải lớn hơn bản mới nhất, rồi mới ghi.
   */
  publish(input: {
    files: UploadedReleaseFile[];
    notes?: string;
    user?: Uploader | null;
  }): Promise<SaloRelease> {
    return this.enqueue(() => this.doPublish(input));
  }

  private async doPublish(input: {
    files: UploadedReleaseFile[];
    notes?: string;
    user?: Uploader | null;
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

    return this.save(descriptor, input.notes, input.user, async () => {
      // Tải một lần: dữ liệu đang ở RAM, ghi ra file tạm rồi đổi tên.
      await this.writeAtomic(zip.originalname, zip.buffer);
      await this.writeAtomic(dmg.originalname, dmg.buffer);
    });
  }

  // MARK: Tải lên từng phần

  /**
   * Nhận một đoạn của file app (`Salo-<phiên bản>.zip` / `.dmg`), ghi nối vào `.incoming/<tên>`. Trả `received` = số
   * byte đang có, trình duyệt gửi đoạn sau từ đó.
   * - offset 0 = bắt đầu lại từ đầu.
   * - Đoạn gửi lại mà server đã có một phần hay cả đoạn (lần trước ghi xong nhưng phản hồi mất trên đường qua
   *   Cloudflare) thì chỉ ghi phần còn thiếu, không báo lỗi — không bắt trình duyệt gửi lại cả file.
   * - Lệch hẳn (thiếu phần trước đoạn, hoặc đã có nhiều hơn cả đoạn) → 409, trình duyệt tải lại file đó từ đầu.
   */
  async writeChunk(
    name: string,
    offset: number,
    data: Buffer,
  ): Promise<{ received: number }> {
    if (!RELEASE_FILE_RE.test(name)) {
      throw new BadRequestException(
        'Tên file không hợp lệ (cần Salo-<phiên bản>.zip hoặc .dmg)',
      );
    }
    if (!Number.isInteger(offset) || offset < 0) {
      throw new BadRequestException('Vị trí đoạn không hợp lệ');
    }
    if (data.length === 0 || data.length > MAX_CHUNK_BYTES) {
      throw new BadRequestException('Đoạn dữ liệu rỗng hoặc quá lớn');
    }
    if (offset + data.length > MAX_RELEASE_FILE_BYTES) {
      throw new BadRequestException(`${name} vượt quá dung lượng cho phép`);
    }
    const incoming = join(this.dir, SALO_INCOMING_DIR);
    await fs.mkdir(incoming, { recursive: true });
    const path = join(incoming, name);
    const end = offset + data.length;
    return this.lockIncoming(name, async () => {
      if (offset === 0) {
        await fs.writeFile(path, data);
        return { received: end };
      }
      const received = await this.sizeOf(path);
      if (received < offset || received > end) {
        throw new ConflictException(
          `Đã nhận ${received} byte của ${name}, không khớp vị trí ${offset}: tải lại file này từ đầu`,
        );
      }
      // received === end: cả đoạn đã ghi ở lần gửi trước.
      if (received < end) {
        await fs.appendFile(path, data.subarray(received - offset));
      }
      return { received: end };
    });
  }

  /**
   * Hoàn tất bản đã tải lên từng phần: `release` là nội dung release.json. Kiểm tra zip/dmg đã nhận đủ và đúng định dạng,
   * rồi chuyển chúng vào chỗ (đổi tên trong cùng ổ đĩa, không chép lại) và thêm bản vào danh sách.
   */
  publishUploaded(input: {
    release: string;
    notes?: string;
    user?: Uploader | null;
  }): Promise<SaloRelease> {
    return this.enqueue(async () => {
      const descriptor = parseReleaseDescriptor(input.release);
      const incoming = join(this.dir, SALO_INCOMING_DIR);
      const zipPath = join(incoming, descriptor.archive.file);
      const dmgPath = join(incoming, descriptor.dmg.file);
      for (const [path, file] of [
        [zipPath, descriptor.archive],
        [dmgPath, descriptor.dmg],
      ] as const) {
        const received = await this.sizeOf(path);
        if (received !== file.length) {
          throw new BadRequestException(
            `${file.file} chưa nhận đủ (${received}/${file.length} byte): tải lên lại`,
          );
        }
      }
      if (!looksLikeZip(await this.readSlice(zipPath, 0, 4))) {
        throw new BadRequestException(
          `${descriptor.archive.file} không phải file zip`,
        );
      }
      if (
        !looksLikeDmg(
          await this.readSlice(dmgPath, descriptor.dmg.length - 512, 512),
        )
      ) {
        throw new BadRequestException(
          `${descriptor.dmg.file} không phải file dmg`,
        );
      }
      const release = await this.save(
        descriptor,
        input.notes,
        input.user,
        async () => {
          await fs.rename(zipPath, join(this.dir, descriptor.archive.file));
          await fs.rename(dmgPath, join(this.dir, descriptor.dmg.file));
        },
      );
      await this.pruneIncoming();
      return release;
    });
  }

  // MARK: Chung

  /** Kiểm tra ghi chú + build (phải lớn hơn bản mới nhất), đặt file vào chỗ, rồi mới ghi releases.json. */
  private async save(
    descriptor: SaloReleaseDescriptor,
    rawNotes: string | undefined,
    user: Uploader | null | undefined,
    placeFiles: () => Promise<void>,
  ): Promise<SaloRelease> {
    const notes = (rawNotes ?? '').trim();
    if (notes.length > MAX_NOTES_LENGTH) {
      throw new BadRequestException(`Ghi chú tối đa ${MAX_NOTES_LENGTH} ký tự`);
    }
    const existing = await this.list();
    const latest = existing[0];
    if (latest && descriptor.build <= latest.build) {
      throw new BadRequestException(
        `Bản ${releaseLabel(descriptor)} phải mới hơn bản mới nhất (${releaseLabel(latest)}): tăng build hoặc phiên bản rồi build lại`,
      );
    }
    const release: SaloRelease = {
      ...descriptor,
      notes,
      publishedAt: new Date().toISOString(),
      uploadedBy: user
        ? { id: user.id, name: user.name || user.email || `#${user.id}` }
        : null,
    };
    await fs.mkdir(this.dir, { recursive: true });
    // App trước, danh sách sau: Salo chỉ thấy bản mới khi file của nó đã nằm sẵn trên đĩa.
    await placeFiles();
    await this.writeAtomic(
      SALO_MANIFEST_FILE,
      Buffer.from(JSON.stringify([release, ...existing], null, 2)),
    );
    this.logger.log(
      `Salo ${releaseLabel(release)} phát hành bởi ${release.uploadedBy?.name ?? '?'}`,
    );
    // Các Salo đang mở hiện cửa sổ cập nhật ngay, không chờ lần kiểm tra 6 giờ.
    await this.announceIfNew();
    return release;
  }

  /** Mỗi lần chỉ một bản được ghi (đọc → kiểm build → đặt file → ghi releases.json). */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.publishing.then(task);
    this.publishing = run.catch(() => undefined);
    return run;
  }

  /**
   * Các đoạn của cùng một file ghi lần lượt (đọc dung lượng → nối): lần gửi lại tới khi lần trước còn đang ghi thì
   * thấy đúng số byte đã có, không nối trùng dữ liệu.
   */
  private lockIncoming<T>(name: string, task: () => Promise<T>): Promise<T> {
    const previous = this.incomingLocks.get(name) ?? Promise.resolve();
    const run = previous.then(task);
    const settled = run.catch(() => undefined);
    this.incomingLocks.set(name, settled);
    void settled.then(() => {
      if (this.incomingLocks.get(name) === settled) {
        this.incomingLocks.delete(name);
      }
    });
    return run;
  }

  private async sizeOf(path: string): Promise<number> {
    try {
      return (await fs.stat(path)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
  }

  private async readSlice(
    path: string,
    start: number,
    length: number,
  ): Promise<Buffer> {
    const handle = await fs.open(path, 'r');
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, start);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  /** Dọn phần tải dở đã bỏ quá 1 ngày. */
  private async pruneIncoming(): Promise<void> {
    const incoming = join(this.dir, SALO_INCOMING_DIR);
    let names: string[];
    try {
      names = await fs.readdir(incoming);
    } catch {
      return;
    }
    const now = Date.now();
    for (const name of names) {
      const path = join(incoming, name);
      try {
        if (now - (await fs.stat(path)).mtimeMs > STALE_INCOMING_MS) {
          await fs.rm(path, { force: true });
        }
      } catch {
        // Đã bị xoá / đổi tên giữa chừng: bỏ qua.
      }
    }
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
