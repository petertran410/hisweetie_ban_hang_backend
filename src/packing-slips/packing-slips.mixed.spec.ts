import { PackingSlipsService } from './packing-slips.service';
import { applyPackingToConsignments } from '../common/consignment-packing.util';

jest.mock('../common/debt-delivery.util', () => ({
  assertCanDeliverForCustomers: jest.fn(),
}));
jest.mock('../common/packing-invoice-target.util', () => ({
  resolveActivePackingInvoiceTargets: jest.fn((_tx: unknown, ids: number[]) =>
    Promise.resolve({ ids, targetOf: new Map(ids.map((id) => [id, id])) }),
  ),
}));
jest.mock('../common/consignment-packing.util', () => ({
  applyPackingToConsignments: jest.fn(() => Promise.resolve(new Set([7]))),
  recalcConsignmentStatusAfterPackingCancel: jest.fn(),
}));

const dto = {
  branchId: 6,
  numberOfPackages: 0,
  paymentMethod: 'transfer',
  hasFeeGuiBen: false,
  hasFeeGrab: false,
  hasCuocGuiHang: false,
  hasCuocNhanHang: false,
};

function make() {
  const tx = {
    invoice: {
      findMany: jest.fn().mockResolvedValue([{ customerId: 1 }]),
      updateMany: jest.fn(),
    },
    consignment: {
      findMany: jest.fn().mockResolvedValue([{ customerId: 2 }]),
    },
    packingSlip: {
      create: jest.fn((args: { data: { invoices: { create: object[] } } }) =>
        Promise.resolve({
          id: 99,
          code: 'BD1',
          branchId: 6,
          createdAt: new Date(),
          ...args.data,
          invoices: args.data.invoices.create,
        }),
      ),
      update: jest.fn(() => Promise.resolve({ id: 5, invoices: [] })),
    },
    packingSlipInvoice: { deleteMany: jest.fn(), update: jest.fn() },
    user: { findUnique: jest.fn().mockResolvedValue({ name: 'A' }) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    user: { findUnique: jest.fn().mockResolvedValue({ name: 'A' }) },
  };
  const n8n = {
    notifyConsignmentDelivery: jest.fn().mockResolvedValue({ ok: true }),
    notifyDelivery: jest.fn().mockResolvedValue({ ok: true }),
    notifyBibiDelivery: jest.fn().mockResolvedValue({ ok: true }),
    isBibiPackingSlip: jest.fn().mockReturnValue(false),
  };
  const svc = new PackingSlipsService(
    prisma as any,
    { create: jest.fn() } as any,
    n8n as any,
    { enqueueSync: jest.fn() } as any,
    {
      syncPackingSlipEntriesInTransaction: jest.fn(),
    } as any,
    { sendToUsers: jest.fn() } as any,
    { onDelivered: jest.fn() } as any,
    { notifyAsync: jest.fn(), signatureOf: jest.fn() } as any,
  );
  jest.spyOn(svc as any, 'generateCode').mockResolvedValue('BD1');
  jest.spyOn(svc as any, 'buildPackingSlipSnapshot').mockReturnValue({});
  jest
    .spyOn(svc as any, 'dispatchDeliveryNotifications')
    .mockResolvedValue(undefined);
  jest.spyOn(svc as any, 'pushSellersDelivered').mockResolvedValue(undefined);
  return { svc, tx, n8n };
}

describe('PackingSlipsService — 1 báo đơn giao hàng gồm hoá đơn + phiếu ký gửi', () => {
  beforeEach(() => jest.clearAllMocks());

  it('tạo phiếu gộp: lưu đủ dòng + số kiện, xuất kho ký gửi, hoá đơn → DELIVERED', async () => {
    const { svc, tx } = make();
    await svc.create(
      {
        ...dto,
        invoiceIds: [10],
        consignmentIds: [20],
        packages: [
          { invoiceId: 10, numberOfPackages: 3 },
          { consignmentId: 20, numberOfPackages: 2 },
        ],
      },
      9,
    );
    expect(tx.packingSlip.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          numberOfPackages: 5,
          invoices: {
            create: [
              { invoiceId: 10, numberOfPackages: 3 },
              { consignmentId: 20, numberOfPackages: 2 },
            ],
          },
        }),
      }),
    );
    expect(applyPackingToConsignments).toHaveBeenCalledWith(
      tx,
      [20],
      'giao-hang',
      expect.anything(),
    );
    expect(tx.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: [10] } }),
      }),
    );
  });

  it('tạo phiếu không chứng từ nào → lỗi', async () => {
    const { svc } = make();
    await expect(svc.create({ ...dto }, 9)).rejects.toThrow(
      'Chọn ít nhất 1 hóa đơn hoặc phiếu ký gửi',
    );
  });

  describe('sửa phiếu gộp', () => {
    const existing = {
      id: 5,
      code: 'BD1',
      branchId: 6,
      numberOfPackages: 5,
      createdAt: new Date(),
      invoices: [
        { id: 1, invoiceId: 10, consignmentId: null, numberOfPackages: 3 },
        { id: 2, invoiceId: null, consignmentId: 20, numberOfPackages: 2 },
      ],
    };

    it('thêm / bớt phiếu ký gửi → lỗi', async () => {
      const { svc } = make();
      jest.spyOn(svc, 'findOne').mockResolvedValue(existing as any);
      await expect(
        svc.update(5, { invoiceIds: [10], consignmentIds: [] }, 9),
      ).rejects.toThrow('Không thêm / bớt phiếu ký gửi');
    });

    it('chỉ gửi invoiceIds: giữ dòng ký gửi + số kiện cũ', async () => {
      const { svc, tx } = make();
      jest.spyOn(svc, 'findOne').mockResolvedValue(existing as any);
      await svc.update(5, { invoiceIds: [10, 11] }, 9);
      expect(tx.packingSlip.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            invoices: {
              create: [
                { invoiceId: 10, numberOfPackages: 3 },
                { invoiceId: 11, numberOfPackages: null },
                { consignmentId: 20, numberOfPackages: 2 },
              ],
            },
          }),
        }),
      );
    });
  });

  it('thông báo Zalo: phần ký gửi → webhook ký gửi, phần hoá đơn → webhook giao hàng, số kiện theo phần', async () => {
    const { svc, n8n } = make();
    const slip = {
      id: 5,
      code: 'BD1',
      createdAt: new Date(),
      numberOfPackages: 5,
      paymentMethod: 'transfer',
      invoices: [
        { invoiceId: 10, numberOfPackages: 3 },
        { consignmentId: 20, numberOfPackages: 2 },
      ],
    };
    jest.spyOn(svc, 'findOne').mockResolvedValue(slip as any);
    await svc.resendDeliveryNotification(5);
    expect(n8n.notifyConsignmentDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        numberOfPackages: 2,
        invoices: [slip.invoices[1]],
      }),
    );
    expect(n8n.notifyDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        numberOfPackages: 3,
        invoices: [slip.invoices[0]],
      }),
    );
  });
});
