import { Prisma } from '@prisma/client';
import {
  normalizeLabel,
  readPaymentVoucherDetails,
} from '../../approval-lifecycle/approval-lifecycle.constants';
import { parseForm } from '../../approval-lifecycle/lark-approval-mirror.service';
import type { AnalyticsPrismaService } from './analytics-prisma.service';
import type { KRange } from './analytics-kinh-doanh.service';
import type { IsoDate } from './analytics-period';

// ═════════════════════════════════════════════════════════════════════════════
// Chi phí hoạt động cho Lãi thuần (BC Định Kì › Tài chính). Hai nguồn, không trùng nhau:
//   1. Phiếu CHI nội bộ đã duyệt (internal_finance_entries) — kho, cước gửi hàng, xe cộ, đơn
//      Lark chi tiền mặt quỹ, phiếu nhập tay. Ngày = occurredAt (ngày chi tiền).
//   2. Đơn Lark PHIẾU CHI đã duyệt mà POS không ghi phiếu: đơn ngoài phạm vi (chuyển khoản
//      công ty, quỹ văn phòng…) lấy cả số tiền; đơn trong phạm vi chỉ lấy phần chuyển khoản
//      (amount − cash_amount) vì phần tiền mặt đã thành phiếu nội bộ. Ngày = occurred_at.
//   3. Hàng ra khỏi kho không bán (theo giá vốn đã lưu trên phiếu): phiếu hủy hoàn thành
//      ("Hàng hủy", ngày hủy) và xuất dùng nội bộ hoàn thành theo mục đích (ngày xuất), trừ
//      phần đã nhập lại kho (ngày nhận lại).
// Khoản mục → nhóm: luật mặc định bên dưới, ghi đè ở Phân tích › Cấu hình (bảng
// analytics_management_exclusions, kind = 'expense_group', code = khoản mục, note = nhóm).
// ═════════════════════════════════════════════════════════════════════════════

/** Ngày lên POS: trước ngày này chưa có giá vốn lúc bán và sổ chi phí đầy đủ. */
export const POS_GO_LIVE: IsoDate = '2026-05-30';

export const EXPENSE_GROUP_KIND = 'expense_group';

export const EXPENSE_GROUPS = [
  { key: 'discount', label: 'Chiết khấu KH trả sau' },
  { key: 'import', label: 'Chi phí nhập hàng' },
  { key: 'selling', label: 'Chi phí bán hàng' },
  { key: 'staff', label: 'Chi phí nhân sự' },
  { key: 'admin', label: 'Chi phí quản lý' },
  { key: 'writeoff', label: 'Hàng hủy' },
  { key: 'excluded', label: 'Không tính vào lãi lỗ' },
] as const;
export type ExpenseGroup = (typeof EXPENSE_GROUPS)[number]['key'];
/** Nhóm của khoản mục chưa khớp luật nào và chưa được xếp ở Cấu hình. */
export type ExpenseGroupOrUnmapped = ExpenseGroup | 'unmapped';
export const EXPENSE_GROUP_KEYS: string[] = EXPENSE_GROUPS.map((g) => g.key);

/**
 * Luật mặc định theo chữ của khoản mục (đã bỏ dấu, chữ thường — normalizeLabel). Xét theo thứ
 * tự, luật đầu tiên khớp thắng: "Thưởng kinh doanh" vào bán hàng trước luật "thưởng" của nhân sự.
 */
const DEFAULT_RULES: { group: ExpenseGroup; pattern: RegExp }[] = [
  { group: 'writeoff', pattern: /^hang huy$/ },
  // Tiền đã chi nhưng đã tính ở chỗ khác / tháng khác: trả NCC (giá vốn tính lúc bán), tài sản
  // cố định (khấu hao), tạm ứng (tính lúc hoàn ứng), hoàn tiền khách (đã trừ qua phiếu trả hàng).
  {
    group: 'excluded',
    pattern:
      /^chi phi mua hang$|thanh toan (cong no )?ncc|thanh toan mua hang|tscd|tai san co dinh|tam ung|hoan tien khach/,
  },
  { group: 'discount', pattern: /chiet khau/ },
  {
    group: 'import',
    pattern:
      /attp|to khai|dich thuat|kiem nghiem|boc xep|nhan cont|van chuyen hang ve|giai phong hang|tu cong bo|chuyen tien quoc te|thu mua/,
  },
  {
    group: 'selling',
    pattern:
      /xuat dung noi bo|cuoc gui hang|gui hang nhan hang|van chuyen ban hang|cuoc duong bo|chuyen phat nhanh don hang|book grab|khach le|bao bi|workshop|trien lam|hoi cho|tiep khach|phat trien thi truong|thuong kinh doanh|hang buc|hang hong|demo hang|xang xe|bao duong|oto xe may|chi phi ban hang/,
  },
  {
    group: 'staff',
    pattern:
      /luong|thuong|bao hiem xa hoi|bhxh|phuc loi|lien hoan|dao tao|cong tac|nha nghi|khach san|di lai|nhan su/,
  },
  {
    group: 'admin',
    pattern:
      /ccdc|thiet bi|van phong|sua chua|\bdien\b|nuoc|cuoc mang|thue kho|ve sinh|phap ly|phan mem|trang web|ten mien|chuyen phat nhanh tai lieu|chung tu|photo|in an|ngoai giao|chi phi ql|chi phi khac|^khac$|chi phi kho/,
  },
];

