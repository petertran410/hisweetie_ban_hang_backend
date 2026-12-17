import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CarrierGeocoder } from './carrier-geocoder';
import type { CarrierDto, CarrierQueryDto } from './dto/carrier.dto';
import {
  CODE_LOCK_TX_OPTIONS,
  lockDocumentCode,
} from '../common/document-code-lock.util';

export type CarrierRegion = 'SG' | 'HN';
/** Đầu mã theo vùng của chi nhánh POS: Kho Sài Gòn → CXSG, Kho Hà Nội → CXHN */
const codePrefix = (region: CarrierRegion) => `CX${region}`;
/** Số chành tối đa lấy toạ độ mỗi lần bấm "Cập nhật toạ độ" */
const GEOCODE_BATCH = 50;

const clean = (s?: string | null) => {
  const v = (s ?? '').replace(/\s+/g, ' ').trim();
  return v || null;
};

/** Vùng (SG / HN) của chi nhánh POS, theo mã chi nhánh (KHO_SG, KHO_HN_1, VP_HN…) rồi tới tên. */
export function branchRegion(branch: {
  code: string | null;
  name: string;
}): CarrierRegion | null {
  const byCode = /(?:^|_)(SG|HN)(?:_|$)/i.exec(branch.code ?? '')?.[1];
  if (byCode) return byCode.toUpperCase() as CarrierRegion;
  if (/sài gòn|hồ chí minh|hcm/i.test(branch.name)) return 'SG';
  if (/hà nội/i.test(branch.name)) return 'HN';
  return null;
}

/**
 * Mã tự sinh theo vùng chi nhánh: CXSG0001 (Sài Gòn) / CXHN0001 (Hà Nội), đánh số riêng từng vùng,
 * lấy số lớn nhất hiện có của vùng + 1.
 */
export function nextCarrierCode(existing: string[], region: CarrierRegion) {
  const prefix = codePrefix(region);
  const max = existing.reduce((m, c) => {
    const n = new RegExp(`^${prefix}(\\d+)$`).exec(c)?.[1];
    return n ? Math.max(m, Number(n)) : m;
  }, 0);
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}

