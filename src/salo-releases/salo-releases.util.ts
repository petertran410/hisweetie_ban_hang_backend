import { BadRequestException } from '@nestjs/common';

/**
 * Bản phát hành app Salo (Mac) cho cập nhật trong app (Sparkle).
 *
 * File nằm trong uploads/salo-releases/ (thư mục riêng tư, link /uploads/… trả 404), chỉ tải được qua
 * /api/salo-releases/* khi đăng nhập POS và có quyền `salo:update`. Danh sách phiên bản là releases.json
 * cùng thư mục (không có bảng DB). appcast.xml do server sinh từ danh sách đó.
 */
export const SALO_RELEASES_SUBDIR = 'salo-releases';
export const SALO_MANIFEST_FILE = 'releases.json';
/** Số phiên bản đưa vào appcast (Sparkle chỉ cần bản mới nhất; vài bản cũ để tham khảo ghi chú). */
export const APPCAST_LIMIT = 10;

const VERSION_RE = /^\d{1,4}(\.\d{1,4}){0,3}$/;
/**
 * Tên file app: `Salo-<phiên bản>.zip` (Sparkle) hoặc `.dmg` (cài lần đầu), vd. `Salo-1.4.1.zip`.
 * Các bản phát hành trước 1.4.1 tên `Salo-<phiên bản>-<build>` (vd. `Salo-1.3-5.zip`), vẫn tải được.
 */
export const RELEASE_FILE_RE =
  /^Salo-\d{1,4}(?:\.\d{1,4}){0,3}(?:-\d{1,9})?\.(zip|dmg)$/;
/** Chữ ký EdDSA (ed25519) = 64 byte, base64 → 88 ký tự kết thúc bằng "==". */
const SIGNATURE_RE = /^[A-Za-z0-9+/]{86}==$/;
const HARDWARE_RE = /^(arm64|x86_64)(,(arm64|x86_64))?$/;
export const MAX_NOTES_LENGTH = 5000;
/** Một phần file khi tải lên từng đoạn: đủ nhỏ để mỗi request xong trong vài giây kể cả trên mạng chậm (proxy cắt request quá ~2 phút). */
export const MAX_CHUNK_BYTES = 8 * 1024 * 1024;
/** Một file app (zip / dmg) tối đa. */
export const MAX_RELEASE_FILE_BYTES = 200 * 1024 * 1024;
/**
 * Kênh báo bản mới cho Salo (`GET /salo-releases/events`, server-sent events).
 * - Nhịp giữ kết nối: Cloudflare cắt phản hồi im lặng quá 100 giây.
 * - Mỗi kết nối tự đóng sau một lúc để Salo mở lại bằng token mới, nên quyền bị thu hồi thì thôi nhận.
 * - Đọc lại releases.json định kỳ (chỉ khi có Salo đang nghe) để thấy cả bản phát hành ở tiến trình khác
 *   (blue/green dùng chung thư mục uploads).
 */
export const SALO_EVENTS_HEARTBEAT_MS = 20_000;
export const SALO_EVENTS_LIFETIME_MS = 50 * 60_000;
export const SALO_WATCH_INTERVAL_MS = 10_000;

/** Bản mới nhất gửi cho Salo: Salo so `build` với CFBundleVersion của chính nó. Chưa có bản nào → build 0. */
export interface SaloReleaseNotice {
  version: string | null;
  build: number;
}

/** Một sự kiện SSE: `data: {"type":"release","version":"1.4.2","build":1004002}` rồi dòng trống. */
export function saloReleaseEvent(notice: SaloReleaseNotice): string {
  return `data: ${JSON.stringify({ type: 'release', ...notice })}\n\n`;
}

/** File đang tải dở, trong thư mục bản phát hành (riêng tư như cả thư mục; tên bắt đầu bằng "." nên không bao giờ được phục vụ). */
export const SALO_INCOMING_DIR = '.incoming';

export interface SaloReleaseFile {
  file: string;
  length: number;
}

/**
 * Thông tin do scripts/release-update.sh (repo zalo-swift-re) ghi vào release.json.
 *
 * `version` là số người dùng thấy, gồm cả build của phiên bản đó: "1.4.1", "1.4.2", "1.5.1".
 * `build` là CFBundleVersion, số duy nhất Sparkle so để biết bản nào mới hơn: script tính từ version
 * (1.4.1 → 1004001) nên luôn tăng theo version và lớn hơn mọi build kiểu cũ (1, 2, 3, …).
 * Bản cũ trước 1.4.1 có version "1.3" và build 5.
 */
export interface SaloReleaseDescriptor {
  version: string;
  build: number;
  minimumSystemVersion: string;
  hardwareRequirements?: string;
  archive: SaloReleaseFile & { edSignature: string };
  dmg: SaloReleaseFile;
}

export interface SaloRelease extends SaloReleaseDescriptor {
  publishedAt: string;
  notes: string;
  uploadedBy: { id: number; name: string } | null;
}

function fail(message: string): never {
  throw new BadRequestException(message);
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : '';
}

function positiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    fail(`release.json: ${label} phải là số nguyên dương`);
  }
  return value;
}

