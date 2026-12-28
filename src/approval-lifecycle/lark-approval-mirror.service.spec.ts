import { FinanceAuditService, auditActor } from '../finance-audit';
import {
  readVehicleRepairVoucher,
  summarizeLarkInstance,
} from './approval-lifecycle.constants';
import { LarkApprovalMirrorService } from './lark-approval-mirror.service';

const voucher = (method: string, source: string, cashAmount?: number) => [
  { id: 'widget17321753417610001', type: 'radioV2', value: method },
  { id: 'widget17643292059530001', type: 'radioV2', value: source },
  { id: 'widget17321752802850001', type: 'amount', value: 500000 },
  { id: 'widget17321750170610001', type: 'input', value: 'Mua băng keo' },
  ...(cashAmount
    ? [{ id: 'widget17643300136400001', type: 'amount', value: cashAmount }]
    : []),
];
const approvedAt = new Date('2026-10-14T03:00:00Z');

describe('summarizeLarkInstance', () => {
  it('keeps a cash PHIẾU CHI from Kho HN in scope', () => {
    expect(
      summarizeLarkInstance(
        'PHIEU_CHI',
        voucher('Tiền Mặt', 'Tiền Mặt Kho HN'),
        approvedAt,
      ),
    ).toMatchObject({
      inScope: true,
      branchId: 6,
      direction: 'EXPENSE',
      cashAmount: 500000,
      occurredAt: approvedAt,
      description: 'Mua băng keo',
    });
  });

  it('dates a PHIẾU CHI by its payment date, not by the approval date', () => {
    expect(
      summarizeLarkInstance(
        'PHIEU_CHI',
        [
          ...voucher('Tiền Mặt', 'Tiền Mặt Kho HN'),
          {
            id: 'widget17321750020230001',
            name: 'Ngày chi tiền',
            type: 'date',
            value: '2026-10-12T00:00:00+07:00',
          },
        ],
        approvedAt,
      ).occurredAt,
    ).toEqual(new Date('2026-10-12T00:00:00+07:00'));
  });

  it('shows but does not take in bank-transfer and office-fund vouchers', () => {
    expect(
      summarizeLarkInstance(
        'PHIEU_CHI',
        voucher('Chuyển Khoản', 'CHDT'),
        approvedAt,
      ),
    ).toMatchObject({
      inScope: false,
      branchId: null,
      skipReason: 'Không chi bằng tiền mặt quỹ nội bộ',
      amount: 500000,
    });
    // Cả hai văn phòng đều thành phiếu POS.
    expect(
      summarizeLarkInstance(
        'PHIEU_CHI',
        voucher('Tiền Mặt', 'Tiền Mặt Văn Phòng HN'),
        approvedAt,
      ),
    ).toMatchObject({ inScope: true, branchId: 4, skipReason: null });
    expect(
      summarizeLarkInstance(
        'PHIEU_CHI',
        voucher('Tiền Mặt', 'Tiền Mặt Văn Phòng HCM'),
        approvedAt,
      ),
    ).toMatchObject({ inScope: true, branchId: 7, skipReason: null });
  });

  it('reads a cash receipt into Kho SG as an in-scope receipt', () => {
    const pick = (id: string, key: string, value = 'chữ') => ({
      id,
      type: 'radioV2',
      value,
      option: { key },
    });
    const summary = summarizeLarkInstance(
      'PHIEU_THU',
      [
        pick('widget17321740179360001', 'm3qzoq6o-9zz1b70wu0s-0'),
        pick('widget17321728506550001', 'md9r0rqr-tlntv5zjg8-1', 'Tiền mặt'),
        pick('widget17730449889490001', 'mmix7h92-vnvw9s8fgxd-0', 'Kho SG'),
        { id: 'widget17321629138780001', type: 'amount', value: 200000 },
        {
          id: 'widget17321631178550001',
          type: 'date',
          value: '2026-10-13T17:00:00Z',
        },
      ],
      approvedAt,
    );
    expect(summary).toMatchObject({
      inScope: true,
      branchId: 1,
      direction: 'RECEIPT',
      amount: 200000,
    });
  });

  it('keeps a PHIẾU CHI KHO made on Lark for viewing only', () => {
    const summary = summarizeLarkInstance(
      'PHIEU_CHI_KHO_SG',
      [
        { id: 'widget17399388386300001', type: 'input', value: '42' },
        { id: 'widget17399508904720001', type: 'date', value: '2026-10-13' },
        { id: 'widget17399508961760001', type: 'date', value: '2026-10-19' },
        { id: 'widget17368415755750001', type: 'amount', value: 150000 },
        { id: 'widget17368416610880001', type: 'input', value: 'Tiền ship' },
      ],
      approvedAt,
    );
    expect(summary).toMatchObject({
      inScope: false,
      branchId: 1,
      amount: 150000,
      description: 'Tiền ship (2026-10-13 → 2026-10-19)',
      fundBranchIds: [],
    });
    expect(summary.occurredAt).toEqual(new Date('2026-10-13T00:00:00+07:00'));
  });

  it('lists the funds a voucher or transfer touches', () => {
    expect(
      summarizeLarkInstance(
        'PHIEU_CHI',
        voucher('Tiền Mặt', 'Tiền Mặt Văn Phòng HN'),
        approvedAt,
      ).fundBranchIds,
    ).toEqual([4]);
    const pick = (id: string, key: string) => ({
      id,
      type: 'radioV2',
      value: 'chữ',
      option: { key },
    });
    expect(
      summarizeLarkInstance(
        'PHIEU_THU',
        [
          pick('widget17863314165550001', 'msmnlqej-t6tk3qikgcm-0'),
          pick('widget17863314190270001', 'msmnlsb8-5t1nguy4lg2-0'),
          { id: 'widget17321629138780001', type: 'amount', value: 175000000 },
        ],
        approvedAt,
      ),
    ).toMatchObject({ inScope: false, fundBranchIds: [6, 4] });
  });
});

