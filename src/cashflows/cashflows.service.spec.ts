import 'reflect-metadata';
import { PassThrough } from 'stream';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import * as ExcelJS from 'exceljs';
import { CashFlowsService, invoiceInfoLines } from './cashflows.service';
import { CashFlowQueryDto } from './dto';

describe('CashFlowQueryDto.hasInvoiceInfo', () => {
  // Cùng tùy chọn với ValidationPipe toàn cục (main.ts): bật implicit
  // conversion thì chuỗi "false" bị Boolean() thành true nếu đọc `value`.
  const parse = (hasInvoiceInfo: unknown) =>
    plainToInstance(
      CashFlowQueryDto,
      { hasInvoiceInfo },
      { enableImplicitConversion: true },
    );

  it.each([
    ['true', true],
    [true, true],
    ['false', false],
    [false, false],
  ])('%p → %p', (raw, expected) => {
    const query = parse(raw);
    expect(query.hasInvoiceInfo).toBe(expected);
    expect(validateSync(query)).toEqual([]);
  });

  it('không gửi thì để trống (không lọc)', () => {
    expect(parse(undefined).hasInvoiceInfo).toBeUndefined();
  });
});

describe('CashFlowsService.findAll', () => {
  const prisma = {
    invoice: {
      findUnique: jest.fn(),
    },
    cashFlow: {
      findMany: jest.fn(),
      count: jest.fn(),
      groupBy: jest.fn(),
    },
    returnOrder: {
      groupBy: jest.fn(),
    },
    customer: {
      findMany: jest.fn(),
    },
    supplier: {
      findMany: jest.fn(),
    },
    // Tìm khách hàng / tên chép sẵn (customer-search.util)
    $queryRaw: jest.fn(),
  };

  let service: CashFlowsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CashFlowsService(prisma as any, {} as any);
    prisma.cashFlow.findMany.mockResolvedValue([]);
    prisma.cashFlow.count.mockResolvedValue(0);
    prisma.invoice.findUnique.mockResolvedValue(null);
    prisma.cashFlow.groupBy.mockResolvedValue([]);
    prisma.returnOrder.groupBy.mockResolvedValue([]);
    prisma.customer.findMany.mockResolvedValue([]);
    prisma.supplier.findMany.mockResolvedValue([]);
    prisma.$queryRaw.mockResolvedValue([]);
  });

  it('searches by cashflow code, Sepay reference code, and partner name', async () => {
    await service.findAll({
      search: 'REF-123',
      pageSize: 15,
      currentItem: 0,
    });

    const findManyArgs = prisma.cashFlow.findMany.mock.calls[0][0];
    const searchOr = findManyArgs.where.AND[2].OR;

    expect(searchOr).toEqual(
      expect.arrayContaining([
        { code: { contains: 'REF-123', mode: 'insensitive' } },
        {
          sepayReferenceCode: {
            contains: 'REF-123',
            mode: 'insensitive',
          },
        },
        {
          partnerType: { not: 'C' },
          partnerName: { contains: 'REF-123', mode: 'insensitive' },
        },
      ]),
    );
    expect(findManyArgs.include).toBeUndefined();
    expect(findManyArgs.select).toBeDefined();
  });

  it.each([
    ['ô tìm', { search: 'hằng thanh' }, (w: any) => w.AND[2].OR],
    ['ô Người nộp/nhận', { partnerName: 'hằng thanh' }, (w: any) => w.OR],
  ])(
    '%s: tìm khách theo luật chung, gồm cả tên chép sẵn trong phiếu',
    async (_label, query, orOf) => {
      prisma.$queryRaw.mockImplementation((strings: readonly string[]) =>
        Promise.resolve(
          strings.join(' ').includes('DISTINCT')
            ? [{ name: 'Ms Thanh Hằng (Sale 1)' }]
            : [{ id: 7, name: 'Ms Thanh Hằng (Sale 4)', isActive: true }],
        ),
      );

      await service.findAll({ ...query, pageSize: 15, currentItem: 0 });

      const { where } = prisma.cashFlow.findMany.mock.calls[0][0];
      expect(orOf(where)).toEqual(
        expect.arrayContaining([
          { partnerType: 'C', partnerId: { in: [7] } },
          {
            partnerType: 'C',
            partnerName: { in: ['Ms Thanh Hằng (Sale 1)'] },
          },
        ]),
      );
    },
  );

  it('returns summary and keeps it aligned with the requested period', async () => {
    prisma.cashFlow.findMany.mockResolvedValue([
      {
        id: 10,
        code: 'TT000010',
        branchId: 1,
        cashFlowGroupId: null,
        isReceipt: true,
        amount: 100,
        currency: 'VND',
        exchangeRate: 1,
        foreignAmount: null,
        transDate: new Date('2026-09-10T00:00:00.000Z'),
        method: 'cash',
        accountId: null,
        partnerType: null,
        partnerId: null,
        partnerName: null,
        contactNumber: null,
        address: null,
        wardName: null,
        description: null,
        sepayReferenceCode: 'REF-123',
        status: 0,
        statusValue: 'Đã thanh toán',
        usedForFinancialReporting: 1,
        createdBy: 1,
        collectorUserId: 1,
        createdAt: new Date('2026-09-10T00:00:00.000Z'),
        updatedAt: new Date('2026-09-10T00:00:00.000Z'),
        branch: { id: 1, name: 'Main' },
        cashFlowGroup: null,
        account: null,
        creator: { id: 1, name: 'User' },
        collector: null,
        collectionBranch: null,
      },
    ]);
    prisma.cashFlow.count.mockResolvedValue(1);
    prisma.cashFlow.groupBy.mockImplementation(({ where }: any) => {
      if (where.transDate?.lt) {
        return Promise.resolve([
          { isReceipt: true, _sum: { amount: 100 } },
          { isReceipt: false, _sum: { amount: 40 } },
        ]);
      }
      return Promise.resolve([
        { isReceipt: true, _sum: { amount: 300 } },
        { isReceipt: false, _sum: { amount: 120 } },
      ]);
    });

    const result = await service.findAll(
      {
        startDate: '2026-09-01T00:00:00.000Z',
        endDate: '2026-09-30T23:59:59.999Z',
        includeSummary: true,
        pageSize: 15,
        currentItem: 0,
      },
      { canViewOtherStaffData: true },
    );

    expect(result.summary).toEqual({
      openingBalance: 60,
      totalReceipt: 300,
      totalPayment: 120,
      closingBalance: 240,
    });
    expect(result.data[0].debtOffsetTotal).toBe(0);
  });

  it('preserves an explicit status filter in the list summary', async () => {
    await service.findAll({
      status: 2,
      includeSummary: true,
      pageSize: 15,
      currentItem: 0,
    });

    const summaryWhere = prisma.cashFlow.groupBy.mock.calls[0][0].where;
    expect(summaryWhere.status).toBe(2);
  });

  it('applies invoice relation filters to both list and summary', async () => {
    prisma.invoice.findUnique.mockResolvedValue({ code: 'HD001' });

    await service.findAll({
      invoiceId: 9,
      includeSummary: true,
      pageSize: 15,
      currentItem: 0,
    });

    const listWhere = prisma.cashFlow.findMany.mock.calls[0][0].where;
    const summaryWhere = prisma.cashFlow.groupBy.mock.calls[0][0].where;
    const expectedInvoiceFilter = {
      some: { invoiceId: 9 },
    };

    expect(listWhere.invoicePayments).toEqual(expectedInvoiceFilter);
    expect(summaryWhere.invoicePayments).toEqual(expectedInvoiceFilter);
    expect(listWhere.code).toEqual({ contains: 'HD001' });
    expect(summaryWhere.code).toEqual({ contains: 'HD001' });
  });

  it('lọc khoảng số tiền ở cả danh sách lẫn tổng thu/chi', async () => {
    await service.findAll({
      minAmount: 1000000,
      maxAmount: 5000000,
      includeSummary: true,
      pageSize: 15,
      currentItem: 0,
    });

    const listWhere = prisma.cashFlow.findMany.mock.calls[0][0].where;
    const [periodCall, openingCall] = prisma.cashFlow.groupBy.mock.calls;
    const range = { gte: 1000000, lte: 5000000 };
    expect(listWhere.amount).toEqual(range);
    expect(periodCall[0].where.amount).toEqual(range);
    expect(openingCall[0].where.amount).toEqual(range);
  });

  describe('thông tin xuất hóa đơn: bộ lọc có / không có và ô tìm', () => {
    // Câu SQL đầy đủ của 1 lần gọi $queryRaw (tagged template) — để soi điều kiện.
    const sqlOf = (strings: readonly string[], values: unknown[]) =>
      Prisma.sql(strings, ...(values as Prisma.Sql[]));
    const invoiceInfoQueries: Prisma.Sql[] = [];

    beforeEach(() => {
      invoiceInfoQueries.length = 0;
      prisma.$queryRaw.mockImplementation(
        (strings: readonly string[], ...values: unknown[]) => {
          const sql = sqlOf(strings, values);
          if (sql.text.includes('SELECT id FROM customers WHERE CASE')) {
            invoiceInfoQueries.push(sql);
            return Promise.resolve([{ id: 5 }, { id: 6 }]);
          }
          if (sql.text.includes('SELECT id FROM suppliers WHERE')) {
            invoiceInfoQueries.push(sql);
            return Promise.resolve([{ id: 8 }]);
          }
          return Promise.resolve([]); // tìm khách theo tên (customer-search.util)
        },
      );
    });

    it('"Có thông tin": phiếu của khách / NCC có thông tin, ở cả danh sách lẫn tổng', async () => {
      await service.findAll({
        hasInvoiceInfo: true,
        includeSummary: true,
        pageSize: 15,
        currentItem: 0,
      });

      const expected = {
        OR: [
          { partnerType: 'C', partnerId: { in: [5, 6] } },
          { partnerType: 'S', partnerId: { in: [8] } },
        ],
      };
      const listWhere = prisma.cashFlow.findMany.mock.calls[0][0].where;
      const [periodCall, openingCall] = prisma.cashFlow.groupBy.mock.calls;
      expect(listWhere.AND).toContainEqual(expected);
      expect(periodCall[0].where.AND).toContainEqual(expected);
      expect(openingCall[0].where.AND).toContainEqual(expected);
      // Vẫn ẩn phiếu bản sao TTTU / PCTU.
      expect(listWhere.AND).toContainEqual({
        code: { not: { startsWith: 'TTTU' } },
      });

      // Khách xét trường theo loại (1 = tổ chức), bỏ trường chỉ có khoảng trắng;
      // không giới hạn số id để lọc luôn đủ.
      const customerSql = invoiceInfoQueries[0];
      expect(customerSql.text).toContain('CASE WHEN type = 1 THEN');
      expect(customerSql.text).toContain(`btrim("organization") <> ''`);
      expect(customerSql.text).toContain(`btrim("invoiceCccdCmnd") <> ''`);
      expect(customerSql.text).not.toContain('LIMIT');
    });

    it('"Không có thông tin": gồm cả phiếu không gắn khách / NCC', async () => {
      await service.findAll({
        hasInvoiceInfo: false,
        pageSize: 15,
        currentItem: 0,
      });

      const listWhere = prisma.cashFlow.findMany.mock.calls[0][0].where;
      expect(listWhere.AND).toContainEqual({
        OR: [
          { partnerType: null },
          { partnerType: { notIn: ['C', 'S'] } },
          { partnerId: null },
          { partnerType: 'C', partnerId: { notIn: [5, 6] } },
          { partnerType: 'S', partnerId: { notIn: [8] } },
        ],
      });
    });

    it('không chọn bộ lọc thì không truy vấn thông tin xuất hóa đơn', async () => {
      await service.findAll({ pageSize: 15, currentItem: 0 });

      expect(invoiceInfoQueries).toHaveLength(0);
    });

    it('ô tìm khớp cả thông tin xuất hóa đơn (tên công ty, MST…)', async () => {
      await service.findAll({
        search: ' Công ty 50%_ ',
        pageSize: 15,
        currentItem: 0,
      });

      const searchOr =
        prisma.cashFlow.findMany.mock.calls[0][0].where.AND[2].OR;
      expect(searchOr).toEqual(
        expect.arrayContaining([
          { partnerType: 'C', partnerId: { in: [5, 6] } },
          { partnerType: 'S', partnerId: { in: [8] } },
        ]),
      );

      const [customerSql, supplierSql] = invoiceInfoQueries;
      expect(customerSql.text).toContain(`"taxCode" ILIKE $`);
      expect(supplierSql.text).toContain(`"organization" ILIKE $`);
      // Bỏ khoảng trắng 2 đầu, thoát ký tự đại diện của LIKE, giới hạn số id.
      expect(customerSql.values).toContain('%Công ty 50\\%\\_%');
      expect(customerSql.text).toContain('LIMIT');
    });
  });

  it('kèm thông tin xuất hóa đơn của khách / NCC là người nộp nhận', async () => {
    prisma.cashFlow.findMany.mockResolvedValue([
      { id: 1, code: 'TT001', partnerType: 'C', partnerId: 5 },
      { id: 2, code: 'PC002', partnerType: 'S', partnerId: 8 },
      { id: 3, code: 'PC003', partnerType: null, partnerId: null },
    ]);
    const customer = {
      id: 5,
      code: 'KH5',
      name: 'Khách 5',
      type: 1,
      organization: 'Công ty A',
      invoiceBuyerName: null,
      taxCode: '0101',
      invoiceCccdCmnd: null,
      invoiceAddress: '1 Lê Lợi',
      invoiceEmail: 'a@a.vn',
    };
    const supplier = {
      id: 8,
      code: 'NCC8',
      name: 'NCC 8',
      organization: 'Công ty B',
      taxCode: '0202',
    };
    prisma.customer.findMany.mockResolvedValue([customer]);
    prisma.supplier.findMany.mockResolvedValue([supplier]);

    const result = await service.findAll({ pageSize: 15, currentItem: 0 });

    const customerSelect = prisma.customer.findMany.mock.calls[0][0].select;
    expect(customerSelect).toMatchObject({
      type: true,
      organization: true,
      invoiceBuyerName: true,
      taxCode: true,
      invoiceCccdCmnd: true,
      invoiceAddress: true,
      invoiceEmail: true,
    });
    expect(prisma.supplier.findMany.mock.calls[0][0].select).toMatchObject({
      organization: true,
      taxCode: true,
    });
    expect(result.data[0].customer).toEqual(customer);
    expect(result.data[1].supplier).toEqual(supplier);
    expect(result.data[2].customer).toBeNull();
    expect(result.data[2].supplier).toBeNull();
  });

  it.each([
    ['chỉ có "từ"', { minAmount: 200000 }, { gte: 200000 }],
    ['chỉ có "đến"', { maxAmount: 300000 }, { lte: 300000 }],
    ['không nhập', {}, undefined],
  ])('khoảng số tiền: %s', async (_label, range, expected) => {
    await service.findAll({ ...range, pageSize: 15, currentItem: 0 });

    const listWhere = prisma.cashFlow.findMany.mock.calls[0][0].where;
    expect(listWhere.amount).toEqual(expected);
  });
});

