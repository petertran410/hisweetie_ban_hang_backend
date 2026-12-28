import { Prisma } from '@prisma/client';
import {
  normalizeLabel,
  readPaymentVoucherCash,
  readPaymentVoucherDetails,
  type ApprovalFormItem,
  type PaymentVoucherDetails,
} from '../approval-lifecycle/approval-lifecycle.constants';
import {
  INTERNAL_FINANCE_CATEGORY,
  INTERNAL_FINANCE_STATUS,
  INTERNAL_FINANCE_WEEKLY_STATUS,
  WAREHOUSE_EXPENSE_ITEM,
} from './internal-finance.constants';

/**
 * Tiền ứng xăng xe Kho HN: đơn PHIẾU CHI Lark (Kho Hà Nội / Chi phí kho / Xăng
 * xe) đã duyệt cộng vào tiền ứng; phiếu xăng Kho HN đủ 2 tick trừ vào tiền ứng,
 * không vào Approval tuần, không trừ quỹ (quỹ đã trừ lúc chi đơn PHIẾU CHI).
 * Chỉ phiếu có ngày giờ đổ nằm trong một khoảng đang bật, của xe thuộc danh
 * sách áp dụng của khoảng đó (Cài đặt › Tài chính nội bộ), mới theo luồng này;
 * còn lại: vào Approval tuần như phiếu khác. Phiếu được tách riêng (nút "Đưa
 * vào Approval tuần" ở Phiếu chi kho) cũng vào Approval tuần.
 */
export const FUEL_ADVANCE_BRANCH_ID = 6;

/**
 * Ngày bắt đầu sổ tiền ứng (đơn PHIẾU CHI, khoản nhập tay) và đầu khoảng bật
 * mặc định khi chưa từng bấm công tắc.
 */
export const FUEL_ADVANCE_FROM = new Date('2026-11-14T00:00:00+07:00');

export const FUEL_ADVANCE_ISSUE_BLOCK =
  'Phiếu xăng Kho HN trừ vào tiền ứng xăng, không chi riêng';

export const FUEL_ADVANCE_BATCH_BLOCK =
  'Batch còn phiếu xăng Kho HN trừ vào tiền ứng xăng: bấm Tổng hợp lại tuần trước khi gửi';

/**
 * Khoảng [from, to) theo ngày giờ đổ mà phiếu xăng của các xe `vehicleIds`
 * (Kho HN) trừ vào tiền ứng. Đã đóng thì không sửa: đổi xe = đóng khoảng cũ,
 * mở khoảng mới từ lúc lưu.
 */
export interface FuelAdvancePeriod {
  from: Date;
  /** null: đang bật. */
  to: Date | null;
  /** null: mọi xe Kho HN (khoảng mặc định trước khi chọn xe). */
  vehicleIds: number[] | null;
  /**
   * Phiếu được tách khỏi tiền ứng: `loadFuelAdvancePeriods` gắn vào mọi khoảng
   * từ `FuelAdvanceConfig.excludedEntryIds`, không lưu theo khoảng.
   */
  excludedEntryIds?: number[];
}

/** Cột `settings.fuel_advance_periods`. */
export interface FuelAdvanceConfig {
  /**
   * Xe đang chọn, dùng cho khoảng bật hiện tại / lần bật tới; null: chưa chọn
   * (mọi xe Kho HN). Xe không có trong danh sách: vào Approval tuần.
   */
  vehicleIds: number[] | null;
  periods: FuelAdvancePeriod[];
  /** Id phiếu xăng được tách khỏi tiền ứng, vào Approval tuần. */
  excludedEntryIds: number[];
}

/** Bỏ trùng, chỉ giữ số nguyên dương, sắp tăng dần; không phải mảng: null. */
function normalizeIds(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null;
  const ids = raw.filter(
    (id): id is number => Number.isInteger(id) && (id as number) > 0,
  );
  return [...new Set(ids)].sort((a, b) => a - b);
}