/** Tên hiển thị khi phiếu nội bộ không ghi khoản mục: theo loại phiếu. */
const CATEGORY_ITEM: Record<string, string> = {
  DELIVERY_FEE: 'Cước gửi hàng (không ghi khoản mục)',
  FUEL: 'Xăng xe (không ghi khoản mục)',
  VEHICLE_CARE: 'Sửa chữa, bảo dưỡng xe (không ghi khoản mục)',
  SALARY_ADVANCE: 'Tạm ứng lương',
};
const NO_ITEM = '(Không ghi khoản mục)';

/** Trạng thái phiếu nội bộ đã được duyệt chi (tính vào chi phí). */
const APPROVED_STATUSES = [
  'ACCOUNTANT_APPROVED',
  'MANAGER_APPROVED',
  'APPROVED',
  'POSTING',
  'POSTED',
];
/** Đang chờ duyệt — chỉ báo số phiếu / số tiền, chưa trừ vào lãi. */
const PENDING_STATUSES = [
  'PENDING_ACCOUNTANT',
  'PENDING_MANAGER',
  'READY_FOR_WEEKLY_APPROVAL',
  'IN_WEEKLY_APPROVAL',
];

export function defaultExpenseGroup(item: string): ExpenseGroup | null {
  const n = normalizeLabel(item);
  if (!n) return null;
  return DEFAULT_RULES.find((r) => r.pattern.test(n))?.group ?? null;
}

/** Ghi đè ở Cấu hình: khoản mục (đã chuẩn hoá) → nhóm. */
export async function loadExpenseOverrides(
  prisma: AnalyticsPrismaService,
): Promise<Map<string, ExpenseGroup>> {
  const rows = await prisma.$queryRaw<{ code: string; note: string | null }[]>`
    SELECT code, note FROM analytics_management_exclusions
    WHERE kind = ${EXPENSE_GROUP_KIND} AND is_active`;
  const map = new Map<string, ExpenseGroup>();
  for (const r of rows)
    if (r.note && EXPENSE_GROUP_KEYS.includes(r.note))
      map.set(normalizeLabel(r.code), r.note as ExpenseGroup);
  return map;
}

export function resolveExpenseGroup(
  item: string,
  overrides: Map<string, ExpenseGroup>,
): ExpenseGroupOrUnmapped {
  return (
    overrides.get(normalizeLabel(item)) ??
    defaultExpenseGroup(item) ??
    'unmapped'
  );
}

export interface ExpenseAgg {
  k: string;
  item: string;
  source: 'internal' | 'lark' | 'stock';
  n: number;
  amount: number;
}

const rangesValues = (ranges: KRange[]) =>
  Prisma.join(
    ranges.map(
      (r) => Prisma.sql`(${r.k}::text, ${r.from}::date, ${r.to}::date)`,
    ),
  );

/**
 * Chi phí theo (khoảng k, khoản mục, nguồn). Một phiếu thuộc nhiều khoảng (kỳ này + mốc xu
 * hướng) thì được cộng vào từng khoảng. Khoản mục gộp theo chữ đã chuẩn hoá, giữ cách viết
 * gặp đầu tiên để hiển thị.
 */