describe('summarizeLarkInstance – TẠM ỨNG LƯƠNG', () => {
  const advance = (method: string, source: string) => [
    {
      id: 'widget17321750020230001',
      type: 'date',
      value: '2026-11-03T17:00:00Z',
    },
    { id: 'widget17321753417610001', type: 'radioV2', value: method },
    { id: 'widget17642424767350001', type: 'radioV2', value: source },
    { id: 'widget17321752802850001', type: 'amount', value: 4000000 },
  ];

  it('takes in a cash advance from a POS fund, dated by the request date', () => {
    expect(
      summarizeLarkInstance(
        'TAM_UNG_LUONG',
        advance('Tiền Mặt', 'Tiền Mặt Kho HN'),
        approvedAt,
      ),
    ).toMatchObject({
      inScope: true,
      branchId: 6,
      direction: 'EXPENSE',
      amount: 4000000,
      cashAmount: 4000000,
      occurredAt: new Date('2026-11-03T17:00:00Z'),
      fundBranchIds: [6],
    });
  });

  it('only shows company transfers; VP HCM cash comes from the VPSG fund', () => {
    expect(
      summarizeLarkInstance(
        'TAM_UNG_LUONG',
        advance('Chuyển Khoản Công Ty', 'Chuyển Khoản Công Ty'),
        approvedAt,
      ),
    ).toMatchObject({
      inScope: false,
      branchId: null,
      cashAmount: null,
      skipReason: 'Chuyển khoản công ty, không chi quỹ tiền mặt',
      fundBranchIds: [],
    });
    expect(
      summarizeLarkInstance(
        'TAM_UNG_LUONG',
        advance('Tiền Mặt', 'Tiền Mặt Văn Phòng HCM'),
        approvedAt,
      ),
    ).toMatchObject({ inScope: true, branchId: 7, skipReason: null });
  });
});

/** Phần xe của đơn PHIẾU CHI sửa chữa xe kho. */
const repairForm = (
  over: Partial<{
    department: string;
    type: string;
    item: string;
    hn: string;
    sg: string;
    odo: unknown;
  }> = {},
) => {
  const v = {
    department: 'Kho Hà Nội',
    type: 'Chi phí kho',
    item: 'Sửa chữa, bảo dưỡng; oto xe máy',
    hn: '29K - 053.80 - Dầu',
    sg: undefined as string | undefined,
    odo: 123456 as unknown,
    ...over,
  };
  const field = (id: string, name: string, value: unknown) =>
    value === undefined || value === '' ? [] : [{ id, name, type: 'x', value }];
  return [
    ...field('w-pb', 'Chi phí thuộc phòng ban', v.department),
    ...field('w-loai', 'Loại chi phí', v.type),
    ...field('w-khoan', 'Khoản mục chi phí', v.item),
    ...field('widget17984377804670001', 'Xe Hà Nội', v.hn),
    ...field('widget17984380944790001', 'Xe Sài Gòn', v.sg),
    ...field('widget17984381514270001', 'Odo hiện tại', v.odo),
  ];
};

