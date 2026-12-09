import { BadRequestException } from '@nestjs/common';
import { TransfersService } from '../transfers/transfers.service';
import { DestructionsService } from '../destructions/destructions.service';
import {
  assertConditionAvailable,
  computeBucketTotals,
  computeNearExpiryLots,
} from './stock-condition-onhand.util';

// onHand không phải đối tượng test ở đây — chỉ sổ tồn loại.
jest.mock('./inventory-onhand.util', () => ({
  ...jest.requireActual<Record<string, unknown>>('./inventory-onhand.util'),
  recalcOnHandForPairs: jest.fn().mockResolvedValue(undefined),
}));

type Row = Record<string, unknown>;

interface LedgerRow {
  id: number;
  productId: number;
  branchId: number;
  bucket: string;
  quantity: number;
  expiryDate: Date | null;
  refType: string | null;
  refId: number | null;
  [key: string]: unknown;
}
interface Inv {
  productId: number;
  branchId: number;
  onHand: number;
  cost: number;
  product: { weight: null; weightUnit: string };
  damagedQuantity: number;
  nearExpiryQuantity: number;
  promoQuantity: number;
}
interface DocLine {
  productId: number;
  productCode: string;
  productName: string;
  soldExpiryDate: Date | null;
  [key: string]: unknown;
}
interface Doc {
  id: number;
  status: number;
  details: DocLine[];
  [key: string]: unknown;
}

const field = (row: object, key: string): unknown => (row as Row)[key];
const matches = (row: object, where: Row = {}): boolean =>
  Object.entries(where).every(([key, cond]) => {
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as { in?: unknown[]; not?: unknown };
      if (Array.isArray(c.in)) return c.in.includes(field(row, key));
      if ('not' in c) return field(row, key) !== c.not;
    }
    return field(row, key) === cond;
  });

const FROM = 6;
const TO = 1;
const PID = 10;
const LOT = new Date('2026-08-01T00:00:00.000Z');

// DB giả tối thiểu cho sổ tồn loại + phiếu chuyển/hủy + cache Inventory.
const createDb = () => {
  let nextId = 1;
  const logs: LedgerRow[] = [];
  const transfers = new Map<number, Doc>();
  const destructions = new Map<number, Doc>();
  const inventories: Inv[] = [FROM, TO].map((branchId) => ({
    productId: PID,
    branchId,
    onHand: 0,
    cost: 1000,
    product: { weight: null, weightUnit: 'g' },
    damagedQuantity: 0,
    nearExpiryQuantity: 0,
    promoQuantity: 0,
  }));
  const invOf = (where: Row) => {
    const key = (where.productId_branchId ?? where) as {
      productId: number;
      branchId: number;
    };
    return inventories.find(
      (i) => i.productId === key.productId && i.branchId === key.branchId,
    );
  };
  const docTable = (store: Map<number, Doc>) => ({
    findUnique: jest.fn(({ where }: { where: { id: number } }) => {
      const d = store.get(where.id);
      // Bản sao như Prisma thật — service không thấy update về sau.
      return Promise.resolve(d ? { ...d } : null);
    }),
    findMany: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(
        [...store.values()]
          .filter((d) => matches(d, where))
          .map((d) => ({ id: d.id })),
      ),
    ),
    update: jest.fn(({ where, data }: { where: { id: number }; data: Row }) => {
      const d = store.get(where.id);
      if (d) Object.assign(d, data);
      return Promise.resolve(d);
    }),
  });
  const base = {
    stockConditionLog: {
      findMany: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(logs.filter((l) => matches(l, where))),
      ),
      create: jest.fn(({ data }: { data: Row }) => {
        const row = { ...data, id: nextId++ } as LedgerRow;
        logs.push(row);
        return Promise.resolve(row);
      }),
      deleteMany: jest.fn(({ where }: { where: Row }) => {
        const keep = logs.filter((l) => !matches(l, where));
        const count = logs.length - keep.length;
        logs.splice(0, logs.length, ...keep);
        return Promise.resolve({ count });
      }),
    },
    transfer: docTable(transfers),
    destruction: docTable(destructions),
    inventory: {
      findUnique: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(invOf(where) ?? null),
      ),
      findMany: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(inventories.filter((i) => matches(i, where))),
      ),
      update: jest.fn(({ where, data }: { where: Row; data: Row }) => {
        const inv = invOf(where);
        if (inv) {
          for (const [k, v] of Object.entries(data)) {
            if (typeof v === 'number') (inv as unknown as Row)[k] = v;
          }
        }
        return Promise.resolve(inv);
      }),
    },
    inventoryLog: {
      create: jest.fn().mockResolvedValue({}),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    user: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const prisma = Object.assign(base, {
    $transaction: jest.fn((cb: (tx: typeof base) => unknown) => cb(base)),
  });
  // Tồn ban đầu (log lẻ không chứng từ → luôn hiệu lực).
  const seed = (
    branchId: number,
    bucket: string,
    quantity: number,
    lot?: Date,
  ) =>
    logs.push({
      id: nextId++,
      productId: PID,
      branchId,
      bucket,
      quantity,
      expiryDate: lot ?? null,
      refType: null,
      refId: null,
    });
  const lotQty = async (branchId: number) =>
    (await computeNearExpiryLots(prisma, PID, branchId)).find(
      (l) => l.expiryDate === '2026-08-01',
    )?.quantity ?? 0;
  return {
    prisma,
    logs,
    transfers,
    destructions,
    inventories,
    seed,
    lotQty,
    invOf,
  };
};

