/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- Prisma giả trong bộ nhớ */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Salo2StickersService } from './salo2-stickers.service';
import {
  cleanPackName,
  normalizeStickerImage,
  reorderIds,
  safeStoredName,
  stickerFileName,
} from './salo2-stickers.util';

function sortRows<T extends { sortOrder: number; id: number }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}

/** Prisma giả trong bộ nhớ: chỉ đủ các truy vấn service dùng. */
function makePrisma() {
  const packs: any[] = [];
  const stickers: any[] = [];
  let packSeq = 0;
  let stickerSeq = 0;
  let clock = Date.parse('2026-12-18T03:00:00Z');
  const tick = () => new Date((clock += 1000));
  const withStickers = (p: any) => ({
    ...p,
    stickers: sortRows(stickers.filter((s) => s.packId === p.id)),
  });
  const salo2StickerPack = {
    findMany: async ({ select }: any = {}) =>
      sortRows(packs).map((p) => (select ? { id: p.id } : withStickers(p))),
    findUnique: async ({ where }: any) => {
      const p = packs.find((x) => x.id === where.id);
      return p ? withStickers(p) : null;
    },
    findFirst: async () => sortRows(packs).at(-1) ?? null,
    count: async () => packs.length,
    create: async ({ data }: any) => {
      const now = tick();
      const p = { id: ++packSeq, ...data, createdAt: now, updatedAt: now };
      packs.push(p);
      return p;
    },
    update: async ({ where, data }: any) => {
      const p = packs.find((x) => x.id === where.id);
      Object.assign(p, data, { updatedAt: data.updatedAt ?? tick() });
      return p;
    },
    delete: async ({ where }: any) => {
      packs.splice(
        packs.findIndex((x) => x.id === where.id),
        1,
      );
      for (let i = stickers.length - 1; i >= 0; i--) {
        if (stickers[i].packId === where.id) stickers.splice(i, 1);
      }
    },
  };
  const salo2Sticker = {
    findMany: async ({ where }: any) =>
      sortRows(stickers.filter((s) => s.packId === where.packId)).map((s) => ({
        id: s.id,
      })),
    findUnique: async ({ where }: any) =>
      stickers.find((s) => s.id === where.id) ?? null,
    findFirst: async ({ where }: any) =>
      sortRows(stickers.filter((s) => s.packId === where.packId)).at(-1) ??
      null,
    count: async ({ where }: any) =>
      stickers.filter((s) => s.packId === where.packId).length,
    create: async ({ data }: any) => {
      const s = { id: ++stickerSeq, ...data };
      stickers.push(s);
      return s;
    },
    update: async ({ where, data }: any) =>
      Object.assign(
        stickers.find((s) => s.id === where.id),
        data,
      ),
    delete: async ({ where }: any) => {
      stickers.splice(
        stickers.findIndex((s) => s.id === where.id),
        1,
      );
    },
  };
  return {
    salo2StickerPack,
    salo2Sticker,
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
    packs,
    stickers,
  };
}

const IMG = { buffer: Buffer.from('fake'), mimetype: 'image/png', size: 4 };