describe('readVehicleRepairVoucher', () => {
  it('reads the vehicle and odo of the chosen warehouse', () => {
    expect(readVehicleRepairVoucher(repairForm())).toEqual({
      branchId: 6,
      vehicleLabel: '29K - 053.80 - Dầu',
      odo: 123456,
    });
    expect(
      readVehicleRepairVoucher(
        repairForm({
          department: 'Kho Sài Gòn',
          hn: '',
          sg: '29D - 132.16',
          odo: '88000',
        }),
      ),
    ).toEqual({ branchId: 1, vehicleLabel: '29D - 132.16', odo: 88000 });
  });

  it('finds the fields by name when Lark recreates them with new ids', () => {
    const form = repairForm().map((item, i) => ({ ...item, id: `new-${i}` }));
    expect(readVehicleRepairVoucher(form)).toMatchObject({
      branchId: 6,
      odo: 123456,
    });
  });

  it.each([
    ['another department', { department: 'Lái Xe' }],
    ['another expense type', { type: 'Tạm ứng' }],
    ['another expense item', { item: 'Xăng xe' }],
    ['no vehicle', { hn: '' }],
    ['only the other warehouse vehicle', { hn: '', sg: '29D - 132.16' }],
  ])('ignores a voucher with %s', (_name, over) => {
    expect(readVehicleRepairVoucher(repairForm(over))).toBeNull();
  });
});

