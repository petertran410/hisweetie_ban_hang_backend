/**
 * Bản phát hành app Salo2 (Rust, đa nền tảng) cho cập nhật trong app và bộ cài lần đầu.
 *
 * File nằm trong uploads/salo2-releases/<phiên bản>/<tên> (thư mục riêng tư, link /uploads/… trả 404), chỉ tải được
 * qua /api/salo2-releases/* khi đăng nhập POS và có quyền `salo:update`. Danh sách phiên bản là releases.json cùng
 * thư mục (không có bảng DB). latest.json do server sinh từ danh sách đó.
 */
export const SALO2_RELEASES_SUBDIR = 'salo2-releases';
export const SALO2_MANIFEST_FILE = 'releases.json';
/** File đang tải dở: `<phiên bản>__<tên>`. Tên bắt đầu bằng "." nên không trùng thư mục phiên bản nào. */
export const SALO2_INCOMING_DIR = '.incoming';

/** Khoá nền tảng cập nhật, đúng như `current_platform_key()` trong updater của Salo2. */
export const UPDATE_PLATFORMS = [
  'macos-aarch64-tar',
  'macos-x86_64-tar',
  'windows-x86_64-zip',
  'windows-aarch64-zip',
  'linux-x86_64-appimage',
  'linux-aarch64-appimage',
] as const;
/** Bộ cài lần đầu (tải trên web POS). */
export const INSTALLERS = [
  'macos-arm64-dmg',
  'macos-x64-dmg',
  'windows-x64-setup',
] as const;
export type UpdatePlatform = (typeof UPDATE_PLATFORMS)[number];
export type Installer = (typeof INSTALLERS)[number];

/** Semver 2.0 không có build metadata (`+…`): phiên bản còn là tên thư mục nên chỉ gồm [0-9A-Za-z.-]. */
export const SALO2_VERSION_RE =
  /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-((?:0|[1-9]\d{0,8}|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d{0,8}|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;
export const SALO2_VERSION_MAX_LENGTH = 64;
/** Tên file: không "/" hay "\", không bắt đầu bằng "." nên không thoát ra ngoài thư mục phiên bản. */
export const SALO2_FILE_RE =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(tar\.gz|zip|dmg|exe|AppImage)$/;
export const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
/** Chữ ký Ed25519 thô (64 byte) mã hoá base64 chuẩn → 88 ký tự kết thúc "==". */
export const ED25519_SIG_RE = /^[A-Za-z0-9+/]{86}==$/;

export const MAX_NOTES_LENGTH = 5000;
export const MAX_FILES_PER_RELEASE = 12;
/** Mỗi đoạn tải lên: đủ nhỏ để request xong trong vài giây kể cả mạng chậm (proxy cắt request quá ~2 phút). */
export const MAX_CHUNK_BYTES = 8 * 1024 * 1024;
/** Một file (nginx cho tới 300 MB). */
export const MAX_RELEASE_FILE_BYTES = 300 * 1024 * 1024;
/** Phần tải dở bỏ quá lâu (người tải bỏ ngang) được dọn khi có bản mới phát hành. */
export const STALE_INCOMING_MS = 24 * 60 * 60 * 1000;

/** Người đăng khi CI gọi bằng khoá riêng. */
export const CI_UPLOADER = { id: 0, name: 'GitHub Actions' } as const;
export const SALO2_RELEASE_TOKEN_HEADER = 'x-salo2-release-token';
export const SALO2_RELEASE_TOKEN_ENV = 'SALO2_RELEASE_TOKEN';

export interface Salo2ReleaseFile {
  name: string;
  size: number;
  sha256: string;
  platform: UpdatePlatform | null;
  installer: Installer | null;
  sig: string | null;
}

export interface Salo2Release {
  version: string;
  notes: string;
  publishedAt: string;
  uploadedBy: { id: number; name: string } | null;
  files: Salo2ReleaseFile[];
}

export interface Salo2ManifestPlatform {
  url: string;
  sha256: string;
  sig?: string;
  size: number;
}

export interface Salo2Manifest {
  version: string;
  notes: string;
  pub_date: string;
  release_url: string;
  platforms: Record<string, Salo2ManifestPlatform>;
}

export function isSalo2Version(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= SALO2_VERSION_MAX_LENGTH &&
    SALO2_VERSION_RE.test(value)
  );
}

export function isSalo2FileName(value: unknown): value is string {
  return typeof value === 'string' && SALO2_FILE_RE.test(value);
}

export function isUpdatePlatform(value: unknown): value is UpdatePlatform {
  return (UPDATE_PLATFORMS as readonly unknown[]).includes(value);
}

export function isInstaller(value: unknown): value is Installer {
  return (INSTALLERS as readonly unknown[]).includes(value);
}

/** Tên file tải dở trong .incoming: phiên bản không có "_" nên tách lại được. */
export function incomingName(version: string, name: string): string {
  return `${version}__${name}`;
}

function compareIdentifiers(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) return Math.sign(Number(a) - Number(b));
  // Định danh số đứng trước định danh chữ (semver §11).
  if (aNum) return -1;
  if (bNum) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * So hai phiên bản semver (không dùng gói `semver` vì không có trong dependencies). Âm khi a < b.
 * Bản -pre đứng trước bản chính: 1.0.0-rc.1 < 1.0.0.
 */
export function compareSalo2Versions(a: string, b: string): number {
  const pa = SALO2_VERSION_RE.exec(a);
  const pb = SALO2_VERSION_RE.exec(b);
  if (!pa || !pb) throw new Error(`Phiên bản không hợp lệ: ${pa ? b : a}`);
  for (let i = 1; i <= 3; i++) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff !== 0) return Math.sign(diff);
  }
  const [preA, preB] = [pa[4], pb[4]];
  if (preA === undefined || preB === undefined) {
    if (preA === preB) return 0;
    return preA === undefined ? 1 : -1;
  }
  const idsA = preA.split('.');
  const idsB = preB.split('.');
  for (let i = 0; i < Math.min(idsA.length, idsB.length); i++) {
    const diff = compareIdentifiers(idsA[i], idsB[i]);
    if (diff !== 0) return diff;
  }
  return Math.sign(idsA.length - idsB.length);
}

