/** Thư mục con dưới uploads/ chứa ảnh sticker (phục vụ công khai như ảnh sản phẩm). */
export const STICKER_SUBFOLDER = 'salo2-stickers';

export const PACK_NAME_MAX = 80;
export const MAX_PACKS = 50;
export const MAX_STICKERS_PER_PACK = 120;
/** Dung lượng tối đa của ảnh gửi lên (trước khi thu nhỏ). */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** Cạnh dài nhất của ảnh sticker sau khi thu nhỏ (giữ tỉ lệ, không phóng to). */
export const STICKER_MAX_SIDE = 512;

export const STICKER_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

/** Tên bộ đã gọn khoảng trắng; `null` khi rỗng hoặc quá dài. */
export function cleanPackName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/\s+/g, ' ').trim();
  if (!name || [...name].length > PACK_NAME_MAX) return null;
  return name;
}

/**
 * Thứ tự mới cho `current` (id đang có, theo thứ tự cũ) khi người dùng gửi `wanted`:
 * id lạ / trùng bị bỏ, id thiếu giữ thứ tự cũ và xếp sau cùng. Trả về danh sách id đủ và duy nhất.
 */
export function reorderIds(current: number[], wanted: number[]): number[] {
  const known = new Set(current);
  const out: number[] = [];
  for (const id of wanted) {
    if (known.has(id) && !out.includes(id)) out.push(id);
  }
  for (const id of current) {
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** Tên file ngẫu nhiên cho ảnh sticker đã chuẩn hoá (PNG tĩnh / WebP động). */
export function stickerFileName(
  now: number,
  ext: 'png' | 'webp' = 'png',
  random: () => number = Math.random,
): string {
  const hex = Array.from({ length: 16 }, () =>
    Math.floor(random() * 16).toString(16),
  ).join('');
  return `${now}-${hex}.${ext}`;
}

/** Tên file an toàn lấy lại từ đường dẫn đã lưu (chặn `..`, `/`). */
export function safeStoredName(path: string): string | null {
  const prefix = `${STICKER_SUBFOLDER}/`;
  if (!path.startsWith(prefix)) return null;
  const name = path.slice(prefix.length);
  return /^[0-9]+-[0-9a-f]{16}\.(png|webp)$/.test(name) ? name : null;
}

type SharpPipeline = {
  rotate(): SharpPipeline;
  resize(options: Record<string, unknown>): SharpPipeline;
  png(options?: Record<string, unknown>): SharpPipeline;
  webp(options?: Record<string, unknown>): SharpPipeline;
  metadata(): Promise<{ pages?: number }>;
  toBuffer(options: { resolveWithObject: true }): Promise<{
    data: Buffer;
    info: { width: number; height: number; pageHeight?: number };
  }>;
};
type SharpFn = (
  input: Buffer,
  options?: { failOn?: string; animated?: boolean },
) => SharpPipeline;

export type StickerImage = {
  data: Buffer;
  width: number;
  height: number;
  /** png: ảnh tĩnh (giữ nền trong suốt); webp: ảnh động (GIF / WebP động). */
  ext: 'png' | 'webp';
};

const FIT = {
  width: STICKER_MAX_SIDE,
  height: STICKER_MAX_SIDE,
  fit: 'inside',
  withoutEnlargement: true,
};

/**
 * Chuẩn hoá ảnh sticker, thu nhỏ để cạnh dài nhất ≤ 512 px (không phóng to), giữ nền trong suốt:
 * ảnh tĩnh → PNG (xoay theo EXIF); ảnh động (GIF / WebP nhiều khung) → WebP động, giữ mọi khung.
 */
export async function normalizeStickerImage(
  buffer: Buffer,
): Promise<StickerImage> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sharp = require('sharp') as SharpFn;
  const meta = await sharp(buffer, {
    failOn: 'error',
    animated: true,
  }).metadata();
  const pages = meta.pages ?? 1;
  if (pages > 1) {
    const { data, info } = await sharp(buffer, {
      failOn: 'error',
      animated: true,
    })
      .resize(FIT)
      .webp({ quality: 90, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    const height = info.pageHeight ?? Math.round(info.height / pages);
    return { data, width: info.width, height, ext: 'webp' };
  }
  const { data, info } = await sharp(buffer, { failOn: 'error' })
    .rotate()
    .resize(FIT)
    .png({ compressionLevel: 9 })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, ext: 'png' };
}
