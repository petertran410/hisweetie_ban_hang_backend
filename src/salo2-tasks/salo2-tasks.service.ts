import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import type {
  AssignableQueryDto,
  CreateSalo2TaskDto,
  ListSalo2TasksQueryDto,
  Salo2TaskStatsQueryDto,
  TaskPersonDto,
} from './dto/salo2-task.dto';
import {
  compareTasks,
  directParticipants,
  dueMarkToSend,
  dueMatches,
  EventKind,
  GLOBAL_ID_RE,
  matchesQuery,
  periodStart,
  Tab,
  TaskRole,
  taskStatus,
  TaskStatus,
} from './salo2-tasks.util';

/** Người gọi: tài khoản POS + tài khoản Zalo đang dùng trên Salo2 (đã kiểm tra liên kết). */
export type TaskViewer = { userId: number; globalId: string };

export const TASK_CHANGED_EVENT = 'salo2task.changed';

const TASK_INCLUDE = { members: true } as const;
type TaskRow = Prisma.Salo2TaskGetPayload<{ include: typeof TASK_INCLUDE }>;
type EventRow = Prisma.Salo2TaskEventGetPayload<object>;

type Person = { globalId: string; name: string | null };

const HOUR = 3_600_000;

@Injectable()
export class Salo2TasksService {
  private readonly logger = new Logger(Salo2TasksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
  ) {}

  // ───────────────────────────── người gọi ─────────────────────────────

  /**
   * Salo2 gửi mã chung Zalo của tài khoản đang đăng nhập (header `X-Zalo-Global-Id`); chỉ nhận khi tài khoản POS này đã
   * báo liên kết với đúng tài khoản Zalo đó (POST /salo/links) — không mạo danh được người khác.
   */
  async resolveViewer(userId: number, globalId?: string): Promise<TaskViewer> {
    const g = globalId?.trim();
    if (!g || !GLOBAL_ID_RE.test(g)) {
      throw new BadRequestException('Thiếu mã Zalo (X-Zalo-Global-Id)');
    }
    const link = await this.prisma.saloLink.findFirst({
      where: { userId, zaloGlobalId: g },
      select: { id: true },
    });
    if (!link) {
      throw new ForbiddenException(
        'Tài khoản Zalo này chưa liên kết với tài khoản POS của bạn trên Salo2',
      );
    }
    return { userId, globalId: g };
  }

  // ───────────────────────────── đọc ─────────────────────────────

  /** Thành viên nào đã dùng Salo2 (có liên kết POS) — hộp giao việc tô xám người chưa dùng. */
  async assignable(q: AssignableQueryDto) {
    const ids = [...new Set(q.globalIds)];
    if (ids.length === 0) return { globalIds: [] };
    const rows = await this.prisma.saloLink.findMany({
      where: { zaloGlobalId: { in: ids } },
      select: { zaloGlobalId: true },
      distinct: ['zaloGlobalId'],
    });
    return { globalIds: rows.map((r) => r.zaloGlobalId!).filter(Boolean) };
  }

  async list(me: TaskViewer, q: ListSalo2TasksQueryDto, now = new Date()) {
    const tab: Tab = q.tab ?? 'all';
    const tabRows = (await this.involvedTasks(me, q.conversationKey)).filter(
      (t) => inTab(t, me, tab),
    );
    const statuses = q.status ? new Set(q.status.split(',')) : null;
    const filtered = tabRows
      .filter((t) => !statuses || statuses.has(taskStatus(t, now)))
      .filter((t) => !q.giver || t.giverGlobalId === q.giver)
      .filter(
        (t) =>
          !q.assignee ||
          t.members.some(
            (m) => m.role === 'assignee' && m.globalId === q.assignee,
          ),
      )
      .filter((t) =>
        dueMatches(t, q.due ?? 'all', now, { from: q.from, to: q.to }),
      )
      .filter(
        (t) =>
          !q.q?.trim() ||
          matchesQuery(
            [
              t.title,
              t.content,
              t.conversationName,
              t.giverName,
              ...t.members.map((m) => m.name),
            ],
            q.q,
          ),
      )
      .sort(compareTasks(q.sort ?? 'smart', now));
    const pageSize = q.pageSize ?? 50;
    const page = q.page ?? 1;
    return {
      items: filtered
        .slice((page - 1) * pageSize, page * pageSize)
        .map((t) => this.toDto(t, me, now)),
      total: filtered.length,
      page,
      pageSize,
      // Danh sách cho bộ lọc người giao / người nhận (theo tab, trước các bộ lọc khác).
      people: {
        givers: uniquePeople(
          tabRows.map((t) => ({
            globalId: t.giverGlobalId,
            name: t.giverName,
          })),
        ),
        assignees: uniquePeople(
          tabRows.flatMap((t) =>
            t.members
              .filter((m) => m.role === 'assignee')
              .map((m) => ({ globalId: m.globalId, name: m.name })),
          ),
        ),
      },
    };
  }

