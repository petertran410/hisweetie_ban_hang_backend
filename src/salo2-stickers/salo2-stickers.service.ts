import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { mkdir, unlink, writeFile } from 'fs/promises';
import { join } from 'path';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { uploadRoot } from '../upload/upload-paths.util';
import {
  cleanPackName,
  MAX_PACKS,
  MAX_STICKERS_PER_PACK,
  MAX_UPLOAD_BYTES,
  normalizeStickerImage,
  reorderIds,
  safeStoredName,
  STICKER_MIMES,
  STICKER_SUBFOLDER,
  StickerImage,
  stickerFileName,
} from './salo2-stickers.util';

export type StickerView = {
  id: number;
  url: string;
  width: number;
  height: number;
};
export type StickerPackView = {
  id: number;
  name: string;
  updatedAt: string;
  stickers: StickerView[];
};

type UploadedImage = { buffer: Buffer; mimetype: string; size: number };

const PACK_INCLUDE = {
  stickers: {
    orderBy: [{ sortOrder: 'asc' as const }, { id: 'asc' as const }],
  },
} satisfies Prisma.Salo2StickerPackInclude;
type PackRow = Prisma.Salo2StickerPackGetPayload<{
  include: typeof PACK_INCLUDE;
}>;

/**
 * Salo2 — Bộ sticker dùng chung của công ty. Mọi tài khoản Salo2 đọc được; chỉ quyền `salo:manage` tạo / sửa
 * (kiểm ở controller). Ảnh được chuẩn hoá (PNG tĩnh / WebP động, ≤ 512 px) và lưu dưới uploads/salo2-stickers/.
 */
@Injectable()
export class Salo2StickersService {
  private readonly logger = new Logger(Salo2StickersService.name);

  /** Chuẩn hoá ảnh và thư mục lưu (test thay được). */
  normalize: typeof normalizeStickerImage = normalizeStickerImage;
  storeDir: () => string = () => join(uploadRoot(), STICKER_SUBFOLDER);

  constructor(private readonly prisma: PrismaService) {}

  private fileUrl(path: string): string {
    const base = process.env.API_URL || 'http://localhost:3060';
    return `${base}/uploads/${path}`;
  }

  private view(pack: PackRow): StickerPackView {
    return {
      id: pack.id,
      name: pack.name,
      updatedAt: pack.updatedAt.toISOString(),
      stickers: pack.stickers.map((s) => ({
        id: s.id,
        url: this.fileUrl(s.path),
        width: s.width,
        height: s.height,
      })),
    };
  }

