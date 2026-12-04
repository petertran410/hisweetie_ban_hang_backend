import {
  compareLoadingPackages,
  findLoadingPackageMismatch,
  loadingPackageSignature,
} from './loading-package-mismatch';
import { LarkLoadingPackagesNotificationService } from '../lark-sync/services/lark-loading-packages-notification.service';

const slip = (numberOfPackages: number) => ({
  code: 'BD1',
  branchId: 1,
  numberOfPackages,
  docs: [
    { invoiceId: 10, consignmentId: null, code: 'HD10' },
    { invoiceId: null, consignmentId: 20, code: 'KG20' },
  ],
});
const row = (
  invoiceId: number | null,
  consignmentId: number | null,
  numberOfPackages: number | null,
  code = 'DLD1',
) => ({ invoiceId, consignmentId, numberOfPackages, packingLoading: { code } });

describe('compareLoadingPackages', () => {
  it('khớp tổng → không cảnh báo', () => {
    expect(
      compareLoadingPackages(slip(5), [row(10, null, 3), row(null, 20, 2)]),
    ).toBeNull();
  });

  it('lệch → trả chi tiết từng chứng từ + tổng loading', () => {
    const m = compareLoadingPackages(slip(4), [
      row(10, null, 3),
      row(null, 20, 2),
    ]);
    expect(m).toMatchObject({
      slipCode: 'BD1',
      slipPackages: 4,
      loadingTotal: 5,
      docs: [
        { kind: 'invoice', code: 'HD10', packages: 3, loadingCode: 'DLD1' },
        { kind: 'consignment', code: 'KG20', packages: 2 },
      ],
    });
  });

  it('lấy dòng loading gần nhất (rows xếp mới → cũ)', () => {
    // Báo đơn 5 kiện: khớp loading cũ (3 + 2) nhưng loading mới nhất là 7 + 2 = 9 → lệch
    const m = compareLoadingPackages(slip(5), [
      row(10, null, 7, 'DLD2'),
      row(10, null, 3, 'DLD1'),
      row(null, 20, 2),
    ]);
    expect(m?.loadingTotal).toBe(9);
    expect(m?.docs[0].loadingCode).toBe('DLD2');
  });

  it('chứng từ chưa loading hoặc loading cũ chưa có số kiện → không so', () => {
    expect(compareLoadingPackages(slip(1), [row(10, null, 3)])).toBeNull();
    expect(
      compareLoadingPackages(slip(1), [row(10, null, 3), row(null, 20, null)]),
    ).toBeNull();
  });
});

describe('findLoadingPackageMismatch', () => {
  const prisma = (opts: { split?: number } = {}) => ({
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
            invoice: { code: 'HD10' },
            consignment: null,
          },
        ],
      }),
    },
    packingSlipInvoice: { count: jest.fn().mockResolvedValue(opts.split ?? 0) },
    packingLoadingInvoice: {
      findMany: jest.fn().mockResolvedValue([row(10, null, 3)]),
    },
  });

  it('lệch → cảnh báo', async () => {
    const m = await findLoadingPackageMismatch(prisma(), 1);
    expect(m?.loadingTotal).toBe(3);
    expect(loadingPackageSignature(m)).toBe('[2,[["HD10",3,"DLD1"]]]');
  });

  it('hoá đơn còn ở báo đơn giao hàng khác (tách giao) → không so', async () => {
    expect(await findLoadingPackageMismatch(prisma({ split: 1 }), 1)).toBeNull();
  });
});

describe('LarkLoadingPackagesNotificationService.buildCard', () => {
  it('card ghi số kiện 2 bên, chênh lệch, từng chứng từ', () => {
    const svc = new LarkLoadingPackagesNotificationService(
      {} as any,
      {} as any,
      { get: () => 'https://pos.example' } as any,
    );
    const text = JSON.stringify(
      svc.buildCard(
        {
          slipCode: 'BD1',
          branchId: 1,
          slipPackages: 4,
          loadingTotal: 5,
          docs: [
            { kind: 'invoice', code: 'HD10', packages: 5, loadingCode: 'DLD1' },
          ],
        },
        'create',
        'Kho Sài Gòn',
        'An',
      ),
    );
    expect(text).toContain('SỐ KIỆN GIAO HÀNG KHÁC LOADING');
    expect(text).toContain('**Số kiện giao hàng:** 4');
    expect(text).toContain('**Số kiện loading:** 5');
    expect(text).toContain('**-1**');
    expect(text).toContain('/don-hang/hoa-don?Code=HD10');
    expect(text).toContain('5 kiện (loading');
  });
});
