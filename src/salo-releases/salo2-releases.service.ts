import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import { join, resolve, sep } from 'path';
import {
  ED25519_SIG_RE,
  MAX_CHUNK_BYTES,
  MAX_FILES_PER_RELEASE,
  MAX_NOTES_LENGTH,
  MAX_RELEASE_FILE_BYTES,
  SALO2_INCOMING_DIR,
  SALO2_MANIFEST_FILE,
  SALO2_RELEASES_SUBDIR,
  SHA256_HEX_RE,
  STALE_INCOMING_MS,
  Salo2Manifest,
  Salo2Release,
  Salo2ReleaseFile,
  buildSalo2Manifest,
  compareSalo2Versions,
  incomingName,
  isInstaller,
  isSalo2FileName,
  isSalo2Version,
  isUpdatePlatform,
  sortReleases,
} from './salo2-releases.util';

/** Ghi đè thư mục lưu (test). Mặc định uploads/salo2-releases cạnh uploads của main.ts. */
export const SALO2_RELEASES_DIR = 'SALO2_RELEASES_DIR';

export type Salo2Uploader = {
  id: number;
  name?: string | null;
  email?: string | null;
};

export interface CommitSalo2FileInput {
  name: string;
  platform?: string | null;
  installer?: string | null;
  sha256?: string | null;
  sig?: string | null;
  size?: number | null;
}

export interface CommitSalo2Input {
  version: string;
  notes?: string | null;
  files: CommitSalo2FileInput[];
}

const NO_RELEASE_MESSAGE = 'POS chưa có bản phát hành Salo2 nào.';

@Injectable()
export class Salo2ReleasesService {
  private readonly logger = new Logger(Salo2ReleasesService.name);
  readonly dir: string;
  /** Mỗi lần chỉ một thao tác ghi danh sách (đăng / gỡ): đọc → kiểm phiên bản → đặt file → ghi releases.json. */
  private writing: Promise<unknown> = Promise.resolve();
  /** Đoạn đang ghi theo file trong .incoming (xem lockIncoming). */
  private readonly incomingLocks = new Map<string, Promise<unknown>>();

  constructor(@Optional() @Inject(SALO2_RELEASES_DIR) dir?: string) {
    this.dir = dir ?? join(process.cwd(), 'uploads', SALO2_RELEASES_SUBDIR);
  }

