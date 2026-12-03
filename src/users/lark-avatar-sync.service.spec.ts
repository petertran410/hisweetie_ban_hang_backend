import { LarkAvatarSyncService } from './lark-avatar-sync.service';

const avatar = (openId: string) => ({
  open_id: openId,
  avatar: { avatar_240: `https://cdn/${openId}_240` },
});

function setup(
  users: { id: number; larkUserId: string; avatar: string | null }[],
) {
  const prisma = {
    user: {
      findMany: jest.fn().mockResolvedValue(users),
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const batch = jest.fn(async ({ params }: any) => ({
    code: 0,
    data: {
      items: params.user_ids
        .filter((id: string) => !id.startsWith('gone'))
        .map(avatar),
    },
  }));
  const client = { contact: { user: { batch } } };
  const service = new LarkAvatarSyncService(prisma as any, client as any);
  return { service, prisma, batch };
}

describe('LarkAvatarSyncService', () => {
  it('syncAll: cập nhật avatar đổi, bỏ qua avatar giữ nguyên, đếm Lark ID không tìm thấy', async () => {
    const { service, prisma } = setup([
      { id: 1, larkUserId: 'ou_a', avatar: null },
      { id: 2, larkUserId: 'ou_b', avatar: 'https://cdn/ou_b_240' },
      { id: 3, larkUserId: 'gone_c', avatar: 'old' },
    ]);
    await expect(service.syncAll()).resolves.toEqual({
      total: 3,
      updated: 1,
      notFound: 1,
    });
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { avatar: 'https://cdn/ou_a_240' },
    });
  });

  it('syncAll: gọi Lark theo lô 50 Lark ID', async () => {
    const users = Array.from({ length: 120 }, (_, i) => ({
      id: i + 1,
      larkUserId: `ou_${i}`,
      avatar: null,
    }));
    const { service, batch } = setup(users);
    const r = await service.syncAll();
    expect(batch.mock.calls.map((c) => c[0].params.user_ids.length)).toEqual([
      50, 50, 20,
    ]);
    expect(r.updated).toBe(120);
  });

  it('syncUser: Lark lỗi → không ném lỗi, không đổi avatar', async () => {
    const { service, prisma, batch } = setup([]);
    prisma.user.findUnique.mockResolvedValue({
      larkUserId: 'ou_a',
      avatar: null,
    });
    batch.mockResolvedValueOnce({
      code: 99991663,
      msg: 'no permission',
    } as any);
    await expect(service.syncUser(1)).resolves.toBeUndefined();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('syncUser: lưu avatar theo Lark ID mới', async () => {
    const { service, prisma } = setup([]);
    prisma.user.findUnique.mockResolvedValue({
      larkUserId: 'ou_x',
      avatar: null,
    });
    await service.syncUser(7);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { avatar: 'https://cdn/ou_x_240' },
    });
  });
});
