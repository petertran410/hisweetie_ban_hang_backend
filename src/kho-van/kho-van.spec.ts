import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { dayList, rootInvoiceCode, vnDayRange } from './kho-van-calc';
import { KHO_VAN_PERMISSION, KhoVanService } from './kho-van.service';
import { AnalyticsCacheService } from '../reports/analytics/analytics-cache';

describe('kho-van-calc', () => {
  it('hoá đơn sửa HDxxx.01 / .02 → mã hoá đơn gốc; hoá đơn thường → null', () => {
    expect(rootInvoiceCode('HD139927.01')).toBe('HD139927');
    expect(rootInvoiceCode('HD139927.02')).toBe('HD139927');
    expect(rootInvoiceCode('HD139927')).toBeNull();
  });

  it('khoảng ngày theo giờ VN → mốc UTC (gồm ngày cuối)', () => {
    const r = vnDayRange('2026-12-01', '2026-12-07');
    expect(r.start.toISOString()).toBe('2026-11-30T17:00:00.000Z');
    expect(r.end.toISOString()).toBe('2026-12-07T17:00:00.000Z');
    expect(r.days).toBe(7);
    expect(dayList('2026-11-29', '2026-12-02')).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ]);
  });
});

describe('KhoVanService — chi nhánh được xem', () => {
  const branches = [
    { id: 1, name: 'Kho Sài Gòn' },
    { id: 6, name: 'Kho Hà Nội' },
  ];
  const make = (perms: Record<number, string[]>) => {
    const prisma: any = {
      branch: { findMany: jest.fn().mockResolvedValue(branches) },
      $queryRaw: jest.fn(),
    };
    const cache = new Map<string, string[]>();
    const permissionCache: any = {
      getBranch: (u: number, b: number) => cache.get(`${u}:${b}`) ?? null,
      setBranch: (u: number, b: number, p: string[]) =>
        cache.set(`${u}:${b}`, p),
    };
    const auth: any = {
      getPermissionsForBranch: jest.fn(
        async (_u: number, b: number) => perms[b] ?? [],
      ),
    };
    const db: any = { $transaction: jest.fn() };
    return {
      svc: new KhoVanService(
        prisma,
        auth,
        permissionCache,
        db,
        new AnalyticsCacheService(),
      ),
      auth,
    };
  };

  it('chỉ chi nhánh có quyền reports:kho_van (vd Điều phối kho HN chỉ thấy Kho HN)', async () => {
    const { svc, auth } = make({
      6: [KHO_VAN_PERMISSION],
      1: ['customers:view'],
    });
    expect(await svc.branches({ id: 9 })).toEqual([
      { id: 6, name: 'Kho Hà Nội' },
    ]);
    // lần sau đọc cache quyền theo chi nhánh
    await svc.branches({ id: 9 });
    expect(auth.getPermissionsForBranch).toHaveBeenCalledTimes(2);
  });

  it('Super Admin thấy mọi chi nhánh', async () => {
    const { svc } = make({});
    expect(await svc.branches({ id: 1, roles: ['Super Admin'] })).toEqual(
      branches,
    );
  });

  it('chọn chi nhánh không có quyền → 403; quá 92 ngày → 400; không chi nhánh nào → 403', async () => {
    const { svc } = make({ 6: [KHO_VAN_PERMISSION] });
    await expect(
      svc.overview(
        { id: 9 },
        { from: '2026-12-01', to: '2026-12-07', branchId: 1 },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.overview({ id: 9 }, { from: '2026-01-01', to: '2026-12-07' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    // thời gian tạo phiếu phải đủ cả 2 ngày
    await expect(
      svc.packing(
        { id: 9 },
        { from: '2026-12-01', to: '2026-12-07', slipFrom: '2026-12-07' },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    const none = make({});
    await expect(
      none.svc.packing({ id: 9 }, { from: '2026-12-01', to: '2026-12-07' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