/** Chành xe (nhà xe / chành vận chuyển hàng đi tỉnh): danh sách, thêm / sửa / xoá, toạ độ từ địa chỉ. */
@Injectable()
export class CarriersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly geocoder: CarrierGeocoder,
  ) {}

  async findAll(q: CarrierQueryDto) {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 50;
    const search = clean(q.search);
    const where: Prisma.CarrierWhereInput = {
      ...(q.branchId ? { branchId: q.branchId } : {}),
      ...(q.type === 'none' ? { type: null } : q.type ? { type: q.type } : {}),
      ...(search
        ? {
            OR: (
              [
                'code',
                'name',
                'phone',
                'destinationArea',
                'yard',
                'pickupAddress',
              ] as const
            ).map((f) => ({ [f]: { contains: search, mode: 'insensitive' } })),
          }
        : {}),
    };
    const [total, data] = await Promise.all([
      this.prisma.carrier.count({ where }),
      this.prisma.carrier.findMany({
        where,
        include: { branch: { select: { id: true, name: true } } },
        orderBy: [{ branchId: 'asc' }, { code: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      data,
      total,
      page,
      pageSize,
      geocoding: { configured: this.geocoder.configured },
    };
  }

  async findOne(id: number) {
    const carrier = await this.prisma.carrier.findUnique({ where: { id } });
    if (!carrier) throw new NotFoundException('Không tìm thấy chành xe');
    return carrier;
  }

  async create(dto: CarrierDto, userId?: number) {
    const data = this.normalize(dto);
    const region = await this.regionOf(data.branchId);
    const userCode = clean(dto.code)?.toUpperCase();
    if (userCode) await this.assertCodeFree(userCode);
    const coords = await this.geocoder.geocode(data.pickupAddress, region);
    // Mã tự sinh: tính và lưu trong 1 giao dịch có khóa theo vùng (xem
    // document-code-lock.util) để 2 lần thêm cùng lúc không ra trùng mã.
    return this.prisma.$transaction(async (tx) => {
      let code = userCode;
      if (!code) {
        const prefix = codePrefix(region);
        await lockDocumentCode(tx, `carriers.generateCode:${prefix}`);
        const existing = await tx.carrier.findMany({
          where: { code: { startsWith: prefix } },
          select: { code: true },
        });
        code = nextCarrierCode(
          existing.map((c) => c.code),
          region,
        );
      }
      return tx.carrier.create({
        data: {
          ...data,
          code,
          ...this.coordData(coords),
          createdBy: userId ?? null,
          updatedBy: userId ?? null,
        },
      });
    }, CODE_LOCK_TX_OPTIONS);
  }

  async update(id: number, dto: CarrierDto, userId?: number) {
    const current = await this.findOne(id);
    const data = this.normalize(dto);
    const code = clean(dto.code)?.toUpperCase() ?? current.code;
    if (code !== current.code) await this.assertCodeFree(code, id);
    const region = await this.regionOf(data.branchId);
    // Đổi địa chỉ nhận hàng / chi nhánh, hoặc chưa có toạ độ → lấy lại toạ độ
    const regeocode =
      data.pickupAddress !== current.pickupAddress ||
      data.branchId !== current.branchId ||
      current.latitude === null;
    const coords = regeocode
      ? this.coordData(await this.geocoder.geocode(data.pickupAddress, region))
      : {};
    return this.prisma.carrier.update({
      where: { id },
      data: { ...data, code, ...coords, updatedBy: userId ?? null },
    });
  }

  async remove(id: number) {
    await this.findOne(id);
    await this.prisma.carrier.delete({ where: { id } });
    return { ok: true };
  }

  /** Lấy toạ độ cho các chành chưa có (vd dữ liệu nhập từ sheet, hoặc lưu lúc chưa có key). */
  async geocodeMissing() {
    if (!this.geocoder.configured)
      throw new BadRequestException(
        'Chưa cấu hình key TrackAsia (NEXT_PUBLIC_TRACKASIA_API_KEY) nên chưa lấy được toạ độ',
      );
    const rows = await this.prisma.carrier.findMany({
      where: { latitude: null, pickupAddress: { not: null } },
      select: {
        id: true,
        pickupAddress: true,
        branch: { select: { code: true, name: true } },
      },
      orderBy: { id: 'asc' },
      take: GEOCODE_BATCH,
    });
    let updated = 0;
    for (const r of rows) {
      const region = branchRegion(r.branch);
      const coords =
        region && (await this.geocoder.geocode(r.pickupAddress!, region));
      if (!coords) continue;
      await this.prisma.carrier.update({
        where: { id: r.id },
        data: this.coordData(coords),
      });
      updated++;
    }
    const remaining = await this.prisma.carrier.count({
      where: { latitude: null, pickupAddress: { not: null } },
    });
    return { checked: rows.length, updated, remaining };
  }

  private normalize(dto: CarrierDto) {
    const required = (v: string | undefined, label: string) => {
      const c = clean(v);
      if (!c) throw new BadRequestException(`Nhập ${label}`);
      return c;
    };
    return {
      branchId: dto.branchId,
      type: dto.type,
      destinationArea: required(dto.destinationArea, 'khu vực đến'),
      name: required(dto.name, 'tên chành'),
      yard: clean(dto.yard),
      pickupAddress: required(dto.pickupAddress, 'địa chỉ nhận hàng'),
      destinationAddress: clean(dto.destinationAddress),
      phone: required(dto.phone, 'SĐT chành'),
      cutoff: clean(dto.cutoff),
      feeBanTai: dto.feeBanTai ?? null,
      feeTaiNho: dto.feeTaiNho ?? null,
      feeTaiLon: dto.feeTaiLon ?? null,
      feeXeMay: dto.feeXeMay ?? null,
      note: clean(dto.note),
    };
  }

  /** Chi nhánh POS của chành phải thuộc vùng Sài Gòn / Hà Nội (để sinh mã và lấy toạ độ). */
  private async regionOf(branchId: number) {
    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
      select: { code: true, name: true },
    });
    if (!branch) throw new BadRequestException('Chi nhánh không tồn tại');
    const region = branchRegion(branch);
    if (!region)
      throw new BadRequestException(
        `Chi nhánh "${branch.name}" không thuộc Sài Gòn / Hà Nội`,
      );
    return region;
  }

  private coordData(coords: { lat: number; lng: number } | null) {
    return coords
      ? { latitude: coords.lat, longitude: coords.lng, geocodedAt: new Date() }
      : { latitude: null, longitude: null, geocodedAt: null };
  }

  private async assertCodeFree(code: string, exceptId?: number) {
    const dup = await this.prisma.carrier.findFirst({
      where: { code, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (dup) throw new BadRequestException(`Mã chành xe "${code}" đã tồn tại`);
  }
}