describe('CashFlowsService → mã phiếu liên quan (relatedCodes)', () => {
  const findMany = () => jest.fn().mockResolvedValue([]);
  const prisma = {
    invoice: { findUnique: jest.fn() },
    cashFlow: { findMany: findMany(), count: jest.fn(), groupBy: findMany() },
    returnOrder: { groupBy: findMany(), findMany: findMany() },
    customer: { findMany: findMany() },
    supplier: { findMany: findMany() },
    payableAllocation: { findMany: findMany() },
    $queryRaw: findMany(),
  };
  const service = new CashFlowsService(prisma as any, {} as any);

  // Dòng thanh toán trả về theo bảng trong câu SQL.
  const paymentsByTable: Record<string, unknown[]> = {
    invoice_payments: [
      { code: 'TT001', cashFlowId: null, docCode: 'HD100' },
      { code: 'TT001-2', cashFlowId: 1, docCode: 'HD101' },
      { code: 'TTHD100', cashFlowId: 1, docCode: 'HD100' },
      // Tiền tố của phiếu khác độ dài: 'TT0031' bắt đầu bằng 'TT003'.
      { code: 'TT0031', cashFlowId: null, docCode: 'HD301' },
    ],
    order_payments: [{ code: 'TT001', cashFlowId: null, docCode: 'DH100' }],
    purchase_order_payments: [
      { code: 'PCPN002', cashFlowId: 2, docCode: 'PN1' },
      { code: 'X', cashFlowId: 2, docCode: 'PN2' },
    ],
    order_supplier_payments: [],
  };
  const sqlOf = (strings: readonly string[]) => strings.join(' ');

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.cashFlow.findMany.mockResolvedValue([
      { id: 1, code: 'TT001' },
      { id: 2, code: 'PCPN002' },
      { id: 3, code: 'TT003' },
    ]);
    prisma.cashFlow.count.mockResolvedValue(3);
    prisma.customer.findMany.mockResolvedValue([]);
    prisma.supplier.findMany.mockResolvedValue([]);
    prisma.$queryRaw.mockImplementation((strings: readonly string[]) => {
      const table = Object.keys(paymentsByTable).find((t) =>
        sqlOf(strings).includes(`FROM ${t} p`),
      );
      return Promise.resolve(table ? paymentsByTable[table] : []);
    });
    prisma.returnOrder.findMany.mockResolvedValue([
      { cashFlowId: 3, invoice: { code: 'HD300' } },
    ]);
    prisma.payableAllocation.findMany.mockResolvedValue([
      { targetCode: 'SX9', batch: { cashFlowId: 3 } },
    ]);
  });

  const expected = {
    1: [
      { entity: 'invoice', code: 'HD100' },
      { entity: 'invoice', code: 'HD101' },
      { entity: 'order', code: 'DH100' },
    ],
    2: [
      { entity: 'purchase-order', code: 'PN1' },
      { entity: 'purchase-order', code: 'PN2' },
    ],
    3: [
      { entity: 'invoice', code: 'HD301' },
      { entity: 'invoice', code: 'HD300' },
      { entity: 'production', code: 'SX9' },
    ],
  };

  it('không truy vấn mã liên quan khi không xin', async () => {
    const result = await service.findAll({ pageSize: 15, currentItem: 0 });

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(result.data[0]).not.toHaveProperty('relatedCodes');
  });

  it('gom mã chứng từ theo FK hoặc tiền tố mã, bỏ trùng, giữ thứ tự tab chi tiết', async () => {
    const result = await service.findAll({
      includeRelatedCodes: true,
      pageSize: 15,
      currentItem: 0,
    });

    const byId = Object.fromEntries(
      result.data.map((cf: any) => [cf.id, cf.relatedCodes]),
    );
    expect(byId).toEqual(expected);
  });

  it('khớp tiền tố bằng left(code, độ dài) IN (...) theo nhóm độ dài mã', async () => {
    await service.findAll({
      includeRelatedCodes: true,
      pageSize: 15,
      currentItem: 0,
    });

    const call = prisma.$queryRaw.mock.calls.find(([strings]) =>
      sqlOf(strings).includes('FROM invoice_payments p'),
    );
    const query = Prisma.sql(call[0], ...call.slice(1));
    expect(query.text).toContain('p."cashFlowId" IN (SELECT unnest(');
    expect(query.text).toContain('left(p.code, $');
    expect(query.text).not.toContain('LIKE');
    expect(query.values).toEqual(
      expect.arrayContaining([
        [1, 2, 3],
        5,
        ['TT001', 'TT003'],
        7,
        ['PCPN002'],
      ]),
    );
  });

  it('xuất file có cột "Mã phiếu liên quan", mỗi mã một dòng trong ô', async () => {
    prisma.cashFlow.findMany.mockResolvedValue([
      {
        id: 1,
        code: 'TT001',
        transDate: new Date('2026-12-01T00:00:00.000Z'),
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        isReceipt: true,
        amount: 100,
        method: 'cash',
        partnerType: null,
        partnerId: null,
      },
      {
        id: 2,
        code: 'PCPN002',
        transDate: new Date('2026-12-01T00:00:00.000Z'),
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        isReceipt: false,
        amount: 50,
        method: 'cash',
        partnerType: null,
        partnerId: null,
      },
    ]);
    const chunks: Buffer[] = [];
    const res = new PassThrough();
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise((resolve) => res.on('end', resolve));

    await service.exportOverview({}, res as any, {
      canViewOtherStaffData: true,
    });
    await done;

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.concat(chunks) as any);
    const sheet = workbook.getWorksheet('Sổ quỹ tổng quan')!;
    const headers = (sheet.getRow(1).values as unknown[]).slice(1);
    const col = headers.indexOf('Mã phiếu liên quan') + 1;

    expect(headers.indexOf('Mã phiếu liên quan')).toBe(
      headers.indexOf('Mã phiếu') + 1,
    );
    expect(sheet.getRow(2).getCell(col).value).toBe('HD100\nHD101\nDH100');
    expect(sheet.getRow(2).getCell(col).alignment?.wrapText).toBe(true);
    expect(sheet.getRow(3).getCell(col).value).toBe('PN1\nPN2');
  });
});