  /** Mọi bộ theo thứ tự hiển thị, kèm sticker. */
  async list(): Promise<{ packs: StickerPackView[] }> {
    const packs = await this.prisma.salo2StickerPack.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      include: PACK_INCLUDE,
    });
    return { packs: packs.map((p) => this.view(p)) };
  }

  private async pack(id: number): Promise<StickerPackView> {
    const pack = await this.prisma.salo2StickerPack.findUnique({
      where: { id },
      include: PACK_INCLUDE,
    });
    if (!pack) throw new NotFoundException('Không tìm thấy bộ sticker');
    return this.view(pack);
  }

  async createPack(
    rawName: unknown,
    userId?: number,
  ): Promise<StickerPackView> {
    const name = cleanPackName(rawName);
    if (!name) throw new BadRequestException('Tên bộ sticker không hợp lệ');
    const count = await this.prisma.salo2StickerPack.count();
    if (count >= MAX_PACKS) {
      throw new BadRequestException(`Tối đa ${MAX_PACKS} bộ sticker`);
    }
    const last = await this.prisma.salo2StickerPack.findFirst({
      orderBy: { sortOrder: 'desc' },
      select: { sortOrder: true },
    });
    const created = await this.prisma.salo2StickerPack.create({
      data: {
        name,
        sortOrder: (last?.sortOrder ?? -1) + 1,
        createdById: userId ?? null,
      },
    });
    return this.pack(created.id);
  }

  async renamePack(id: number, rawName: unknown): Promise<StickerPackView> {
    const name = cleanPackName(rawName);
    if (!name) throw new BadRequestException('Tên bộ sticker không hợp lệ');
    await this.pack(id);
    await this.prisma.salo2StickerPack.update({
      where: { id },
      data: { name },
    });
    return this.pack(id);
  }

  /** Xoá bộ và ảnh của bộ (ảnh không xoá được chỉ ghi log). */
  async deletePack(id: number): Promise<{ ok: true }> {
    const pack = await this.prisma.salo2StickerPack.findUnique({
      where: { id },
      include: { stickers: true },
    });
    if (!pack) throw new NotFoundException('Không tìm thấy bộ sticker');
    await this.prisma.salo2StickerPack.delete({ where: { id } });
    for (const s of pack.stickers) await this.removeFile(s.path);
    return { ok: true };
  }

  async orderPacks(ids: number[]): Promise<{ packs: StickerPackView[] }> {
    const current = await this.prisma.salo2StickerPack.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    const order = reorderIds(
      current.map((p) => p.id),
      ids,
    );
    await this.prisma.$transaction(
      order.map((id, sortOrder) =>
        this.prisma.salo2StickerPack.update({
          where: { id },
          data: { sortOrder },
        }),
      ),
    );
    return this.list();
  }

  /** Thêm một ảnh vào bộ: kiểm loại + dung lượng, chuẩn hoá về PNG ≤ 512 px. */
  async addSticker(
    packId: number,
    file: UploadedImage | undefined,
  ): Promise<StickerPackView> {
    if (!file?.buffer?.length) throw new BadRequestException('Chưa chọn ảnh');
    if (!STICKER_MIMES.has((file.mimetype || '').toLowerCase())) {
      throw new BadRequestException(
        'Sticker chỉ nhận ảnh PNG, JPG, WebP hoặc GIF',
      );
    }
    if (file.size > MAX_UPLOAD_BYTES || file.buffer.length > MAX_UPLOAD_BYTES) {
      throw new BadRequestException('Ảnh sticker tối đa 5 MB');
    }
    await this.pack(packId);
    const count = await this.prisma.salo2Sticker.count({ where: { packId } });
    if (count >= MAX_STICKERS_PER_PACK) {
      throw new BadRequestException(
        `Mỗi bộ tối đa ${MAX_STICKERS_PER_PACK} sticker`,
      );
    }
    let image: StickerImage;
    try {
      image = await this.normalize(file.buffer);
    } catch (err) {
      this.logger.warn(`Ảnh sticker không đọc được: ${(err as Error).message}`);
      throw new BadRequestException('Không đọc được ảnh');
    }
    const dir = this.storeDir();
    await mkdir(dir, { recursive: true });
    const name = stickerFileName(Date.now(), image.ext);
    await writeFile(join(dir, name), image.data);
    const last = await this.prisma.salo2Sticker.findFirst({
      where: { packId },
      orderBy: { sortOrder: 'desc' },
      select: { sortOrder: true },
    });
    await this.prisma.salo2Sticker.create({
      data: {
        packId,
        path: `${STICKER_SUBFOLDER}/${name}`,
        width: image.width,
        height: image.height,
        size: image.data.length,
        sortOrder: (last?.sortOrder ?? -1) + 1,
      },
    });
    await this.touch(packId);
    return this.pack(packId);
  }

  async deleteSticker(id: number): Promise<StickerPackView> {
    const sticker = await this.prisma.salo2Sticker.findUnique({
      where: { id },
    });
    if (!sticker) throw new NotFoundException('Không tìm thấy sticker');
    await this.prisma.salo2Sticker.delete({ where: { id } });
    await this.removeFile(sticker.path);
    await this.touch(sticker.packId);
    return this.pack(sticker.packId);
  }

  async orderStickers(packId: number, ids: number[]): Promise<StickerPackView> {
    await this.pack(packId);
    const current = await this.prisma.salo2Sticker.findMany({
      where: { packId },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    const order = reorderIds(
      current.map((s) => s.id),
      ids,
    );
    await this.prisma.$transaction(
      order.map((id, sortOrder) =>
        this.prisma.salo2Sticker.update({ where: { id }, data: { sortOrder } }),
      ),
    );
    await this.touch(packId);
    return this.pack(packId);
  }

  /** Đánh dấu bộ vừa đổi để Salo2 biết tải lại. */
  private async touch(packId: number) {
    await this.prisma.salo2StickerPack.update({
      where: { id: packId },
      data: { updatedAt: new Date() },
    });
  }

  private async removeFile(path: string) {
    const name = safeStoredName(path);
    if (!name) return;
    try {
      await unlink(join(this.storeDir(), name));
    } catch (err) {
      this.logger.warn(
        `Không xoá được ảnh sticker ${path}: ${(err as Error).message}`,
      );
    }
  }
}
