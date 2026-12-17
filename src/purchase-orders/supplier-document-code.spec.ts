import { CODE_LOCK_TX_OPTIONS } from '../common/document-code-lock.util';
import { SUPPLIER_PAYMENT_CODE_LOCK_KEY } from '../cashflows/cash-flow-code.util';
import { CashFlowsService } from '../cashflows/cashflows.service';
import { OrderSupplierPaymentsService } from '../order-suppliers/order-supplier-payments.service';
import { OrderSuppliersService } from '../order-suppliers/order-suppliers.service';
import { SupplierReturnsService } from '../supplier-returns/supplier-returns.service';
import { VehicleShipmentsService } from '../vehicle-shipments/vehicle-shipments.service';
import { PurchaseOrderPaymentsService } from './purchase-order-payments.service';
import { PurchaseOrdersService } from './purchase-orders.service';

// Prisma gọi $executeRaw dạng tagged template: fn(strings, ...values).
const LOCK_SQL = 'pg_advisory_xact_lock(hashtext(';
const isLock = (call: any[]) => (call[0] as string[]).join('?').includes(LOCK_SQL);
const PN_KEY = 'purchaseOrders.generateCode';
const PDN_KEY = 'orderSuppliers.generateCode';

// ─── Hàm sinh mã: khóa trước lần đọc đầu tiên, giữ nguyên cách đánh số ──────

const buildCodeTx = (codes: string[], lastSupplierReturnId = 7) => {
  const model = () => ({
    findMany: jest.fn().mockResolvedValue(codes.map((code) => ({ code }))),
    findFirst: jest.fn().mockResolvedValue(null),
  });
  return {
    $executeRaw: jest.fn().mockResolvedValue(0),
    purchaseOrder: model(),
    purchaseOrderPayment: model(),
    orderSupplier: model(),
    orderSupplierPayment: model(),
    cashFlow: model(),
    supplierReturn: {
      findFirst: jest.fn().mockResolvedValue({ id: lastSupplierReturnId }),
    },
  };
};

const firstReadOrder = (tx: Record<string, any>) =>
  Math.min(
    ...Object.entries(tx)
      .filter(([name]) => !name.startsWith('$'))
      .flatMap(([, model]) =>
        Object.values(model).flatMap((fn: any) => fn.mock.invocationCallOrder),
      ),
  );

const po = () => new PurchaseOrdersService({} as any, {} as any, {} as any) as any;
const os = () => new OrderSuppliersService({} as any, {} as any, {} as any) as any;

describe('Mã chứng từ NCC — hàm sinh mã', () => {
  it.each([
    ['phiếu nhập PN', PN_KEY, ['PN000041', 'PN000009', 'PNX1'], 'PN000042', (tx: any) => po().generateSafePurchaseOrderCode(tx)],
    ['PCPN khi tạo phiếu nhập', SUPPLIER_PAYMENT_CODE_LOCK_KEY, ['PCPN000010', 'PCPN000002'], 'PCPN000011', (tx: any) => po().generatePCPNCode(tx)],
    [
      'PCPN thanh toán phiếu nhập',
      SUPPLIER_PAYMENT_CODE_LOCK_KEY,
      ['PCPN000010'],
      'PCPN000011',
      (tx: any) => (new PurchaseOrderPaymentsService({} as any, {} as any) as any).generatePaymentCode(tx),
    ],
    [
      'PCPN chi NCC hàng loạt',
      SUPPLIER_PAYMENT_CODE_LOCK_KEY,
      ['PCPN000010'],
      'PCPN000011',
      (tx: any) => (new CashFlowsService({} as any, {} as any) as any).generatePCPNCodeBulk(tx),
    ],
    ['phiếu đặt hàng nhập PDN', PDN_KEY, ['PDN000005'], 'PDN000006', (tx: any) => os().generateSafeOrderSupplierCode(tx)],
    ['PCPDN khi tạo/sửa phiếu đặt', SUPPLIER_PAYMENT_CODE_LOCK_KEY, ['PCPDN000003'], 'PCPDN000004', (tx: any) => os().generatePaymentCode(tx)],
    [
      'PCPDN thanh toán phiếu đặt',
      SUPPLIER_PAYMENT_CODE_LOCK_KEY,
      ['PCPDN000003'],
      'PCPDN000004',
      (tx: any) => (new OrderSupplierPaymentsService({} as any, {} as any) as any).generatePaymentCode(tx),
    ],
    [
      'trả hàng nhập THN',
      'supplierReturns.generateCode',
      [],
      'THN000008',
      (tx: any) => (new SupplierReturnsService({} as any, {} as any, {} as any) as any).generateCode(tx),
    ],
  ])('%s', async (_name, key, codes, expected, run) => {
    const tx = buildCodeTx(codes);

    await expect(run(tx)).resolves.toBe(expected);

    const locks = tx.$executeRaw.mock.calls.filter(isLock);
    expect(locks).toHaveLength(1);
    expect(locks[0].slice(1)).toEqual([key]);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(firstReadOrder(tx));
  });

  it('PCPN và PCPDN dùng chung một khóa, khác khóa phiếu thu/chi bán hàng', () => {
    expect(SUPPLIER_PAYMENT_CODE_LOCK_KEY).not.toBe('cashflows.code');
  });
});

