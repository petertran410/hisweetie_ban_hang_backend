/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- Prisma giả trong bộ nhớ */
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  Salo2TasksService,
  TASK_CHANGED_EVENT,
  TaskViewer,
} from './salo2-tasks.service';

// 16/12/2026 14:00 giờ Việt Nam
const NOW = new Date('2026-12-16T07:00:00Z');
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

// globalId giả (32 ký tự trong thực tế)
const G = {
  lang: 'GLANG000000000000000000000000001', // Sweetie Lắng Nghe — POS user 1
  yen: 'GYEN0000000000000000000000000002', // POS user 2
  khoa: 'GKHOA000000000000000000000000003', // POS user 3
  ha: 'GHA00000000000000000000000000004', // POS user 4
  out: 'GOUT0000000000000000000000000005', // chưa dùng Salo2
};
const LANG: TaskViewer = { userId: 1, globalId: G.lang };
const YEN: TaskViewer = { userId: 2, globalId: G.yen };
const KHOA: TaskViewer = { userId: 3, globalId: G.khoa };
const HA: TaskViewer = { userId: 4, globalId: G.ha };
const GROUP = 'g:7000000000000000001';

/** Prisma giả trong bộ nhớ: chỉ đủ các truy vấn service dùng. */
function makePrisma() {
  const links = [
    { id: 1, userId: 1, zaloGlobalId: G.lang },
    { id: 2, userId: 2, zaloGlobalId: G.yen },
    { id: 3, userId: 3, zaloGlobalId: G.khoa },
    { id: 4, userId: 4, zaloGlobalId: G.ha },
    { id: 5, userId: 4, zaloGlobalId: G.ha }, // máy thứ 2 của Hà
  ];
  const tasks: any[] = [];
  const members: any[] = [];
  const events: any[] = [];
  let taskSeq = 0;
  let memberSeq = 0;
  let eventSeq = 0;

  const withMembers = (t: any) => ({
    ...t,
    members: members.filter((m) => m.taskId === t.id),
  });
  const matchTask = (t: any, where: any = {}): boolean => {
    if (where.id != null && t.id !== where.id) return false;
    if (where.conversationKey && t.conversationKey !== where.conversationKey)
      return false;
    if ('doneAt' in where && where.doneAt === null && t.doneAt) return false;
    for (const f of ['due1hSentAt', 'due24hSentAt']) {
      if (f in where && where[f] === null && t[f]) return false;
    }
    if (where.deadline) {
      if (!t.deadline) return false;
      if (where.deadline.gt && !(t.deadline > where.deadline.gt)) return false;
      if (where.deadline.lte && !(t.deadline <= where.deadline.lte))
        return false;
    }
    if (where.OR) {
      const ok = where.OR.some((c: any) =>
        c.giverGlobalId
          ? t.giverGlobalId === c.giverGlobalId
          : members.some(
              (m) =>
                m.taskId === t.id && m.globalId === c.members.some.globalId,
            ),
      );
      if (!ok) return false;
    }
    return true;
  };
  const matchEvent = (e: any, where: any = {}) =>
    (where.taskId == null ||
      (typeof where.taskId === 'object'
        ? where.taskId.in.includes(e.taskId)
        : e.taskId === where.taskId)) &&
    (!where.id?.gt || e.id > where.id.gt) &&
    (!where.kind || e.kind === where.kind) &&
    (!where.actorGlobalId || e.actorGlobalId === where.actorGlobalId);

  const prisma: any = {
    saloLink: {
      findFirst: jest.fn(
        async ({ where }) =>
          links.find(
            (l) =>
              l.userId === where.userId &&
              l.zaloGlobalId === where.zaloGlobalId,
          ) ?? null,
      ),
      findMany: jest.fn(async ({ where, distinct }) => {
        const rows = links.filter((l) =>
          where.zaloGlobalId.in.includes(l.zaloGlobalId),
        );
        const key = distinct?.[0];
        if (!key) return rows;
        const seen = new Set();
        return rows.filter((r: any) =>
          seen.has(r[key]) ? false : (seen.add(r[key]), true),
        );
      }),
    },
    salo2Task: {
      create: jest.fn(async ({ data }) => {
        const { members: m, ...rest } = data;
        const t = {
          id: ++taskSeq,
          doneAt: null,
          doneByGlobalId: null,
          due24hSentAt: null,
          due1hSentAt: null,
          updatedAt: rest.createdAt,
          ...rest,
          attachments:
            rest.attachments?.constructor?.name === 'NullTypes' ||
            rest.attachments === undefined
              ? null
              : rest.attachments,
        };
        if (
          typeof t.attachments === 'object' &&
          t.attachments &&
          !Array.isArray(t.attachments)
        )
          t.attachments = null;
        tasks.push(t);
        for (const mm of m.create)
          members.push({ id: ++memberSeq, taskId: t.id, ...mm });
        return withMembers(t);
      }),
      findMany: jest.fn(async ({ where }) =>
        tasks.filter((t) => matchTask(t, where)).map(withMembers),
      ),
      findUnique: jest.fn(async ({ where }) => {
        const t = tasks.find((x) => x.id === where.id);
        return t ? withMembers(t) : null;
      }),
      update: jest.fn(async ({ where, data }) => {
        const t = tasks.find((x) => x.id === where.id);
        Object.assign(t, data);
        return withMembers(t);
      }),
      updateMany: jest.fn(async ({ where, data }) => {
        const rows = tasks.filter((t) => matchTask(t, where));
        rows.forEach((t) => Object.assign(t, data));
        return { count: rows.length };
      }),
      delete: jest.fn(async ({ where }) => {
        const i = tasks.findIndex((t) => t.id === where.id);
        const [t] = tasks.splice(i, 1);
        return t;
      }),
    },
    salo2TaskEvent: {
      create: jest.fn(async ({ data }) => {
        const e = {
          id: ++eventSeq,
          actorGlobalId: null,
          actorName: null,
          ...data,
          detail:
            data.detail &&
            typeof data.detail === 'object' &&
            !(
              'constructor' in data.detail &&
              data.detail.constructor?.name === 'NullTypes'
            )
              ? data.detail
              : null,
        };
        events.push(e);
        return e;
      }),
      findMany: jest.fn(async ({ where }) =>
        events.filter((e) => matchEvent(e, where)).sort((a, b) => a.id - b.id),
      ),
      findFirst: jest.fn(
        async ({ where }) =>
          events
            .filter((e) => matchEvent(e, where))
            .sort((a, b) => b.id - a.id)[0] ?? null,
      ),
    },
    $transaction: jest.fn(async (arg: any) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    ),
  };
  return { prisma, tasks, events };
}