  async stats(me: TaskViewer, q: Salo2TaskStatsQueryDto, now = new Date()) {
    const all = await this.involvedTasks(me);
    const start = periodStart(q.period ?? 'all', now);
    const rows = all
      .filter((t) => inTab(t, me, q.tab ?? 'all'))
      .filter((t) => start == null || t.createdAt.getTime() >= start);
    const counts = { total: rows.length, doing: 0, overdue: 0, done: 0 };
    const byAssignee = new Map<
      string,
      {
        globalId: string;
        name: string | null;
        total: number;
        done: number;
        overdue: number;
      }
    >();
    for (const t of rows) {
      const s = taskStatus(t, now);
      counts[s]++;
      for (const m of t.members.filter((x) => x.role === 'assignee')) {
        const row = byAssignee.get(m.globalId) ?? {
          globalId: m.globalId,
          name: m.name,
          total: 0,
          done: 0,
          overdue: 0,
        };
        row.total++;
        if (s === 'done') row.done++;
        if (s === 'overdue') row.overdue++;
        byAssignee.set(m.globalId, row);
      }
    }
    return {
      ...counts,
      byAssignee: [...byAssignee.values()].sort((a, b) => b.total - a.total),
      // Số việc cần làm (chưa xong, mình là người làm) — badge ở thanh trái, không theo tab / khoảng.
      todo: all.filter((t) => isRole(t, me, 'assignee') && !t.doneAt).length,
    };
  }

  async get(me: TaskViewer, id: number, now = new Date()) {
    const t = await this.loadInvolved(me, id);
    const events = await this.prisma.salo2TaskEvent.findMany({
      where: { taskId: id },
      orderBy: { id: 'asc' },
    });
    return { ...this.toDto(t, me, now), events: events.map(eventDto) };
  }

