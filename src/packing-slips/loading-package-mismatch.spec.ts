import {
  compareLoadingPackages,
  findLoadingPackageMismatch,
  loadingPackageSignature,
} from './loading-package-mismatch';
import { LarkLoadingPackagesNotificationService } from '../lark-sync/services/lark-loading-packages-notification.service';

const slip = (
  numberOfPackages: number,
  invPkg: number | null,
  kgPkg: number | null,
) => ({
  code: 'BD1',
  branchId: 1,
  numberOfPackages,
  docs: [
    {
      invoiceId: 10,
      consignmentId: null,
      code: 'HD10',
      numberOfPackages: invPkg,
    },
    {
      invoiceId: null,
      consignmentId: 20,
      code: 'KG20',
      numberOfPackages: kgPkg,
    },
  ],
});
const row = (
  invoiceId: number | null,
  consignmentId: number | null,
  numberOfPackages: number | null,
  code = 'DLD1',
) => ({ invoiceId, consignmentId, numberOfPackages, packingLoading: { code } });

describe('compareLoadingPackages', () => {
  const loading = [row(10, null, 3), row(null, 20, 2)];

  it('từng chứng từ khớp → không cảnh báo', () => {
    expect(compareLoadingPackages(slip(5, 3, 2), loading)).toBeNull();
  });

  it('chỉ trả chứng từ lệch', () => {
    const m = compareLoadingPackages(slip(4, 3, 1), loading);
    expect(m).toEqual({
      slipCode: 'BD1',
      branchId: 1,
      docs: [
        {
          kind: 'consignment',
          code: 'KG20',
          loadingPackages: 2,
          deliveryPackages: 1,
          loadingCode: 'DLD1',
        },
      ],
    });
  });

  it('tổng khớp nhưng từng chứng từ lệch → vẫn cảnh báo cả hai', () => {
    expect(
      compareLoadingPackages(slip(5, 2, 3), loading)?.docs.map((d) => d.code),
    ).toEqual(['HD10', 'KG20']);
  });

  it('lấy dòng loading gần nhất (rows xếp mới → cũ)', () => {
    const m = compareLoadingPackages(slip(5, 3, 2), [
      row(10, null, 7, 'DLD2'),
      ...loading,
    ]);
    expect(m?.docs).toHaveLength(1);
    expect(m?.docs[0]).toMatchObject({
      code: 'HD10',
      loadingPackages: 7,
      loadingCode: 'DLD2',
    });
  });

  it('báo đơn cũ 1 chứng từ → số kiện giao = tổng báo đơn', () => {
    const old = slip(4, null, null);
    const m = compareLoadingPackages({ ...old, docs: [old.docs[0]] }, loading);
    expect(m?.docs[0]).toMatchObject({
      deliveryPackages: 4,
      loadingPackages: 3,
    });
  });

  it('bỏ qua: báo đơn cũ nhiều chứng từ, loading chưa có số kiện, tách giao', () => {
    expect(compareLoadingPackages(slip(9, null, null), loading)).toBeNull();
    expect(
      compareLoadingPackages(slip(9, 1, 1), [row(10, null, null)]),
    ).toBeNull();
    expect(
      compareLoadingPackages(
        slip(4, 3, 1),
        loading,
        new Set(['consignment:20']),
      ),
    ).toBeNull();
  });
});

describe('findLoadingPackageMismatch', () => {
  const prisma = (otherSlips: unknown[] = []) => ({
    packingSlip: {
      findUnique: jest.fn().mockResolvedValue({
        code: 'BD1',
        branchId: 1,
        numberOfPackages: 2,
        cancelledAt: null,
        invoices: [
          {
            invoiceId: 10,
            consignmentId: null,
            numberOfPackages: 2,
            invoice: { code: 'HD10' },
            consignment: null,
          },
        ],
      }),
    },
    packingSlipInvoice: { findMany: jest.fn().mockResolvedValue(otherSlips) },
    packingLoadingInvoice: {
      findMany: jest.fn().mockResolvedValue([row(10, null, 3)]),
    },
  });

  it('lệch → cảnh báo', async () => {
    const m = await findLoadingPackageMismatch(prisma(), 1);
    expect(loadingPackageSignature(m)).toBe('[["HD10",3,2,"DLD1"]]');
  });

  it('hoá đơn còn ở báo đơn giao hàng khác (tách giao) → không so', async () => {
    expect(
      await findLoadingPackageMismatch(
        prisma([{ invoiceId: 10, consignmentId: null }]),
        1,
      ),
    ).toBeNull();
  });
});

describe('LarkLoadingPackagesNotificationService.buildCard', () => {
  it('bảng: mỗi chứng từ lệch 1 dòng, cột Loading / Giao hàng', () => {
    const svc = new LarkLoadingPackagesNotificationService(
      {} as any,
      {} as any,
      { get: () => 'https://pos.example' } as any,
    );
    const card = svc.buildCard(
      {
        slipCode: 'BD1',
        branchId: 1,
        docs: [
          {
            kind: 'invoice',
            code: 'HD10',
            loadingPackages: 5,
            deliveryPackages: 4,
            loadingCode: 'DLD1',
          },
          {
            kind: 'consignment',
            code: 'KG20',
            loadingPackages: 1,
            deliveryPackages: 2,
            loadingCode: 'DLD1',
          },
        ],
      },
      'create',
      'Kho Sài Gòn',
      'An',
    );
    expect(JSON.stringify(card)).toContain('SỐ KIỆN GIAO HÀNG KHÁC LOADING');
    const table = (
      card.elements as {
        tag: string;
        columns?: { display_name: string }[];
        rows?: Record<string, string>[];
      }[]
    ).find((e) => e.tag === 'table');
    expect(table?.columns?.map((c) => c.display_name)).toEqual([
      'Hoá đơn / Ký gửi',
      'Loading',
      'Giao hàng',
    ]);
    expect(table?.rows).toHaveLength(2);
    expect(table?.rows?.[0].doc).toContain('/don-hang/hoa-don?Code=HD10');
    expect(table?.rows?.[0].loading).toMatch(/^5 \(\[DLD1\]/);
    expect(table?.rows?.[0].delivery).toBe("<font color='red'>**4**</font>");
    expect(table?.rows?.[1].delivery).toBe("<font color='orange'>**2**</font>");
  });
});
