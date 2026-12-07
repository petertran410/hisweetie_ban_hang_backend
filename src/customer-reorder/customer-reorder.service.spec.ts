import { CustomerReorderService } from './customer-reorder.service';
import { isControlCustomer, vnDay } from './reorder-cycle';

jest.mock('../redis/redis.service', () => ({
  LOCK_TTL_LONG: 1,
  runExclusive: (_n: string, _t: number, fn: () => unknown) =>
    Promise.resolve(fn()),
}));

const today = vnDay(new Date());
const dateCol = (d: string) => new Date(`${d}T00:00:00.000Z`);

function makePrisma() {
  const snapshots: any[] = [];
  const reminders: any[] = [];
  const prisma: any = {
    snapshots,
    reminders,
    $queryRaw: jest.fn(),
    $transaction: jest.fn((fn: (tx: any) => unknown) => fn(prisma)),
    order: { groupBy: jest.fn().mockResolvedValue([]) },
    customerDebtPolicy: { findMany: jest.fn().mockResolvedValue([]) },
    customer: {
      findMany: jest.fn(({ where }) =>
        where.id.in.map((id: number) => ({
          id,
          code: `KH${id}`,
          name: `Khách ${id}`,
          phone: null,
          contactNumber: null,
          branch: null,
        })),
      ),
    },
    user: { findMany: jest.fn().mockResolvedValue([]) },
    product: {
      findMany: jest.fn(({ where }) =>
        where.id.in.map((id: number) => ({
          id,
          code: `SP${id}`,
          name: `Món ${id}`,
          unit: 'Gói',
          basePrice: id * 1000,
        })),
      ),
    },
    customerReorderSnapshot: {
      findFirst: jest.fn().mockResolvedValue({ id: 1 }),
      findUnique: jest.fn(
        ({ where }) =>
          snapshots.find(
            (s) => s.customerId === where.snapshotDate_customerId.customerId,
          ) ?? null,
      ),
      findMany: jest.fn(({ where }) =>
        snapshots.filter(
          (s) =>
            where.status.in.includes(s.status) &&
            (where.salePicId === undefined || s.salePicId === where.salePicId),
        ),
      ),
      groupBy: jest.fn().mockResolvedValue([]),
      update: jest.fn(({ where, data }) =>
        Object.assign(
          snapshots.find((s) => s.id === where.id),
          data,
        ),
      ),
      deleteMany: jest.fn(),
      createMany: jest.fn(({ data }) => snapshots.push(...data)),
    },
    customerReorderReminder: {
      groupBy: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(() => reminders[reminders.length - 1] ?? null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(({ data }) => {
        const row = { id: reminders.length + 1, ...data };
        reminders.push(row);
        return row;
      }),
    },
  };
  return prisma;
}

const snap = (id: number, status: string, salePicId: number | null = 7) => ({
  id,
  customerId: id,
  snapshotDate: dateCol(today),
  salePicId,
  status,
  cycleDays: 10,
  purchaseDays: 6,
  lastPurchaseAt: dateCol('2026-11-01'),
  daysSince: 15,
  ratio: 1.5,
  isControl: status === 'control',
  openOrderCount: 0,
  items: [
    {
      productId: 5,
      times: 6,
      lastDay: '2026-11-01',
      daysSince: 15,
      perDay: 0.5,
      lastQty: 5,
      coverDays: 10,
      runOutDay: '2026-11-11',
      daysLeft: -5,
      ratio: 1.5,
    },
  ],
});

describe('CustomerReorderService', () => {
  it('buildSnapshot: tốc độ dùng từng món → ngày hết hàng, Sale PIC, đơn mở, nhóm đối chứng', async () => {
    const prisma = makePrisma();
    // id 3 thuộc nhóm đối chứng? tìm 1 id đối chứng và 1 id không
    const control = [...Array(100).keys()].find(
      (i) => i > 0 && isControlCustomer(i),
    )!;
    const normal = [...Array(100).keys()].find(
      (i) => i > 0 && !isControlCustomer(i),
    )!;
    const withOrder = [...Array(100).keys()].find(
      (i) => i > normal && !isControlCustomer(i),
    )!;
    const lost = [...Array(100).keys()].find(
      (i) => i > withOrder && !isControlCustomer(i),
    )!;
    // Món 1: dùng 1 gói/ngày, 21/10 lấy 10 gói → hết 31/10, ngày 05/11 đã hết 5 ngày.
    // Món 2: dùng 1 gói/ngày, 04/11 lấy 6 gói → hết 10/11, còn 5 ngày → chưa nhắc.
    const late = {
      days: ['2026-10-01', '2026-10-11', '2026-10-21'],
      qtys: [10, 10, 10],
    };
    const regular = {
      days: ['2026-10-29', '2026-10-31', '2026-11-02', '2026-11-04'],
      qtys: [2, 2, 2, 6],
    };
    prisma.$queryRaw
      .mockResolvedValueOnce([
        { customer_id: control, product_id: 1, ...late },
        { customer_id: normal, product_id: 1, ...late },
        { customer_id: normal, product_id: 2, ...regular },
        { customer_id: withOrder, product_id: 1, ...late },
        {
          customer_id: lost,
          product_id: 1,
          days: ['2026-06-01', '2026-06-11', '2026-06-21'],
          qtys: [10, 10, 10],
        },
      ])
      .mockResolvedValueOnce(
        [control, normal, withOrder, lost].map((id) => ({
          customer_id: id,
          last_day:
            id === normal
              ? '2026-11-04'
              : id === lost
                ? '2026-06-21'
                : '2026-10-21',
          days: 6,
        })),
      );
    prisma.order.groupBy.mockResolvedValue([
      { customerId: withOrder, _count: { _all: 2 } },
    ]);
    prisma.customerDebtPolicy.findMany.mockResolvedValue([
      { customerId: normal, salePicId: 7 },
    ]);
    const service = new CustomerReorderService(prisma);
    const res = await service.buildSnapshot(new Date('2026-11-05T00:00:00Z'));
    const byId = new Map(prisma.snapshots.map((s: any) => [s.customerId, s]));
    expect(res.customers).toBe(4);
    expect(byId.get(control)).toMatchObject({
      status: 'control',
      isControl: true,
    });
    // Vẫn mua đều món 2 nhưng đã hết món 1 → cần nhắc, chỉ món 1
    expect(byId.get(normal)).toMatchObject({
      status: 'due',
      salePicId: 7,
      cycleDays: 10,
      daysSince: 15,
      purchaseDays: 6,
      items: [
        expect.objectContaining({
          productId: 1,
          perDay: 1,
          lastQty: 10,
          coverDays: 10,
          runOutDay: '2026-10-31',
          daysLeft: -5,
        }),
      ],
    });
    expect((byId.get(normal) as any).lastPurchaseAt.toISOString()).toContain(
      '2026-11-04',
    );
    expect(byId.get(lost)).toMatchObject({ status: 'lost', items: [] });
    expect(byId.get(withOrder)).toMatchObject({
      status: 'skip_open_order',
      openOrderCount: 2,
    });
    expect(prisma.customerReorderSnapshot.deleteMany).toHaveBeenCalled();
  });

  it('list: Sale chỉ thấy khách mình phụ trách, không lọc được nhóm đối chứng', async () => {
    const prisma = makePrisma();
    prisma.snapshots.push(
      snap(1, 'due', 7),
      snap(2, 'due', 8),
      snap(3, 'control', 7),
    );
    const service = new CustomerReorderService(prisma);
    const own = await service.list(
      { id: 7, name: 'A', all: false },
      { status: 'control' },
    );
    expect(own.rows.map((r) => r.customerId)).toEqual([1]);
    expect(own.rows[0].products).toEqual([
      expect.objectContaining({
        productId: 5,
        code: 'SP5',
        name: 'Món 5',
        perDay: 0.5,
        lastQty: 5,
        coverDays: 10,
        runOutAt: '2026-11-11',
        daysLeft: -5,
      }),
    ]);
    expect(own.counts).not.toHaveProperty('control');
    const all = await service.list(
      { id: 1, name: 'B', all: true },
      { status: 'control' },
    );
    expect(all.rows.map((r) => r.customerId)).toEqual([3]);
  });

  it('list: sắp xếp theo ngày hết hàng, tiền hàng tiêu thụ / ngày, số món', async () => {
    const prisma = makePrisma();
    const item = (productId: number, daysLeft: number, perDay: number) => ({
      ...snap(0, 'due').items[0],
      productId,
      daysLeft,
      perDay,
    });
    // 1: hết 5 ngày, 0,5 × 5.000 = 2.500 đ/ngày; 2: hết 30 ngày, 1 × 1.000 = 1.000 đ/ngày;
    // 3: 2 món, hết 2 ngày, 0,1 × 9.000 + 0,1 × 8.000 = 1.700 đ/ngày
    prisma.snapshots.push(
      { ...snap(1, 'due'), ratio: 3, items: [item(5, -5, 0.5)] },
      { ...snap(2, 'due'), ratio: 2, items: [item(1, -30, 1)] },
      {
        ...snap(3, 'due'),
        ratio: 1,
        items: [item(9, -2, 0.1), item(8, 1, 0.1)],
      },
    );
    const service = new CustomerReorderService(prisma);
    const actor = { id: 1, name: 'B', all: true };
    const ids = async (sort: any) =>
      (await service.list(actor, { sort })).rows.map((r) => r.customerId);
    expect(await ids(undefined)).toEqual([1, 2, 3]);
    expect(await ids('run_out')).toEqual([2, 1, 3]);
    expect(await ids('consumption')).toEqual([1, 3, 2]);
    expect(await ids('items')).toEqual([3, 1, 2]);
    const res = await service.list(actor, {});
    expect(res.rows[0].valuePerDay).toBe(2500);
  });

  it('list: lọc theo nhóm khách hàng và Sale phụ trách', async () => {
    const prisma = makePrisma();
    prisma.snapshots.push(snap(1, 'due', 7), snap(2, 'due', 8));
    const service = new CustomerReorderService(prisma);
    const res = await service.list(
      { id: 1, name: 'B', all: true },
      { salePicId: 8, customerGroupId: 4 },
    );
    expect(res.rows.map((r) => r.customerId)).toEqual([2]);
    expect(prisma.customer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          customerGroupDetails: { some: { customerGroupId: 4 } },
        }),
      }),
    );
  });

  it('customerStatus: ẩn nhóm đối chứng với người không xem tất cả', async () => {
    const prisma = makePrisma();
    prisma.snapshots.push(snap(3, 'control'));
    const service = new CustomerReorderService(prisma);
    const masked = await service.customerStatus(
      { id: 7, name: 'A', all: false },
      3,
    );
    expect(masked.status).toBe('not_due');
    expect(masked.products).toEqual([]);
    expect(
      (await service.customerStatus({ id: 1, name: 'B', all: true }, 3)).status,
    ).toBe('control');
  });

  it('markReminded: ghi lần nhắc, chuyển sang Đã nhắc; bấm lại trong 1 giờ không ghi thêm', async () => {
    const prisma = makePrisma();
    prisma.snapshots.push(snap(1, 'due'));
    const service = new CustomerReorderService(prisma);
    const first = await service.markReminded({ id: 7 }, 1, {
      channel: 'pos_chat',
      pagePid: 'p1',
    });
    expect(first.duplicate).toBe(false);
    expect(prisma.reminders[0]).toMatchObject({
      customerId: 1,
      userId: 7,
      channel: 'pos_chat',
      cycleDays: 10,
      daysSince: 15,
    });
    expect(prisma.snapshots[0].status).toBe('skip_reminded');
    const again = await service.markReminded({ id: 7 }, 1, { channel: 'salo' });
    expect(again.duplicate).toBe(true);
    expect(prisma.reminders).toHaveLength(1);
  });
});
