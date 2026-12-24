import { of } from 'rxjs';
import { MisaVoucherService } from './misa-voucher.service';

/** Hóa đơn đẩy vào đúng công ty Misa theo sản phẩm. */
describe('MisaVoucherService — 2 công ty Misa', () => {
  const ENV: Record<string, string> = {
    MISA_CLIENT_ID: 'client-id',
    MISA_ORG_COMPANY_CODE: 'company',
    MISA_BRANCH_ID: 'branch-1',
    MISA2_CLIENT_ID: 'client-id-2',
    MISA2_ACCESS_CODE: 'code-2',
    MISA2_BRANCH_ID: 'branch-2',
  };

  const line = (code: string, misa_company: number, price = 108) => ({
    quantity: 1,
    price,
    discount: 0,
    lineVatRate: null,
    productCode: code,
    product: {
      id: 1,
      code,
      name: code,
      misa_code: code === 'TX' ? '' : `M-${code}`,
      misa_name: code,
      misa_unit: 'Cái',
      misa_company,
    },
  });

  const setup = (
    details: any[],
    extra: Record<string, unknown> = {},
    env = ENV,
  ) => {
    const invoice = {
      id: 1,
      code: 'HD1',
      status: 1,
      misaSyncStatus: 'SKIP',
      misaOrgRefId: null,
      misaCompany: 1,
      branchId: 6,
      purchaseDate: new Date('2026-12-24T00:00:00Z'),
      customerName: 'Khách',
      customer: {
        name: 'Khách',
        taxCode: '0100000001',
        misaEmployeeId: 'nv-misa-1',
        misaEmployeeCode: 'NV01',
        misaEmployeeName: 'Nhân viên Misa 1',
      },
      details,
      ...extra,
    };
    const reply = () => of({ data: { Success: true, Data: 'queued' } });
    const http = { post: jest.fn(reply), delete: jest.fn(reply) } as any;
    const update = jest.fn().mockResolvedValue({});
    const prisma = {
      invoice: { findUnique: jest.fn().mockResolvedValue(invoice), update },
      branch: { findUnique: jest.fn().mockResolvedValue({ name: 'Kho SG' }) },
      misaStock: {
        findFirst: jest.fn(async ({ where }: any) => ({
          stockId: `${where.stockCode}@${where.misaCompany}`,
          stockCode: where.stockCode,
          stockName: where.stockCode,
        })),
      },
      misaAccountObject: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const auth = {
      getAccessToken: jest.fn(async (company: number) => `token-${company}`),
    };
    const dictionary = {
      findInventoryItemByCode: jest.fn(async (code: string, company: number) => ({
        inventoryItemId: `${code}@${company}`,
        inventoryItemCode: code,
        inventoryItemName: code,
        unitId: 'u',
        unitName: 'Cái',
      })),
      findAccountObjectByNameFuzzy: jest.fn().mockResolvedValue(null),
      findEmployeeByCode: jest.fn().mockResolvedValue(null),
    };
    const service = new MisaVoucherService(
      { get: (key: string) => env[key] } as any,
      http,
      prisma as any,
      auth as any,
      dictionary as any,
    );
    for (const level of ['log', 'warn', 'error'])
      jest
        .spyOn((service as any).logger, level as any)
        .mockImplementation(() => {});
    return { service, http, update, prisma, auth, dictionary };
  };

  it('hóa đơn hàng Misa 2: token, mã công ty, chi nhánh, kho, mã hàng đều của Misa 2', async () => {
    const t = setup([line('B', 2), line('TX', 1, 50)]);
    await expect(
      t.service.createSaleVoucherFromInvoice('HD1'),
    ).resolves.toMatchObject({ success: true });

    const [, body, options] = t.http.post.mock.calls[0];
    expect(options.headers['X-MISA-AccessToken']).toBe('token-2');
    expect(options.headers.ClientID).toBe('client-id-2');
    expect(body.org_company_code).toBe('company-2');
    const voucher = body.voucher[0];
    expect(voucher.branch_id).toBe('branch-2');
    expect(voucher.sa_invoice.branch_id).toBe('branch-2');
    expect(voucher.in_outward.branch_id).toBe('branch-2');
    expect(voucher.detail).toHaveLength(1);
    expect(voucher.detail[0]).toMatchObject({
      inventory_item_id: 'M-B@2',
      stock_id: 'KHN@2',
    });
    expect(voucher.total_amount).toBe(158); // tiền thùng xốp vẫn dồn vào hàng
    expect(t.dictionary.findAccountObjectByNameFuzzy).toHaveBeenCalledWith(
      'Khách',
      2,
    );
    expect(
      t.prisma.misaAccountObject.findFirst.mock.calls[0][0].where.misaCompany,
    ).toBe(2);
    expect(t.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: expect.objectContaining({
        misaSyncStatus: 'PENDING',
        misaCompany: 2,
      }),
    });
  });

  it('hóa đơn hàng Misa 1 vẫn dùng ứng dụng và token của Misa 1', async () => {
    const t = setup([line('A', 1)]);
    await t.service.createSaleVoucherFromInvoice('HD1');
    expect(t.http.post.mock.calls[0][2].headers).toMatchObject({
      ClientID: 'client-id',
      'X-MISA-AccessToken': 'token-1',
    });
  });

  it('nhân viên: Misa 1 giữ như cũ, Misa 2 tra theo mã, không có thì để trống', async () => {
    const pushEmployee = async (company: number, found: any = null) => {
      const t = setup([line('A', company)]);
      t.dictionary.findEmployeeByCode.mockResolvedValue(found);
      await t.service.createSaleVoucherFromInvoice('HD1');
      const v = t.http.post.mock.calls[0][1].voucher[0];
      return [v.employee_id, v.employee_code, v.employee_name];
    };
    expect(await pushEmployee(1)).toEqual([
      'nv-misa-1',
      'NV01',
      'Nhân viên Misa 1',
    ]);
    expect(await pushEmployee(2)).toEqual(['', '', '']);
    expect(
      await pushEmployee(2, { id: 'nv-2', code: 'NV01', name: 'NV Misa 2' }),
    ).toEqual(['nv-2', 'NV01', 'NV Misa 2']);
  });

  it('lẫn hàng 2 Misa: không gửi gì, ghi FAILED kèm mã từng bên', async () => {
    const t = setup([line('A', 1), line('B', 2)]);
    const result = await t.service.createSaleVoucherFromInvoice('HD1');
    expect(result).toMatchObject({
      success: false,
      stage: 'mixed_misa_company',
      orgRefId: null,
    });
    expect(result.message).toContain('Misa Hisweetie: A. Misa Hương Vị: B');
    expect(t.http.post).not.toHaveBeenCalled();
    expect(t.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: expect.objectContaining({
        misaSyncStatus: 'FAILED',
        misaErrorMessage: result.message,
      }),
    });
  });

  it('đã đẩy Misa 1 mà sản phẩm đổi sang Misa 2: từ chối đẩy lại, giữ trạng thái', async () => {
    const t = setup([line('B', 2)], {
      misaOrgRefId: 'ref-1',
      misaCompany: 1,
      misaSyncStatus: 'SYNCED',
    });
    const result = await t.service.createSaleVoucherFromInvoice(
      'HD1',
      undefined,
      true,
    );
    expect(result).toMatchObject({
      success: false,
      stage: 'misa_company_changed',
      orgRefId: 'ref-1',
    });
    expect(result.message).toContain('Xóa chứng từ ở Misa Hisweetie');
    expect(t.http.post).not.toHaveBeenCalled();
    expect(t.update).not.toHaveBeenCalled();
  });

  it('xóa chứng từ ở Misa đã đẩy, không theo sản phẩm hiện tại', async () => {
    const t = setup([line('A', 1)], { misaOrgRefId: 'ref-2', misaCompany: 2 });
    await expect(
      t.service.deleteVoucherByInvoiceCode('HD1'),
    ).resolves.toMatchObject({ success: true });
    const [, options] = t.http.delete.mock.calls[0];
    expect(options.headers['X-MISA-AccessToken']).toBe('token-2');
    expect(options.headers.ClientID).toBe('client-id-2');
    expect(options.data.org_company_code).toBe('company-2');
  });

  it('kho HCM bên Misa 2: chưa tạo thì báo mã cần tạo, không lấy kho Misa 1', async () => {
    const t = setup([line('B', 2)], { branchId: 1 });
    t.prisma.misaStock.findFirst.mockResolvedValue(null as any);
    const result = await t.service.createSaleVoucherFromInvoice('HD1');
    expect(result).toMatchObject({ success: false, stage: 'missing_stock' });
    expect(result.message).toContain('Misa Hương Vị chưa có kho mã KHCM');
    expect(t.http.post).not.toHaveBeenCalled();
  });

  it('kho HCM bên Misa 2: tạo rồi thì dùng được ngay', async () => {
    const t = setup([line('B', 2)], { branchId: 1 });
    await expect(t.service.resolveMisaStock(1, 2)).resolves.toMatchObject({
      stockId: 'KHCM@2',
    });
  });

  it('chi nhánh không có kho Misa (văn phòng): báo tên chi nhánh', async () => {
    const t = setup([line('B', 2)], { branchId: 4 });
    const result = await t.service.createSaleVoucherFromInvoice('HD1');
    expect(result.message).toContain(
      'Misa Hương Vị không có kho cho chi nhánh Kho SG',
    );
  });

  it('chưa cấu hình Misa 2: báo lỗi, không đẩy tạm sang Misa 1', async () => {
    const { MISA2_BRANCH_ID: _branch, ...notReady } = ENV;
    const t = setup([line('B', 2)], {}, notReady);
    const result = await t.service.createSaleVoucherFromInvoice('HD1');
    expect(result.success).toBe(false);
    expect(result.message).toContain('chưa cấu hình kết nối Misa Hương Vị');
    expect(t.http.post).not.toHaveBeenCalled();
  });
});