describe('invoiceInfoLines → thông tin xuất hóa đơn', () => {
  const base = {
    organization: null,
    invoiceBuyerName: null,
    taxCode: null,
    invoiceCccdCmnd: null,
    invoiceAddress: null,
    invoiceEmail: null,
  };

  it('khách tổ chức: tên công ty rồi người mua, MST, địa chỉ, email', () => {
    expect(
      invoiceInfoLines('C', {
        ...base,
        type: 1,
        organization: 'Công ty A',
        invoiceBuyerName: 'Chị B',
        taxCode: '0101',
        invoiceCccdCmnd: '079', // tổ chức không hiện CCCD
        invoiceAddress: ' 1 Lê Lợi ',
        invoiceEmail: 'a@a.vn',
      }),
    ).toEqual([
      'Công ty A',
      'Người mua: Chị B',
      'MST: 0101',
      'Địa chỉ: 1 Lê Lợi',
      'Email: a@a.vn',
    ]);
  });

  it('khách cá nhân: tên người mua rồi MST, CCCD…; bỏ trường trống', () => {
    expect(
      invoiceInfoLines('C', {
        ...base,
        type: 0,
        organization: 'Không hiện',
        invoiceBuyerName: 'Anh C',
        invoiceCccdCmnd: '079123',
        invoiceEmail: '  ',
      }),
    ).toEqual(['Anh C', 'CCCD: 079123']);
  });

  it('NCC: tên công ty + MST; đối tượng khác hoặc thiếu bản ghi → rỗng', () => {
    expect(
      invoiceInfoLines('S', undefined, {
        organization: 'Công ty D',
        taxCode: '0303',
      }),
    ).toEqual(['Công ty D', 'MST: 0303']);
    expect(invoiceInfoLines('C', undefined)).toEqual([]);
    expect(invoiceInfoLines(null, { ...base, type: 1, taxCode: '1' })).toEqual(
      [],
    );
  });
});

