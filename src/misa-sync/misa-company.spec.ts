import {
  getMisaCompany,
  invoiceMisaCompanyWhere,
  listMisaCompanies,
  misaCompanyOfInvoice,
  requireMisaCompany,
  resolveMisaCompany,
} from './misa-company';

const config = (values: Record<string, string>) =>
  ({ get: (key: string) => values[key] }) as any;

const MISA_1_ENV = {
  MISA_ACCESS_CODE: 'code-1',
  MISA_ORG_COMPANY_CODE: 'hisweetie',
  MISA_BRANCH_ID: 'branch-1',
};
const BOTH = {
  ...MISA_1_ENV,
  MISA2_ACCESS_CODE: 'code-2',
  MISA2_BRANCH_ID: 'branch-2',
};

describe('misa-company', () => {
  const line = (productCode: string, misaCompany?: number | null) => ({
    productCode,
    misaCompany,
  });

  it('chọn Misa theo sản phẩm, sản phẩm chưa chọn là Misa 1', () => {
    expect(resolveMisaCompany([line('A', 1), line('B')])).toEqual({
      mixed: false,
      company: 1,
    });
    expect(resolveMisaCompany([line('A', 2), line('B', 2)])).toEqual({
      mixed: false,
      company: 2,
    });
    expect(resolveMisaCompany([])).toEqual({ mixed: false, company: 1 });
  });

  it('thùng xốp không thuộc Misa nào', () => {
    expect(resolveMisaCompany([line('TX', 1), line('A', 2)])).toEqual({
      mixed: false,
      company: 2,
    });
    expect(resolveMisaCompany([line('TX', 1)])).toEqual({
      mixed: false,
      company: 1,
    });
  });

  it('lẫn hàng 2 Misa thì liệt kê mã từng bên, mã lặp chỉ ghi 1 lần', () => {
    expect(
      resolveMisaCompany([line('A', 1), line('B', 2), line('B', 2)]),
    ).toEqual({ mixed: true, codes: { 1: ['A'], 2: ['B'] } });
  });

  it('Misa 2 dùng mã công ty riêng và chỉ bật khi đủ cấu hình', () => {
    expect(getMisaCompany(config(BOTH), 2)).toMatchObject({
      name: 'Misa Hương Vị',
      accessCode: 'code-2',
      orgCompanyCode: 'hisweetie-2',
      branchId: 'branch-2',
      transferAccountObjectCode: 'CHUYENKHO',
    });
    expect(listMisaCompanies(config(BOTH)).map((c) => c.id)).toEqual([1, 2]);
    const missingBranch = { ...MISA_1_ENV, MISA2_ACCESS_CODE: 'code-2' };
    expect(listMisaCompanies(config(missingBranch)).map((c) => c.id)).toEqual([
      1,
    ]);
    expect(() => requireMisaCompany(config(missingBranch), 2)).toThrow(
      'chưa cấu hình kết nối Misa Hương Vị',
    );
  });

  it('Misa 2 dùng ứng dụng riêng, chưa có thì dùng chung với Misa 1', () => {
    const shared = { ...BOTH, MISA_CLIENT_ID: 'app-1' };
    expect(getMisaCompany(config(shared), 2).clientId).toBe('app-1');
    const own = { ...shared, MISA2_CLIENT_ID: 'app-2' };
    expect(listMisaCompanies(config(own)).map((c) => c.clientId)).toEqual([
      'app-1',
      'app-2',
    ]);
  });

  it('hóa đơn đã đẩy thì theo nơi đã đẩy, chưa đẩy thì theo sản phẩm', () => {
    const details = [{ product: { code: 'B', misa_company: 2 } }];
    expect(misaCompanyOfInvoice({ details })).toBe(2);
    expect(
      misaCompanyOfInvoice({ details, misaOrgRefId: 'ref', misaCompany: 1 }),
    ).toBe(1);
    expect(
      misaCompanyOfInvoice({
        details: [...details, { product: { code: 'A', misa_company: 1 } }],
      }),
    ).toBeNull();
  });

  it('bộ lọc Misa 1 lấy cả hóa đơn chưa đẩy không có hàng Misa 2', () => {
    const product = (misa_company: number) => ({
      product: { misa_company, code: { notIn: ['TX'] } },
    });
    expect(invoiceMisaCompanyWhere(1)).toEqual({
      OR: [
        { misaOrgRefId: { not: null }, misaCompany: 1 },
        {
          misaOrgRefId: null,
          OR: [
            { details: { none: product(2) } },
            { details: { some: product(1) } },
          ],
        },
      ],
    });
    expect(invoiceMisaCompanyWhere(2)).toEqual({
      OR: [
        { misaOrgRefId: { not: null }, misaCompany: 2 },
        { misaOrgRefId: null, details: { some: product(2) } },
      ],
    });
  });
});