describe('Salo2StickersService', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let service: Salo2StickersService;
  let dir: string;

  beforeEach(() => {
    process.env.API_URL = 'https://api.test';
    prisma = makePrisma();
    service = new Salo2StickersService(prisma as any);
    dir = mkdtempSync(join(tmpdir(), 'salo2-stickers-'));
    service.storeDir = () => dir;
    service.normalize = async () => ({
      data: Buffer.from('png'),
      width: 320,
      height: 240,
      ext: 'png' as const,
    });
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('tạo bộ theo thứ tự, gọn tên, từ chối tên rỗng', async () => {
    const a = await service.createPack('  Diệp   Trà  ', 7);
    const b = await service.createPack('Gấu');
    expect(a).toMatchObject({ name: 'Diệp Trà', stickers: [] });
    expect(prisma.packs[0].createdById).toBe(7);
    expect((await service.list()).packs.map((p) => p.id)).toEqual([a.id, b.id]);
    await expect(service.createPack('   ')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.createPack('x'.repeat(81))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('thêm ảnh: lưu PNG vào thư mục sticker, trả link công khai, bộ được đánh dấu vừa đổi', async () => {
    const pack = await service.createPack('Diệp Trà');
    const before = prisma.packs[0].updatedAt;
    const out = await service.addSticker(pack.id, IMG);
    expect(out.stickers).toHaveLength(1);
    expect(out.stickers[0]).toMatchObject({ width: 320, height: 240 });
    expect(out.stickers[0].url).toMatch(
      /^https:\/\/api\.test\/uploads\/salo2-stickers\/\d+-[0-9a-f]{16}\.png$/,
    );
    expect(readdirSync(dir)).toHaveLength(1);
    expect(prisma.packs[0].updatedAt.getTime()).toBeGreaterThan(
      before.getTime(),
    );
  });

  it('từ chối ảnh sai loại, quá 5 MB, không đọc được, bộ không tồn tại', async () => {
    const pack = await service.createPack('Diệp Trà');
    await expect(service.addSticker(pack.id, undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.addSticker(pack.id, { ...IMG, mimetype: 'image/svg+xml' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.addSticker(pack.id, { ...IMG, size: 5 * 1024 * 1024 + 1 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    service.normalize = async () => {
      throw new Error('bad');
    };
    await expect(service.addSticker(pack.id, IMG)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.addSticker(999, IMG)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('xoá sticker và xoá bộ thì xoá luôn file ảnh', async () => {
    const pack = await service.createPack('Diệp Trà');
    let view = await service.addSticker(pack.id, IMG);
    view = await service.addSticker(pack.id, IMG);
    expect(readdirSync(dir)).toHaveLength(2);
    view = await service.deleteSticker(view.stickers[0].id);
    expect(view.stickers).toHaveLength(1);
    expect(readdirSync(dir)).toHaveLength(1);
    await service.deletePack(pack.id);
    expect(readdirSync(dir)).toHaveLength(0);
    expect((await service.list()).packs).toEqual([]);
    await expect(service.deletePack(pack.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('sắp xếp bộ và sticker, bỏ id lạ, id thiếu xếp sau', async () => {
    const a = await service.createPack('A');
    const b = await service.createPack('B');
    const c = await service.createPack('C');
    const out = await service.orderPacks([c.id, 999, a.id]);
    expect(out.packs.map((p) => p.name)).toEqual(['C', 'A', 'B']);

    await service.addSticker(b.id, IMG);
    await service.addSticker(b.id, IMG);
    const view = await service.addSticker(b.id, IMG);
    const [s1, s2, s3] = view.stickers.map((s) => s.id);
    const re = await service.orderStickers(b.id, [s3, s1]);
    expect(re.stickers.map((s) => s.id)).toEqual([s3, s1, s2]);
  });

  it('đổi tên bộ', async () => {
    const pack = await service.createPack('A');
    expect((await service.renamePack(pack.id, ' Gấu Lermao ')).name).toBe(
      'Gấu Lermao',
    );
    await expect(service.renamePack(pack.id, '')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.renamePack(999, 'B')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('salo2-stickers util', () => {
  it('cleanPackName', () => {
    expect(cleanPackName(' a  b ')).toBe('a b');
    expect(cleanPackName('')).toBeNull();
    expect(cleanPackName(3)).toBeNull();
  });

  it('reorderIds', () => {
    expect(reorderIds([1, 2, 3], [3, 3, 9, 1])).toEqual([3, 1, 2]);
    expect(reorderIds([1, 2], [])).toEqual([1, 2]);
  });

  it('stickerFileName + safeStoredName chặn đường dẫn lạ', () => {
    const name = stickerFileName(1797000000000, 'png', () => 0.5);
    expect(name).toBe('1797000000000-8888888888888888.png');
    expect(safeStoredName(`salo2-stickers/${name}`)).toBe(name);
    expect(safeStoredName('salo2-stickers/../contracts/a.pdf')).toBeNull();
    expect(safeStoredName('products/a.png')).toBeNull();
    expect(safeStoredName('salo2-stickers/1-8888888888888888.webp')).toBe(
      '1-8888888888888888.webp',
    );
    expect(safeStoredName('salo2-stickers/1-8888888888888888.gif')).toBeNull();
  });

  it('normalizeStickerImage thu nhỏ còn cạnh dài 512 px, giữ PNG trong suốt, không phóng to', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sharp = require('sharp');
    const big = await sharp({
      create: {
        width: 1024,
        height: 600,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .png()
      .toBuffer();
    const out = await normalizeStickerImage(big);
    expect([out.width, out.height]).toEqual([512, 300]);
    const meta = await sharp(out.data).metadata();
    expect(meta.format).toBe('png');
    expect(meta.hasAlpha).toBe(true);

    const small = await sharp({
      create: {
        width: 100,
        height: 80,
        channels: 3,
        background: { r: 255, g: 0, b: 0 },
      },
    })
      .jpeg()
      .toBuffer();
    const keep = await normalizeStickerImage(small);
    expect([keep.width, keep.height]).toEqual([100, 80]);
    expect(keep.ext).toBe('png');
  });

  it('normalizeStickerImage giữ ảnh động: GIF 3 khung → WebP động 3 khung, cạnh ≤ 512 px', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sharp = require('sharp');
    const frame = (r: number) =>
      sharp({
        create: {
          width: 600,
          height: 600,
          channels: 4,
          background: { r, g: 0, b: 0, alpha: 0.5 },
        },
      })
        .raw()
        .toBuffer();
    const frames = await Promise.all([frame(255), frame(0), frame(128)]);
    const gif = await sharp(Buffer.concat(frames), {
      raw: { width: 600, height: 1800, channels: 4, pageHeight: 600 },
    } as never)
      .gif()
      .toBuffer();
    const out = await normalizeStickerImage(gif);
    expect(out.ext).toBe('webp');
    expect([out.width, out.height]).toEqual([512, 512]);
    const meta = await sharp(out.data, { animated: true }).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.pages).toBe(3);
  });
});