describe('CashFlowsService.exportOverview → cột Thông tin xuất hóa đơn', () => {
  const findMany = () => jest.fn().mockResolvedValue([]);
  const prisma = {
    cashFlow: { findMany: findMany() },
    returnOrder: { findMany: findMany() },
    customer: { findMany: findMany() },
    supplier: { findMany: findMany() },
    payableAllocation: { findMany: findMany() },
    $queryRaw: findMany(),
  };
  const service = new CashFlowsService(prisma as any, {} as any);

  it('mỗi trường một dòng trong ô, ngay sau "Mã KH/NCC"', async () => {
    const day = new Date('2026-12-01T00:00:00.000Z');
    const row = (
      id: number,
      partnerType: string | null,
      partnerId: number | null,
    ) => ({
      id,
      code: `PT00${id}`,
      transDate: day,
      createdAt: day,
      isReceipt: true,
      amount: 100,
      method: 'cash',
      partnerType,
      partnerId,
    });
    prisma.cashFlow.findMany.mockResolvedValue([
      row(1, 'C', 5),
      row(2, 'S', 8),
      row(3, null, null),
    ]);
    prisma.customer.findMany.mockResolvedValue([
      {
        id: 5,
        code: 'KH5',
        type: 1,
        organization: 'Công ty A',
        invoiceBuyerName: null,
        taxCode: '0101',
        invoiceCccdCmnd: null,
        invoiceAddress: '1 Lê Lợi',
        invoiceEmail: null,
      },
    ]);
    prisma.supplier.findMany.mockResolvedValue([
      { id: 8, code: 'NCC8', organization: 'Công ty B', taxCode: '0202' },
    ]);

    const chunks: Buffer[] = [];
    const res = new PassThrough();
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise((resolve) => res.on('end', resolve));
    await service.exportOverview({}, res as any, {
      canViewOtherStaffData: true,
    });
    await done;

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.concat(chunks) as any);
    const sheet = workbook.getWorksheet('Sổ quỹ tổng quan')!;
    const headers = (sheet.getRow(1).values as unknown[]).slice(1);
    const col = headers.indexOf('Thông tin xuất hóa đơn') + 1;
    const cell = (r: number) => sheet.getRow(r).getCell(col);

    expect(headers.indexOf('Thông tin xuất hóa đơn')).toBe(
      headers.indexOf('Mã KH/NCC') + 1,
    );
    expect(prisma.customer.findMany.mock.calls[0][0].select).toMatchObject({
      type: true,
      taxCode: true,
      invoiceAddress: true,
    });
    expect(cell(2).value).toBe('Công ty A\nMST: 0101\nĐịa chỉ: 1 Lê Lợi');
    expect(cell(2).alignment?.wrapText).toBe(true);
    expect(cell(3).value).toBe('Công ty B\nMST: 0202');
    expect([null, '']).toContain(cell(4).value);
    // Mã KH/NCC vẫn đúng sau khi đổi sang map theo bản ghi.
    const codeCol = headers.indexOf('Mã KH/NCC') + 1;
    expect(sheet.getRow(2).getCell(codeCol).value).toBe('KH5');
    expect(sheet.getRow(3).getCell(codeCol).value).toBe('NCC8');
  });

  it('theo bộ lọc thông tin xuất hóa đơn, thứ tự cố định giữa các lô', async () => {
    prisma.cashFlow.findMany.mockClear();
    prisma.cashFlow.findMany.mockResolvedValue([]);
    prisma.$queryRaw.mockImplementation((strings: readonly string[]) => {
      const sql = strings.join('?');
      if (sql.includes('SELECT id FROM customers')) {
        return Promise.resolve([{ id: 5 }]);
      }
      if (sql.includes('SELECT id FROM suppliers')) {
        return Promise.resolve([{ id: 8 }]);
      }
      return Promise.resolve([]);
    });

    const res = new PassThrough();
    res.resume();
    const done = new Promise((resolve) => res.on('end', resolve));
    await service.exportOverview({ hasInvoiceInfo: true }, res as any, {
      canViewOtherStaffData: true,
    });
    await done;

    const { where, orderBy } = prisma.cashFlow.findMany.mock.calls[0][0];
    expect(where.AND).toContainEqual({
      OR: [
        { partnerType: 'C', partnerId: { in: [5] } },
        { partnerType: 'S', partnerId: { in: [8] } },
      ],
    });
    // Nhiều phiếu trùng transDate: thiếu id thì skip/take lặp hoặc sót phiếu.
    expect(orderBy).toEqual([{ transDate: 'desc' }, { id: 'desc' }]);
  });
});

