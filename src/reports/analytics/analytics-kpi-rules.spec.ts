import {
  KPI_RULES_OFF,
  KpiRule,
  KpiRuleSet,
  KpiUnit,
  cleanTexts,
  hasCustomerCond,
  isEmptyRule,
  kpiLockBlocker,
  kpiOwnerCtes,
  kpiRulesApply,
  kpiRulesOn,
  kpiTargetCodes,
  kpiTargetCond,
  nameRegex,
} from './analytics-kpi-rules';
import { Prisma } from '@prisma/client';

const rule = (r: Partial<KpiRule> = {}): KpiRule => ({
  id: 1,
  sellerIds: [],
  salePicIds: [],
  customerGroupIds: [],
  groupNameContains: [],
  nameContains: [],
  validFrom: null,
  validTo: null,
  isActive: true,
  ...r,
});
const unit = (u: Partial<KpiUnit> = {}): KpiUnit => ({
  id: 1,
  priority: 1,
  name: 'A',
  userId: 1,
  code: 'a',
  teamId: 1,
  teamName: 'T',
  isActive: true,
  rules: [rule({ salePicIds: [1] })],
  ...u,
});
const set = (units: KpiUnit[], o: Partial<KpiRuleSet> = {}): KpiRuleSet => ({
  ...KPI_RULES_OFF,
  units,
  ...o,
});
/** Regex Postgres → JS để thử khớp tên ([:alnum:] → chữ, số Unicode). */
const js = (list: string[]) =>
  new RegExp(nameRegex(list)!.replace(/\[:alnum:\]/g, '\\p{L}\\p{N}'), 'iu');

describe('nameRegex: khớp nguyên cụm', () => {
  const a2 = js(['A2']);
  it.each(['A2', 'Đại lý A2 Hà Nội', 'A2 - Trà sữa', 'Trà sữa (A2)', 'x a2'])(
    'khớp %s',
    (s) => expect(a2.test(s)).toBe(true),
  );
  it.each(['A20', 'BA2 Coffee', 'ĐA2', 'A2Đ', 'Đại lý A21', ''])(
    'không khớp %s',
    (s) => expect(a2.test(s)).toBe(false),
  );
  it('ký tự đặc biệt được hiểu theo nghĩa đen', () => {
    const r = js(['A.2 (HN)']);
    expect(r.test('KH A.2 (HN) x')).toBe(true);
    expect(r.test('KH Ax2 (HN)')).toBe(false);
  });
  it('khớp một trong nhiều chuỗi; nhiều khoảng trắng vẫn khớp', () => {
    const r = js(['trà  sữa', 'A2']);
    expect(r.test('Quán Trà   Sữa')).toBe(true);
    expect(r.test('Quán A2')).toBe(true);
    expect(r.test('Quán khác')).toBe(false);
  });
  it('không có chuỗi → null', () => {
    expect(nameRegex([])).toBeNull();
    expect(nameRegex(['  '])).toBeNull();
    expect(nameRegex(undefined)).toBeNull();
  });
  it('cleanTexts bỏ trùng hoa thường và chuẩn hoá dấu', () => {
    expect(cleanTexts([' A2 ', 'a2', '', 'Trà'.normalize('NFD')])).toEqual([
      'A2',
      'Trà',
    ]);
  });
});

describe('điều kiện rỗng', () => {
  it('không có ô nào → rỗng (không được khớp mọi hoá đơn)', () => {
    expect(isEmptyRule(rule())).toBe(true);
    expect(isEmptyRule(rule({ nameContains: [' '] }))).toBe(true);
    expect(isEmptyRule(rule({ sellerIds: [1] }))).toBe(false);
    expect(hasCustomerCond(rule({ sellerIds: [1] }))).toBe(false);
    expect(hasCustomerCond(rule({ groupNameContains: ['Setup'] }))).toBe(true);
  });
  it('điều kiện rỗng / đã tắt / của dòng đã tắt không vào bộ dò', () => {
    const json = (s: KpiRuleSet) =>
      kpiOwnerCtes(s)
        .values.filter(
          (v): v is string => typeof v === 'string' && v.startsWith('['),
        )
        .map((v) => JSON.parse(v) as { id: number }[])[1];
    const s = set([
      unit({
        rules: [
          rule({ id: 1 }),
          rule({ id: 2, sellerIds: [5] }),
          rule({ id: 3, sellerIds: [5], isActive: false }),
        ],
      }),
      unit({
        id: 2,
        isActive: false,
        rules: [rule({ id: 4, sellerIds: [6] })],
      }),
    ]);
    expect(json(s).map((r) => r.id)).toEqual([2]);
  });
});

