import { MISA_TRANSFER_ACCOUNT_OBJECT_CODE } from './misa-company';
import {
  MisaTransferVoucherService,
  branchAddress,
  transferJournalMemo,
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
    resolveMisaStock: jest.fn(async (branchId: number, _company: number) => {
      const code = STOCK_BY_BRANCH[branchId];
      if (!code)
        throw new Error(`Chưa cấu hình kho Misa cho chi nhánh POS ${branchId}`);
      return {
        stockId: `${code}-id`,
        stockCode: code,
        stockName: `${code} name`,
      };
    }),
    formatDateForMisa: jest.fn((_date: Date) => '2026-12-14 10:00:00'),
    sendVoucherToMisa: jest.fn(async (_payload: unknown, _company: number) => ({
      success: true,
      message: 'queued',
    })),
    sendDeleteVoucherToMisa: jest.fn(
      async (_orgRefId: string, _company: number, _voucherType?: number) => ({
        success: true,
        message: 'Voucher deleted successfully',
      }),
    ),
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
    status: 2,
    fromBranchId: 6,
    toBranchId: 1,
    fromBranchName: 'Kho Hà Nội',
    toBranchName: 'Kho Sài Gòn',
    misaOrgRefId: null,
    misaSyncStatus: 'SKIP',
    fromBranch: {
      name: 'Kho Hà Nội',
      address: 'Thanh Oai',
      wardName: null,
      location: { name: 'Hà Nội' },
    },
    toBranch: {
      name: 'Kho Sài Gòn',
      address: 'Số 262/1/1D đường Phan Anh',
      wardName: 'Phường Phú Thạnh',
      location: { name: 'Hồ Chí Minh' },
    },
    details: [
      {
        productCode: 'SP001',
        sendQuantity: 10,
        product: product('SP001'),
      },
      {
        // SL chuyển = 0 → không đưa vào chứng từ
        productCode: 'SP002',
        sendQuantity: 0,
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

  it('builds a Chuyển kho 2030 voucher from send quantities (Đang chuyển)', async () => {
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
      // Số chứng từ = mã phiếu chuyển
      inv_no: 'TRF000123',
      refno_finance: 'TRF000123',
      refno_management: 'TRF000123',
      // Ngày lệnh điều động / hạch toán / chứng từ = lúc đẩy
      contract_date: '2026-12-14 10:00:00',
      posted_date: '2026-12-14 10:00:00',
      refdate: '2026-12-14 10:00:00',
    });
    expect(v).not.toHaveProperty('total_amount_finance');
    expect(v.org_refid).toBe(result.orgRefId);
    expect(v.detail).toHaveLength(1);
    expect(v.detail[0]).toMatchObject({
      inventory_item_code: 'VT-SP001',
      quantity: 10,
      from_stock_code: 'KHO1',
      to_stock_code: 'KHOHCM',
      stock_out_address: 'Thanh Oai, Hà Nội',
      stock_in_address:
        'Số 262/1/1D đường Phan Anh, Phường Phú Thạnh, Hồ Chí Minh',
      sale_price: 0,
      sale_amount: 0,
      debit_account: '1561',
      credit_account: '1561',
    });
    // Giá vốn để MISA tự tính
    expect(v.detail[0]).not.toHaveProperty('unit_price_finance');
    expect(v.detail[0]).not.toHaveProperty('amount_finance');
    expect(prisma.transfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          misaSyncStatus: 'PENDING',
          misaOrgRefId: result.orgRefId,
        }),
      }),
    );
  });

  describe('2 công ty Misa', () => {
    const MISA2 = { MISA2_ACCESS_CODE: 'code-2', MISA2_BRANCH_ID: 'branch-2' };
    const line = (code: string, misa_company: number, sendQuantity = 5) => ({
      productCode: code,
      sendQuantity,
      product: { ...product(code), misa_company },
    });

    it('phiếu lẫn hàng 2 Misa: không đẩy, ghi rõ mã nào thuộc Misa nào', async () => {
      const { service, voucher, prisma } = makeService(
        makeTransfer({ details: [line('SP001', 1), line('SP900', 2)] }),
        makeConfig(MISA2),
      );
      const result = await service.createTransferVoucher('TRF000123');
      expect(result.success).toBe(false);
      expect(result.message).toContain(
        'Misa Hisweetie: SP001. Misa Hương Vị: SP900',
      );
      expect(voucher.sendVoucherToMisa).not.toHaveBeenCalled();
      expect(prisma.transfer.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ misaSyncStatus: 'FAILED' }),
        }),
      );
    });

    it('dòng SL chuyển = 0 không tính là lẫn hàng', async () => {
      const { service, voucher } = makeService(
        makeTransfer({ details: [line('SP001', 1), line('SP900', 2, 0)] }),
        makeConfig(MISA2),
      );
      const result = await service.createTransferVoucher('TRF000123');
      expect(result.success).toBe(true);
      expect(voucher.sendVoucherToMisa.mock.calls[0][1]).toBe(1);
    });

    it('phiếu toàn hàng Misa 2: chưa có đối tượng CHUYENKHO thì báo, không đẩy tạm sang Misa 1', async () => {
      const { service, voucher, prisma } = makeService(
        makeTransfer({ details: [line('SP900', 2)] }),
        makeConfig(MISA2),
      );
      prisma.misaAccountObject.findFirst.mockResolvedValue(null as any);
      const result = await service.createTransferVoucher('TRF000123');
      expect(result.success).toBe(false);
      expect(result.message).toContain(
        'Misa Hương Vị chưa có đối tượng mã CHUYENKHO',
      );
      expect(voucher.resolveMisaStock).toHaveBeenCalledWith(6, 2);
      expect(voucher.sendVoucherToMisa).not.toHaveBeenCalled();
    });

    it('phiếu toàn hàng Misa 2: có đủ kho và đối tượng thì đẩy vào Misa 2', async () => {
      const { service, voucher, prisma } = makeService(
        makeTransfer({ details: [line('SP900', 2)] }),
        makeConfig(MISA2),
      );
      prisma.misaInventoryItem.findMany.mockResolvedValue([
        { inventoryItemId: 'i', inventoryItemCode: 'VT-SP900' } as any,
      ]);
      const result = await service.createTransferVoucher('TRF000123');
      expect(result.success).toBe(true);
      const [payload, company] = voucher.sendVoucherToMisa.mock
        .calls[0] as any[];
      expect(company).toBe(2);
      expect(payload.voucher[0].account_object_code).toBe('CHUYENKHO');
      expect(payload.voucher[0].contract_owner).toContain('HƯƠNG VỊ');
    });

    it('đã đẩy Misa 1 mà sản phẩm đổi sang Misa 2: từ chối, giữ nguyên trạng thái', async () => {
      const { service, voucher, prisma } = makeService(
        makeTransfer({
          misaOrgRefId: 'ref-1',
          misaCompany: 1,
          misaSyncStatus: 'FAILED',
          details: [line('SP900', 2)],
        }),
        makeConfig(MISA2),
      );
      const result = await service.createTransferVoucher('TRF000123');
      expect(result).toMatchObject({ success: false, orgRefId: 'ref-1' });
      expect(result.message).toContain('Xóa chứng từ ở Misa Hisweetie');
      expect(voucher.sendVoucherToMisa).not.toHaveBeenCalled();
      expect(prisma.transfer.update).not.toHaveBeenCalled();
    });

    it('xóa chứng từ ở đúng Misa đã đẩy', async () => {
      const { service, voucher } = makeService(
        makeTransfer({ misaOrgRefId: 'ref-2', misaCompany: 2 }),
        makeConfig(MISA2),
      );
      await service.deleteTransferVoucher('TRF000123');
      expect(voucher.sendDeleteVoucherToMisa).toHaveBeenCalledWith(
        'ref-2',
        2,
        9,
      );
    });
  });

  it('builds a branch address without repeating parts', () => {
    expect(
      branchAddress({
        name: 'Kho Hà Nội',
        address: 'Thanh Oai, Hà Nội',
        wardName: null,
        location: { name: 'Hà Nội' },
      }),
    ).toBe('Thanh Oai, Hà Nội');
    expect(
      branchAddress({
        name: 'X',
        address: '  ',
        wardName: null,
        location: null,
      }),
    ).toBe('');
  });

  it('refuses to push when a branch has no address (MISA requires it)', async () => {
    const transfer = makeTransfer();
    transfer.toBranch = {
      name: 'Kho Sài Gòn',
      address: null,
      wardName: null,
      location: null,
    } as any;
    const { service, voucher, prisma } = makeService(transfer);
    const result = await service.createTransferVoucher('TRF000123');
    expect(result.success).toBe(false);
    expect(result.message).toContain('Kho Sài Gòn');
    expect(voucher.sendVoucherToMisa).not.toHaveBeenCalled();
    expect(prisma.transfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ misaSyncStatus: 'FAILED' }),
      }),
    );
  });

  it('writes "Về việc" with HN / HCM like the accountant', () => {
    const base = { fromBranchName: 'Kho Hà Nội', toBranchName: 'Kho Sài Gòn' };
    expect(
      transferJournalMemo({ ...base, fromBranchId: 6, toBranchId: 1 }),
    ).toBe('Xuất hàng chuyển kho nội bộ từ HN - HCM');
    expect(
      transferJournalMemo({
        fromBranchId: 1,
        toBranchId: 6,
        fromBranchName: 'Kho Sài Gòn',
        toBranchName: 'Kho Hà Nội',
      }),
    ).toBe('Xuất hàng chuyển kho nội bộ từ HCM - HN');
    // Chi nhánh chưa có tên ngắn → dùng tên chi nhánh
    expect(
      transferJournalMemo({ ...base, fromBranchId: 9, toBranchId: 1 }),
    ).toBe('Xuất hàng chuyển kho nội bộ từ Kho Hà Nội - HCM');
  });

  it('deletes the Chuyển kho voucher (type 9) and resets the transfer', async () => {
    const { service, prisma, voucher } = makeService(
      makeTransfer({
        status: 4,
        misaOrgRefId: 'ref-1',
        misaSyncStatus: 'FAILED',
      }),
    );
    const result = await service.deleteTransferVoucher('TRF000123');
    expect(result.success).toBe(true);
    expect(voucher.sendDeleteVoucherToMisa).toHaveBeenCalledWith(
      'ref-1',
      1,
      9,
    );
    expect(prisma.transfer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          misaSyncStatus: 'SKIP',
          misaOrgRefId: null,
        }),
      }),
    );
  });

  it('does not call MISA delete for a transfer never pushed', async () => {
    const { service, voucher, prisma } = makeService(makeTransfer());
    const result = await service.deleteTransferVoucher('TRF000123');
    expect(result.success).toBe(false);
    expect(voucher.sendDeleteVoucherToMisa).not.toHaveBeenCalled();
    expect(prisma.transfer.update).not.toHaveBeenCalled();
  });

  it('pushes the date of the push, not the transfer dates', async () => {
    const { service, voucher } = makeService(makeTransfer());
    await service.createTransferVoucher('TRF000123');
    const [date] = voucher.formatDateForMisa.mock.calls[0];
    expect(Math.abs(date.getTime() - Date.now())).toBeLessThan(5000);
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
    const line = (voucher.sendVoucherToMisa.mock.calls[0][0] as any).voucher[0]
      .detail[0];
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

  it('refuses draft (1) and cancelled (4) transfers, allows Đã nhận (3)', async () => {
    for (const status of [1, 4]) {
      const { service, voucher, prisma } = makeService(
        makeTransfer({ status }),
      );
      const result = await service.createTransferVoucher('TRF000123');
      expect(result.success).toBe(false);
      expect(voucher.sendVoucherToMisa).not.toHaveBeenCalled();
      expect(prisma.transfer.update).not.toHaveBeenCalled();
    }
    const received = makeService(makeTransfer({ status: 3 }));
    expect(
      (await received.service.createTransferVoucher('TRF000123')).success,
    ).toBe(true);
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
      off.service.autoPushAfterSend('TRF000123');
      await flush();
      expect(off.prisma.transfer.findUnique).not.toHaveBeenCalled();
      expect(off.voucher.sendVoucherToMisa).not.toHaveBeenCalled();
    }

    const on = withSetting(true);
    on.service.autoPushAfterSend('TRF000123');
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