describe('CashFlowsService approval cashflows', () => {
  it('preserves transfer method for an internal receipt transfer', async () => {
    const created: any[] = [];
    const tx = {
      // Khóa + truy vấn số lớn nhất khi sinh mã phiếu (cash-flow-code.util).
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      approvalRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: 41,
          status: 'APPROVED',
          cashFlowId: null,
          detailSnapshot: {},
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
      },
      cashFlow: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(({ data }: any) => {
          const cashFlow = { id: created.length + 1, ...data };
          created.push(cashFlow);
          return Promise.resolve(cashFlow);
        }),
      },
    };
    const prisma = {
      $transaction: jest.fn((callback: (transaction: any) => unknown) =>
        callback(tx),
      ),
    };
    const service = new CashFlowsService(prisma as any, {} as any);

    const result = await service.createApprovalTransferCashFlows(
      {
        approvalRequestId: 41,
        sourceBranchId: 6,
        destinationBranchId: 1,
        amount: 500000,
        transDate: '2026-09-26',
        method: 'transfer',
      },
      7,
    );

    expect(result.cashFlows).toHaveLength(2);
    expect(created.map((cashFlow) => cashFlow.method)).toEqual([
      'transfer',
      'transfer',
    ]);
    expect(tx.approvalRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          cashFlowId: 1,
          detailSnapshot: expect.objectContaining({
            transferCashFlowIds: [1, 2],
          }),
        }),
      }),
    );
  });
});