function setup() {
  const { prisma, tasks, events } = makePrisma();
  const realtime = { emitToUsers: jest.fn() };
  const svc = new Salo2TasksService(prisma, realtime as any);
  return { svc, prisma, realtime, tasks, events };
}

const give = (
  svc: Salo2TasksService,
  over: Record<string, unknown> = {},
  now = NOW,
) =>
  svc.create(
    LANG,
    {
      conversationKey: GROUP,
      conversationName: 'Kho – Giao hàng HiSweetie',
      isGroup: true,
      sourceMsgId: '8123456789',
      title: 'Giao 20 thùng cho Đà Nẵng',
      content: 'Giao 20 thùng cho Đà Nẵng trước 17h',
      giverName: 'Sweetie Lắng Nghe',
      assignees: [{ globalId: G.yen, name: 'Yến' }],
      followers: [{ globalId: G.khoa, name: 'Khoa' }],
      deadline: later(5 * 60).toISOString(),
      ...over,
    } as any,
    now,
  );

describe('Salo2TasksService', () => {
  describe('người gọi', () => {
    it('chỉ nhận mã Zalo đã liên kết với đúng tài khoản POS', async () => {
      const { svc } = setup();
      await expect(svc.resolveViewer(1, G.lang)).resolves.toEqual(LANG);
      await expect(svc.resolveViewer(1, G.yen)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(svc.resolveViewer(1, undefined)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(svc.resolveViewer(1, 'x y')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('giao việc', () => {
    it('tạo việc Đang làm, ghi sự kiện give, báo realtime cho người liên quan', async () => {
      const { svc, realtime, events } = setup();
      const t = await give(svc);
      expect(t).toMatchObject({
        status: 'doing',
        giver: { globalId: G.lang, name: 'Sweetie Lắng Nghe' },
        assignees: [{ globalId: G.yen, name: 'Yến' }],
        followers: [{ globalId: G.khoa, name: 'Khoa' }],
        myRoles: ['giver'],
        sourceMsgId: '8123456789',
      });
      expect(events.map((e) => e.kind)).toEqual(['give']);
      const [userIds, event, payload] = realtime.emitToUsers.mock.calls[0];
      expect(new Set(userIds)).toEqual(new Set([1, 2, 3]));
      expect(event).toBe(TASK_CHANGED_EVENT);
      expect(payload).toMatchObject({
        taskId: t.id,
        conversationKey: GROUP,
        kind: 'give',
      });
    });

    it('không giao được cho người chưa dùng Salo2', async () => {
      const { svc } = setup();
      const err = await give(svc, {
        assignees: [{ globalId: G.out, name: 'Ngoài' }],
      }).catch((e) => e);
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(err.getResponse()).toMatchObject({ notUsingSalo2: [G.out] });
    });

    it('người làm thắng người theo dõi; người giao không tự theo dõi; tự giao cho mình được', async () => {
      const { svc } = setup();
      const t = await give(svc, {
        assignees: [{ globalId: G.yen }, { globalId: G.lang }],
        followers: [
          { globalId: G.yen },
          { globalId: G.lang },
          { globalId: G.ha },
        ],
      });
      expect(t.assignees.map((p) => p.globalId)).toEqual([G.yen, G.lang]);
      expect(t.followers.map((p) => p.globalId)).toEqual([G.ha]);
      expect(t.myRoles).toEqual(['giver', 'assignee']);
    });

    it('thời hạn đã qua bị từ chối', async () => {
      const { svc } = setup();
      await expect(
        give(svc, { deadline: later(-10).toISOString() }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('1-1: chỉ người trong hội thoại giao và nhận', async () => {
      const { svc } = setup();
      const key = `u:${[G.lang, G.yen].sort().join(':')}`;
      await expect(
        give(svc, { conversationKey: key, followers: [] }),
      ).resolves.toMatchObject({
        conversationKey: key,
      });
      await expect(give(svc, { conversationKey: key })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      const other = `u:${[G.yen, G.khoa].sort().join(':')}`;
      await expect(
        give(svc, { conversationKey: other, followers: [] }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('chỉ người liên quan thấy', () => {
    it('Hà (cùng nhóm, không liên quan) không thấy việc', async () => {
      const { svc } = setup();
      const t = await give(svc);
      expect((await svc.list(HA, {}, NOW)).total).toBe(0);
      expect((await svc.conversation(HA, GROUP, 0, NOW)).tasks).toEqual([]);
      await expect(svc.get(HA, t.id, NOW)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(svc.done(HA, t.id, 'Hà', NOW)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('người giao, người làm, người theo dõi đều thấy trong hội thoại kèm sự kiện', async () => {
      const { svc } = setup();
      await give(svc);
      for (const v of [LANG, YEN, KHOA]) {
        const c = await svc.conversation(v, GROUP, 0, NOW);
        expect(c.tasks).toHaveLength(1);
        expect(c.events.map((e) => e.kind)).toEqual(['give']);
      }
    });
  });

  describe('thao tác', () => {
    it('người làm cập nhật tiến độ rồi hoàn thành; người theo dõi không được hoàn thành', async () => {
      const { svc, realtime } = setup();
      const t = await give(svc);
      await expect(svc.done(KHOA, t.id, 'Khoa', NOW)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      const p = await svc.progress(
        YEN,
        t.id,
        'Đã xếp 12/20 thùng',
        'Yến',
        later(30),
      );
      expect(p.events.map((e) => [e.kind, e.detail])).toEqual([
        ['give', null],
        ['update', { text: 'Đã xếp 12/20 thùng' }],
      ]);
      const d = await svc.done(YEN, t.id, 'Yến', later(60));
      expect(d).toMatchObject({ status: 'done', doneBy: G.yen });
      expect(realtime.emitToUsers.mock.calls.map((c) => c[2].kind)).toEqual([
        'give',
        'update',
        'done',
      ]);
      // hoàn thành lần 2: không ghi thêm sự kiện
      await svc.done(LANG, t.id, 'Lắng', later(61));
      const full = await svc.get(LANG, t.id, later(62));
      expect(full.events.map((e) => e.kind)).toEqual([
        'give',
        'update',
        'done',
      ]);
      const r = await svc.reopen(LANG, t.id, 'Lắng', later(63));
      expect(r.status).toBe('doing');
    });

    it('nhắc cập nhật: người giao / theo dõi được, người làm không; 10 phút mới nhắc lại được', async () => {
      const { svc } = setup();
      const t = await give(svc);
      await expect(
        svc.remind(YEN, t.id, undefined, 'Yến', NOW),
      ).rejects.toBeInstanceOf(ForbiddenException);
      const r = await svc.remind(KHOA, t.id, 'Cập nhật giúp anh', 'Khoa', NOW);
      expect(r.events.at(-1)).toMatchObject({
        kind: 'remind',
        actor: { globalId: G.khoa, name: 'Khoa' },
        detail: { note: 'Cập nhật giúp anh' },
      });
      await expect(
        svc.remind(KHOA, t.id, undefined, 'Khoa', later(5)),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        svc.remind(LANG, t.id, undefined, 'Lắng', later(5)),
      ).resolves.toBeDefined();
      await expect(
        svc.remind(KHOA, t.id, undefined, 'Khoa', later(11)),
      ).resolves.toBeDefined();
    });

    it('chỉ người giao xoá được', async () => {
      const { svc, tasks } = setup();
      const t = await give(svc);
      await expect(svc.remove(YEN, t.id)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await svc.remove(LANG, t.id);
      expect(tasks).toHaveLength(0);
    });
  });

  describe('bảng công việc', () => {
    async function seed() {
      const s = setup();
      const a = await give(s.svc, {
        title: 'Giao hàng Đà Nẵng',
        deadline: later(-0.5 * 60 + 60).toISOString(),
      });
      // Yến giao cho Khoa, Lắng theo dõi, không hạn
      const b = await s.svc.create(
        YEN,
        {
          conversationKey: GROUP,
          title: 'Kiểm kho cuối ngày',
          giverName: 'Yến',
          assignees: [{ globalId: G.khoa, name: 'Khoa' }],
          followers: [{ globalId: G.lang, name: 'Lắng' }],
        } as any,
        later(1),
      );
      // Lắng giao cho Yến + Hà, hạn ngày mai
      const c = await give(
        s.svc,
        {
          title: 'Chụp ảnh sản phẩm mới',
          assignees: [
            { globalId: G.yen, name: 'Yến' },
            { globalId: G.ha, name: 'Hà' },
          ],
          followers: [],
          deadline: new Date('2026-12-17T03:00:00Z').toISOString(),
        },
        later(2),
      );
      return { ...s, a, b, c };
    }

    it('tab Tôi giao / Cần làm / Theo dõi', async () => {
      const { svc, a, b, c } = await seed();
      const ids = async (v: TaskViewer, q: any) =>
        (await svc.list(v, q, later(3))).items.map((t) => t.id).sort();
      expect(await ids(LANG, { tab: 'giao' })).toEqual([a.id, c.id].sort());
      expect(await ids(LANG, { tab: 'theo' })).toEqual([b.id]);
      expect(await ids(YEN, { tab: 'can' })).toEqual([a.id, c.id].sort());
      expect(await ids(YEN, { tab: 'giao' })).toEqual([b.id]);
      expect(await ids(HA, { tab: 'all' })).toEqual([c.id]);
    });

    it('quá hạn, lọc người nhận / người giao / thời hạn, tìm không dấu', async () => {
      const { svc, a, b, c } = await seed();
      const at = later(2 * 60); // a quá hạn
      const ids = async (q: any) =>
        (await svc.list(LANG, q, at)).items.map((t) => t.id);
      expect(await ids({ status: 'overdue' })).toEqual([a.id]);
      expect(await ids({ tab: 'giao', assignee: G.ha })).toEqual([c.id]);
      expect(await ids({ giver: G.yen })).toEqual([b.id]);
      expect(await ids({ due: 'none' })).toEqual([b.id]);
      expect(await ids({ due: 'tomorrow' })).toEqual([c.id]);
      expect(await ids({ q: 'kiem kho' })).toEqual([b.id]);
      expect(await ids({ q: 'ha' })).toEqual(expect.arrayContaining([c.id]));
      // sắp xếp ưu tiên: quá hạn → hạn gần → không hạn
      expect(await ids({ sort: 'smart' })).toEqual([a.id, c.id, b.id]);
      const people = (await svc.list(LANG, { tab: 'giao' }, at)).people;
      expect(people.assignees.map((p) => p.globalId).sort()).toEqual(
        [G.yen, G.ha].sort(),
      );
      expect(people.givers.map((p) => p.globalId)).toEqual([G.lang]);
    });

    it('phân trang', async () => {
      const { svc } = await seed();
      const r = await svc.list(LANG, { pageSize: 2, page: 2 }, later(3));
      expect(r.total).toBe(3);
      expect(r.items).toHaveLength(1);
    });

    it('thống kê + tiến độ theo người nhận + số việc cần làm', async () => {
      const { svc, a } = await seed();
      await svc.done(YEN, a.id, 'Yến', later(10));
      const s = await svc.stats(LANG, { tab: 'giao', period: '7' }, later(11));
      expect(s).toMatchObject({ total: 2, done: 1, doing: 1, overdue: 0 });
      expect(s.byAssignee.find((x) => x.globalId === G.yen)).toMatchObject({
        total: 2,
        done: 1,
      });
      expect((await svc.stats(YEN, {}, later(11))).todo).toBe(1);
      expect((await svc.stats(KHOA, {}, later(11))).todo).toBe(1);
    });
  });

  describe('nhắc sắp đến hạn', () => {
    it('phát mốc 24 giờ rồi 1 giờ, mỗi mốc đúng 1 lần, chỉ tới người liên quan', async () => {
      const { svc, realtime, events } = setup();
      const t = await give(svc, { deadline: later(30 * 60).toISOString() });
      realtime.emitToUsers.mockClear();
      expect((await svc.runDueReminders(later(5 * 60))).sent).toBe(0);
      expect((await svc.runDueReminders(later(6 * 60 + 1))).sent).toBe(1);
      expect((await svc.runDueReminders(later(6 * 60 + 2))).sent).toBe(0);
      expect((await svc.runDueReminders(later(29 * 60 + 5))).sent).toBe(1);
      expect((await svc.runDueReminders(later(29 * 60 + 6))).sent).toBe(0);
      expect(
        events.filter((e) => e.taskId === t.id).map((e) => e.kind),
      ).toEqual(['give', 'due_24h', 'due_1h']);
      expect(events.at(-1)).toMatchObject({
        actorGlobalId: null,
        detail: { minutesLeft: 55 },
      });
      expect(realtime.emitToUsers.mock.calls.map((c) => c[2].kind)).toEqual([
        'due_24h',
        'due_1h',
      ]);
      expect(new Set(realtime.emitToUsers.mock.calls[0][0])).toEqual(
        new Set([1, 2, 3]),
      );
    });

    it('việc đã hoàn thành không bị nhắc', async () => {
      const { svc } = setup();
      const t = await give(svc, { deadline: later(30).toISOString() });
      await svc.done(YEN, t.id, 'Yến', later(1));
      expect((await svc.runDueReminders(later(2))).sent).toBe(0);
    });
  });
});
