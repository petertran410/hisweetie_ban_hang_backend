import { AiApprovalTools } from './approval-tools';
import { clientInfo } from '../agent-client';
import type { AiScope } from './common';

const scope = {
  userId: 1,
  userName: 'Admin',
  branchId: 1,
  user: { canViewOtherStaffData: true },
  can: () => true,
} as unknown as AiScope;

const G = 'ILTFFOJAMBG50Q5J6T563FQA56C6C400';
const info = (pagePid = 'zlw111') =>
  clientInfo({
    client: 'salo',
    capabilities: ['interrupts'],
    thread: {
      pagePid,
      tid: 'zlw222',
      name: 'Nhóm A',
      isGroup: true,
      globalId: G,
      messages: [
        { text: 'lấy chị 2 thùng, sđt 0912345678', fromMe: false, senderName: 'Chị Lan', createdAt: '2026-12-14T02:00:00Z' },
        { text: 'dạ', fromMe: true, createdAt: '2026-12-14T02:01:00Z' },
      ],
    },
  });

function make(saloLinked: boolean) {
  const prisma = {
    customer: { findFirst: jest.fn().mockResolvedValue({ id: 5, code: 'KH5', name: 'Khách 5' }) },
    customerZaloContact: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const smax = {
    isSaloZaloAccount: jest.fn().mockResolvedValue(saloLinked),
    assertOwnChannel: jest.fn().mockRejectedValue(new Error('Kênh không còn trên Smax')),
    createContact: jest.fn().mockResolvedValue({ id: 9 }),
  };
  const composer = { run: jest.fn().mockResolvedValue({ lines: [{}], customer: { name: 'Khách 5' } }) };
  const moduleRef = { get: () => composer };
  const tools = new AiApprovalTools(prisma as never, smax as never, moduleRef as never);
  const tool = (name: string) => tools.tools.find((t) => t.name === name)!;
  return { tools, tool, smax, composer };
}

describe('AiApprovalTools — Salo2 (tài khoản Zalo liên kết POS, không cần kênh Smax)', () => {
  it('link_customer: duyệt gắn không cần kênh Smax, lưu mã chung', async () => {
    const { tool, smax } = make(true);
    const ctx = { scope, info: info() };
    const customer = { id: 5, code: 'KH5', name: 'Khách 5' };
    await tool('link_customer').commit(ctx, {}, { customer }, { approved: true });
    expect(smax.assertOwnChannel).not.toHaveBeenCalled();
    expect(smax.createContact).toHaveBeenCalledWith(
      5,
      { id: 1, name: 'Admin' },
      expect.objectContaining({ kind: 'group', zaloId: '222', pagePid: 'zlw111', globalId: G }),
    );
    // Chưa liên kết Salo → vẫn phải là kênh Smax
    const other = make(false);
    await expect(other.tool('link_customer').commit(ctx, {}, { customer }, { approved: true })).rejects.toThrow('Smax');
    expect(other.smax.createContact).not.toHaveBeenCalled();
  });

  it('propose_order: dựng đơn bằng tin Salo2 gửi kèm', async () => {
    const { tool, composer } = make(true);
    await tool('propose_order').prepare({ scope, info: info() }, {});
    expect(composer.run).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mode: 'order', pagePid: 'zlw111', tid: 'zlw222', messages: expect.any(Array) }),
    );
    expect(composer.run.mock.calls[0][1].messages).toHaveLength(2);
  });
});
