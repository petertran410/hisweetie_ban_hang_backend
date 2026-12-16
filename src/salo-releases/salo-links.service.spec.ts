import { SaloLinksService } from './salo-links.service';

const NOW = new Date('2026-12-09T10:00:00Z');
const at = (iso: string) => new Date(iso);
const DEV_A = 'AAAAAAAAAAAAAAAAdevA01';
const DEV_B = 'BBBBBBBBBBBBBBBBdevB02';
const DEV_OLD = 'CCCCCCCCCCCCCCCCold003';

const session = (
  id: number,
  userId: number,
  deviceId: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  userId,
  deviceId,
  userAgent: null,
  createdAt: at('2026-12-01T00:00:00Z'),
  lastUsedAt: at('2026-12-09T09:00:00Z'),
  revokedAt: null,
  revokeReason: null,
  expiresAt: at('2026-12-30T00:00:00Z'),
  absoluteExpiresAt: at('2027-01-30T00:00:00Z'),
  ...extra,
});

function makePrisma() {
  const links: any[] = [
    {
      id: 1,
      userId: 7,
      deviceId: DEV_A,
      zaloUserId: '111',
      zaloName: 'Diệp Trà Ms A',
      app: 'salo-rs',
      appVersion: '1.5.0',
      os: 'macOS 26.1',
      firstSeenAt: at('2026-12-08T01:00:00Z'),
      lastSeenAt: at('2026-12-09T08:00:00Z'),
    },
    {
      id: 2,
      userId: 8,
      deviceId: DEV_B,
      zaloUserId: '222',
      zaloName: 'Diệp Trà Mr B',
      app: 'salo-rs',
      appVersion: '1.5.0',
      os: null,
      firstSeenAt: at('2026-12-07T01:00:00Z'),
      lastSeenAt: at('2026-12-07T05:00:00Z'),
    },
  ];
  const legacy = [
    // máy cũ của user 7 chưa báo Zalo → hiện "chưa rõ"
    session(30, 7, DEV_OLD, {
      userAgent: 'Salo/1004003 CFNetwork/3860.700.1 Darwin/25.6.0',
      lastUsedAt: at('2026-12-05T00:00:00Z'),
      revokedAt: at('2026-12-06T00:00:00Z'),
      revokeReason: 'logout',
    }),
    // máy A cũng từng chạy Salo cũ → đã có dòng liên kết, không lặp
    session(31, 7, DEV_A, {
      userAgent: 'Salo/1004003 CFNetwork Darwin/25.6.0',
    }),
    // Salo2 chưa báo tài khoản Zalo
    session(32, 8, 'DDDDDDDDDDDDDDDDsalo2x', {
      userAgent: 'Salo2/0.1.0 (salo-pos)',
      lastUsedAt: at('2026-12-04T00:00:00Z'),
    }),
  ];
  const prisma: any = {
    saloLink: {
      findMany: jest.fn().mockResolvedValue(links),
      upsert: jest.fn(({ create }) => ({ id: 9, ...create })),
    },
    authSession: {
      findMany: jest.fn(({ where }) =>
        where.OR?.[0]?.userAgent
          ? legacy
          : [
              session(20, 7, DEV_A),
              session(21, 8, DEV_B, { expiresAt: at('2026-12-08T00:00:00Z') }),
            ],
      ),
    },
    user: {
      findMany: jest.fn(({ where }) =>
        where.id.in.map((id: number) => ({
          id,
          name: `User ${id}`,
          email: `u${id}@x.vn`,
        })),
      ),
    },
  };
  return prisma;
}

describe('SaloLinksService', () => {
  it('report: upsert theo (user, máy, tài khoản Zalo), cập nhật lần thấy gần nhất', async () => {
    const prisma = makePrisma();
    await new SaloLinksService(prisma).report(
      7,
      DEV_A,
      {
        zaloUserId: '111',
        zaloName: ' Ms A ',
        app: 'salo-rs',
        appVersion: '1.5.0',
      },
      NOW,
    );
    expect(prisma.saloLink.upsert).toHaveBeenCalledWith({
      where: {
        userId_deviceId_zaloUserId: {
          userId: 7,
          deviceId: DEV_A,
          zaloUserId: '111',
        },
      },
      create: expect.objectContaining({
        zaloName: 'Ms A',
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      }),
      update: expect.objectContaining({ zaloName: 'Ms A', lastSeenAt: NOW }),
    });
  });

  it('report: Salo2 báo mã chung Zalo (globalId); bản cũ không báo thì giữ giá trị đã có', async () => {
    const prisma = makePrisma();
    const svc = new SaloLinksService(prisma);
    const G = 'GLANG000000000000000000000000001';
    await svc.report(
      7,
      DEV_A,
      { zaloUserId: '111', app: 'salo2', zaloGlobalId: G },
      NOW,
    );
    expect(prisma.saloLink.upsert.mock.calls[0][0].update.zaloGlobalId).toBe(G);
    expect(prisma.saloLink.upsert.mock.calls[0][0].create.zaloGlobalId).toBe(G);
    await svc.report(7, DEV_A, { zaloUserId: '111', app: 'salo-rs' }, NOW);
    expect(prisma.saloLink.upsert.mock.calls[1][0].update).not.toHaveProperty(
      'zaloGlobalId',
    );
  });

  it('list: liên kết + phiên Salo cũ chưa rõ Zalo, trạng thái phiên, mới thấy trước', async () => {
    const res = await new SaloLinksService(makePrisma()).list({}, NOW);
    expect(res.rows.map((r) => r.key)).toEqual([
      'link-1',
      'link-2',
      'session-30',
      'session-32',
    ]);
    expect(res.rows[3]).toMatchObject({
      app: 'salo2',
      appVersion: '0.1.0',
      os: null,
      zaloUserId: null,
    });
    expect(res.rows[0]).toMatchObject({
      user: { id: 7, name: 'User 7' },
      zaloName: 'Diệp Trà Ms A',
      device: 'devA01',
      session: { active: true, reason: null },
    });
    // Phiên hết hạn
    expect(res.rows[1].session).toMatchObject({
      active: false,
      reason: 'expired',
    });
    // Phiên Salo cũ: phiên bản, máy lấy từ User-Agent; đã ngắt bằng "Ngắt kết nối"
    expect(res.rows[2]).toMatchObject({
      zaloUserId: null,
      app: 'salo',
      appVersion: '1004003',
      os: 'Darwin 25.6.0',
      session: { active: false, reason: 'logout' },
    });
    expect(res.summary).toEqual({ zaloAccounts: 2, posUsers: 2, active: 2 });
  });

  it('list: tìm theo tên Zalo / người dùng POS', async () => {
    const service = new SaloLinksService(makePrisma());
    expect(
      (await service.list({ search: 'mr b' }, NOW)).rows.map((r) => r.key),
    ).toEqual(['link-2']);
    expect((await service.list({ search: 'user 7' }, NOW)).total).toBe(2);
  });
});
