import { PackingLoadingsService } from './packing-loadings.service';
import { applyPackingToConsignments } from '../common/consignment-packing.util';

jest.mock('../common/debt-delivery.util', () => ({
  assertCanDeliverForCustomers: jest.fn(),
}));
jest.mock('../common/packing-invoice-target.util', () => ({
  resolveActivePackingInvoiceIds: jest.fn((_tx: unknown, ids: number[]) =>
    Promise.resolve(ids),
  ),
}));
jest.mock('../common/consignment-packing.util', () => ({
  applyPackingToConsignments: jest.fn(() => Promise.resolve(new Set([7]))),
}));

const dto = {
  branchId: 6,
  loadingById: 1,
  vehicleId: 3,
  numberOfPackages: 4,
};

function make(opts: { consignmentBranch?: number } = {}) {
  const tx = {
    vehicle: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ branchId: 6, isActive: true, plate: 'X' }),
    },
    invoice: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 10,
          code: 'HD10',
          status: 3,
          branchId: 6,
          customerId: 1,
          orderId: null,
        },
      ]),
      updateMany: jest.fn(),
    },
    consignment: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 20, code: 'KG20', branchId: opts.consignmentBranch ?? 6 },
        ]),
    },
    packingLoading: {
      create: jest.fn((args: { data: object }) =>
        Promise.resolve({ id: 99, code: 'DLD1', branchId: 6, ...args.data }),
      ),
      update: jest.fn(() => Promise.resolve({ id: 5, invoices: [] })),
    },
    packingLoadingInvoice: { deleteMany: jest.fn() },
    user: { findUnique: jest.fn().mockResolvedValue({ name: 'A' }) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    user: { findUnique: jest.fn().mockResolvedValue({ name: 'A' }) },
  };
  const lark = { notifyLoadingCreatedAsync: jest.fn() };
  const planner = { onLoadingCreated: jest.fn(), onLoadingUpdated: jest.fn() };
  const svc = new PackingLoadingsService(
    prisma as any,
    { create: jest.fn() } as any,
    lark as any,
    { enqueueSync: jest.fn() } as any,
    planner as any,
  );
  jest.spyOn(svc as any, 'generateCode').mockResolvedValue('DLD1');
  jest.spyOn(svc as any, 'buildPackingLoadingSnapshot').mockReturnValue({});
  return { svc, tx, lark };
}

describe('PackingLoadingsService — 1 phiếu loading gồm hoá đơn + phiếu ký gửi', () => {
  beforeEach(() => jest.clearAllMocks());

  it('tạo phiếu gồm cả 2 loại: lưu đủ dòng, xuất kho ký gửi, hoá đơn → LOADING, gửi Lark', async () => {
    const { svc, tx, lark } = make();
    await svc.create({ ...dto, invoiceIds: [10], consignmentIds: [20] }, 9);
    expect(tx.packingLoading.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          invoices: { create: [{ invoiceId: 10 }, { consignmentId: 20 }] },
        }),
      }),
    );
    expect(applyPackingToConsignments).toHaveBeenCalledWith(
      tx,
      [20],
      'loading',
      expect.anything(),
    );
    expect(tx.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: [10] } }),
      }),
    );
    expect(lark.notifyLoadingCreatedAsync).toHaveBeenCalledWith(99);
  });

  it('chỉ phiếu ký gửi: không đụng hoá đơn, không gửi Lark (như cũ)', async () => {
    const { svc, tx, lark } = make();
    await svc.create({ ...dto, consignmentIds: [20] }, 9);
    expect(tx.invoice.updateMany).not.toHaveBeenCalled();
    expect(lark.notifyLoadingCreatedAsync).not.toHaveBeenCalled();
  });

  it('phiếu ký gửi khác chi nhánh hoá đơn → báo lỗi', async () => {
    const { svc, tx } = make({ consignmentBranch: 1 });
    await expect(
      svc.create({ ...dto, invoiceIds: [10], consignmentIds: [20] }, 9),
    ).rejects.toThrow('Hóa đơn và phiếu ký gửi phải cùng chi nhánh');
    expect(tx.packingLoading.create).not.toHaveBeenCalled();
  });

  it('không chọn chứng từ nào → báo lỗi', async () => {
    const { svc } = make();
    await expect(svc.create({ ...dto }, 9)).rejects.toThrow(
      'Chọn ít nhất 1 hóa đơn hoặc phiếu ký gửi',
    );
  });

  const existing = {
    id: 5,
    code: 'DLD5',
    branchId: 6,
    vehicleId: 3,
    invoices: [
      { invoiceId: 10, consignmentId: null },
      { invoiceId: null, consignmentId: 20 },
    ],
  };

  it('sửa hoá đơn: chỉ thay dòng hoá đơn, giữ dòng ký gửi', async () => {
    const { svc, tx } = make();
    jest.spyOn(svc, 'findOne').mockResolvedValue(existing as any);
    await svc.update(5, { invoiceIds: [11], consignmentIds: [20] }, 9);
    expect(tx.packingLoadingInvoice.deleteMany).toHaveBeenCalledWith({
      where: { packingLoadingId: 5, invoiceId: { not: null } },
    });
  });

  it('sửa: bỏ hết hoá đơn nhưng còn ký gửi → được', async () => {
    const { svc, tx } = make();
    jest.spyOn(svc, 'findOne').mockResolvedValue(existing as any);
    await svc.update(5, { invoiceIds: [], consignmentIds: [20] }, 9);
    expect(tx.packingLoading.update).toHaveBeenCalled();
  });

  it('sửa: thêm / bớt phiếu ký gửi → báo lỗi (đã xuất kho lúc tạo)', async () => {
    const { svc } = make();
    jest.spyOn(svc, 'findOne').mockResolvedValue(existing as any);
    await expect(
      svc.update(5, { consignmentIds: [20, 21] }, 9),
    ).rejects.toThrow('Không thêm / bớt phiếu ký gửi khi sửa loading');
  });
});
