import { PassThrough } from 'stream';
import { CashFlowsController } from './cashflows.controller';
import { CashFlowsService } from './cashflows.service';

const ownOnly = { id: 7, canViewOtherStaffData: false };
const seesAll = { id: 7, canViewOtherStaffData: true };

const sink = (): any => {
  const stream = new PassThrough();
  stream.resume();
  return stream;
};

const setup = () => {
  const prisma: any = {
    cashFlow: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const service: any = Object.create(CashFlowsService.prototype);
  service.prisma = prisma;
  return { prisma, service };
};

const exportedWhere = async (query: any, user: any) => {
  const { prisma, service } = setup();
  await service.exportOverview(query, sink(), user);
  return prisma.cashFlow.findMany.mock.calls[0][0].where;
};

describe('CashFlowsService.exportOverview: chỉ xem dữ liệu của mình', () => {
  it('người bị giới hạn chỉ xuất phiếu mình tạo', async () => {
    expect((await exportedWhere({}, ownOnly)).createdBy).toBe(7);
  });

  it('lọc theo người tạo khác không lách được giới hạn', async () => {
    const where = await exportedWhere({ userIds: [1, 2] }, ownOnly);
    expect(where.createdBy).toBe(7);
  });

  it('tìm đúng mã phiếu của người khác cũng không lách được', async () => {
    const where = await exportedWhere({ code: ['TT0001'] }, ownOnly);
    expect(where.createdBy).toBe(7);
    expect(where.code).toEqual({ in: ['TT0001'] });
  });

  it('người được xem hết thì xuất như cũ', async () => {
    expect((await exportedWhere({}, seesAll)).createdBy).toBeUndefined();
    expect(
      (await exportedWhere({ userIds: [1, 2] }, seesAll)).createdBy,
    ).toEqual({ in: [1, 2] });
  });

  it('controller truyền đúng người đang đăng nhập', async () => {
    const service: any = { exportOverview: jest.fn() };
    const res: any = { setHeader: jest.fn() };
    const controller: any = new (CashFlowsController as any)(service);
    await controller.exportOverview({}, ownOnly, res);
    expect(service.exportOverview).toHaveBeenCalledWith({}, res, ownOnly);
  });
});