const larkStub = { enqueueSync: jest.fn() };
const auditStub = { create: jest.fn().mockResolvedValue(undefined) };

// ---------------------------------------------------------------- transfers
type TransferPrivate = {
  syncTransferConditionLogs: (id: number) => Promise<void>;
  assertTransferConditionStock: (p: Row) => Promise<void>;
  resolveLineSplit: (item: Row, existing?: Row[]) => Row;
  lineFromDetail: (d: DocLine) => Row & { receivedQuantity: number };
};

// Phần theo loại: d = bục rách, n = cận date (lô LOT), p = KM.
type Split = { d?: number; n?: number; p?: number };

describe('Chuyển kho theo loại hàng (ô số lượng từng loại)', () => {
  const setup = () => {
    const db = createDb();
    db.seed(FROM, 'NEAR_EXPIRY', 5, LOT);
    db.seed(FROM, 'DAMAGED', 3);
    db.seed(FROM, 'PROMO', 4);
    const service = new TransfersService(
      db.prisma as never,
      auditStub as never,
      larkStub as never,
    );
    const priv = service as unknown as TransferPrivate;
    const transfer = (
      status: number,
      line: { send: number; received?: number; sent?: Split; recv?: Split },
    ) => {
      const sent = line.sent ?? {};
      const recv = line.recv ?? {};
      const t: Doc = {
        id: 77,
        code: 'TRF077',
        status,
        fromBranchId: FROM,
        toBranchId: TO,
        fromBranchName: 'CN6',
        toBranchName: 'CN1',
        transferredDate: new Date('2026-12-01'),
        receivedDate: status === 3 ? new Date('2026-12-02') : null,
        noteBySource: null,
        details: [
          {
            productId: PID,
            productCode: 'SP-A',
            productName: 'Sản phẩm A',
            sendQuantity: line.send,
            receivedQuantity: line.received ?? 0,
            sendPrice: 1000,
            damagedQuantity: sent.d ?? 0,
            nearExpiryQuantity: sent.n ?? 0,
            promoQuantity: sent.p ?? 0,
            damagedReceived: recv.d ?? 0,
            nearExpiryReceived: recv.n ?? 0,
            promoReceived: recv.p ?? 0,
            soldExpiryDate: sent.n || recv.n ? LOT : null,
          },
        ],
      };
      db.transfers.set(77, t);
      return t;
    };
    const lineOf = (t: Doc) => t.details.map((d) => priv.lineFromDetail(d));
    const totals = (branchId: number) =>
      computeBucketTotals(db.prisma, PID, branchId);
    return { db, service, priv, transfer, lineOf, totals };
  };

  it('một dòng chuyển cùng lúc thường + cận date + bục rách + KM: đang chuyển trừ kho chuyển, nhận thì kho nhận cộng, hủy thì hoàn', async () => {
    const { db, priv, transfer, totals } = setup();
    const sent = { d: 1, n: 2, p: 1 }; // + 2 hàng thường = 6

    transfer(2, { send: 6, sent });
    await priv.syncTransferConditionLogs(77);
    expect(await db.lotQty(FROM)).toBe(3);
    expect(await totals(FROM)).toMatchObject({ damaged: 2, promo: 3 });
    expect(await db.lotQty(TO)).toBe(0);

    const t = transfer(3, { send: 6, received: 6, sent, recv: sent });
    await priv.syncTransferConditionLogs(77);
    expect(await db.lotQty(FROM)).toBe(3);
    expect(await db.lotQty(TO)).toBe(2);
    expect(await totals(TO)).toMatchObject({ damaged: 1, promo: 1 });
    // Cache Inventory cũng được tính lại theo sổ.
    expect(db.invOf({ productId: PID, branchId: TO })).toMatchObject({
      damagedQuantity: 1,
      nearExpiryQuantity: 2,
      promoQuantity: 1,
    });
    // Gọi lại không nhân đôi sổ (idempotent).
    await priv.syncTransferConditionLogs(77);
    expect(await db.lotQty(TO)).toBe(2);

    t.status = 4; // hủy → log của phiếu hết hiệu lực
    expect(await db.lotQty(FROM)).toBe(5);
    expect(await totals(FROM)).toMatchObject({ damaged: 3, promo: 4 });
    expect(await totals(TO)).toMatchObject({
      damaged: 0,
      nearExpiry: 0,
      promo: 0,
    });
  });

  it('nhận thiếu: phần thiếu tự về lại kho chuyển', async () => {
    const { db, priv, transfer } = setup();
    transfer(3, { send: 3, received: 2, sent: { n: 3 }, recv: { n: 2 } });
    await priv.syncTransferConditionLogs(77);
    expect(await db.lotQty(FROM)).toBe(3);
    expect(await db.lotQty(TO)).toBe(2);
  });

  it('dòng chỉ có hàng thường không sinh sổ tồn loại', async () => {
    const { db, priv, transfer } = setup();
    const before = db.logs.length;
    transfer(3, { send: 9, received: 9 });
    await priv.syncTransferConditionLogs(77);
    expect(db.logs.length).toBe(before);
  });

  it('chặn khi kho chuyển không đủ hàng đúng loại, nhưng sửa phiếu đang chuyển không tự chặn mình', async () => {
    const { priv, transfer, lineOf } = setup();
    const t = transfer(1, { send: 10, sent: { d: 4 } });
    await expect(
      priv.assertTransferConditionStock({
        transferId: null,
        fromBranchId: FROM,
        toBranchId: TO,
        oldStatus: null,
        newStatus: 2,
        oldLines: [],
        newLines: lineOf(t),
      }),
    ).rejects.toThrow(
      /Kho chuyển không đủ hàng: Sản phẩm A chỉ còn 3 hàng bục rách/,
    );

    // Đang chuyển 3 bục rách (kho còn 0) → sửa mô tả vẫn qua.
    const t2 = transfer(2, { send: 5, sent: { d: 3 } });
    await priv.syncTransferConditionLogs(77);
    await expect(
      priv.assertTransferConditionStock({
        transferId: 77,
        fromBranchId: FROM,
        toBranchId: TO,
        oldStatus: 2,
        newStatus: 2,
        oldLines: lineOf(t2),
        newLines: lineOf(t2),
      }),
    ).resolves.toBeUndefined();
  });

  it('chặn bỏ nhận / giảm SL nhận khi kho nhận đã bán hàng loại đó', async () => {
    const { db, priv, transfer, lineOf } = setup();
    const t = transfer(3, {
      send: 4,
      received: 4,
      sent: { n: 2 },
      recv: { n: 2 },
    });
    await priv.syncTransferConditionLogs(77);
    const base = {
      transferId: 77,
      fromBranchId: FROM,
      toBranchId: TO,
      toBranchName: 'CN1',
      oldStatus: 3,
      oldLines: lineOf(t),
    };

    // Chưa bán gì → bỏ nhận được.
    await expect(
      priv.assertTransferConditionStock({
        ...base,
        newStatus: 2,
        newLines: lineOf(t),
      }),
    ).resolves.toBeUndefined();

    // Kho nhận bán 1 cận date lô đó.
    db.seed(TO, 'NEAR_EXPIRY', -1, LOT);
    await expect(
      priv.assertTransferConditionStock({
        ...base,
        newStatus: 2,
        newLines: lineOf(t),
      }),
    ).rejects.toThrow(BadRequestException);
    // Hủy phiếu (4) cũng bị chặn.
    await expect(
      priv.assertTransferConditionStock({
        ...base,
        newStatus: 4,
        newLines: [],
      }),
    ).rejects.toThrow(/lô cận date 08\/2026/);
    // Vẫn "đã nhận" nhưng giảm cận date nhận 2 → 0: cần nhả 2, kho chỉ còn 1.
    const lower = lineOf(t).map((l) => ({ ...l, nearExpiryReceived: 0 }));
    await expect(
      priv.assertTransferConditionStock({
        ...base,
        newStatus: 3,
        newLines: lower,
      }),
    ).rejects.toThrow(BadRequestException);
    // Giảm 2 → 1: nhả 1, vừa đủ. Giảm hàng thường thì không bị kiểm.
    const lowerOne = lineOf(t).map((l) => ({
      ...l,
      receivedQuantity: 1,
      nearExpiryReceived: 1,
    }));
    await expect(
      priv.assertTransferConditionStock({
        ...base,
        newStatus: 3,
        newLines: lowerOne,
      }),
    ).resolves.toBeUndefined();
  });

  it('resolveLineSplit: thiếu ô theo loại → giữ phân loại dòng cũ, SL nhận chia theo loại (thiếu hàng thường trước)', () => {
    const { priv } = setup();
    const existing = [
      {
        productId: PID,
        damagedQuantity: 1,
        nearExpiryQuantity: 2,
        promoQuantity: 0,
        soldExpiryDate: LOT,
      },
    ];
    // Gửi 5 (2 thường), nhận 2 → thiếu 3: hết 2 thường, thiếu thêm 1 cận date.
    expect(
      priv.resolveLineSplit(
        { productId: PID, sendQuantity: 5, receivedQuantity: 2 },
        existing,
      ),
    ).toEqual({
      damagedQuantity: 1,
      nearExpiryQuantity: 2,
      promoQuantity: 0,
      damagedReceived: 1,
      nearExpiryReceived: 1,
      promoReceived: 0,
      soldExpiryDate: LOT,
    });
    // Gửi rõ 0 → bỏ phân loại; lô gửi lên quy về ngày 1 của tháng.
    expect(
      priv.resolveLineSplit(
        {
          productId: PID,
          sendQuantity: 3,
          damagedQuantity: 0,
          nearExpiryQuantity: 0,
          promoQuantity: 0,
        },
        existing,
      ),
    ).toMatchObject({ nearExpiryQuantity: 0, soldExpiryDate: null });
    expect(
      priv.resolveLineSplit({
        productId: PID,
        sendQuantity: 3,
        nearExpiryQuantity: 2,
        soldExpiryDate: '2026-08-17T10:00:00.000Z',
      }),
    ).toMatchObject({ nearExpiryQuantity: 2, soldExpiryDate: LOT });
  });

  it('resolveLineSplit: chặn khi các ô theo loại vượt SL chuyển / SL nhận', () => {
    const { priv } = setup();
    expect(() =>
      priv.resolveLineSplit({
        productId: PID,
        productCode: 'SP-A',
        sendQuantity: 2,
        damagedQuantity: 1,
        promoQuantity: 2,
      }),
    ).toThrow(
      /SP-A: hàng bục rách \+ cận date \+ KM \(3\) vượt SL chuyển \(2\)/,
    );
    expect(() =>
      priv.resolveLineSplit({
        productId: PID,
        sendQuantity: 5,
        receivedQuantity: 1,
        promoQuantity: 2,
        promoReceived: 2,
      }),
    ).toThrow(/vượt SL nhận/);
  });

  it('hủy phiếu đang chuyển tính lại cache tồn loại ở kho chuyển', async () => {
    const { db, service, priv, transfer } = setup();
    transfer(2, { send: 5, sent: { d: 2 } });
    await priv.syncTransferConditionLogs(77);
    expect(db.invOf({ productId: PID, branchId: FROM })!.damagedQuantity).toBe(
      1,
    );

    await service.cancelTransfer(77, { cancelReason: 'test' }, undefined);
    expect(db.transfers.get(77)!.status).toBe(4);
    expect(db.invOf({ productId: PID, branchId: FROM })!.damagedQuantity).toBe(
      3,
    );
  });
});