describe('LarkApprovalMirrorService.ensureEntry', () => {
  function setup(options: {
    request: Record<string, any>;
    mirror?: Record<string, any>;
    fundRow?: Record<string, any> | null;
    ledgerTwin?: Record<string, any> | null;
  }) {
    const entries: any[] = [];
    const mirror = {
      id: 3,
      instanceCode: 'INST-1',
      formKind: 'PHIEU_CHI',
      inScope: true,
      branchId: 6,
      direction: 'EXPENSE',
      amount: 500000,
      cashAmount: 500000,
      occurredAt: approvedAt,
      completedAt: approvedAt,
      description: 'Mua băng keo',
      requesterId: 9,
      entryId: null,
      approvalRequestId: null,
      ...options.mirror,
    };
    const fundRow =
      options.fundRow === undefined
        ? {
            id: 70,
            status: 'POSTED',
            entryId: null,
            branchId: 6,
            occurredAt: approvedAt,
            sourceKey: 'PAYMENT_VOUCHER:50',
          }
        : options.fundRow;
    const prisma: any = {
      approvalRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: 50,
          instanceCode: 'INST-1',
          clientUuid: 'LARK:INST-1',
          sourceType: 'LARK_PAYMENT_VOUCHER',
          status: 'APPROVED',
          completedAt: approvedAt,
          createdById: 9,
          ...options.request,
        }),
      },
      larkApprovalInstance: {
        findUnique: jest.fn().mockResolvedValue(mirror),
        update: jest.fn(async ({ data }: any) => Object.assign(mirror, data)),
      },
      internalFinanceEntry: {
        findUnique: jest.fn(
          async ({ where }: any) =>
            entries.find((row) => row.sourceKey === where.sourceKey) || null,
        ),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: 900 + entries.length, ...data };
          entries.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: any) =>
          Object.assign(
            entries.find((row) => row.id === where.id),
            data,
          ),
        ),
      },
      internalFundTransaction: {
        findUnique: jest.fn(async ({ where }: any) =>
          fundRow && fundRow.sourceKey === where.sourceKey ? fundRow : null,
        ),
        update: jest.fn(async ({ data }: any) => Object.assign(fundRow!, data)),
        findFirst: jest.fn().mockResolvedValue(options.ledgerTwin ?? null),
      },
      internalFinanceCodeCounter: {
        upsert: jest.fn().mockResolvedValue({ nextNumber: 2 }),
      },
      vehicle: {
        findMany: jest.fn(async ({ where }: any) =>
          [
            {
              id: 10,
              branchId: 6,
              label: '29K - 053.80 - Dầu',
              plate: '29K - 053.80',
            },
            {
              id: 2,
              branchId: 1,
              label: '29D - 132.16',
              plate: '29D - 132.16',
            },
          ].filter((row) => row.branchId === where.branchId),
        ),
      },
      user: {
        findMany: jest.fn(async ({ where }: any) =>
          where.id.in.map((id: number) => ({
            id,
            name: `User ${id}`,
            email: null,
          })),
        ),
      },
      // Lịch sử tài chính nội bộ: FinanceAuditService thật ghi qua createMany.
      auditLog: { createMany: jest.fn() },
    };
    prisma.$transaction = jest.fn(async (callback: any) => callback(prisma));
    const ledger: any = {
      lock: jest.fn(),
      cancelPostedTransfer: jest.fn(),
      releaseCancelled: jest.fn(async (_tx: any, row: any) =>
        Object.assign(row, { status: 'CANCELLED', entryId: null }),
      ),
    };
    const service = new LarkApprovalMirrorService(
      prisma,
      {} as any,
      ledger,
      {
        nextCode: jest.fn().mockResolvedValue('TCNB-CHI-HN-20261014-000001'),
      } as any,
      new FinanceAuditService(),
    );
    const auditRows = (): any[] =>
      prisma.auditLog.createMany.mock.calls.flatMap(([arg]: any[]) => arg.data);
    return { service, prisma, entries, mirror, fundRow, ledger, auditRows };
  }

  it('turns an approved cash voucher into one paid entry linked to its fund row', async () => {
    const f = setup({ request: {} });
    await f.service.ensureEntry(50);
    expect(f.entries).toHaveLength(1);
    expect(f.entries[0]).toMatchObject({
      sourceType: 'LARK_APPROVAL',
      sourceKey: 'LARK_APPROVAL:INST-1',
      direction: 'EXPENSE',
      category: 'CASH_FUND_EXPENSE',
      branchId: 6,
      amount: 500000,
      status: 'POSTED',
      cashIssued: true,
      requiresEvidence: false,
      payerId: 9,
    });
    expect(f.entries[0].sourceSnapshot.larkLedgerRecorded).toBeUndefined();
    expect(f.fundRow!.entryId).toBe(900);
    expect(f.mirror.entryId).toBe(900);

    await f.service.ensureEntry(50);
    expect(f.entries).toHaveLength(1);
  });

  it('dates the voucher entry by its payment date and keeps the paid tick at approval', async () => {
    const paidOn = new Date('2026-10-12T00:00:00+07:00');
    const f = setup({ request: {}, mirror: { occurredAt: paidOn } });
    await f.service.ensureEntry(50);
    expect(f.entries[0]).toMatchObject({
      occurredAt: paidOn,
      cashIssuedAt: approvedAt,
    });
  });

  it('looks for the Lark Base ledger twin of a voucher around its approval date', async () => {
    const f = setup({
      request: {},
      mirror: { occurredAt: new Date('2026-10-01T00:00:00+07:00') },
      fundRow: null,
    });
    await f.service.ensureEntry(50);
    const span = 36 * 3600000;
    expect(
      f.prisma.internalFundTransaction.findFirst.mock.calls[0][0].where
        .occurredAt,
    ).toEqual({
      gte: new Date(approvedAt.getTime() - span),
      lte: new Date(approvedAt.getTime() + span),
    });
  });

  it('does not book the fund again for orders approved before the ledger cutoff', async () => {
    const before = new Date('2026-10-05T03:00:00Z');
    const f = setup({
      request: { completedAt: before },
      mirror: { completedAt: before, occurredAt: before },
      fundRow: null,
    });
    await f.service.ensureEntry(50);
    expect(f.entries[0].sourceSnapshot).toMatchObject({
      larkLedgerRecorded: true,
    });
    expect(f.prisma.internalFundTransaction.update).not.toHaveBeenCalled();
  });

  it('keeps office voucher details on the entry and uses the VPHN ledger cutoff', async () => {
    // Duyệt 20/10: sau mốc kho (14/10) nhưng trước mốc VPHN (01/11) → sổ Lark đã ghi.
    const approvedOct20 = new Date('2026-10-20T03:00:00Z');
    const form = [
      ...voucher(
        'Chuyển Khoản (Công Ty + Tiền Mặt)',
        'Tiền Mặt Văn Phòng HN',
        200000,
      ),
      {
        id: 'w-loai',
        name: 'Loại chi phí',
        type: 'radioV2',
        value: 'Mua hàng nội địa, CCDC, dịch vụ',
      },
      {
        id: 'w-khoan',
        name: 'Khoản mục chi phí',
        type: 'radioV2',
        value: 'Cước điện thoại di động',
      },
      {
        id: 'w-pb',
        name: 'Chi phí thuộc phòng ban',
        type: 'radioV2',
        value: 'Phòng Hành Chính - Nhân Sự',
      },
      { id: 'w-ncu', name: 'NCU', type: 'input', value: 'Viettel' },
      {
        id: 'w-ck',
        name: 'Số tiền chuyển khoản',
        type: 'amount',
        value: 300000,
      },
    ];
    const f = setup({
      request: {
        completedAt: approvedOct20,
        formSnapshot: { version: 'lark', form },
      },
      mirror: {
        branchId: 4,
        amount: 500000,
        cashAmount: 200000,
        cashSource: 'Tiền Mặt Văn Phòng HN',
        completedAt: approvedOct20,
        occurredAt: approvedOct20,
      },
      fundRow: null,
    });
    await f.service.ensureEntry(50);
    expect(f.entries).toHaveLength(1);
    expect(f.entries[0]).toMatchObject({
      branchId: 4,
      amount: 200000,
      expenseItem: 'Cước điện thoại di động',
    });
    expect(f.entries[0].sourceSnapshot).toMatchObject({
      larkLedgerRecorded: true,
      cashSource: 'Tiền Mặt Văn Phòng HN',
      method: 'Chuyển Khoản (Công Ty + Tiền Mặt)',
      expenseType: 'Mua hàng nội địa, CCDC, dịch vụ',
      expenseItem: 'Cước điện thoại di động',
      department: 'Phòng Hành Chính - Nhân Sự',
      supplier: 'Viettel',
      totalAmount: 500000,
      cashAmount: 200000,
      transferAmount: 300000,
    });
    expect(f.prisma.internalFundTransaction.findFirst).not.toHaveBeenCalled();
  });

  it('turns an approved cash salary advance into a TUL entry with the recipient', async () => {
    const approvedNov = new Date('2026-11-05T03:00:00Z');
    const f = setup({
      request: { sourceType: 'LARK_SALARY_ADVANCE', completedAt: approvedNov },
      mirror: {
        formKind: 'TAM_UNG_LUONG',
        branchId: 1,
        amount: 3000000,
        cashAmount: 3000000,
        method: 'Tiền Mặt',
        cashSource: 'Tiền Mặt Kho SG',
        description: 'Tạm ứng lương - Bùi Tấn Thuận',
        completedAt: approvedNov,
        occurredAt: approvedNov,
        detailSnapshot: {
          posInfo: {
            requesterName: 'Bùi Tấn Thuận',
            departmentName: 'Kho Sài Gòn',
          },
        },
      },
      fundRow: {
        id: 73,
        status: 'POSTED',
        entryId: null,
        branchId: 1,
        occurredAt: approvedNov,
        sourceKey: 'SALARY_ADVANCE:50',
      },
    });
    await f.service.ensureEntry(50);
    expect(f.entries).toHaveLength(1);
    expect(f.entries[0]).toMatchObject({
      category: 'SALARY_ADVANCE',
      subCategory: 'SALARY_ADVANCE',
      branchId: 1,
      amount: 3000000,
      payerId: null,
      cashIssued: true,
    });
    expect(f.entries[0].sourceSnapshot).toMatchObject({
      recipientName: 'Bùi Tấn Thuận',
      department: 'Kho Sài Gòn',
      method: 'Tiền Mặt',
    });
    expect(f.entries[0].sourceSnapshot.larkLedgerRecorded).toBeUndefined();
    expect(f.fundRow!.entryId).toBe(900);
  });

  describe('vehicle repair vouchers', () => {
    const detail = (form: unknown[], extra = {}) => ({
      detailSnapshot: { form: JSON.stringify(form), ...extra },
    });
    const transfer = (over: Record<string, any> = {}) =>
      setup({
        request: {},
        fundRow: null,
        mirror: {
          status: 'APPROVED',
          inScope: false,
          branchId: null,
          cashAmount: null,
          amount: 2500000,
          description: 'Thay má phanh',
          ...detail(repairForm()),
          ...over,
        },
      });
    const care = {
      category: 'VEHICLE_CARE',
      subCategory: 'VEHICLE_CARE',
      sourceType: 'LARK_APPROVAL',
      sourceKey: 'LARK_APPROVAL:INST-1',
      branchId: 6,
      vehicleId: 10,
      vehicleName: '29K - 053.80 - Dầu',
      vehicleServiceType: 'Sửa chữa',
      vehicleServiceTypes: ['Sửa chữa'],
      vehicleOdo: 123456,
      description: 'Sửa chữa - 29K - 053.80 - Dầu',
      status: 'POSTED',
      cashIssued: true,
      payerId: 9,
    };

    it('replaces the cash entry and keeps the single fund row', async () => {
      const f = setup({
        request: {},
        mirror: { ...detail(repairForm()), description: 'Thay má phanh' },
      });
      await f.service.ensureEntry(50);
      await f.service.ensureEntry(50);
      expect(f.entries).toHaveLength(1);
      expect(f.entries[0]).toMatchObject({
        ...care,
        amount: 500000,
        note: 'Thay má phanh',
      });
      expect(f.fundRow!.entryId).toBe(900);
      expect(f.mirror.entryId).toBe(900);
    });

    it('files the slip under the vehicle warehouse when an office fund pays part in cash', async () => {
      const paid = new Date('2026-12-28T03:00:00Z');
      const f = setup({
        request: { completedAt: paid },
        mirror: {
          ...detail(repairForm()),
          branchId: 4,
          amount: 2500000,
          cashAmount: 1000000,
          completedAt: paid,
          occurredAt: paid,
        },
        fundRow: {
          id: 70,
          status: 'POSTED',
          entryId: null,
          branchId: 4,
          occurredAt: paid,
          sourceKey: 'PAYMENT_VOUCHER:50',
        },
      });
      await f.service.ensureEntry(50);
      expect(f.ledger.lock).toHaveBeenCalledWith(expect.anything(), [4, 6]);
      expect(f.entries[0]).toMatchObject({ ...care, amount: 2500000 });
      expect(f.fundRow).toMatchObject({ branchId: 4, entryId: 900 });
      expect(f.auditRows()[0]).toMatchObject({ branchId: 6 });
    });

    it('creates one slip for a bank transfer without touching any fund', async () => {
      const f = transfer();
      await f.service.ensureVehicleCareEntry('INST-1');
      await f.service.ensureVehicleCareEntry('INST-1');
      expect(f.entries).toHaveLength(1);
      expect(f.entries[0]).toMatchObject({ ...care, amount: 2500000 });
      expect(f.mirror.entryId).toBe(900);
      expect(f.prisma.internalFundTransaction.update).not.toHaveBeenCalled();
      expect(f.auditRows()).toHaveLength(1);
    });

    it('cancels the transfer slip when Lark revokes it and never recreates it', async () => {
      const f = transfer();
      await f.service.ensureVehicleCareEntry('INST-1');
      // Lark vẫn ghi status APPROVED trong chi tiết đơn đã thu hồi.
      await f.service.ensureVehicleCareEntry('INST-1', undefined, 'REVERTED');
      expect(f.entries[0]).toMatchObject({
        status: 'CANCELLED',
        cashIssued: false,
      });
      await f.service.ensureVehicleCareEntry('INST-1');
      expect(f.entries).toHaveLength(1);
      expect(f.entries[0].status).toBe('CANCELLED');
    });

    it('cancels the transfer slip when the approved order is deleted on Lark', async () => {
      const f = transfer();
      await f.service.ensureVehicleCareEntry('INST-1');
      Object.assign(f.mirror, { status: 'DELETED' });
      await f.service.ensureVehicleCareEntry('INST-1');
      expect(f.entries[0]).toMatchObject({
        status: 'CANCELLED',
        cancelReason: 'Đơn bị xóa trên Lark Approval',
      });
    });

    it('does nothing for pending, ordinary or cash vouchers', async () => {
      for (const over of [
        { status: 'PENDING' },
        { status: 'REJECTED' },
        detail(repairForm({ item: 'Cước mạng' })),
        { inScope: true },
        { formKind: 'TAM_UNG_LUONG' },
      ]) {
        const f = transfer(over);
        await f.service.ensureVehicleCareEntry('INST-1');
        expect(f.entries).toHaveLength(0);
      }
    });

    it('matches by plate, and keeps the Lark name when no vehicle matches', async () => {
      const renamed = transfer(detail(repairForm({ hn: '29K-053.80 (mới)' })));
      await renamed.service.ensureVehicleCareEntry('INST-1');
      expect(renamed.entries[0].vehicleId).toBe(10);

      const unknown = transfer(detail(repairForm({ hn: '99A - 111.11' })));
      await unknown.service.ensureVehicleCareEntry('INST-1');
      expect(unknown.entries[0]).toMatchObject({
        vehicleId: null,
        vehicleName: '99A - 111.11',
        note: 'Thay má phanh | Xe trên đơn Lark không có trong danh sách xe POS',
      });
    });
  });

  it('cancels the entry and the receipt fund row when Lark deletes an approved receipt', async () => {
    const f = setup({
      request: { sourceType: 'INTERNAL_FUND_RECEIPT' },
      mirror: { direction: 'RECEIPT', formKind: 'PHIEU_THU' },
      fundRow: {
        id: 71,
        status: 'POSTED',
        entryId: null,
        branchId: 6,
        occurredAt: approvedAt,
        sourceKey: 'RECEIPT:50',
      },
    });
    await f.service.ensureEntry(50);
    const request = await f.prisma.approvalRequest.findUnique();
    request.status = 'DELETED';
    await f.service.ensureEntry(50);
    expect(f.entries[0]).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'Đơn bị xóa trên Lark Approval',
    });
    expect(f.fundRow!.status).toBe('CANCELLED');
    expect(f.ledger.releaseCancelled.mock.calls[0][3]).toBe(
      'Đơn bị xóa trên Lark Approval',
    );
  });

  it.each([
    ['DELETED', 'Đơn bị xóa trên Lark Approval'],
    ['REVERTED', 'Đơn bị thu hồi trên Lark Approval'],
  ])('returns a fund transfer when the order is %s', async (status, reason) => {
    const f = setup({
      request: { sourceType: 'INTERNAL_FUND_TRANSFER', sourceId: 12, status },
      mirror: { formKind: 'PHIEU_THU', inScope: false },
      fundRow: null,
    });
    await f.service.ensureEntry(50);
    expect(f.ledger.cancelPostedTransfer).toHaveBeenCalledWith(
      f.prisma,
      12,
      9,
      reason,
      expect.objectContaining({ onBehalfOfUserId: 9 }),
    );
    expect(f.entries).toHaveLength(0);
  });

  it('cancels the entry and the receipt fund row when Lark revokes an approved receipt', async () => {
    const f = setup({
      request: { sourceType: 'INTERNAL_FUND_RECEIPT' },
      mirror: { direction: 'RECEIPT', formKind: 'PHIEU_THU' },
      fundRow: {
        id: 71,
        status: 'POSTED',
        entryId: null,
        branchId: 6,
        occurredAt: approvedAt,
        sourceKey: 'RECEIPT:50',
      },
    });
    await f.service.ensureEntry(50);
    expect(f.entries[0]).toMatchObject({
      direction: 'RECEIPT',
      category: 'CASH_FUND_RECEIPT',
      payerId: null,
    });
    f.prisma.approvalRequest.findUnique.mockResolvedValue({
      id: 50,
      instanceCode: 'INST-1',
      clientUuid: 'LARK:INST-1',
      sourceType: 'INTERNAL_FUND_RECEIPT',
      status: 'REVERTED',
      createdById: 9,
    });
    await f.service.ensureEntry(50);
    expect(f.ledger.releaseCancelled).toHaveBeenCalledTimes(1);
    expect(f.entries[0]).toMatchObject({
      status: 'CANCELLED',
      cashIssued: false,
      cancelReason: 'Đơn bị thu hồi trên Lark Approval',
    });
  });

  it('does not add a paid row after the cutoff when its fund row was cancelled', async () => {
    const f = setup({
      request: {},
      fundRow: {
        id: 72,
        status: 'CANCELLED',
        entryId: null,
        branchId: 6,
        occurredAt: approvedAt,
        sourceKey: 'PAYMENT_VOUCHER:50',
      },
    });
    expect(await f.service.ensureEntry(50)).toBeNull();
    expect(f.entries).toHaveLength(0);
  });

  it('records an order already on the Lark Base ledger without booking the fund', async () => {
    const f = setup({ request: {}, fundRow: null, ledgerTwin: { id: 5 } });
    await f.service.ensureEntry(50);
    expect(f.entries).toHaveLength(1);
    expect(f.entries[0].sourceSnapshot).toMatchObject({
      larkLedgerRecorded: true,
    });
    expect(f.prisma.internalFundTransaction.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sourceType: 'LEDGER_HISTORY',
          transactionType: 'EXPENSE',
          amount: 500000,
        }),
      }),
    );
  });

  it('logs the entry it creates once, as Lark on behalf of the requester', async () => {
    const f = setup({ request: {} });
    await f.service.ensureEntry(50);
    const rows = f.auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actionCode: 'FIN_ENTRY_CREATE',
      category: 'internal_finance',
      entityType: 'internal_finance_entries',
      entityId: '900',
      entityCode: 'TCNB-CHI-HN-20261014-000001',
      branchId: 6,
      message: 'Tạo phiếu chi quỹ TCNB-CHI-HN-20261014-000001 – 500.000 đ',
      userName: 'Hệ thống (Lark Approval)',
      metadata: expect.objectContaining({
        actorKind: 'LARK',
        onBehalfOfUserId: 9,
        approvalRequestId: 50,
        instanceCode: 'INST-1',
        fundTransactionId: 70,
      }),
    });

    // Gọi lại (webhook lặp, cron) không tạo phiếu, không ghi thêm lịch sử.
    await f.service.ensureEntry(50);
    expect(f.auditRows()).toHaveLength(1);
  });

  it('uses the caller actor (and its opId) for the entry history', async () => {
    const f = setup({ request: {} });
    const actor = auditActor.system('CRON', 'cron:syncRecentLarkInstances');
    await f.service.ensureEntry(50, actor);
    expect(f.auditRows()[0]).toMatchObject({
      requestId: actor.opId,
      userName: 'Hệ thống (tự động)',
      metadata: expect.objectContaining({
        actorKind: 'CRON',
        trigger: 'cron:syncRecentLarkInstances',
        onBehalfOfUserId: 9,
      }),
    });
  });

  it('logs the cancel with the Lark actor when an approved order is revoked', async () => {
    const f = setup({
      request: { sourceType: 'INTERNAL_FUND_RECEIPT' },
      mirror: { direction: 'RECEIPT', formKind: 'PHIEU_THU' },
      fundRow: {
        id: 71,
        status: 'POSTED',
        entryId: null,
        branchId: 6,
        occurredAt: approvedAt,
        sourceKey: 'RECEIPT:50',
      },
    });
    await f.service.ensureEntry(50);
    f.prisma.approvalRequest.findUnique.mockResolvedValue({
      id: 50,
      instanceCode: 'INST-1',
      clientUuid: 'LARK:INST-1',
      sourceType: 'INTERNAL_FUND_RECEIPT',
      status: 'REVERTED',
      createdById: 9,
    });
    await f.service.ensureEntry(50);

    // Dòng quỹ hủy bằng actor Lark (không phải user người tạo đơn).
    expect(f.ledger.releaseCancelled).toHaveBeenCalledWith(
      f.prisma,
      expect.objectContaining({ id: 71 }),
      9,
      'Đơn bị thu hồi trên Lark Approval',
      expect.objectContaining({ kind: 'LARK', onBehalfOfUserId: 9 }),
    );
    const cancel = f
      .auditRows()
      .filter((row) => row.actionCode === 'FIN_ENTRY_CANCEL');
    expect(cancel).toHaveLength(1);
    expect(cancel[0]).toMatchObject({
      actionType: 'DELETE',
      entityId: '900',
      message:
        'Hủy phiếu thu quỹ TCNB-CHI-HN-20261014-000001: Đơn bị thu hồi trên Lark Approval',
      metadata: expect.objectContaining({
        actorKind: 'LARK',
        statusBefore: 'POSTED',
        approvalStatus: 'REVERTED',
      }),
    });
    expect(cancel[0].changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'status', to: 'Đã hủy' }),
        expect.objectContaining({ field: 'cashIssued', label: 'Đã thu' }),
      ]),
    );

    // Thu hồi lặp lại: phiếu đã hủy, không ghi thêm.
    await f.service.ensureEntry(50);
    expect(
      f.auditRows().filter((row) => row.actionCode === 'FIN_ENTRY_CANCEL'),
    ).toHaveLength(1);
  });

  it('ignores POS-created requests and out-of-scope orders', async () => {
    const pos = setup({ request: { clientUuid: 'INTERNAL_FINANCE_WEEK:1' } });
    expect(await pos.service.ensureEntry(50)).toBeNull();
    const out = setup({ request: {}, mirror: { inScope: false } });
    expect(await out.service.ensureEntry(50)).toBeNull();
    expect(pos.entries).toHaveLength(0);
    expect(out.entries).toHaveLength(0);
  });
});

describe('LarkApprovalMirrorService.inspect', () => {
  it('flags a POS expense with the same fund, amount and close date', async () => {
    const prisma: any = {
      internalFinanceEntry: {
        findFirst: jest.fn().mockResolvedValue({ id: 44 }),
      },
    };
    const service = new LarkApprovalMirrorService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
      new FinanceAuditService(),
    );
    const result = await service.inspect('PHIEU_CHI', {
      form: JSON.stringify(voucher('Tiền Mặt', 'Tiền Mặt Kho HN')),
      end_time: String(approvedAt.getTime()),
    });
    expect(result.summary.inScope).toBe(true);
    expect(result.suspectDuplicateOfId).toBe(44);
    expect(prisma.internalFinanceEntry.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 6,
          amount: 500000,
          sourceType: { not: 'LARK_APPROVAL' },
        }),
      }),
    );
  });
});
