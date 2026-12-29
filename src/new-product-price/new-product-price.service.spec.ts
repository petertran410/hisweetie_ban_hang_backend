import { BadRequestException } from '@nestjs/common';
import { NewProductPriceService } from './new-product-price.service';

function setup() {
  const prisma: any = {
    tradeMark: {
      findUnique: jest.fn().mockResolvedValue({ name: 'Almer' }),
    },
    supplier: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ name: 'NCC Hoa Nam', isActive: true }),
    },
    factory: {
      findUnique: jest.fn().mockResolvedValue({
        name: 'An Huy',
        isActive: true,
        supplier: { id: 2, name: 'NCC Hoa Nam' },
      }),
    },
  };
  const svc = new NewProductPriceService(
    prisma,
    {} as any,
    {} as any,
    {} as any,
  );
  return { svc, prisma };
}

describe('normalizeInput — lịch sử thay đổi', () => {
  it('"Được bán trực tiếp": lưu đúng Có / Không, chọn Không cũng là đổi so với chưa chọn', async () => {
    const { svc } = setup();
    const no = await svc.normalizeInput(
      { isDirectSale: false } as any,
      { isDirectSale: null } as any,
    );
    expect(no.data.isDirectSale).toBe(false);
    expect(no.changes.isDirectSale).toEqual({ from: null, to: false });
    const yes = await svc.normalizeInput(
      { isDirectSale: true } as any,
      { isDirectSale: false } as any,
    );
    expect(yes.data.isDirectSale).toBe(true);
    await expect(
      svc.normalizeInput({ isDirectSale: 'có' } as any, {} as any),
    ).rejects.toThrow('Được bán trực tiếp không hợp lệ');
  });

  it('trường chọn từ danh sách ghi tên thay cho ID', async () => {
    const { svc } = setup();
    const { changes } = await svc.normalizeInput(
      { tradeMarkId: 11 } as any,
      {
        tradeMarkId: 3,
        tradeMarkName: 'Bibi',
      } as any,
    );
    expect(changes.tradeMarkId).toEqual({ from: 'Bibi', to: 'Almer' });
  });

  it('chọn nhà máy: lịch sử ghi tên nhà máy, NCC tự điền theo nhà máy', async () => {
    const { svc } = setup();
    const { data, changes } = await svc.normalizeInput(
      { factoryId: 108 } as any,
      {} as any,
    );
    expect(changes.factoryId).toEqual({ from: null, to: 'An Huy' });
    expect(data).toMatchObject({
      factoryId: 108,
      factoryName: 'An Huy',
      supplierId: 2,
      supplierName: 'NCC Hoa Nam',
    });
  });

  it('bỏ chọn: ghi "—" (null), không ghi tên cũ', async () => {
    const { svc } = setup();
    const { changes } = await svc.normalizeInput(
      { factoryId: null } as any,
      {
        factoryId: 108,
        factoryName: 'An Huy',
      } as any,
    );
    expect(changes.factoryId).toEqual({ from: 'An Huy', to: null });
  });

  it('nhà máy không thuộc NCC đã chọn → báo lỗi', async () => {
    const { svc } = setup();
    await expect(
      svc.normalizeInput({ supplierId: 9, factoryId: 108 } as any, {} as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('trả về phòng được chọn', () => {
  function ticketService(ticket: object) {
    const { svc, prisma } = setup();
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    prisma.newProductPriceTicket = {
      findUnique: jest.fn().mockResolvedValue({
        id: 7,
        code: 'SPM7',
        createdById: 10,
        chiefAccountantDecision: 'APPROVED',
        ...ticket,
      }),
    };
    prisma.$transaction = (fn: any) =>
      fn({
        newProductPriceTicket: { updateMany },
        newProductPriceEvent: { create: jest.fn() },
      });
    const s = svc as any;
    s.nppConfig = {
      get: jest.fn().mockResolvedValue({ approvers: { CEO: [50] } }),
    };
    s.notify = { send: jest.fn() };
    s.audit = jest.fn();
    s.findOne = jest.fn().mockResolvedValue({});
    return { s, updateMany };
  }
  const ceo = { id: 50, name: 'CEO', permissions: [], roles: [] } as any;

  it('về Kinh Doanh: giữ duyệt giá vốn, báo đúng phòng', async () => {
    const { s, updateMany } = ticketService({ stage: 'CEO' });
    await s.sendBack(7, { reason: 'Xem lại giá', toStage: 'SALES' }, ceo);
    const { data } = updateMany.mock.calls[0][0];
    expect(data).toMatchObject({ stage: 'SALES', ceoDecision: null });
    expect(data).not.toHaveProperty('chiefAccountantDecision');
    expect(s.notify.send).toHaveBeenCalledWith(
      'SENT_BACK',
      7,
      expect.objectContaining({ toStage: 'SALES' }),
    );
  });

  it('CEO từ chối về Kế Toán: giá vốn phải duyệt lại', async () => {
    const { s, updateMany } = ticketService({ stage: 'CEO' });
    await s.ceoDecision(
      7,
      { decision: 'REJECTED', note: 'Sai giá vốn', toStage: 'ACCOUNTING' },
      ceo,
    );
    expect(updateMany.mock.calls[0][0].data).toMatchObject({
      stage: 'ACCOUNTING',
      ceoDecision: 'REJECTED',
      chiefAccountantDecision: null,
    });
  });

  it('không trả về bước sau hoặc bước lạ', async () => {
    const { s, updateMany } = ticketService({ stage: 'CEO' });
    for (const toStage of ['DATA', 'CEO', 'DONE', 'X']) {
      await expect(
        s.sendBack(7, { reason: 'x', toStage }, ceo),
      ).rejects.toThrow('Không trả phiếu về được bước này');
    }
    expect(updateMany).not.toHaveBeenCalled();
  });
});
