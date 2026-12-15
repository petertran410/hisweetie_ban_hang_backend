import {
  MISA_TRANSFER_ACCOUNT_OBJECT_CODE,
  MisaTransferVoucherService,
  costExVat,
} from './misa-transfer-voucher.service';

describe('MisaTransferVoucherService', () => {
  const makeConfig = (extra: Record<string, string> = {}) => ({
    get: jest.fn((key: string) => {
      const values: Record<string, string> = {
        MISA_ORG_COMPANY_CODE: 'company-code',
        MISA_BRANCH_ID: 'misa-branch-id',
        ...extra,
      };
      return values[key];
    }),
  });

  const STOCK_BY_BRANCH: Record<number, string> = { 6: 'KHO1', 1: 'KHOHCM' };

  const makeVoucherService = () => ({
    resolveMisaStock: jest.fn(async (branchId: number) => {
      const code = STOCK_BY_BRANCH[branchId];
      if (!code)
        throw new Error(`Chưa cấu hình kho Misa cho chi nhánh POS ${branchId}`);
      return {
        stockId: `${code}-id`,
        stockCode: code,
        stockName: `${code} name`,
      };
    }),
    formatDateForMisa: jest.fn(() => '2026-12-14 10:00:00'),
    sendVoucherToMisa: jest.fn(async (_payload: unknown) => ({
      success: true,
      message: 'queued',
    })),
  });

  const product = (code: string, misaCode = `VT-${code}`) => ({
    code,
    misa_code: misaCode,
    misa_name: `Tên ${code}`,
    misa_unit: 'Thùng',
  });

  const makeTransfer = (overrides: Record<string, unknown> = {}) => ({
    id: 10,
    code: 'TRF000123',
    status: 3,
    fromBranchId: 6,
    toBranchId: 1,
    fromBranchName: 'Kho Hà Nội',
    toBranchName: 'Kho Sài Gòn',
    receivedDate: new Date('2026-12-14T03:00:00Z'),
    updatedAt: new Date('2026-12-14T03:00:00Z'),
    misaOrgRefId: null,
    misaSyncStatus: 'SKIP',
    details: [
      {
        productCode: 'SP001',
        receivedQuantity: 10,
        receivePrice: 5000,
        totalReceive: 50000,
        product: product('SP001'),
      },
      {
        // SL nhận = 0 → không đưa vào chứng từ
        productCode: 'SP002',
        receivedQuantity: 0,
        receivePrice: 7000,
        totalReceive: 0,
        product: product('SP002'),
      },
    ],
    ...overrides,
  });

  const makePrisma = (transfer: any) => ({
    transfer: {
      findUnique: jest.fn(async () => transfer),
      update: jest.fn(async () => ({})),
    },
    misaInventoryItem: {
      findMany: jest.fn(async () => [
        {
          inventoryItemId: 'item-1',
          inventoryItemCode: 'VT-SP001',
          inventoryItemName: 'Hàng 1',
          unitId: 'unit-1',
          unitName: 'Thùng',
          inventoryAccount: '1561',
        },
      ]),
    },
    misaAccountObject: {
      findFirst: jest.fn(async () => ({
        accountObjectId: 'km263-id',
        accountObjectName: 'ĐỊA ĐIỂM KINH DOANH',
        companyTaxCode: null,
      })),
    },
  });

  const makeService = (transfer: any, config = makeConfig()) => {
    const prisma = makePrisma(transfer);
    const voucher = makeVoucherService();
    const service = new MisaTransferVoucherService(
      config as any,
      prisma as any,
      voucher as any,
    );
    return { service, prisma, voucher };
  };

  it('builds a Chuyển kho 2030 voucher from received quantities', async () => {
    const { service, prisma, voucher } = makeService(makeTransfer());

    const result = await service.createTransferVoucher('TRF000123');

    expect(result.success).toBe(true);
    const payload = voucher.sendVoucherToMisa.mock.calls[0][0] as any;
    expect(payload.org_company_code).toBe('company-code');
    const v = payload.voucher[0];
    expect(v).toMatchObject({
      voucher_type: 9,
      reftype: 2030,
      inv_type_in: 3,
      org_refno: 'TRF000123',
      contract_code: 'TRF000123',
      account_object_code: MISA_TRANSFER_ACCOUNT_OBJECT_CODE,
      account_object_id: 'km263-id',
      transport: 'Ô tô',
      branch_id: 'misa-branch-id',
      // 5.000 (gồm VAT) ÷ 1,08 = 4.629,63 × 10 = 46.296
      total_amount_finance: 46296,
    });
    expect(v.org_refid).toBe(result.orgRefId);
    expect(v.detail).toHaveLength(1);
    expect(v.detail[0]).toMatchObject({
      inventory_item_code: 'VT-SP001',
      quantity: 10,
      from_stock_code: 'KHO1',
      to_stock_code: 'KHOHCM',
      unit_price_finance: 4629.63,
      amount_finance: 46296,
      sale_price: 0,
      sale_amount: 0,
      debit_account: '1561',
      credit_account: '1561',
    });
    expect(prisma.transfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          misaSyncStatus: 'PENDING',
          misaOrgRefId: result.orgRefId,
        }),
      }),
    );
  });

  it('removes 8% VAT from the POS cost (2 decimals, like MISA)', () => {
    expect(costExVat(75411)).toBe(69825);
    expect(costExVat(66512)).toBe(61585.19);
    expect(costExVat(0)).toBe(0);
  });

  it('debits 1561 and credits the item inventory account (1551 thành phẩm)', async () => {
    const { service, prisma, voucher } = makeService(makeTransfer());
    prisma.misaInventoryItem.findMany.mockResolvedValueOnce([
      {
        inventoryItemId: 'item-1',
        inventoryItemCode: 'VT-SP001',
        inventoryItemName: 'Thành phẩm 1',
        unitId: 'unit-1',
        unitName: 'Túi',
        inventoryAccount: '1551',
      },
    ]);
    await service.createTransferVoucher('TRF000123');
    const line = (voucher.sendVoucherToMisa.mock.calls[0][0] as any)
      .voucher[0].detail[0];
    expect(line.debit_account).toBe('1561');
    expect(line.credit_account).toBe('1551');
  });

  it('uses the reverse stocks for HCM → HN', async () => {
    const { service, voucher } = makeService(
      makeTransfer({ fromBranchId: 1, toBranchId: 6 }),
    );
    await service.createTransferVoucher('TRF000123');
    const line = (voucher.sendVoucherToMisa.mock.calls[0][0] as any).voucher[0]
      .detail[0];
    expect(line.from_stock_code).toBe('KHOHCM');
    expect(line.to_stock_code).toBe('KHO1');
  });

  it('refuses transfers that are not received', async () => {
    const { service, voucher, prisma } = makeService(
      makeTransfer({ status: 2 }),
    );
    const result = await service.createTransferVoucher('TRF000123');
    expect(result.success).toBe(false);
    expect(voucher.sendVoucherToMisa).not.toHaveBeenCalled();
    expect(prisma.transfer.update).not.toHaveBeenCalled();
  });

  it('marks FAILED when a product has no misa_code', async () => {
    const transfer = makeTransfer();
    transfer.details[0].product = product('SP001', '');
    const { service, voucher, prisma } = makeService(transfer);

    const result = await service.createTransferVoucher('TRF000123');

    expect(result.success).toBe(false);
    expect(result.message).toContain('SP001');
    expect(voucher.sendVoucherToMisa).not.toHaveBeenCalled();
    expect(prisma.transfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ misaSyncStatus: 'FAILED' }),
      }),
    );
  });

  it('does not re-push an already sent transfer unless forced', async () => {
    const sent = makeTransfer({
      misaOrgRefId: 'existing-ref',
      misaSyncStatus: 'PENDING',
    });
    const { service, voucher } = makeService(sent);

    expect((await service.createTransferVoucher('TRF000123')).success).toBe(
      false,
    );
    expect(voucher.sendVoucherToMisa).not.toHaveBeenCalled();

    const forced = await service.createTransferVoucher('TRF000123', true);
    expect(forced.success).toBe(true);
    expect(forced.orgRefId).toBe('existing-ref');
  });

  it('auto push only runs when the Cài đặt toggle is on', async () => {
    const flush = async () => {
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    };
    const withSetting = (enabled: boolean | null) => {
      const ctx = makeService(makeTransfer());
      (ctx.prisma as any).settings = {
        findFirst: jest.fn(async () =>
          enabled === null ? null : { misaTransferAutoPushEnabled: enabled },
        ),
      };
      return ctx;
    };

    for (const enabled of [false, null]) {
      const off = withSetting(enabled);
      off.service.autoPushAfterReceive('TRF000123');
      await flush();
      expect(off.prisma.transfer.findUnique).not.toHaveBeenCalled();
      expect(off.voucher.sendVoucherToMisa).not.toHaveBeenCalled();
    }

    const on = withSetting(true);
    on.service.autoPushAfterReceive('TRF000123');
    await flush();
    expect(on.voucher.sendVoucherToMisa).toHaveBeenCalledTimes(1);
  });

  it('handles callbacks only for transfer orgRefIds', async () => {
    const { service, prisma } = makeService({ id: 10, code: 'TRF000123' });
    await expect(
      service.handleMisaCallback('ref', 'failed', undefined, 'E1', 'Sai kho'),
    ).resolves.toBe(true);
    expect(prisma.transfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          misaSyncStatus: 'FAILED',
          misaErrorMessage: 'E1: Sai kho',
        }),
      }),
    );

    const none = makeService(null);
    await expect(
      none.service.handleMisaCallback('invoice-ref', 'success'),
    ).resolves.toBe(false);
  });
});