/** Mới nhất trước. */
export function sortReleases(releases: Salo2Release[]): Salo2Release[] {
  return [...releases].sort((a, b) =>
    compareSalo2Versions(b.version, a.version),
  );
}

/**
 * latest.json cho updater của Salo2. `url` TƯƠNG ĐỐI dưới files/ (Salo2 tự ghép `<api_base>/salo2-releases/files/`),
 * nên đúng cả sau Cloudflare / nginx mà không cần biết host công khai. Chỉ file có `platform`; bộ cài thì không.
 * Không có chữ ký thì bỏ hẳn trường `sig` (Salo2 đọc `sig` là chuỗi, gặp null sẽ lỗi).
 */
/**
 * `filesBase`: gốc URL tuyệt đối tới `files/` (vd `https://backendpos…/api/salo2-releases/files/`). Salo2 1.0.1 chỉ
 * nhận URL tuyệt đối bắt đầu đúng `<api_base>/salo2-releases/files/` của nó; bản mới nhận cả tương đối. Không có gốc
 * → URL tương đối. `releasePage`: trang web POS xem / tải bản phát hành (nút "Xem bản phát hành" trong Salo2).
 */
export function buildSalo2Manifest(
  release: Salo2Release,
  filesBase = '',
  releasePage = '',
): Salo2Manifest {
  const platforms: Record<string, Salo2ManifestPlatform> = {};
  for (const file of release.files) {
    if (!file.platform) continue;
    platforms[file.platform] = {
      // Phiên bản và tên file đã qua regex chỉ gồm ký tự an toàn trong URL.
      url: `${filesBase}${release.version}/${file.name}`,
      sha256: file.sha256,
      ...(file.sig ? { sig: file.sig } : {}),
      size: file.size,
    };
  }
  return {
    version: release.version,
    notes: release.notes,
    pub_date: release.publishedAt,
    release_url: releasePage,
    platforms,
  };
}

/** Danh sách cho web POS: chữ ký chỉ updater (qua latest.json) cần. */
export function withoutSignatures(
  release: Salo2Release,
): Omit<Salo2Release, 'files'> & { files: Omit<Salo2ReleaseFile, 'sig'>[] } {
  return {
    ...release,
    files: release.files.map((file) => ({
      name: file.name,
      size: file.size,
      sha256: file.sha256,
      platform: file.platform,
      installer: file.installer,
    })),
  };
}

/**
 * Gốc URL tuyệt đối tới `files/` cho manifest: env `SALO2_RELEASES_PUBLIC_BASE` (vd
 * `https://backendpos.hisweetievietnam.com/api`) nếu có, không thì theo Host của request — luôn `https` trừ máy dev
 * (localhost / 127.0.0.1), vì Salo2 chỉ tải qua https. Host lạ (có ký tự ngoài tên miền) → rỗng (URL tương đối).
 */
export function salo2FilesBase(host: string | undefined, envBase = process.env.SALO2_RELEASES_PUBLIC_BASE): string {
  const fromEnv = envBase?.trim().replace(/\/+$/, '');
  if (fromEnv) return `${fromEnv}/salo2-releases/files/`;
  const h = (host ?? '').trim().toLowerCase();
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(h)) return '';
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h);
  return `${local ? 'http' : 'https'}://${h}/api/salo2-releases/files/`;
}

/** Trang "Cài đặt → Ứng dụng Salo" trên web POS (env POS_PUBLIC_URL / FRONTEND_URL), rỗng nếu chưa đặt. */
export function salo2ReleasePage(
  base = process.env.POS_PUBLIC_URL || process.env.FRONTEND_URL,
): string {
  const b = base?.trim().replace(/\/+$/, '');
  return b && /^https?:\/\//.test(b) ? `${b}/cai-dat/ung-dung-salo` : '';
}
