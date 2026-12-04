import { PassThrough } from 'stream';
import { InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';

const ownOnly = { id: 7, canViewOtherStaffData: false };
const seesAll = { id: 7, canViewOtherStaffData: true };

const exportsUnderTest: [string, (s: any, q: any, u: any) => Promise<void>][] =
  [
    ['exportOverview', (s, q, u) => s.exportOverview(q, sink(), u)],
    ['exportDetail', (s, q, u) => s.exportDetail(q, [], sink(), u)],
    ['exportVatOverview', (s, q, u) => s.exportVatOverview(q, sink(), u)],
    ['exportVatDetail', (s, q, u) => s.exportVatDetail(q, [], sink(), u)],
  ];

const sink = () => {
  const stream = new PassThrough();
  stream.resume();
  return stream;
};

const setup = () => {
  const prisma: any = {
    invoice: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const service: any = Object.create(InvoicesService.prototype);
  service.prisma = prisma;
  return { prisma, service };
};

describe.each(exportsUnderTest)(
  'InvoicesService.%s: chỉ xem dữ liệu của mình',
  (_name, run) => {
    const exportedWhere = async (query: any, user: any) => {
      const { prisma, service } = setup();
      await run(service, query, user);
      return prisma.invoice.findMany.mock.calls[0][0].where;
    };

    it('người bị giới hạn chỉ xuất hóa đơn mình tạo', async () => {
      const where = await exportedWhere({}, ownOnly);
      expect(where.createdBy).toBe(7);
    });

    it('lọc theo người tạo khác không lách được giới hạn', async () => {
      const where = await exportedWhere({ createdByIds: [1, 2] }, ownOnly);
      expect(where.createdBy).toBe(7);
    });

    it('người được xem hết thì xuất như cũ', async () => {
      expect((await exportedWhere({}, seesAll)).createdBy).toBeUndefined();
      expect(
        (await exportedWhere({ createdByIds: [1, 2] }, seesAll)).createdBy,
      ).toEqual({ in: [1, 2] });
    });

    it.each([ownOnly, seesAll])(
      'điều kiện xuất trùng điều kiện danh sách (%o)',
      async (user) => {
        const query = { createdByIds: [1, 2], statusIds: [3], branchIds: [6] };
        const { service } = setup();
        const listWhere = await service.buildInvoiceListWhere(query, user);
        expect(await exportedWhere(query, user)).toEqual(listWhere);
      },
    );
  },
);

describe('InvoicesController: file xuất nhận đúng người đang đăng nhập', () => {
  const res: any = { setHeader: jest.fn() };
  const run = async (method: string, call: (c: any) => Promise<void>) => {
    const service: any = { [method]: jest.fn().mockResolvedValue(undefined) };
    await call(new InvoicesController(service));
    return service[method].mock.calls[0];
  };

  it('tổng quan', async () => {
    const args = await run('exportOverview', (c) =>
      c.exportOverview({}, ownOnly, res),
    );
    expect(args).toEqual([{}, res, ownOnly]);
  });

  it('chi tiết', async () => {
    const args = await run('exportDetail', (c) =>
      c.exportDetail({}, 'a, b', ownOnly, res),
    );
    // Không có req → không có invoices:view_cost_price → bỏ cột Giá vốn.
    expect(args).toEqual([{}, ['a', 'b'], res, ownOnly, false]);
  });

  it('chi tiết: có invoices:view_cost_price theo chi nhánh → cho xuất Giá vốn', async () => {
    const req = {
      user: { roles: [], permissions: [] },
      effectivePermissions: ['invoices:export', 'invoices:view_cost_price'],
    };
    const args = await run('exportDetail', (c) =>
      c.exportDetail({}, 'costPrice', ownOnly, res, req),
    );
    expect(args).toEqual([{}, ['costPrice'], res, ownOnly, true]);
  });

  it('VAT tổng quan', async () => {
    const args = await run('exportVatOverview', (c) =>
      c.exportVatOverview({}, ownOnly, res),
    );
    expect(args).toEqual([{}, res, ownOnly]);
  });

  it('VAT chi tiết', async () => {
    const args = await run('exportVatDetail', (c) =>
      c.exportVatDetail({}, '', ownOnly, res),
    );
    expect(args).toEqual([{}, [], res, ownOnly]);
  });
});