describe('CashFlowsService.createCustomerPayment', () => {
  const setup = () => {
    type CreatedCashFlow = {
      id: number;
      code: string;
      partnerId: number;
      amount: number;
    };
    const createdCashFlows: CreatedCashFlow[] = [];
    const customers: Record<number, any> = {
      1: { id: 1, name: 'Khách cha', contactNumber: null, addresses: [] },
      2: { id: 2, name: 'Khách con', contactNumber: null, addresses: [] },
    };
    const tx = {
      // Khóa mã phiếu thu/chi đầu giao dịch (cash-flow-code.util).
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      customer: {
        findUnique: jest
          .fn()
          .mockImplementation(({ where }: any) =>
            Promise.resolve(customers[where.id] ?? null),
          ),
        findMany: jest.fn().mockResolvedValue([{ id: 2 }]),
        update: jest.fn().mockResolvedValue({}),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: 7, name: 'Thu ngân' }),
      },
      invoice: {
        findUnique: jest.fn().mockResolvedValue({
          id: 10,
          code: 'HD000010',
          customerId: 2,
          debtAmount: 700000,
          paidAmount: 0,
          status: 3,
          payments: [],
        }),
        update: jest.fn().mockResolvedValue({}),
        aggregate: jest.fn().mockResolvedValue({ _sum: { grandTotal: 0 } }),
      },
      invoicePayment: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest
          .fn()
          .mockImplementation(({ data }: any) =>
            Promise.resolve({ id: 100, ...data }),
          ),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      cashFlow: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockImplementation(
            ({ data }: { data: { partnerId: number; amount: number } }) => {
              const cashFlow: CreatedCashFlow = {
                id: createdCashFlows.length + 1,
                code: `TT00000${createdCashFlows.length + 1}`,
                partnerId: data.partnerId,
                amount: data.amount,
              };
              createdCashFlows.push(cashFlow);
              return Promise.resolve(cashFlow);
            },
          ),
        update: jest.fn().mockResolvedValue({}),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }),
      },
      returnOrder: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { refundAmount: 0 } }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const prisma = {
      $transaction: jest.fn((callback: (transaction: any) => unknown) =>
        callback(tx),
      ),
    };
    const service = new CashFlowsService(prisma as any, {} as any);
    return { service, tx, createdCashFlows };
  };

  it('ghi phần tiền không gắn hóa đơn vào phiếu thu của khách cha khi trả hóa đơn của khách con', async () => {
    const { service, createdCashFlows } = setup();

    await service.createCustomerPayment(
      {
        customerId: 1,
        totalAmount: 1000000,
        branchId: 1,
        method: 'cash',
        allocateToInvoices: true,
        invoices: [{ invoiceId: 10, amount: 700000 }],
      },
      7,
    );

    expect(createdCashFlows.map((cf) => [cf.partnerId, cf.amount])).toEqual([
      [2, 700000],
      [1, 300000],
    ]);
  });

  it('không có phần dư thì chỉ lập phiếu thu cho khách con', async () => {
    const { service, createdCashFlows } = setup();

    await service.createCustomerPayment(
      {
        customerId: 1,
        totalAmount: 700000,
        branchId: 1,
        method: 'cash',
        allocateToInvoices: true,
        invoices: [{ invoiceId: 10, amount: 700000 }],
      },
      7,
    );

    expect(createdCashFlows.map((cf) => [cf.partnerId, cf.amount])).toEqual([
      [2, 700000],
    ]);
  });

  it('từ chối khi tiền gắn hóa đơn vượt số tiền thu', async () => {
    const { service, tx, createdCashFlows } = setup();

    await expect(
      service.createCustomerPayment(
        {
          customerId: 1,
          totalAmount: 500000,
          branchId: 1,
          method: 'cash',
          allocateToInvoices: true,
          invoices: [{ invoiceId: 10, amount: 700000 }],
        },
        7,
      ),
    ).rejects.toThrow('vượt số tiền thu');
    expect(tx.invoicePayment.create).not.toHaveBeenCalled();
    expect(createdCashFlows).toHaveLength(0);
  });
});

