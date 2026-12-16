import {
  compareTasks,
  directConversationKey,
  directParticipants,
  dueMarkToSend,
  dueMatches,
  foldVi,
  matchesQuery,
  periodStart,
  taskStatus,
  vnStartOfDay,
} from './salo2-tasks.util';

// 16/12/2026 14:00 giờ Việt Nam
const NOW = new Date('2026-12-16T07:00:00Z');
const vn = (s: string) => new Date(`${s}+07:00`);
const task = (
  o: Partial<{
    id: number;
    deadline: Date | null;
    doneAt: Date | null;
    createdAt: Date;
  }> = {},
) => ({
  id: 1,
  deadline: null,
  doneAt: null,
  createdAt: vn('2026-12-15T09:00:00'),
  ...o,
});

describe('salo2-tasks.util', () => {
  it('khoá hội thoại 1-1 không phụ thuộc thứ tự', () => {
    expect(directConversationKey('bbbbbbbbbb', 'aaaaaaaaaa')).toBe(
      'u:aaaaaaaaaa:bbbbbbbbbb',
    );
    expect(directParticipants('u:aaaaaaaaaa:bbbbbbbbbb')).toEqual([
      'aaaaaaaaaa',
      'bbbbbbbbbb',
    ]);
    expect(directParticipants('g:123')).toEqual([]);
  });

  it('trạng thái: đang làm / quá hạn / đã xong', () => {
    expect(taskStatus(task(), NOW)).toBe('doing');
    expect(taskStatus(task({ deadline: vn('2026-12-16T13:59:00') }), NOW)).toBe(
      'overdue',
    );
    expect(
      taskStatus(
        task({ deadline: vn('2026-12-16T13:00:00'), doneAt: NOW }),
        NOW,
      ),
    ).toBe('done');
  });

  it('0h ngày Việt Nam, kể cả lúc UTC còn là hôm trước', () => {
    expect(new Date(vnStartOfDay(NOW)).toISOString()).toBe(
      '2026-12-15T17:00:00.000Z',
    );
    // 16/12 06:00 VN = 15/12 23:00 UTC
    expect(
      new Date(vnStartOfDay(new Date('2026-12-15T23:00:00Z'))).toISOString(),
    ).toBe('2026-12-15T17:00:00.000Z');
  });

  it('lọc thời hạn theo ngày Việt Nam', () => {
    const today = task({ deadline: vn('2026-12-16T23:30:00') });
    const tomorrow = task({ deadline: vn('2026-12-17T00:10:00') });
    const in6days = task({ deadline: vn('2026-12-22T10:00:00') });
    const in8days = task({ deadline: vn('2026-12-24T10:00:00') });
    const past = task({ deadline: vn('2026-12-16T08:00:00') });
    const none = task();
    expect(dueMatches(today, 'today', NOW)).toBe(true);
    expect(dueMatches(tomorrow, 'today', NOW)).toBe(false);
    expect(dueMatches(tomorrow, 'tomorrow', NOW)).toBe(true);
    expect(dueMatches(in6days, 'week', NOW)).toBe(true);
    expect(dueMatches(in8days, 'week', NOW)).toBe(false);
    expect(dueMatches(past, 'over', NOW)).toBe(true);
    expect(dueMatches({ ...past, doneAt: NOW }, 'over', NOW)).toBe(false);
    expect(dueMatches(none, 'none', NOW)).toBe(true);
    expect(dueMatches(today, 'none', NOW)).toBe(false);
    expect(dueMatches(none, 'all', NOW)).toBe(true);
    // khoảng ngày gồm cả 2 đầu
    const range = { from: '2026-12-17', to: '2026-12-22' };
    expect(dueMatches(tomorrow, 'range', NOW, range)).toBe(true);
    expect(dueMatches(in6days, 'range', NOW, range)).toBe(true);
    expect(dueMatches(today, 'range', NOW, range)).toBe(false);
    expect(dueMatches(in8days, 'range', NOW, range)).toBe(false);
  });

  it('sắp xếp ưu tiên: quá hạn → hạn gần → không hạn → đã xong', () => {
    const rows = [
      task({ id: 1, doneAt: vn('2026-12-16T10:00:00') }),
      task({ id: 2 }),
      task({ id: 3, deadline: vn('2026-12-20T10:00:00') }),
      task({ id: 4, deadline: vn('2026-12-16T09:00:00') }),
      task({ id: 5, deadline: vn('2026-12-17T10:00:00') }),
    ];
    expect([...rows].sort(compareTasks('smart', NOW)).map((t) => t.id)).toEqual(
      [4, 5, 3, 2, 1],
    );
    expect(
      [...rows].sort(compareTasks('dueAsc', NOW)).map((t) => t.id),
    ).toEqual([4, 5, 3, 2, 1]);
    expect(
      [...rows].sort(compareTasks('dueDesc', NOW)).map((t) => t.id),
    ).toEqual([3, 5, 4, 2, 1]);
  });

  it('sắp xếp mới giao trước', () => {
    const a = task({ id: 1, createdAt: vn('2026-12-10T10:00:00') });
    const b = task({ id: 2, createdAt: vn('2026-12-12T10:00:00') });
    expect([a, b].sort(compareTasks('newest', NOW)).map((t) => t.id)).toEqual([
      2, 1,
    ]);
  });

  it('tìm không dấu', () => {
    expect(foldVi('  Giao  HÀNG Đà Nẵng ')).toBe('giao hang da nang');
    expect(matchesQuery(['Kiểm kho', 'Giao hàng gấp'], 'giao hang')).toBe(true);
    expect(matchesQuery(['Kiểm kho', null], 'giao')).toBe(false);
    expect(matchesQuery(['x'], '   ')).toBe(true);
  });

  it('khoảng thống kê 7 ngày tính cả hôm nay', () => {
    expect(new Date(periodStart('7', NOW)!).toISOString()).toBe(
      '2026-12-09T17:00:00.000Z',
    );
    expect(periodStart('all', NOW)).toBeNull();
  });

  describe('nhắc sắp đến hạn', () => {
    const base = { due24hSentAt: null, due1hSentAt: null };
    it('mốc 24 giờ rồi 1 giờ, mỗi mốc 1 lần', () => {
      const t = { ...task({ deadline: vn('2026-12-17T12:00:00') }), ...base };
      expect(dueMarkToSend(t, NOW)).toBe('due_24h');
      expect(dueMarkToSend({ ...t, due24hSentAt: NOW }, NOW)).toBeNull();
      const near = new Date(t.deadline!.getTime() - 50 * 60_000);
      expect(dueMarkToSend({ ...t, due24hSentAt: NOW }, near)).toBe('due_1h');
      expect(
        dueMarkToSend({ ...t, due24hSentAt: NOW, due1hSentAt: near }, near),
      ).toBeNull();
    });
    it('giao sát hạn thì không nhắc mốc xa hơn thời gian còn lại', () => {
      const t = {
        ...task({
          createdAt: vn('2026-12-16T13:00:00'),
          deadline: vn('2026-12-16T17:00:00'),
        }),
        ...base,
      };
      expect(dueMarkToSend(t, NOW)).toBeNull();
      expect(dueMarkToSend(t, vn('2026-12-16T16:10:00'))).toBe('due_1h');
    });
    it('không nhắc việc đã xong, không hạn hoặc đã quá hạn', () => {
      const t = { ...task({ deadline: vn('2026-12-16T14:30:00') }), ...base };
      expect(dueMarkToSend({ ...t, doneAt: NOW }, NOW)).toBeNull();
      expect(dueMarkToSend({ ...task(), ...base }, NOW)).toBeNull();
      expect(dueMarkToSend(t, vn('2026-12-16T15:00:00'))).toBeNull();
    });
    it('bỏ lỡ mốc 24 giờ (máy chủ tắt) thì vẫn nhắc mốc 1 giờ', () => {
      const t = { ...task({ deadline: vn('2026-12-16T14:40:00') }), ...base };
      expect(dueMarkToSend(t, NOW)).toBe('due_1h');
    });
  });
});