  /** Việc + sự kiện của một hội thoại mà người gọi có liên quan (thẻ trong khung chat, sidebar). */
  async conversation(
    me: TaskViewer,
    key: string,
    afterEventId = 0,
    now = new Date(),
  ) {
    const tasks = (await this.involvedTasks(me, key)).sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id,
    );
    const events = tasks.length
      ? await this.prisma.salo2TaskEvent.findMany({
          where: {
            taskId: { in: tasks.map((t) => t.id) },
            id: { gt: afterEventId },
          },
          orderBy: { id: 'asc' },
          take: 500,
        })
      : [];
    return {
      tasks: tasks.map((t) => this.toDto(t, me, now)),
      events: events.map(eventDto),
    };
  }

  // ───────────────────────────── ghi ─────────────────────────────

  async create(me: TaskViewer, dto: CreateSalo2TaskDto, now = new Date()) {
    const deadline = dto.deadline ? new Date(dto.deadline) : null;
    if (deadline && deadline.getTime() < now.getTime() - 60_000) {
      throw new BadRequestException('Thời hạn đã qua');
    }
    const { assignees, followers } = normalizeMembers(
      dto.assignees,
      dto.followers ?? [],
      me.globalId,
    );
    if (assignees.length === 0) {
      throw new BadRequestException('Chọn ít nhất một người làm');
    }
    const participants = directParticipants(dto.conversationKey);
    if (participants.length) {
      if (!participants.includes(me.globalId)) {
        throw new ForbiddenException('Bạn không ở trong hội thoại này');
      }
      const outside = [...assignees, ...followers].filter(
        (p) => !participants.includes(p.globalId),
      );
      if (outside.length) {
        throw new BadRequestException(
          'Hội thoại 1-1 chỉ giao được cho 2 người trong hội thoại',
        );
      }
    }
    const others = [...assignees, ...followers]
      .map((p) => p.globalId)
      .filter((g) => g !== me.globalId);
    const using = new Set(
      (await this.assignable({ globalIds: others })).globalIds,
    );
    const notUsing = others.filter((g) => !using.has(g));
    if (notUsing.length) {
      throw new UnprocessableEntityException({
        message: 'Có người chưa dùng Salo2 nên chưa giao việc được',
        notUsingSalo2: notUsing,
      });
    }

    const task = await this.prisma.$transaction(async (tx) => {
      const created = await tx.salo2Task.create({
        data: {
          conversationKey: dto.conversationKey,
          conversationName: dto.conversationName?.trim() || null,
          isGroup: dto.isGroup ?? dto.conversationKey.startsWith('g:'),
          sourceMsgId: dto.sourceMsgId ?? null,
          sourceMsgTs: dto.sourceMsgTs ? new Date(dto.sourceMsgTs) : null,
          title: dto.title.trim(),
          content: dto.content?.trim() || null,
          attachments: dto.attachments?.length
            ? (dto.attachments as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
          giverGlobalId: me.globalId,
          giverName: dto.giverName?.trim() || null,
          giverUserId: me.userId,
          deadline,
          createdAt: now,
          members: {
            create: [
              ...assignees.map((p) => ({ ...p, role: 'assignee' })),
              ...followers.map((p) => ({ ...p, role: 'follower' })),
            ],
          },
        },
        include: TASK_INCLUDE,
      });
      await tx.salo2TaskEvent.create({
        data: {
          taskId: created.id,
          kind: 'give',
          actorGlobalId: me.globalId,
          actorName: created.giverName,
          createdAt: now,
        },
      });
      return created;
    });
    await this.notify(task, 'give');
    return this.toDto(task, me, now);
  }

  async done(me: TaskViewer, id: number, actorName?: string, now = new Date()) {
    const t = await this.loadInvolved(me, id);
    this.requireRole(
      t,
      me,
      ['giver', 'assignee'],
      'Chỉ người giao hoặc người làm được đánh dấu hoàn thành',
    );
    if (t.doneAt) return this.toDto(t, me, now);
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.salo2Task.update({
        where: { id },
        data: { doneAt: now, doneByGlobalId: me.globalId },
        include: TASK_INCLUDE,
      });
      await tx.salo2TaskEvent.create({
        data: this.eventData(id, 'done', me, actorName, null, now),
      });
      return u;
    });
    await this.notify(updated, 'done');
    return this.toDto(updated, me, now);
  }

  async reopen(
    me: TaskViewer,
    id: number,
    actorName?: string,
    now = new Date(),
  ) {
    const t = await this.loadInvolved(me, id);
    this.requireRole(
      t,
      me,
      ['giver', 'assignee'],
      'Chỉ người giao hoặc người làm được mở lại việc',
    );
    if (!t.doneAt) return this.toDto(t, me, now);
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.salo2Task.update({
        where: { id },
        data: { doneAt: null, doneByGlobalId: null },
        include: TASK_INCLUDE,
      });
      await tx.salo2TaskEvent.create({
        data: this.eventData(id, 'reopen', me, actorName, null, now),
      });
      return u;
    });
    await this.notify(updated, 'reopen');
    return this.toDto(updated, me, now);
  }

  /** Cập nhật tiến độ (người làm / người giao). */
  async progress(
    me: TaskViewer,
    id: number,
    text: string,
    actorName?: string,
    now = new Date(),
  ) {
    const t = await this.loadInvolved(me, id);
    this.requireRole(
      t,
      me,
      ['giver', 'assignee'],
      'Chỉ người giao hoặc người làm được cập nhật tiến độ',
    );
    await this.prisma.$transaction([
      this.prisma.salo2TaskEvent.create({
        data: this.eventData(
          id,
          'update',
          me,
          actorName,
          { text: text.trim() },
          now,
        ),
      }),
      this.prisma.salo2Task.update({ where: { id }, data: { updatedAt: now } }),
    ]);
    await this.notify(t, 'update');
    return this.get(me, id, now);
  }

  /** Nhắc người làm cập nhật (người giao / người theo dõi), việc chưa xong. */
  async remind(
    me: TaskViewer,
    id: number,
    note?: string,
    actorName?: string,
    now = new Date(),
  ) {
    const t = await this.loadInvolved(me, id);
    this.requireRole(
      t,
      me,
      ['giver', 'follower'],
      'Chỉ người giao hoặc người theo dõi được nhắc',
    );
    if (t.doneAt) throw new BadRequestException('Việc đã hoàn thành');
    const last = await this.prisma.salo2TaskEvent.findFirst({
      where: { taskId: id, kind: 'remind', actorGlobalId: me.globalId },
      orderBy: { id: 'desc' },
      select: { createdAt: true },
    });
    if (last && now.getTime() - last.createdAt.getTime() < 10 * 60_000) {
      throw new BadRequestException(
        'Bạn vừa nhắc việc này, thử lại sau 10 phút',
      );
    }
    await this.prisma.salo2TaskEvent.create({
      data: this.eventData(
        id,
        'remind',
        me,
        actorName,
        note?.trim() ? { note: note.trim() } : null,
        now,
      ),
    });
    await this.notify(t, 'remind');
    return this.get(me, id, now);
  }

  /** Xoá việc (chỉ người giao). */
  async remove(me: TaskViewer, id: number) {
    const t = await this.loadInvolved(me, id);
    this.requireRole(t, me, ['giver'], 'Chỉ người giao được xoá việc');
    await this.prisma.salo2Task.delete({ where: { id } });
    await this.notify(t, 'delete');
    return { id, deleted: true };
  }

  // ───────────────────────────── nhắc sắp đến hạn ─────────────────────────────

  /** Chạy mỗi phút: phát nhắc "sắp đến hạn" (24 giờ, 1 giờ) đúng 1 lần cho mỗi mốc. */
  async runDueReminders(now = new Date()) {
    const candidates = await this.prisma.salo2Task.findMany({
      where: {
        doneAt: null,
        due1hSentAt: null,
        deadline: { gt: now, lte: new Date(now.getTime() + 24 * HOUR) },
      },
      include: TASK_INCLUDE,
      take: 500,
    });
    let sent = 0;
    for (const t of candidates) {
      const mark = dueMarkToSend(t, now);
      if (!mark) continue;
      const field = mark === 'due_1h' ? 'due1hSentAt' : 'due24hSentAt';
      // Đánh dấu có điều kiện: nhiều máy chủ cùng chạy cũng chỉ phát 1 lần.
      const claimed = await this.prisma.salo2Task.updateMany({
        where: { id: t.id, [field]: null, doneAt: null },
        data: { [field]: now },
      });
      if (claimed.count === 0) continue;
      await this.prisma.salo2TaskEvent.create({
        data: {
          taskId: t.id,
          kind: mark,
          detail: {
            deadline: t.deadline!.toISOString(),
            minutesLeft: Math.round(
              (t.deadline!.getTime() - now.getTime()) / 60_000,
            ),
          },
          createdAt: now,
        },
      });
      await this.notify(t, mark);
      sent++;
    }
    return { checked: candidates.length, sent };
  }

  // ───────────────────────────── nội bộ ─────────────────────────────

  private involvedTasks(me: TaskViewer, conversationKey?: string) {
    return this.prisma.salo2Task.findMany({
      where: {
        ...(conversationKey ? { conversationKey } : {}),
        OR: [
          { giverGlobalId: me.globalId },
          { members: { some: { globalId: me.globalId } } },
        ],
      },
      include: TASK_INCLUDE,
    });
  }

  /** Việc người gọi có liên quan; người khác nhận 404 (không lộ là việc có tồn tại). */
  private async loadInvolved(me: TaskViewer, id: number): Promise<TaskRow> {
    const t = await this.prisma.salo2Task.findUnique({
      where: { id },
      include: TASK_INCLUDE,
    });
    if (!t || rolesOf(t, me).length === 0) {
      throw new NotFoundException('Không tìm thấy công việc');
    }
    return t;
  }

  private requireRole(
    t: TaskRow,
    me: TaskViewer,
    allowed: ('giver' | TaskRole)[],
    message: string,
  ) {
    if (!rolesOf(t, me).some((r) => allowed.includes(r))) {
      throw new ForbiddenException(message);
    }
  }

  private eventData(
    taskId: number,
    kind: EventKind,
    me: TaskViewer,
    actorName: string | undefined,
    detail: Record<string, unknown> | null,
    now: Date,
  ): Prisma.Salo2TaskEventUncheckedCreateInput {
    return {
      taskId,
      kind,
      actorGlobalId: me.globalId,
      actorName: actorName?.trim() || null,
      detail: detail ? (detail as Prisma.InputJsonValue) : Prisma.DbNull,
      createdAt: now,
    };
  }

  /** Báo realtime tới mọi máy POS/Salo2 của người liên quan (kể cả người vừa thao tác — máy khác của họ). */
  private async notify(t: TaskRow, kind: EventKind | 'delete') {
    try {
      const globalIds = [t.giverGlobalId, ...t.members.map((m) => m.globalId)];
      const links = await this.prisma.saloLink.findMany({
        where: { zaloGlobalId: { in: globalIds } },
        select: { userId: true },
        distinct: ['userId'],
      });
      this.realtime.emitToUsers(
        [t.giverUserId, ...links.map((l) => l.userId)],
        TASK_CHANGED_EVENT,
        {
          taskId: t.id,
          conversationKey: t.conversationKey,
          kind,
          at: Date.now(),
        },
      );
    } catch (error) {
      this.logger.warn(
        `notify task ${t.id} lỗi: ${(error as Error)?.message ?? error}`,
      );
    }
  }

  private toDto(t: TaskRow, me: TaskViewer, now: Date) {
    const people = (role: TaskRole): Person[] =>
      t.members
        .filter((m) => m.role === role)
        .map((m) => ({ globalId: m.globalId, name: m.name }));
    const status: TaskStatus = taskStatus(t, now);
    return {
      id: t.id,
      conversationKey: t.conversationKey,
      conversationName: t.conversationName,
      isGroup: t.isGroup,
      sourceMsgId: t.sourceMsgId,
      sourceMsgTs: t.sourceMsgTs,
      title: t.title,
      content: t.content,
      attachments: t.attachments ?? [],
      giver: { globalId: t.giverGlobalId, name: t.giverName },
      assignees: people('assignee'),
      followers: people('follower'),
      deadline: t.deadline,
      doneAt: t.doneAt,
      doneBy: t.doneByGlobalId,
      status,
      myRoles: rolesOf(t, me),
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    };
  }
}