describe('bật / tắt cách tính mới', () => {
  it('chưa có quy tắc → chạy cách cũ', () => {
    expect(kpiRulesOn(KPI_RULES_OFF)).toBe(false);
    expect(kpiRulesOn(set([unit({ rules: [] })]))).toBe(false);
    expect(kpiRulesOn(set([unit({ isActive: false })]))).toBe(false);
  });
  it('có quy tắc hoặc đã chốt tháng → cách mới, chỉ từ 01/11/2026', () => {
    expect(kpiRulesOn(set([unit()]))).toBe(true);
    const locked = set([unit({ isActive: false })], {
      lockedSql: Prisma.sql`SELECT 1`,
    });
    expect(kpiRulesOn(locked)).toBe(true);
    expect(kpiRulesApply(set([unit()]), '2026-10-31')).toBe(false);
    expect(kpiRulesApply(set([unit()]), '2026-11-01')).toBe(true);
  });
});

describe('chỉ tiêu được cộng', () => {
  const s = set(
    [unit(), unit({ id: 2, userId: 2, code: 'B', isActive: false })],
    { lockedUnits: [{ unitId: 2, year: 2026, month: 11 }] },
  );
  it('trước 11/2026 lấy mọi chỉ tiêu', () => {
    expect(kpiTargetCodes(s, 2026, 10)).toBeNull();
    expect(kpiTargetCodes(KPI_RULES_OFF, 2026, 11)).toBeNull();
  });
  it('từ 11/2026 chỉ dòng KPI đang bật, cộng dòng đã chốt của đúng tháng đó', () => {
    expect([...kpiTargetCodes(s, 2026, 11)!]).toEqual(['a', 'b']);
    expect([...kpiTargetCodes(s, 2026, 12)!]).toEqual(['a']);
    expect(kpiTargetCond(s).values).toEqual([202611, ['a'], ['202611|b']]);
    expect(kpiTargetCond(KPI_RULES_OFF).sql).toBe('true');
  });
});

describe('khi nào chốt được tháng', () => {
  const on = set([unit()]);
  it.each([
    [2026, 11, '2026-11-01', '01/12/2026'],
    [2026, 11, '2026-11-30', '01/12/2026'],
    [2026, 12, '2026-12-31', '01/01/2027'],
    [2027, 2, '2027-02-28', '01/03/2027'],
    [2028, 2, '2028-02-29', '01/03/2028'],
    [2027, 11, '2026-12-05', '01/12/2027'],
  ])('tháng %i-%i ngày %s: chưa kết thúc', (y, m, today, next) =>
    expect(kpiLockBlocker(y, m, today, on)).toBe(
      `Tháng ${m}/${y} chưa kết thúc, chốt được từ ngày ${next}`,
    ),
  );
  it.each([
    [2026, 11, '2026-12-01'],
    [2026, 12, '2027-01-01'],
    [2028, 2, '2028-03-01'],
    [2026, 11, '2027-06-15'],
  ])('tháng %i-%i ngày %s: chốt được', (y, m, today) =>
    expect(kpiLockBlocker(y, m, today, on)).toBeNull(),
  );
  it('hết tháng nhưng không có quy tắc đang bật → chưa chốt được', () => {
    const no = 'Chưa khai quy tắc tính KPI';
    const day = '2026-12-01';
    const off = unit({ rules: [rule({ sellerIds: [1], isActive: false })] });
    expect(kpiLockBlocker(2026, 11, day, KPI_RULES_OFF)).toBe(no);
    expect(kpiLockBlocker(2026, 11, day, set([off]))).toBe(no);
    expect(
      kpiLockBlocker(2026, 11, day, set([unit({ isActive: false })])),
    ).toBe(no);
    // Đã chốt tháng khác không thay cho việc khai quy tắc.
    const locked = set([], { lockedSql: Prisma.sql`SELECT 1` });
    expect(kpiLockBlocker(2026, 11, day, locked)).toBe(no);
  });
});

describe('bản chốt tháng', () => {
  const s = set([unit()], {
    lockedSql: Prisma.sql`SELECT * FROM chot`,
  });
  it('hoá đơn đã chốt lấy dòng đã lưu, kể cả trống', () => {
    expect(kpiOwnerCtes(s).sql).toContain(
      'CASE WHEN l.invoice_id IS NOT NULL THEN l.unit_id ELSE b.unit_id END',
    );
  });
  it('kiểm tra quy tắc bỏ qua bản chốt', () => {
    expect(kpiOwnerCtes(s, {}, { ignoreLocks: true }).sql).not.toContain(
      'chot',
    );
  });
  it('không dò hoá đơn trước 01/11/2026', () => {
    const v = kpiOwnerCtes(s, { from: '2026-01-01', to: '2026-11-30' }).values;
    expect(v).toContain('2026-11-01');
    expect(v).not.toContain('2026-01-01');
  });
});
