/** Salo2 — Giao việc: hàm thuần (trạng thái, lọc thời hạn theo giờ Việt Nam, sắp xếp, tìm không dấu). */

export const TASK_ROLES = ['assignee', 'follower'] as const;
export type TaskRole = (typeof TASK_ROLES)[number];

export const EVENT_KINDS = [
  'give',
  'update',
  'remind',
  'done',
  'reopen',
  'due_24h',
  'due_1h',
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export type TaskStatus = 'doing' | 'overdue' | 'done';

export const TABS = ['all', 'giao', 'can', 'theo'] as const;
export type Tab = (typeof TABS)[number];

export const DUE_FILTERS = [
  'all',
  'today',
  'tomorrow',
  'week',
  'over',
  'none',
  'range',
] as const;
export type DueFilter = (typeof DUE_FILTERS)[number];

export const SORTS = ['smart', 'dueAsc', 'dueDesc', 'newest'] as const;
export type Sort = (typeof SORTS)[number];

/** Mã chung Zalo (globalId). */
export const GLOBAL_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** Nhóm: `g:<groupId>`; 1-1: `u:<globalId>:<globalId>` (2 mã sắp xếp tăng dần). */
export const CONVERSATION_KEY_RE =
  /^(g:\d{1,40}|u:[A-Za-z0-9_-]{8,64}:[A-Za-z0-9_-]{8,64})$/;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Việt Nam: UTC+7, không đổi giờ. */
const VN_OFFSET = 7 * HOUR;

/** Khoá hội thoại 1-1 từ 2 globalId (thứ tự không quan trọng). */
export function directConversationKey(a: string, b: string): string {
  const [x, y] = [a, b].sort();
  return `u:${x}:${y}`;
}

/** Các globalId nằm trong khoá 1-1 (nhóm: rỗng). */
export function directParticipants(key: string): string[] {
  if (!key.startsWith('u:')) return [];
  return key.slice(2).split(':');
}

export type TaskLike = {
  deadline: Date | null;
  doneAt: Date | null;
  createdAt: Date;
};

export function taskStatus(t: TaskLike, now: Date): TaskStatus {
  if (t.doneAt) return 'done';
  if (t.deadline && t.deadline.getTime() < now.getTime()) return 'overdue';
  return 'doing';
}

/** 0h ngày hôm nay theo giờ Việt Nam (dưới dạng thời điểm UTC). */
export function vnStartOfDay(now: Date): number {
  const local = now.getTime() + VN_OFFSET;
  return local - (local % DAY) - VN_OFFSET;
}

/** `YYYY-MM-DD` (ngày Việt Nam) → 0h ngày đó. */
export function vnDateStart(ymd: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return Number.isNaN(t) ? null : t - VN_OFFSET;
}

export function dueMatches(
  t: TaskLike,
  filter: DueFilter,
  now: Date,
  range?: { from?: string; to?: string },
): boolean {
  if (filter === 'all') return true;
  const d = t.deadline?.getTime() ?? null;
  if (filter === 'none') return d == null;
  if (d == null) return false;
  const today = vnStartOfDay(now);
  switch (filter) {
    case 'today':
      return d >= today && d < today + DAY;
    case 'tomorrow':
      return d >= today + DAY && d < today + 2 * DAY;
    case 'week':
      return d >= today && d < today + 7 * DAY;
    case 'over':
      return !t.doneAt && d < now.getTime();
    case 'range': {
      const from = range?.from ? vnDateStart(range.from) : null;
      const to = range?.to ? vnDateStart(range.to) : null;
      if (from != null && d < from) return false;
      if (to != null && d >= to + DAY) return false;
      return true;
    }
    default:
      return true;
  }
}

const cmpNullsLast = (a: number | null, b: number | null, dir: 1 | -1) => {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return (a - b) * dir;
};

/**
 * - smart: chưa xong trước (quá hạn → hạn gần → không hạn, cùng hạn thì mới giao trước), rồi việc đã xong (mới xong trước).
 * - dueAsc / dueDesc: theo thời hạn, việc không hạn cuối cùng.
 * - newest: mới giao trước.
 */
export function compareTasks(sort: Sort, now: Date) {
  return (a: TaskLike & { id: number }, b: TaskLike & { id: number }) => {
    const created =
      b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id;
    const da = a.deadline?.getTime() ?? null;
    const db = b.deadline?.getTime() ?? null;
    switch (sort) {
      case 'dueAsc':
        return cmpNullsLast(da, db, 1) || created;
      case 'dueDesc':
        return cmpNullsLast(da, db, -1) || created;
      case 'newest':
        return created;
      case 'smart':
      default: {
        const rank = (t: TaskLike) => {
          const s = taskStatus(t, now);
          return s === 'overdue' ? 0 : s === 'doing' ? 1 : 2;
        };
        const r = rank(a) - rank(b);
        if (r) return r;
        if (a.doneAt && b.doneAt)
          return b.doneAt.getTime() - a.doneAt.getTime() || created;
        return cmpNullsLast(da, db, 1) || created;
      }
    }
  };
}

/** Bỏ dấu tiếng Việt + chữ thường để tìm "giao hang" khớp "Giao hàng". */
export function foldVi(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchesQuery(
  haystack: (string | null | undefined)[],
  q: string,
) {
  const needle = foldVi(q);
  if (!needle) return true;
  return foldVi(haystack.filter(Boolean).join(' ')).includes(needle);
}

/** Khoảng thống kê theo ngày tạo: 7 / 30 ngày gần nhất hoặc tất cả. */
export function periodStart(
  period: '7' | '30' | 'all',
  now: Date,
): number | null {
  if (period === 'all') return null;
  return vnStartOfDay(now) - (Number(period) - 1) * DAY;
}

export type DueMark = 'due_24h' | 'due_1h';

/**
 * Mốc nhắc tự động cần phát lúc `now` (null nếu không có): chỉ khi việc chưa xong, còn hạn, đã chạm mốc, chưa phát,
 * và lúc giao việc còn xa hơn mốc đó (giao việc hạn 3 giờ nữa thì không nhắc "còn 24 giờ").
 */
export function dueMarkToSend(
  t: TaskLike & { due24hSentAt: Date | null; due1hSentAt: Date | null },
  now: Date,
): DueMark | null {
  if (t.doneAt || !t.deadline) return null;
  const d = t.deadline.getTime();
  const n = now.getTime();
  if (n >= d) return null;
  const lead = d - t.createdAt.getTime();
  if (!t.due1hSentAt && d - n <= HOUR && lead > HOUR) return 'due_1h';
  if (
    !t.due24hSentAt &&
    !t.due1hSentAt &&
    d - n <= DAY &&
    d - n > HOUR &&
    lead > DAY
  )
    return 'due_24h';
  return null;
}