// ───────────────────────────── hàm phụ ─────────────────────────────

function rolesOf(t: TaskRow, me: TaskViewer): ('giver' | TaskRole)[] {
  const roles: ('giver' | TaskRole)[] = [];
  if (t.giverGlobalId === me.globalId) roles.push('giver');
  for (const m of t.members) {
    if (m.globalId === me.globalId) roles.push(m.role as TaskRole);
  }
  return roles;
}

function isRole(t: TaskRow, me: TaskViewer, role: TaskRole) {
  return t.members.some((m) => m.globalId === me.globalId && m.role === role);
}

function inTab(t: TaskRow, me: TaskViewer, tab: Tab) {
  switch (tab) {
    case 'giao':
      return t.giverGlobalId === me.globalId;
    case 'can':
      return isRole(t, me, 'assignee');
    case 'theo':
      return isRole(t, me, 'follower');
    default:
      return true;
  }
}

/** Bỏ trùng; người làm thắng người theo dõi; người giao không cần tự theo dõi. */
export function normalizeMembers(
  assignees: TaskPersonDto[],
  followers: TaskPersonDto[],
  giverGlobalId: string,
) {
  const clean = (p: TaskPersonDto): Person => ({
    globalId: p.globalId,
    name: p.name?.trim() || null,
  });
  const a = uniquePeople(assignees.map(clean));
  const taken = new Set(a.map((p) => p.globalId));
  const f = uniquePeople(followers.map(clean)).filter(
    (p) => !taken.has(p.globalId) && p.globalId !== giverGlobalId,
  );
  return { assignees: a, followers: f };
}

function uniquePeople(list: Person[]): Person[] {
  const seen = new Map<string, Person>();
  for (const p of list) {
    const prev = seen.get(p.globalId);
    if (!prev || (!prev.name && p.name)) seen.set(p.globalId, p);
  }
  return [...seen.values()];
}

function eventDto(e: EventRow) {
  return {
    id: e.id,
    taskId: e.taskId,
    kind: e.kind,
    actor: e.actorGlobalId
      ? { globalId: e.actorGlobalId, name: e.actorName }
      : null,
    detail: e.detail,
    createdAt: e.createdAt,
  };
}