export async function expenseTotals(
  prisma: AnalyticsPrismaService,
  ranges: KRange[],
): Promise<ExpenseAgg[]> {
  if (!ranges.length) return [];
  const minFrom = ranges.reduce(
    (a, r) => (r.from < a ? r.from : a),
    ranges[0].from,
  );
  const maxTo = ranges.reduce((a, r) => (r.to > a ? r.to : a), ranges[0].to);
  const rr = Prisma.sql`(VALUES ${rangesValues(ranges)}) rr(k, f, t)`;
  const [internal, lark, stock] = await Promise.all([
    prisma.$queryRaw<
      {
        k: string;
        item: string | null;
        category: string;
        n: number;
        amount: number;
      }[]
    >`
      SELECT rr.k, NULLIF(TRIM(e."expenseItem"), '') AS item, e.category,
             COUNT(*)::int AS n, SUM(e.amount)::float8 AS amount
      FROM internal_finance_entries e
      JOIN ${rr} ON (e."occurredAt" + interval '7 hour')::date BETWEEN rr.f AND rr.t
      WHERE e.direction = 'EXPENSE'
        AND e.status IN (${Prisma.join(APPROVED_STATUSES)})
      GROUP BY 1, 2, 3`,
    prisma.$queryRaw<
      {
        d: Date;
        in_scope: boolean;
        amount: number;
        cash: number | null;
        form: string | null;
      }[]
    >`
      SELECT (l.occurred_at + interval '7 hour')::date AS d, l.in_scope,
             l.amount::float8 AS amount, l.cash_amount::float8 AS cash,
             l.detail_snapshot->>'form' AS form
      FROM lark_approval_instances l
      WHERE l.form_kind = 'PHIEU_CHI' AND l.status = 'APPROVED'
        AND l.suspect_duplicate_of_id IS NULL AND l.occurred_at IS NOT NULL
        AND (l.occurred_at + interval '7 hour')::date BETWEEN ${minFrom}::date AND ${maxTo}::date
        AND (NOT l.in_scope OR l.amount > COALESCE(l.cash_amount, 0))
        -- Đơn sửa chữa xe đã thành phiếu Chăm sóc xe ghi đủ tổng tiền (nguồn 1).
        AND NOT EXISTS (
          SELECT 1 FROM internal_finance_entries e
          WHERE e.id = l.entry_id AND e.category = 'VEHICLE_CARE')`,
    // Hàng hủy + xuất dùng nội bộ (giá vốn lưu trên phiếu), trừ phần xuất dùng đã nhập lại kho.
    prisma.$queryRaw<{ k: string; item: string; n: number; amount: number }[]>`
      SELECT rr.k, 'Hàng hủy' AS item, COUNT(*)::int AS n, SUM(d."totalValue")::float8 AS amount
      FROM destructions d
      JOIN ${rr} ON (d."destructionDate" + interval '7 hour')::date BETWEEN rr.f AND rr.t
      WHERE d.status = 2
      GROUP BY 1, 2
      UNION ALL
      SELECT rr.k, 'Xuất dùng nội bộ: ' || p.name, COUNT(*)::int, SUM(i."totalValue")::float8
      FROM internal_uses i
      JOIN internal_use_purposes p ON p.id = i."purposeId"
      JOIN ${rr} ON (i."transDate" + interval '7 hour')::date BETWEEN rr.f AND rr.t
      WHERE i.status = 2
      GROUP BY 1, 2
      UNION ALL
      SELECT rr.k, 'Xuất dùng nội bộ: ' || p.name, 0,
             -SUM(rd."confirmedQuantity" * dt.cost)::float8
      FROM internal_use_returns r
      JOIN internal_use_return_details rd ON rd."internalUseReturnId" = r.id
      JOIN internal_use_details dt ON dt.id = rd."internalUseDetailId"
      JOIN internal_uses i ON i.id = r."internalUseId"
      JOIN internal_use_purposes p ON p.id = i."purposeId"
      JOIN ${rr} ON (COALESCE(r."receivedAt", r."updatedAt") + interval '7 hour')::date BETWEEN rr.f AND rr.t
      WHERE r.status = 2
      GROUP BY 1, 2`,
  ]);

  const out = new Map<string, ExpenseAgg>();
  const display = new Map<string, string>();
  const add = (
    k: string,
    rawItem: string,
    source: ExpenseAgg['source'],
    n: number,
    amount: number,
  ) => {
    const norm = normalizeLabel(rawItem);
    if (!display.has(norm)) display.set(norm, rawItem);
    const key = `${k}\u0000${norm}\u0000${source}`;
    const cur = out.get(key);
    if (cur) {
      cur.n += n;
      cur.amount += amount;
    } else out.set(key, { k, item: display.get(norm)!, source, n, amount });
  };

  for (const r of internal)
    add(
      r.k,
      r.item ?? CATEGORY_ITEM[r.category] ?? NO_ITEM,
      'internal',
      r.n,
      Number(r.amount) || 0,
    );

  for (const r of stock) add(r.k, r.item, 'stock', r.n, Number(r.amount) || 0);

  for (const r of lark) {
    const d = r.d.toISOString().slice(0, 10);
    const total = Number(r.amount) || 0;
    // Trong phạm vi: phần tiền mặt đã là phiếu nội bộ → chỉ cộng phần chuyển khoản.
    const amount = r.in_scope ? total - (Number(r.cash) || 0) : total;
    if (amount <= 0) continue;
    const details = readPaymentVoucherDetails(parseForm(r.form));
    const item = details.expenseItem ?? details.expenseType ?? NO_ITEM;
    for (const range of ranges)
      if (d >= range.from && d <= range.to)
        add(range.k, item, 'lark', 1, amount);
  }
  return [...out.values()];
}

/** Phiếu nội bộ đang chờ duyệt trong khoảng (chưa trừ vào lãi). */
export async function pendingExpenses(
  prisma: AnalyticsPrismaService,
  range: { from: IsoDate; to: IsoDate },
): Promise<{ count: number; amount: number }> {
  const rows = await prisma.$queryRaw<{ n: number; amount: number | null }[]>`
    SELECT COUNT(*)::int AS n, SUM(amount)::float8 AS amount
    FROM internal_finance_entries
    WHERE direction = 'EXPENSE' AND status IN (${Prisma.join(PENDING_STATUSES)})
      AND ("occurredAt" + interval '7 hour')::date BETWEEN ${range.from}::date AND ${range.to}::date`;
  return { count: rows[0]?.n ?? 0, amount: Number(rows[0]?.amount ?? 0) };
}