  /** Các phiên bản, mới nhất trước. Chưa có bản nào → []. */
  async list(): Promise<Salo2Release[]> {
    let raw: string;
    try {
      raw = await fs.readFile(join(this.dir, SALO2_MANIFEST_FILE), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return sortReleases(JSON.parse(raw) as Salo2Release[]);
  }

  /** latest.json cho updater; chưa có bản nào → 404 (Salo2 báo đúng câu này). */
  /** `filesBase` / `releasePage`: xem `buildSalo2Manifest` (controller lấy từ Host của request + env). */
  async latestManifest(filesBase = '', releasePage = ''): Promise<Salo2Manifest> {
    const [latest] = await this.list();
    if (!latest) throw new NotFoundException(NO_RELEASE_MESSAGE);
    return buildSalo2Manifest(latest, filesBase, releasePage);
  }

  /**
   * Đường dẫn TƯƠNG ĐỐI (dưới `dir`) của file để tải; tên lạ hoặc không có → 404.
   * Controller đưa `dir` làm root cho res.download nên send cũng chặn ".." thêm một lớp.
   */
  async fileRelativePath(version: string, name: string): Promise<string> {
    if (!isSalo2Version(version) || !isSalo2FileName(name)) {
      throw new NotFoundException('Không có file này');
    }
    const root = resolve(this.dir);
    const full = resolve(root, version, name);
    if (!full.startsWith(root + sep)) {
      throw new NotFoundException('Không có file này');
    }
    try {
      if (!(await fs.stat(full)).isFile()) throw new Error('not a file');
    } catch {
      throw new NotFoundException('Không có file này');
    }
    return `${version}/${name}`;
  }

  // MARK: Tải lên từng đoạn

  /**
   * Nhận một đoạn file, ghi nối vào `.incoming/<phiên bản>__<tên>`. Trả `received` = số byte đang có.
   * - offset 0 = bắt đầu lại từ đầu.
   * - Đoạn gửi lại mà server đã có một phần / cả đoạn (phản hồi lần trước mất trên đường qua Cloudflare) thì chỉ
   *   ghi phần còn thiếu, không bắt gửi lại cả file.
   * - Thiếu phần trước đoạn → 409, trình duyệt tải lại file đó từ đầu.
   */
  async writeChunk(
    version: string,
    name: string,
    offset: number,
    data: Buffer,
  ): Promise<{ received: number }> {
    if (!isSalo2Version(version)) {
      throw new BadRequestException('Phiên bản không hợp lệ');
    }
    if (!isSalo2FileName(name)) {
      throw new BadRequestException('Tên file không hợp lệ');
    }
    if (!Number.isInteger(offset) || offset < 0) {
      throw new BadRequestException('Vị trí đoạn không hợp lệ');
    }
    if (!data?.length || data.length > MAX_CHUNK_BYTES) {
      throw new BadRequestException('Đoạn dữ liệu rỗng hoặc quá lớn');
    }
    const end = offset + data.length;
    if (end > MAX_RELEASE_FILE_BYTES) {
      throw new BadRequestException(`${name} vượt quá dung lượng cho phép`);
    }
    const key = incomingName(version, name);
    const incoming = join(this.dir, SALO2_INCOMING_DIR);
    const path = join(incoming, key);
    return this.lockIncoming(key, async () => {
      await fs.mkdir(incoming, { recursive: true });
      if (offset === 0) {
        await fs.writeFile(path, data);
        return { received: end };
      }
      const received = await this.sizeOf(path);
      if (received < offset) {
        throw new ConflictException(
          `Đã nhận ${received} byte của ${name}, không khớp vị trí ${offset}: tải lại file này từ đầu`,
        );
      }
      // received >= end: cả đoạn đã ghi ở lần gửi trước.
      if (received < end) {
        await fs.appendFile(path, data.subarray(received - offset));
      }
      return { received: Math.max(received, end) };
    });
  }

  // MARK: Đăng bản

  /**
   * Hoàn tất bản đã tải lên từng đoạn: kiểm phiên bản + danh sách file, lấy file khỏi .incoming, tính sha256, dời vào
   * `<phiên bản>/` rồi mới ghi releases.json (updater chỉ thấy bản mới khi file đã nằm sẵn trên đĩa).
   */
  commit(
    input: CommitSalo2Input,
    user: Salo2Uploader | null,
  ): Promise<Salo2Release> {
    return this.enqueue(() => this.doCommit(input, user));
  }

  private async doCommit(
    input: CommitSalo2Input,
    user: Salo2Uploader | null,
  ): Promise<Salo2Release> {
    const version = input.version;
    if (!isSalo2Version(version)) {
      throw new BadRequestException('Phiên bản phải theo semver, vd. 1.0.2');
    }
    const notes = (input.notes ?? '').trim();
    if (notes.length > MAX_NOTES_LENGTH) {
      throw new BadRequestException(`Ghi chú tối đa ${MAX_NOTES_LENGTH} ký tự`);
    }
    const specs = this.validateFiles(input.files);

    const existing = await this.list();
    const latest = existing[0];
    if (latest && compareSalo2Versions(version, latest.version) <= 0) {
      throw new ConflictException(
        `Bản ${version} phải mới hơn bản mới nhất (${latest.version}): tăng phiên bản rồi build lại`,
      );
    }

    // Kiểm đủ cả bộ trước khi đụng tới file nào: thiếu một file thì các file kia vẫn nằm yên trong .incoming.
    const incoming = join(this.dir, SALO2_INCOMING_DIR);
    for (const spec of specs) {
      const size = await this.sizeOf(
        join(incoming, incomingName(version, spec.name)),
      );
      if (size === 0) {
        throw new BadRequestException(
          `${spec.name} chưa được tải lên (hoặc đã quá hạn): tải lên lại`,
        );
      }
      if (size > MAX_RELEASE_FILE_BYTES) {
        throw new BadRequestException(
          `${spec.name} vượt quá dung lượng cho phép`,
        );
      }
      if (spec.size != null && spec.size !== size) {
        throw new BadRequestException(
          `${spec.name} chưa nhận đủ (${size}/${spec.size} byte): tải lên lại`,
        );
      }
    }

    // Lấy file ra thư mục tạm (dưới khoá đoạn): đoạn gửi tới sau đó không còn nối vào file đã tính sha256.
    const staging = join(this.dir, `.staging-${version}-${randomUUID()}`);
    await fs.mkdir(staging, { recursive: true });
    const captured: string[] = [];
    let placed = false;
    try {
      const files: Salo2ReleaseFile[] = [];
      for (const spec of specs) {
        const key = incomingName(version, spec.name);
        const target = join(staging, spec.name);
        await this.lockIncoming(key, () =>
          fs.rename(join(incoming, key), target),
        );
        captured.push(spec.name);
        const { size, sha256 } = await this.hashFile(target);
        if (spec.sha256 && spec.sha256 !== sha256) {
          throw new BadRequestException(
            `${spec.name}: SHA-256 không khớp (tải lên bị lỗi?): tải lên lại`,
          );
        }
        files.push({
          name: spec.name,
          size,
          sha256,
          platform: spec.platform,
          installer: spec.installer,
          sig: spec.sig,
        });
      }

      const release: Salo2Release = {
        version,
        notes,
        publishedAt: new Date().toISOString(),
        uploadedBy: user
          ? { id: user.id, name: user.name || user.email || `#${user.id}` }
          : null,
        files,
      };
      // Thư mục cùng tên còn sót (lần đăng trước hỏng giữa chừng, hoặc bản đã gỡ) thì thay hẳn.
      const finalDir = join(this.dir, version);
      await fs.rm(finalDir, { recursive: true, force: true });
      await fs.rename(staging, finalDir);
      placed = true;
      await this.writeAtomic(
        SALO2_MANIFEST_FILE,
        Buffer.from(JSON.stringify([release, ...existing], null, 2)),
      );
      this.logger.log(
        `Salo2 ${version} (${files.length} file) đăng bởi ${release.uploadedBy?.name ?? '?'}`,
      );
      await this.pruneIncoming();
      return release;
    } catch (error) {
      if (!placed) await this.restoreIncoming(staging, version, captured);
      throw error;
    }
  }

  /** Gỡ một bản: bỏ khỏi releases.json trước rồi mới xoá file (không ai thấy bản trỏ tới file đã mất). */
  remove(version: string): Promise<{ version: string }> {
    return this.enqueue(async () => {
      const existing = isSalo2Version(version) ? await this.list() : [];
      const rest = existing.filter((r) => r.version !== version);
      if (rest.length === existing.length) {
        throw new NotFoundException(`Không có bản Salo2 ${version}`);
      }
      await this.writeAtomic(
        SALO2_MANIFEST_FILE,
        Buffer.from(JSON.stringify(rest, null, 2)),
      );
      await fs.rm(join(this.dir, version), { recursive: true, force: true });
      this.logger.log(`Gỡ bản Salo2 ${version}`);
      return { version };
    });
  }

  // MARK: Chung

  /** Mỗi file đúng một vai trò (gói cập nhật hoặc bộ cài), không trùng tên / nền tảng / bộ cài. */
  private validateFiles(files: CommitSalo2FileInput[] | undefined) {
    if (
      !Array.isArray(files) ||
      files.length < 1 ||
      files.length > MAX_FILES_PER_RELEASE
    ) {
      throw new BadRequestException(
        `Cần từ 1 đến ${MAX_FILES_PER_RELEASE} file`,
      );
    }
    const names = new Set<string>();
    const roles = new Set<string>();
    return files.map((file) => {
      if (!isSalo2FileName(file?.name)) {
        throw new BadRequestException(
          `Tên file không hợp lệ: ${String(file?.name)}`,
        );
      }
      const name = file.name;
      if (names.has(name)) {
        throw new BadRequestException(`File ${name} bị lặp`);
      }
      names.add(name);
      const platform = file.platform ?? null;
      const installer = file.installer ?? null;
      if ((platform === null) === (installer === null)) {
        throw new BadRequestException(
          `${name}: cần đúng một trong platform (gói cập nhật) hoặc installer (bộ cài)`,
        );
      }
      if (platform !== null && !isUpdatePlatform(platform)) {
        throw new BadRequestException(
          `${name}: nền tảng "${platform}" không hợp lệ`,
        );
      }
      if (installer !== null && !isInstaller(installer)) {
        throw new BadRequestException(
          `${name}: bộ cài "${installer}" không hợp lệ`,
        );
      }
      const role = platform ?? installer!;
      if (roles.has(role)) {
        throw new BadRequestException(`Hai file cùng vai trò ${role}`);
      }
      roles.add(role);
      const sha256 = file.sha256 ? file.sha256.toLowerCase() : null;
      if (sha256 && !SHA256_HEX_RE.test(sha256)) {
        throw new BadRequestException(`${name}: sha256 không hợp lệ`);
      }
      const sig = file.sig || null;
      if (sig && !ED25519_SIG_RE.test(sig)) {
        throw new BadRequestException(`${name}: chữ ký Ed25519 không hợp lệ`);
      }
      return {
        name,
        platform,
        installer,
        sha256,
        sig,
        size: file.size ?? null,
      };
    });
  }

  /** Commit hỏng trước khi đặt file vào chỗ: trả file về .incoming để khỏi phải tải lại cả bộ. */
  private async restoreIncoming(
    staging: string,
    version: string,
    names: string[],
  ): Promise<void> {
    const incoming = join(this.dir, SALO2_INCOMING_DIR);
    for (const name of names) {
      const key = incomingName(version, name);
      try {
        await this.lockIncoming(key, async () => {
          // Đã có đoạn mới (tải lại từ đầu) thì giữ bản mới.
          if ((await this.sizeOf(join(incoming, key))) === 0) {
            await fs.rename(join(staging, name), join(incoming, key));
          }
        });
      } catch {
        // Không trả lại được: người tải gửi lại file đó.
      }
    }
    await fs.rm(staging, { recursive: true, force: true });
  }

  /** Mỗi lần chỉ một thao tác ghi danh sách. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writing.then(task);
    this.writing = run.catch(() => undefined);
    return run;
  }

  /**
   * Các đoạn của cùng một file ghi lần lượt (đọc dung lượng → nối): lần gửi lại tới khi lần trước còn đang ghi thì
   * thấy đúng số byte đã có, không nối trùng dữ liệu.
   */
  private lockIncoming<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.incomingLocks.get(key) ?? Promise.resolve();
    const run = previous.then(task);
    const settled = run.catch(() => undefined);
    this.incomingLocks.set(key, settled);
    void settled.then(() => {
      if (this.incomingLocks.get(key) === settled) {
        this.incomingLocks.delete(key);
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

  /** Đọc theo stream: file tới 300 MB, không nạp cả vào RAM. */
  private hashFile(path: string): Promise<{ size: number; sha256: string }> {
    return new Promise((done, fail) => {
      const hash = createHash('sha256');
      let size = 0;
      createReadStream(path)
        .on('data', (chunk: Buffer) => {
          size += chunk.length;
          hash.update(chunk);
        })
        .on('error', fail)
        .on('end', () => done({ size, sha256: hash.digest('hex') }));
    });
  }

  /** Dọn phần tải dở đã bỏ quá 1 ngày. */
  private async pruneIncoming(): Promise<void> {
    const incoming = join(this.dir, SALO2_INCOMING_DIR);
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

  /** Ghi ra file tạm cùng thư mục rồi đổi tên: người đang đọc không bao giờ thấy file dở dang. */
  private async writeAtomic(name: string, data: Buffer): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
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
