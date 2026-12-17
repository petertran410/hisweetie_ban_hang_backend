import { ConsignmentReturnsService } from '../consignment-returns/consignment-returns.service';
import { ConsignmentsService } from '../consignments/consignments.service';
import { DestructionsService } from '../destructions/destructions.service';
import { InternalUseReturnsService } from '../internal-use-returns/internal-use-returns.service';
import { InternalUseService } from '../internal-use/internal-use.service';
import { nextProductQualityCode } from '../product-quality/product-quality.service';
import { ProductionsService } from '../productions/productions.service';
import { ProductsService } from '../products/products.service';
import { StockAuditsService } from '../stock-audits/stock-audits.service';
import { StockConditionTransfersService } from '../stock-condition-transfers/stock-condition-transfers.service';
import { SuppliersService } from '../suppliers/suppliers.service';
import { VehicleShipmentsService } from '../vehicle-shipments/vehicle-shipments.service';
import {
  CODE_LOCK_TX_OPTIONS,
  STOCK_AUDIT_CODE_LOCK_KEY,
} from './document-code-lock.util';

// Prisma gọi $executeRaw dạng tagged template: fn(strings, ...values).
const LOCK_SQL = 'pg_advisory_xact_lock(hashtext(';
const isLock = (call: any[]) => (call[0] as string[]).join('?').includes(LOCK_SQL);
/** Dựng service chỉ để gọi hàm sinh mã (các phụ thuộc khác không dùng tới). */
const make = (Service: any, prisma: any = {}) => new Service(prisma, {}, {}, {}, {}, {}, {}, {});

/**
 * tx giả: mỗi model trả `last` cho findFirst, `codes` cho findMany, coi các mã
 * trong `taken` là đã có (findUnique/findFirst theo code).
 */
const buildCodeTx = (opts: { last?: object | null; codes?: string[]; taken?: string[]; max?: number | null } = {}) => {
  const order: string[] = [];
  const model = (name: string) => ({
    findFirst: jest.fn(({ where }: any = {}) => {
      order.push(`${name}.findFirst`);
      if (typeof where?.code === 'string') {
        return Promise.resolve((opts.taken ?? []).includes(where.code) ? { id: 1 } : null);
      }
      return Promise.resolve(opts.last ?? null);
    }),
    findUnique: jest.fn(({ where }: any) => {
      order.push(`${name}.findUnique`);
      return Promise.resolve((opts.taken ?? []).includes(where.code) ? { id: 1 } : null);
    }),
    findMany: jest.fn(() => {
      order.push(`${name}.findMany`);
      return Promise.resolve((opts.codes ?? []).map((code) => ({ code })));
    }),
  });
  return {
    order,
    $executeRaw: jest.fn((...args: any[]) => {
      order.push(isLock(args) ? `lock:${args[1]}` : 'executeRaw');
      return Promise.resolve(0);
    }),
    $queryRaw: jest.fn(() => {
      order.push('queryRaw');
      return Promise.resolve([{ max: opts.max ?? null }]);
    }),
    consignment: model('consignment'),
    consignmentReturn: model('consignmentReturn'),
    destruction: model('destruction'),
    internalUse: model('internalUse'),
    internalUseReturn: model('internalUseReturn'),
    stockAudit: model('stockAudit'),
    stockConditionTransfer: model('stockConditionTransfer'),
    vehicleShipment: model('vehicleShipment'),
    supplier: model('supplier'),
    product: model('product'),
    productQualityTicket: model('productQualityTicket'),
  };
};