// ------------------------------------------------------------- destructions
type DestructionPrivate = {
  decrementInventory: (
    id: number,
    tx: unknown,
    actor?: Row,
  ) => Promise<Set<number>>;
  lineSplit: (line: Row) => Row;
};

describe('Xuất hủy theo loại hàng (ô số lượng từng loại)', () => {
  const setup = (
    lines: Array<{ quantity: number; damaged?: number; nearExpiry?: number }>,
  ) => {
    const db = createDb();
    db.seed(FROM, 'DAMAGED', 3);
    db.seed(FROM, 'NEAR_EXPIRY', 5, LOT);
    db.destructions.set(55, {
      id: 55,
      code: 'XH055',
      status: 2,
      branchId: FROM,
      branchName: 'CN6',
      destructionDate: new Date('2026-12-03'),
      note: null,
      details: lines.map((l) => ({
        productId: PID,
        productCode: 'SP-A',
        productName: 'Sản phẩm A',
        quantity: l.quantity,
        damagedQuantity: l.damaged ?? 0,
        nearExpiryQuantity: l.nearExpiry ?? 0,
        soldExpiryDate: l.nearExpiry ? LOT : null,
      })),
    });
    const service = new DestructionsService(
      db.prisma as never,
      auditStub as never,
      larkStub as never,
    );
    const priv = service as unknown as DestructionPrivate;
    return { db, service, priv };
  };

  it('một dòng hủy 2 bục rách + 1 cận date + 7 thường: gỡ đúng nhãn, hủy phiếu thì hoàn', async () => {
    const { db, service, priv } = setup([
      { quantity: 10, damaged: 2, nearExpiry: 1 },
    ]);
    await priv.decrementInventory(55, db.prisma, { userName: 'Người hủy' });
    expect((await computeBucketTotals(db.prisma, PID, FROM)).damaged).toBe(1);
    expect(await db.lotQty(FROM)).toBe(4);
    const inv = db.invOf({ productId: PID, branchId: FROM })!;
    expect(inv.damagedQuantity).toBe(1);
    expect(inv.nearExpiryQuantity).toBe(4);
    const ownLogs = db.logs.filter((l) => l.refType === 'destruction');
    expect(ownLogs).toHaveLength(2);
    expect(ownLogs[0]).toMatchObject({
      transactionType: 'DESTRUCTION',
      refCode: 'XH055',
      refId: 55,
      createdByName: 'Người hủy',
    });

    await service.cancelDestruction(55, { cancelReason: '' }, 1);
    expect(inv.damagedQuantity).toBe(3);
    expect(inv.nearExpiryQuantity).toBe(5);
  });

  it('chặn hủy vượt tồn đúng loại / đúng lô', async () => {
    const { db, priv } = setup([{ quantity: 4, damaged: 4 }]);
    await expect(priv.decrementInventory(55, db.prisma)).rejects.toThrow(
      /chỉ còn 3 hàng bục rách, không đủ 4/,
    );
    expect(db.logs.filter((l) => l.refType === 'destruction')).toHaveLength(0);
  });

  it('chặn khi ô bục rách + cận date vượt SL hủy', () => {
    const { priv } = setup([]);
    expect(() =>
      priv.lineSplit({
        productCode: 'SP-A',
        quantity: 2,
        damagedQuantity: 2,
        nearExpiryQuantity: 1,
      }),
    ).toThrow(/SP-A: hàng bục rách \+ cận date \(3\) vượt SL hủy \(2\)/);
    expect(
      priv.lineSplit({
        quantity: 3,
        nearExpiryQuantity: 1,
        soldExpiryDate: '2026-08-09',
      }),
    ).toEqual({
      damagedQuantity: 0,
      nearExpiryQuantity: 1,
      soldExpiryDate: LOT,
    });
  });
});

// --------------------------------------------------------------- util
describe('assertConditionAvailable', () => {
  it('gộp nhu cầu nhiều dòng cùng SP + loại + lô trước khi so', async () => {
    const db = createDb();
    db.seed(FROM, 'NEAR_EXPIRY', 3, LOT);
    const row = {
      productId: PID,
      productName: 'Sản phẩm A',
      conditionType: 'near_expiry',
      soldExpiryDate: '2026-08-20',
      quantity: 2,
    };
    await expect(
      assertConditionAvailable(db.prisma as never, FROM, [row]),
    ).resolves.toBeUndefined();
    await expect(
      assertConditionAvailable(db.prisma as never, FROM, [row, row]),
    ).rejects.toThrow(/chỉ còn 3 lô cận date 08\/2026, không đủ 4/);
    // Hàng thường không bao giờ bị chặn (tồn âm hợp lệ).
    await expect(
      assertConditionAvailable(db.prisma as never, FROM, [
        { ...row, conditionType: 'normal', quantity: 999 },
      ]),
    ).resolves.toBeUndefined();
  });
});