// ─── Giao dịch: khóa lấy ĐẦU TIÊN, trước khi đọc/ghi/khóa dòng khác ─────────

/** tx giả ghi lại thứ tự gọi; mọi lần đọc/ghi đều ném lỗi để dừng sớm. */
const buildOrderTx = () => {
  const calls: string[] = [];
  const stop = new Error('dừng test');
  const base: Record<string, any> = {
    $executeRaw: jest.fn((...args: any[]) => {
      calls.push(isLock(args) ? `lock:${args[1]}` : 'executeRaw');
      return Promise.resolve(0);
    }),
    $queryRaw: jest.fn(() => {
      calls.push('queryRaw');
      return Promise.reject(stop);
    }),
  };
  const tx = new Proxy(base, {
    get(target, model) {
      if (model in target) return target[model as string];
      if (typeof model !== 'string' || model === 'then') return undefined;
      return new Proxy(
        {},
        {
          get: (_m, method) => () => {
            calls.push(`${model}.${String(method)}`);
            return Promise.reject(stop);
          },
        },
      );
    },
  });
  const prisma = {
    $transaction: jest.fn((callback: (client: any) => unknown) =>
      Promise.resolve().then(() => callback(tx)),
    ),
  };
  return { prisma, calls, stop };
};

const SUPPLIER_LOCK = `lock:${SUPPLIER_PAYMENT_CODE_LOCK_KEY}`;