describe('CashFlowsService.cancelInTransaction → hủy kèm bản sao trên hóa đơn', () => {
  const AT = new Date('2026-11-20T09:32:58.277Z');
  const orderPayment = {
    id: 10,
    orderId: 130121,
    amount: 3099000,
    paymentDate: AT,
  };

  const setup = () => {
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      payablePaymentBatch: { findUnique: jest.fn().mockResolvedValue(null) },
      cashFlow: {
        findUnique: jest.fn().mockResolvedValue({
          id: 50,
          code: 'TTDH130121-1',
          partnerType: 'C',
          partnerId: 5,
          branch: null,
        }),
        update: jest.fn().mockResolvedValue({ id: 50, status: 2 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      invoicePayment: {
        findMany: jest.fn(({ where }: any) => {
          if (where.code?.startsWith === 'TTTU')
            return Promise.resolve([
              {
                id: 1,
                invoiceId: 116,
                cashFlowId: 901,
                code: 'TTTUHD137790-1',
                amount: 3099000,
                paymentDate: AT,
                invoice: { orderId: 130121 },
              },
            ]);
          return Promise.resolve([]); // phiếu HĐ theo mã TTDH… / sau khi hủy
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      orderPayment: {
        findMany: jest.fn(({ where }: any) => {
          if (where.code) return Promise.resolve([orderPayment]);
          if (where.orderId?.in) return Promise.resolve([orderPayment]);
          return Promise.resolve([]);
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      returnOrder: { findMany: jest.fn().mockResolvedValue([]) },
      purchaseOrderPayment: { findMany: jest.fn().mockResolvedValue([]) },
      orderSupplierPayment: { findMany: jest.fn().mockResolvedValue([]) },
      invoice: {
        findUnique: jest.fn().mockResolvedValue({
          grandTotal: 1315000,
          status: 1,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({ grandTotal: 1315000 }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const service = new CashFlowsService({} as any, {} as any);
    jest
      .spyOn(service as any, 'recalcCustomerDebt')
      .mockResolvedValue(undefined);
    return { service, tx };
  };

  it('hủy TTDH130121-1 thì hủy luôn TTTUHD137790-1 và tính lại HD137790', async () => {
    const { service, tx } = setup();

    await service.cancelInTransaction(tx, 50);

    expect(tx.invoicePayment.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1] } },
      data: { status: 2, statusValue: 'Đã hủy' },
    });
    expect(tx.cashFlow.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [901] }, status: { not: 2 } },
      data: { status: 2, statusValue: 'Đã hủy' },
    });
    expect(tx.orderPayment.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [10] } },
      data: { status: 2, statusValue: 'Đã hủy' },
    });
    expect(tx.invoice.update).toHaveBeenCalledWith({
      where: { id: 116 },
      data: {
        paidAmount: 0,
        debtAmount: 1315000,
        status: 7,
        statusValue: 'Giao thành công',
      },
    });
  });
});