/** Đọc + kiểm tra release.json; sai thì báo lỗi tiếng Việt rõ trường nào. */
export function parseReleaseDescriptor(raw: string): SaloReleaseDescriptor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail('release.json không đọc được (không phải JSON hợp lệ)');
  }
  if (!isRecord(parsed)) fail('release.json rỗng');
  const data = parsed;

  const version = text(data.version);
  if (!VERSION_RE.test(version)) {
    fail(`release.json: phiên bản "${version}" không hợp lệ (vd. 1.2)`);
  }
  const build = positiveInt(data.build, 'build');
  const minimumSystemVersion = text(data.minimumSystemVersion);
  if (!VERSION_RE.test(minimumSystemVersion)) {
    fail('release.json: minimumSystemVersion không hợp lệ');
  }
  const hardwareRequirements =
    data.hardwareRequirements == null
      ? undefined
      : text(data.hardwareRequirements);
  if (
    hardwareRequirements !== undefined &&
    !HARDWARE_RE.test(hardwareRequirements)
  ) {
    fail('release.json: hardwareRequirements không hợp lệ');
  }

  // Tên mới `Salo-1.4.1`; tên cũ `Salo-1.3-5` vẫn nhận để tải lên được các thư mục dist/ đã build trước đây.
  const names = [`Salo-${version}`, `Salo-${version}-${build}`];
  const archive = record(data.archive);
  const base = names.find((name) => archive.file === `${name}.zip`);
  if (!base) {
    fail(`release.json: file zip phải tên ${names[0]}.zip`);
  }
  const archiveLength = positiveInt(archive.length, 'archive.length');
  const edSignature = text(archive.edSignature);
  if (!SIGNATURE_RE.test(edSignature)) {
    fail('release.json: thiếu hoặc sai chữ ký EdDSA (archive.edSignature)');
  }
  const dmg = record(data.dmg);
  if (dmg.file !== `${base}.dmg`) {
    fail(`release.json: file dmg phải tên ${base}.dmg`);
  }
  const dmgLength = positiveInt(dmg.length, 'dmg.length');

  return {
    version,
    build,
    minimumSystemVersion,
    ...(hardwareRequirements ? { hardwareRequirements } : {}),
    archive: { file: `${base}.zip`, length: archiveLength, edSignature },
    dmg: { file: `${base}.dmg`, length: dmgLength },
  };
}

/** "1.4.1"; bản cũ (phiên bản chưa gồm build) kèm build: "1.3 (build 5)". */
export function releaseLabel(release: { version: string; build: number }) {
  return release.version.split('.').length >= 3
    ? release.version
    : `${release.version} (build ${release.build})`;
}

/** File zip bắt đầu bằng "PK\x03\x04". */
export function looksLikeZip(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

/** Ảnh đĩa macOS (UDIF) kết thúc bằng khối 512 byte mở đầu "koly". */
export function looksLikeDmg(buffer: Buffer): boolean {
  if (buffer.length < 512) return false;
  return (
    buffer.toString('ascii', buffer.length - 512, buffer.length - 508) ===
    'koly'
  );
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** CDATA không được chứa "]]>": tách thành hai khối. */
function cdata(value: string): string {
  return `<![CDATA[${value.split(']]>').join(']]]]><![CDATA[>')}]]>`;
}

/**
 * appcast.xml (Sparkle 2), mới nhất trước. URL file là tương đối (`files/<tên>`): Sparkle ghép với địa chỉ
 * appcast, nên đúng cả sau Cloudflare / nginx mà không cần biết host công khai.
 */
export function buildAppcast(
  releases: SaloRelease[],
  limit = APPCAST_LIMIT,
): string {
  const items = [...releases]
    .sort((a, b) => b.build - a.build)
    .slice(0, limit)
    .map((r) => {
      const lines = [
        `      <title>${escapeXml(r.version)}</title>`,
        `      <pubDate>${new Date(r.publishedAt).toUTCString()}</pubDate>`,
        `      <sparkle:version>${r.build}</sparkle:version>`,
        `      <sparkle:shortVersionString>${escapeXml(r.version)}</sparkle:shortVersionString>`,
        `      <sparkle:minimumSystemVersion>${escapeXml(r.minimumSystemVersion)}</sparkle:minimumSystemVersion>`,
      ];
      if (r.hardwareRequirements) {
        lines.push(
          `      <sparkle:hardwareRequirements>${escapeXml(r.hardwareRequirements)}</sparkle:hardwareRequirements>`,
        );
      }
      if (r.notes.trim()) {
        lines.push(
          `      <description sparkle:format="markdown">${cdata(r.notes)}</description>`,
        );
      }
      lines.push(
        `      <enclosure url="files/${escapeXml(r.archive.file)}" length="${r.archive.length}" type="application/octet-stream" sparkle:edSignature="${escapeXml(r.archive.edSignature)}"/>`,
      );
      return `    <item>\n${lines.join('\n')}\n    </item>`;
    });
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">',
    '  <channel>',
    '    <title>Salo</title>',
    ...items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}