describe('Mã chứng từ NCC — khóa lấy đầu giao dịch', () => {
  it.each([
    [
      'tạo phiếu nhập có trả tiền',
      [SUPPLIER_LOCK, `lock:${PN_KEY}`, 'purchaseOrder.findMany'],
      (p: any) => new PurchaseOrdersService(p, {} as any, {} as any).create({ paidAmount: 100, items: [] } as any, 1),
    ],
    [
      'tạo phiếu nhập tạm (không trả tiền thật) → chỉ khóa mã PN',
      [`lock:${PN_KEY}`, 'purchaseOrder.findMany'],
      (p: any) => new PurchaseOrdersService(p, {} as any, {} as any).create({ paidAmount: 100, isDraft: true, items: [] } as any, 1),
    ],
    [
      'nhập hàng từ phiếu đặt có trả thêm',
      [SUPPLIER_LOCK, 'orderSupplier.findUnique'],
      (p: any) => new PurchaseOrdersService(p, {} as any, {} as any).createFromOrderSupplier(1, { additionalPayment: 50 } as any, 1),
    ],
    [
      'nhập hàng từ phiếu đặt, trả thêm qua danh sách thanh toán',
      [SUPPLIER_LOCK, 'orderSupplier.findUnique'],
      (p: any) =>
        new PurchaseOrdersService(p, {} as any, {} as any).createFromOrderSupplier(
          1,
          { payments: [{ method: 'cash', amount: 30 }] } as any,
          1,
        ),
    ],
    [
      'nhập hàng từ phiếu đặt không trả thêm → không khóa',
      ['orderSupplier.findUnique'],
      (p: any) => new PurchaseOrdersService(p, {} as any, {} as any).createFromOrderSupplier(1, { payments: [{ amount: 0 }] } as any, 1),
    ],
    [
      'sửa phiếu nhập, xóa trống mã → khóa mã PN trước khi khóa NCC',
      [`lock:${PN_KEY}`, 'purchaseOrder.findUnique'],
      (p: any) => new PurchaseOrdersService(p, {} as any, {} as any).update(1, { code: '  ' } as any, 1),
    ],
    [
      'sửa phiếu nhập giữ mã → không khóa mã',
      ['purchaseOrder.findUnique'],
      (p: any) => new PurchaseOrdersService(p, {} as any, {} as any).update(1, {} as any, 1),
    ],
    [
      'thanh toán phiếu nhập',
      [SUPPLIER_LOCK, 'purchaseOrder.findUnique'],
      (p: any) => new PurchaseOrderPaymentsService(p, {} as any).create({ purchaseOrderId: 1, amount: 10 } as any, 1),
    ],
    [
      'tạo phiếu đặt hàng nhập có đặt cọc',
      [SUPPLIER_LOCK, `lock:${PDN_KEY}`, 'orderSupplier.findMany'],
      (p: any) => new OrderSuppliersService(p, {} as any, {} as any).create({ items: [], paymentAmount: 10 } as any, 1),
    ],
    [
      'tạo phiếu đặt hàng nhập không cọc → chỉ khóa mã PDN',
      [`lock:${PDN_KEY}`, 'orderSupplier.findMany'],
      (p: any) => new OrderSuppliersService(p, {} as any, {} as any).create({ items: [] } as any, 1),
    ],
    [
      'sửa phiếu đặt hàng nhập có trả thêm',
      [SUPPLIER_LOCK, 'orderSupplier.findUnique'],
      (p: any) => new OrderSuppliersService(p, {} as any, {} as any).update(1, { paymentAmount: 10 } as any, 1),
    ],
  ])('%s', async (_name, expectedCalls, run) => {
    const { prisma, calls, stop } = buildOrderTx();

    await expect(run(prisma)).rejects.toBe(stop);

    expect(calls.slice(0, expectedCalls.length)).toEqual(expectedCalls);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), CODE_LOCK_TX_OPTIONS);
  });

  it.each([
    ['thanh toán phiếu đặt', (p: any) => new OrderSupplierPaymentsService(p, {} as any).create({ orderSupplierId: 1, amount: 10 } as any, 1)],
    ['tạo phiếu trả hàng nhập', (p: any) => new SupplierReturnsService(p, {} as any, {} as any).create({} as any, 1)],
  ])('%s: giao dịch chờ khóa tới 30 giây', async (_name, run) => {
    const { prisma, stop } = buildOrderTx();

    await expect(run(prisma)).rejects.toBe(stop);

    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), CODE_LOCK_TX_OPTIONS);
  });

  it.each([
    [
      'chuyến xe có phiếu để trống mã → khóa mã PN trước mọi thứ',
      [{ orderSupplierId: 1, code: 'PN-TAY', items: [] }, { orderSupplierId: 2, items: [] }],
      [`lock:${PN_KEY}`, 'vehicleShipment.findUnique'],
    ],
    [
      'chuyến xe tự gõ mã mọi phiếu → không khóa',
      [{ orderSupplierId: 1, code: 'PN-TAY', items: [] }],
      ['vehicleShipment.findUnique'],
    ],
  ])('%s', async (_name, sections, expectedCalls) => {
    const { prisma, calls, stop } = buildOrderTx();
    const service = new VehicleShipmentsService(prisma as any, {} as any, {} as any, {} as any);

    await expect(service.createPurchaseOrders(1, { sections } as any, 1)).rejects.toBe(stop);

    expect(calls.slice(0, expectedCalls.length)).toEqual(expectedCalls);
  });
});