describe('Mã chứng từ còn lại — hàm sinh mã khóa trước khi đọc, giữ cách đánh số', () => {
  it.each([
    ['ký gửi KG (id lớn nhất + 1)', 'consignments.generateCode', { last: { id: 41 } }, 'KG000042',
      (tx: any) => make(ConsignmentsService).generateCode(tx)],
    ['hoàn ký gửi HKG (id lớn nhất + 1)', 'consignmentReturns.generateCode', { last: { id: 9 } }, 'HKG000010',
      (tx: any) => make(ConsignmentReturnsService).generateCode(tx)],
    ['xuất hủy XH', 'destructions.generateCode', { last: { code: 'XH000015' } }, 'XH000016',
      (tx: any) => make(DestructionsService).generateCode(tx)],
    ['xuất dùng nội bộ XDNB (mã để trống)', 'internalUses.generateCode', { last: { code: 'XDNB000003' } }, 'XDNB000004',
      (tx: any) => make(InternalUseService).resolveCode(tx, '  ')],
    ['trả xuất dùng nội bộ THXDNB', 'internalUseReturns.generateCode', { last: { code: 'THXDNB000007' } }, 'THXDNB000008',
      (tx: any) => make(InternalUseReturnsService).generateCode(tx)],
    ['kiểm kho KK', STOCK_AUDIT_CODE_LOCK_KEY, { last: { code: 'KK000120' } }, 'KK000121',
      (tx: any) => make(StockAuditsService).generateCode(tx)],
    ['chuyển loại tồn CLT (bỏ qua số đã có)', 'stockConditionTransfers.generateCode',
      { last: { code: 'CLT000005' }, taken: ['CLT000006'] }, 'CLT000007',
      (tx: any) => make(StockConditionTransfersService).generateCode(tx)],
    ['ghép xe XE', 'vehicleShipments.generateCode', { codes: ['XE000010', 'XE000002'] }, 'XE000011',
      (tx: any) => make(VehicleShipmentsService).generateCode(tx)],
    ['nhà cung cấp NCC', 'suppliers.generateCode', { codes: ['NCC000050', 'NCC-TAY'] }, 'NCC000051',
      (tx: any) => make(SuppliersService).generateSafeSupplierCode(tx)],
    ['hàng hóa SP', 'products.generateCode', { codes: ['SP000999', 'SP0001'] }, 'SP001000',
      (tx: any) => make(ProductsService).generateSafeProductCode(tx)],
    ['sản xuất SX', 'productions.generateCode:SX', { max: 372 }, 'SX000373',
      (tx: any) => make(ProductionsService).nextProductionCode(tx, 'SX')],
    ['gửi sản xuất GSX (khóa riêng với SX)', 'productions.generateCode:GSX', { max: null }, 'GSX000001',
      (tx: any) => make(ProductionsService).nextProductionCode(tx, 'GSX')],
    ['chất lượng SP CLSP', 'productQuality.generateCode', { last: { code: 'CLSP000042' } }, 'CLSP000043',
      (tx: any) => nextProductQualityCode(tx)],
  ])('%s', async (_name, key, opts, expected, run) => {
    const tx = buildCodeTx(opts as any);

    await expect(run(tx)).resolves.toBe(expected);

    const locks = tx.$executeRaw.mock.calls.filter(isLock);
    expect(locks).toHaveLength(1);
    expect(locks[0].slice(1)).toEqual([key]);
    expect(tx.order[0]).toBe(`lock:${key}`);
  });

  it('xuất dùng nội bộ tự gõ mã: chỉ kiểm trùng, không khóa', async () => {
    const tx = buildCodeTx();

    await expect(make(InternalUseService).resolveCode(tx, ' XDNB-TAY ')).resolves.toBe('XDNB-TAY');
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('Mã chứng từ còn lại — sinh mã trong giao dịch', () => {
  /** prisma giả: đọc ngoài giao dịch trả rỗng; trong giao dịch ghi thứ tự rồi dừng. */
  const buildPrisma = () => {
    const calls: string[] = [];
    const stop = new Error('dừng test');
    const models = (onCall: (name: string) => Promise<unknown>) => (target: Record<string, any>) =>
      new Proxy(target, {
        get(t, model) {
          if (model in t) return t[model as string];
          if (typeof model !== 'string' || model === 'then') return undefined;
          return new Proxy({}, { get: (_m, method) => () => onCall(`${model}.${String(method)}`) });
        },
      });
    const tx = models((name) => {
      calls.push(name);
      return Promise.reject(stop);
    })({
      $executeRaw: jest.fn((...args: any[]) => {
        calls.push(isLock(args) ? `lock:${args[1]}` : 'executeRaw');
        return Promise.resolve(0);
      }),
    });
    const prisma = models((name) => Promise.resolve(name.endsWith('findMany') ? [] : { id: 1, name: 'x' }))({
      $transaction: jest.fn((cb: (client: any) => unknown) => Promise.resolve().then(() => cb(tx))),
    });
    return { prisma, calls, stop };
  };

  it('xuất hủy: mã sinh ở đầu giao dịch (trước đây sinh ngoài giao dịch)', async () => {
    const { prisma, calls, stop } = buildPrisma();
    const service = make(DestructionsService, prisma);

    await expect(
      service.create({ branchId: 1, isDraft: true, destructionDetails: [{ productId: 1, quantity: 1, price: 10 }] }, 1),
    ).rejects.toBe(stop);

    expect(calls.slice(0, 2)).toEqual(['lock:destructions.generateCode', 'destruction.findFirst']);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), CODE_LOCK_TX_OPTIONS);
  });

  it.each([
    ['sửa tồn ở trang Hàng hóa → khóa mã KK trước khi ghi SP/tồn', { stockQuantity: 5, branchId: 1 },
      [`lock:${STOCK_AUDIT_CODE_LOCK_KEY}`, 'product.update']],
    ['sửa SP không đổi tồn → không khóa', { name: 'Tên mới' }, ['product.update']],
  ])('%s', async (_name, dto, expectedCalls) => {
    const { prisma, calls, stop } = buildPrisma();
    const service = make(ProductsService, prisma);

    await expect(service.update(1, dto, 1)).rejects.toBe(stop);

    expect(calls.slice(0, expectedCalls.length)).toEqual(expectedCalls);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), CODE_LOCK_TX_OPTIONS);
  });
});