function sameVehicleIds(a: number[] | null, b: number[] | null) {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function resolvePeriods(raw: unknown): FuelAdvancePeriod[] {
  if (!Array.isArray(raw)) return [];
  const periods: FuelAdvancePeriod[] = [];
  for (const item of raw as Array<{
    from?: unknown;
    to?: unknown;
    vehicleIds?: unknown;
  }>) {
    if (typeof item?.from !== 'string') continue;
    if (item.to != null && typeof item.to !== 'string') continue;
    const from = new Date(item.from);
    const to = typeof item.to === 'string' ? new Date(item.to) : null;
    if (Number.isNaN(from.getTime()) || (to && Number.isNaN(to.getTime())))
      continue;
    periods.push({
      from,
      to,
      vehicleIds: normalizeIds(item.vehicleIds),
    });
  }
  return periods.sort((a, b) => a.from.getTime() - b.from.getTime());
}

/**
 * Đọc cột cấu hình. null / sai dạng: mặc định đang bật từ mốc cho mọi xe Kho
 * HN. Dạng mảng cũ (chỉ có các khoảng) vẫn đọc được.
 */
export function resolveFuelAdvanceConfig(raw: unknown): FuelAdvanceConfig {
  if (Array.isArray(raw)) {
    const periods = resolvePeriods(raw);
    return {
      vehicleIds: periods[periods.length - 1]?.vehicleIds ?? null,
      periods,
      excludedEntryIds: [],
    };
  }
  if (raw && typeof raw === 'object') {
    const value = raw as {
      vehicleIds?: unknown;
      periods?: unknown;
      excludedEntryIds?: unknown;
    };
    return {
      vehicleIds: normalizeIds(value.vehicleIds),
      periods: resolvePeriods(value.periods),
      excludedEntryIds: normalizeIds(value.excludedEntryIds) ?? [],
    };
  }
  return {
    vehicleIds: null,
    periods: [{ from: FUEL_ADVANCE_FROM, to: null, vehicleIds: null }],
    excludedEntryIds: [],
  };
}

/** Các khoảng bật, kèm danh sách phiếu được tách (nếu có). */
export function fuelAdvancePeriodsOf(
  config: FuelAdvanceConfig,
): FuelAdvancePeriod[] {
  const { periods, excludedEntryIds } = config;
  return excludedEntryIds.length
    ? periods.map((period) => ({ ...period, excludedEntryIds }))
    : periods;
}

/** Đọc các khoảng bật từ cài đặt (một dòng, không cache). */
export async function loadFuelAdvancePeriods(
  db: Pick<Prisma.TransactionClient, 'settings'>,
) {
  const settings = await db.settings.findFirst({
    select: { fuelAdvancePeriods: true },
  });
  return fuelAdvancePeriodsOf(
    resolveFuelAdvanceConfig(settings?.fuelAdvancePeriods ?? null),
  );
}

/**
 * Khóa dòng cài đặt rồi đọc cấu hình mới nhất. Mọi nơi sửa cột này (đổi xe /
 * công tắc, tách phiếu) phải đọc qua đây để không ghi đè lẫn nhau.
 */
export async function lockFuelAdvanceConfig(tx: Prisma.TransactionClient) {
  await tx.$queryRaw`SELECT id FROM settings FOR UPDATE`;
  const settings = await tx.settings.findFirst({
    select: { id: true, fuelAdvancePeriods: true },
  });
  if (!settings) return null;
  return {
    settingsId: settings.id,
    config: resolveFuelAdvanceConfig(settings.fuelAdvancePeriods),
  };
}

export function fuelAdvanceEnabled(periods: FuelAdvancePeriod[]) {
  return periods.some((period) => period.to === null);
}

/**
 * Bật / tắt và đổi xe áp dụng, có hiệu lực từ `now`:
 * - Tắt: đóng khoảng đang mở.
 * - Bật: mở khoảng mới với danh sách xe đang chọn.
 * - Đổi xe khi đang bật: đóng khoảng cũ, mở khoảng mới với danh sách mới.
 * - Đổi xe khi đang tắt: chỉ lưu danh sách cho lần bật tới.
 * Không đổi gì thì trả nguyên cấu hình (không tạo khoảng rỗng).
 */
export function changeFuelAdvanceConfig(
  config: FuelAdvanceConfig,
  change: { enabled?: boolean; vehicleIds?: number[] },
  now: Date,
): FuelAdvanceConfig {
  const vehicleIds =
    change.vehicleIds === undefined
      ? config.vehicleIds
      : normalizeIds(change.vehicleIds);
  const open = config.periods.find((period) => period.to === null);
  const enabled = change.enabled ?? Boolean(open);
  const keepOpen =
    open && enabled && sameVehicleIds(open.vehicleIds, vehicleIds);
  if (keepOpen || (!open && !enabled)) {
    return sameVehicleIds(config.vehicleIds, vehicleIds)
      ? config
      : { ...config, vehicleIds };
  }
  const periods = config.periods.map((period) =>
    period === open ? { ...period, to: now } : period,
  );
  if (enabled) periods.push({ from: now, to: null, vehicleIds });
  return { ...config, vehicleIds, periods };
}

/** Tách một phiếu khỏi tiền ứng (excluded) hoặc trả về; khoảng bật giữ nguyên. */
export function setFuelAdvanceExcluded(
  config: FuelAdvanceConfig,
  entryId: number,
  excluded: boolean,
): FuelAdvanceConfig {
  const others = config.excludedEntryIds.filter((id) => id !== entryId);
  return {
    ...config,
    excludedEntryIds: excluded
      ? [...others, entryId].sort((a, b) => a - b)
      : others,
  };
}

/** Dạng lưu vào cột JSON. */
export function serializeFuelAdvanceConfig(config: FuelAdvanceConfig) {
  return {
    vehicleIds: config.vehicleIds,
    periods: config.periods.map((period) => ({
      from: period.from.toISOString(),
      to: period.to ? period.to.toISOString() : null,
      vehicleIds: period.vehicleIds,
    })),
    excludedEntryIds: config.excludedEntryIds,
  };
}

/** Phiếu xăng Kho HN trong khoảng bật: không gom Approval tuần, không chi riêng. */
export function fuelAdvanceEntryWhere(
  periods: FuelAdvancePeriod[],
): Prisma.InternalFinanceEntryWhereInput {
  const excludedEntryIds = periods[0]?.excludedEntryIds ?? [];
  return {
    branchId: FUEL_ADVANCE_BRANCH_ID,
    category: INTERNAL_FINANCE_CATEGORY.FUEL,
    // Không có khoảng nào: điều kiện không khớp phiếu nào.
    ...(periods.length
      ? {
          OR: periods.map((period) => ({
            occurredAt: {
              gte: period.from,
              ...(period.to ? { lt: period.to } : {}),
            },
            ...(period.vehicleIds
              ? { vehicleId: { in: period.vehicleIds } }
              : {}),
          })),
          ...(excludedEntryIds.length
            ? { id: { notIn: excludedEntryIds } }
            : {}),
        }
      : { id: { in: [] } }),
  };
}

type FuelAdvanceCandidate = {
  /** Bắt buộc có trong select: phiếu có thể được tách riêng. */
  id: number;
  branchId?: number | null;
  category?: string | null;
  occurredAt?: Date | string | null;
  /** Bắt buộc có trong select: khoảng bật chỉ áp dụng cho xe đã chọn. */
  vehicleId: number | null;
};

const isExcluded = (id: number, periods: FuelAdvancePeriod[]) =>
  Boolean(periods[0]?.excludedEntryIds?.includes(id));

export function isFuelAdvanceEntry(
  entry: FuelAdvanceCandidate,
  periods: FuelAdvancePeriod[],
) {
  return !isExcluded(entry.id, periods) && inFuelAdvancePeriod(entry, periods);
}

/** Phiếu đáng lẽ trừ tiền ứng nhưng đã được tách sang Approval tuần. */
export function isFuelAdvanceExcluded(
  entry: FuelAdvanceCandidate,
  periods: FuelAdvancePeriod[],
) {
  return isExcluded(entry.id, periods) && inFuelAdvancePeriod(entry, periods);
}

/** Phiếu xăng Kho HN đổ trong một khoảng bật, của xe thuộc khoảng đó. */
function inFuelAdvancePeriod(
  entry: FuelAdvanceCandidate,
  periods: FuelAdvancePeriod[],
) {
  if (
    entry.branchId !== FUEL_ADVANCE_BRANCH_ID ||
    entry.category !== INTERNAL_FINANCE_CATEGORY.FUEL ||
    !entry.occurredAt
  )
    return false;
  const at = new Date(entry.occurredAt).getTime();
  return periods.some(
    (period) =>
      at >= period.from.getTime() &&
      (!period.to || at < period.to.getTime()) &&
      (!period.vehicleIds ||
        (entry.vehicleId != null &&
          period.vehicleIds.includes(entry.vehicleId))),
  );
}

/**
 * Phiếu xăng đã trừ vào tiền ứng: đủ 2 tick, còn hiệu lực, chưa chi riêng và
 * không nằm trong Approval tuần đã gửi.
 */
export const fuelAdvanceUsedWhere = (
  periods: FuelAdvancePeriod[],
): Prisma.InternalFinanceEntryWhereInput => ({
  // AND: cả hai vế đều có OR (khoảng bật / batch tuần), gộp phẳng sẽ ghi đè.
  AND: [
    fuelAdvanceEntryWhere(periods),
    {
      direction: 'EXPENSE',
      managerReviewedAt: { not: null },
      accountantReviewedAt: { not: null },
      status: {
        notIn: [
          INTERNAL_FINANCE_STATUS.CANCELLED,
          INTERNAL_FINANCE_STATUS.REJECTED,
        ],
      },
      cashIssued: false,
      cashFlowId: null,
      OR: [
        { weeklyBatchId: null },
        {
          weeklyBatch: {
            status: {
              in: [
                INTERNAL_FINANCE_WEEKLY_STATUS.DRAFT,
                INTERNAL_FINANCE_WEEKLY_STATUS.READY,
              ],
            },
          },
        },
      ],
    },
  ],
});

const FUEL_VOUCHER = {
  departments: ['kho ha noi', 'kho hn'],
  expenseType: 'chi phi kho',
  expenseItem: normalizeLabel(WAREHOUSE_EXPENSE_ITEM.FUEL),
};

/** Đơn PHIẾU CHI ứng xăng Kho HN: đúng phòng ban, loại và khoản mục chi phí. */
export function isKhoHnFuelVoucher(
  details: Pick<
    PaymentVoucherDetails,
    'department' | 'expenseType' | 'expenseItem'
  >,
) {
  return (
    FUEL_VOUCHER.departments.includes(normalizeLabel(details.department)) &&
    normalizeLabel(details.expenseType) === FUEL_VOUCHER.expenseType &&
    normalizeLabel(details.expenseItem) === FUEL_VOUCHER.expenseItem
  );
}

export const FUEL_ADVANCE_ENTRY_STATUS = {
  ACTIVE: 'ACTIVE',
  CANCELLED: 'CANCELLED',
} as const;

export interface FuelAdvanceIn {
  /** LARK: đơn PHIẾU CHI đã duyệt; MANUAL: khoản ứng nhập tay (không ghi quỹ). */
  source: 'LARK' | 'MANUAL';
  id: number;
  at: Date;
  amount: number;
  description: string | null;
  requesterName: string | null;
  method: string | null;
  cashSource: string | null;
  /** Phần tiền mặt trừ quỹ; null: chuyển khoản, không ghi quỹ. */
  cashAmount: number | null;
}

/** Chữ có trong form đơn ứng xăng, để lọc thô trong DB trước khi đọc form. */
export const FUEL_VOUCHER_FORM_HINT = '%oto%xe%kho%';

/**
 * Bản sao đơn PHIẾU CHI đã duyệt thành một khoản ứng xăng Kho HN; null nếu đơn
 * không đúng phòng ban / loại / khoản mục. Mọi phương thức thanh toán đều tính.
 */
export function fuelAdvanceFromVoucher(row: {
  id: number;
  completedAt: Date | string | null;
  amount: Prisma.Decimal | number | string | null;
  description: string | null;
  requesterName: string | null;
  form: unknown;
}): FuelAdvanceIn | null {
  // Lark lưu form dạng chuỗi JSON; bản cũ có thể đã là mảng.
  let form: ApprovalFormItem[] = [];
  if (Array.isArray(row.form)) form = row.form as ApprovalFormItem[];
  else if (typeof row.form === 'string') {
    try {
      const parsed: unknown = JSON.parse(row.form);
      form = Array.isArray(parsed) ? (parsed as ApprovalFormItem[]) : [];
    } catch {
      form = [];
    }
  }
  const details = readPaymentVoucherDetails(form);
  if (!row.completedAt || !isKhoHnFuelVoucher(details)) return null;
  const amount = details.totalAmount ?? Number(row.amount ?? 0);
  if (!(amount > 0)) return null;
  const cash = readPaymentVoucherCash(form);
  return {
    source: 'LARK',
    id: row.id,
    at: new Date(row.completedAt),
    amount,
    description: row.description,
    requesterName: row.requesterName,
    method: details.method,
    cashSource: cash?.cashSource ?? null,
    cashAmount: cash?.amount ?? null,
  };
}

/** Khoản ứng nhập tay thành một dòng tiền ứng (không có phương thức / quỹ). */
export function fuelAdvanceFromManual(row: {
  id: number;
  occurredAt: Date;
  amount: Prisma.Decimal | number | string;
  note: string | null;
  creatorName: string | null;
}): FuelAdvanceIn {
  return {
    source: 'MANUAL',
    id: row.id,
    at: new Date(row.occurredAt),
    amount: Number(row.amount),
    description: row.note,
    requesterName: row.creatorName,
    method: null,
    cashSource: null,
    cashAmount: null,
  };
}

export interface FuelAdvanceUse {
  id: number;
  code: string;
  /** Lúc đủ tick thứ hai: lúc trừ vào tiền ứng. */
  at: Date;
  occurredAt: Date;
  amount: number;
  vehicle: string | null;
  creatorId: number | null;
  creatorName: string | null;
}

export type FuelAdvanceRow =
  | ({ kind: 'ADVANCE'; balance: number } & FuelAdvanceIn)
  | ({ kind: 'FUEL'; balance: number } & FuelAdvanceUse);

/** Lúc phiếu đủ 2 tick (tick sau cùng). */
export function fuelApprovedAt(entry: {
  managerReviewedAt: Date | null;
  accountantReviewedAt: Date | null;
}) {
  const times = [entry.managerReviewedAt, entry.accountantReviewedAt].map(
    (value) => (value ? new Date(value).getTime() : 0),
  );
  return new Date(Math.max(...times));
}

/**
 * Sổ tiền ứng trong khoảng [from, to): số dư đầu kỳ tính từ mốc, các dòng
 * trong kỳ kèm số dư chạy, và tổng phiếu xăng theo người tạo phiếu.
 */
export function buildFuelAdvanceLedger(
  advances: FuelAdvanceIn[],
  usages: FuelAdvanceUse[],
  range: { from?: Date; to?: Date } = {},
) {
  const all = [
    ...advances.map((item) => ({ ...item, kind: 'ADVANCE' as const })),
    ...usages.map((item) => ({ ...item, kind: 'FUEL' as const })),
  ].sort(
    (a, b) =>
      a.at.getTime() - b.at.getTime() ||
      // Cùng lúc: tiền ứng vào trước.
      (a.kind === b.kind ? a.id - b.id : a.kind === 'ADVANCE' ? -1 : 1),
  );
  const signed = (row: (typeof all)[number]) =>
    row.kind === 'ADVANCE' ? row.amount : -row.amount;
  const before = (row: (typeof all)[number]) =>
    Boolean(range.from && row.at.getTime() < range.from.getTime());
  const inRange = (row: (typeof all)[number]) =>
    !before(row) && !(range.to && row.at.getTime() >= range.to.getTime());

  const opening = all.filter(before).reduce((sum, row) => sum + signed(row), 0);
  let balance = opening;
  let advanced = 0;
  let used = 0;
  const rows: FuelAdvanceRow[] = [];
  const creators = new Map<
    string,
    {
      creatorId: number | null;
      creatorName: string | null;
      count: number;
      amount: number;
    }
  >();
  for (const row of all.filter(inRange)) {
    balance += signed(row);
    rows.push({ ...row, balance } as FuelAdvanceRow);
    if (row.kind === 'ADVANCE') {
      advanced += row.amount;
      continue;
    }
    used += row.amount;
    const key = String(row.creatorId ?? row.creatorName ?? '');
    const current = creators.get(key) || {
      creatorId: row.creatorId,
      creatorName: row.creatorName,
      count: 0,
      amount: 0,
    };
    current.count += 1;
    current.amount += row.amount;
    creators.set(key, current);
  }
  return {
    branchId: FUEL_ADVANCE_BRANCH_ID,
    startDate: FUEL_ADVANCE_FROM,
    opening,
    advanced,
    used,
    closing: balance,
    rows,
    byCreator: [...creators.values()].sort((a, b) => b.amount - a.amount),
  };
}
