import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DebtTrackingService } from '../../debt-tracking/debt-tracking.service';
import { DebtTrackingQueryDto } from '../../debt-tracking/dto';
import type { DebtStatusFilter } from '../dto/sales-scope.dto';
import { AnalyticsCacheService } from './analytics-cache';
import { AnalyticsPrismaService } from './analytics-prisma.service';
import {
  type DebtBases,
  type SalesScope,
  baseCodeSql,
  hasDebtFilter,
} from './analytics-sales-scope';

// ═══════════════════════════════════════════════════════════════════════════
// Công nợ hiện tại của khách cho Phân tích › Kinh Doanh (bộ lọc Công nợ / Tình trạng nợ, thẻ
// Công nợ khách hàng, bảng Chi tiết công nợ).
//   • Công nợ = customers.totalDebt của tài khoản đang hoạt động, cộng tài khoản chính + phụ
//     cùng mã gốc (KH005032 ↔ KH005032.1).
//   • Quá hạn / đến hạn / tình trạng: lấy nguyên từ DebtTrackingService (trang Theo dõi công nợ),
//     không tính lại. Trang đó chỉ có khách đã đặt hạn nợ → khách còn nợ mà chưa đặt = NO_TERM.
// ═══════════════════════════════════════════════════════════════════════════

const TTL = 5 * 60_000;
/** Đủ cho mọi khách đang nợ (trang Theo dõi công nợ quét tối đa 5000 khách). */
const ALL_ROWS = 5000;
const STATUS_ORDER = ['OVERDUE', 'DUE', 'NORMAL'] as const;
type TrackedStatus = (typeof STATUS_ORDER)[number];

type TrackedRow = Awaited<
  ReturnType<DebtTrackingService['findAll']>
>['data'][number];

/** 1 khách (tài khoản chính + phụ). */
export interface DebtFamily {
  /** Mã gốc. */
  base: string;
  name: string;
  groups: string | null;
  /** Σ công nợ các tài khoản; âm = khách trả trước. */
  debt: number;
  /** Cần thanh toán ngay: phần lớn hơn giữa hoá đơn tới hạn / quá hạn và phần vượt hạn mức. */
  required: number;
  /** Quá hạn theo hoá đơn (khách nợ theo ngày). */
  overdue: number;
  /** Đến hạn theo hoá đơn. */
  due: number;
  /** Vượt hạn mức (khách nợ theo hạn mức) — cũng tính là quá hạn. */
  overLimit: number;
  maxDaysOverdue: number;
  /** Nặng nhất trong các tài khoản; null = không nợ và không có hạn nợ đang theo dõi. */
  status: DebtStatusFilter | null;
  /** Hạn nợ của tài khoản nặng nhất. */
  policy: {
    ruleType: string;
    creditLimit: number | null;
    termDays: number | null;
    scheduleDays: number[] | null;
  } | null;
  salePic: string | null;
  lastPayment: { date: string; amount: number } | null;
}

@Injectable()
export class AnalyticsDebtService {
  constructor(
    private readonly prisma: AnalyticsPrismaService,
    private readonly tracking: DebtTrackingService,
    @Optional() private readonly cache?: AnalyticsCacheService,
  ) {}

  /** Mọi khách có công nợ khác 0 ở ít nhất 1 tài khoản (cache 5 phút, "Làm mới" xoá cache). */
  families(): Promise<DebtFamily[]> {
    return this.cache
      ? this.cache.wrap('debt:families', TTL, () => this.load())
      : this.load();
  }

  /** Mã gốc phải lấy / phải bỏ theo bộ lọc công nợ; null = không lọc công nợ. */
  async bases(q: SalesScope): Promise<DebtBases | null> {
    if (!hasDebtFilter(q)) return null;
    const list = await this.families();
    const statuses = q.debtStatus ?? [];
    if (statuses.length) {
      const hit = list.filter(
        (f) =>
          f.status &&
          statuses.includes(f.status) &&
          (!q.debtState || f.debt > 0 === (q.debtState === 'owing')),
      );
      return { include: hit.map((f) => f.base) };
    }
    const owing = list.filter((f) => f.debt > 0).map((f) => f.base);
    return q.debtState === 'none' ? { exclude: owing } : { include: owing };
  }

  private async load(): Promise<DebtFamily[]> {
    const [accounts, tracked] = await Promise.all([
      this.prisma.$queryRaw<
        {
          id: number;
          base: string;
          name: string;
          is_main: boolean;
          debt: number;
          groups: string | null;
        }[]
      >(Prisma.sql`
        WITH c AS (
          SELECT id, code, name, ${baseCodeSql(Prisma.raw('code'))} AS base,
                 "totalDebt"::float8 AS debt
          FROM customers WHERE "isActive" AND code IS NOT NULL
        )
        SELECT c.id, c.base, c.name, (c.code = c.base) AS is_main, c.debt, g.names AS groups
        FROM c
        LEFT JOIN (
          SELECT d."customerId", string_agg(cg.name, ', ' ORDER BY cg.name) AS names
          FROM customer_group_details d JOIN customer_groups cg ON cg.id = d."customerGroupId"
          GROUP BY d."customerId"
        ) g ON g."customerId" = c.id
        WHERE c.base IN (SELECT base FROM c WHERE debt <> 0)
        ORDER BY c.base, (c.code = c.base) DESC, c.code`),
      this.tracking.findAll({
        page: 1,
        pageSize: ALL_ROWS,
      } as DebtTrackingQueryDto),
    ]);
    const byId = new Map<number, TrackedRow>(
      tracked.data.map((r) => [r.customerId, r]),
    );
    const out = new Map<string, DebtFamily>();
    // Tài khoản chính đứng trước → tên / nhóm lấy theo tài khoản chính, thiếu thì tài khoản phụ.
    for (const a of accounts) {
      const f: DebtFamily = out.get(a.base) ?? {
        base: a.base,
        name: a.name,
        groups: null,
        debt: 0,
        required: 0,
        overdue: 0,
        due: 0,
        overLimit: 0,
        maxDaysOverdue: 0,
        status: null,
        policy: null,
        salePic: null,
        lastPayment: null,
      };
      out.set(a.base, f);
      f.debt += Number(a.debt);
      f.groups ??= a.groups;
      const t = byId.get(a.id);
      if (!t) continue;
      f.required += t.requiredPaymentAmount;
      f.overdue += t.overdueAmount;
      f.due += t.dueAmount;
      f.overLimit += t.limitOverdueAmount;
      f.maxDaysOverdue = Math.max(f.maxDaysOverdue, t.maxDaysOverdue);
      f.salePic ??= t.policy.salePic?.name ?? null;
      const status = t.debtStatus as TrackedStatus;
      if (
        !f.status ||
        STATUS_ORDER.indexOf(status) <
          STATUS_ORDER.indexOf(f.status as TrackedStatus)
      ) {
        f.status = status;
        f.policy = {
          ruleType: t.policy.debtRuleType,
          creditLimit:
            t.policy.creditLimit === null ? null : Number(t.policy.creditLimit),
          termDays: t.policy.termDays,
          scheduleDays: t.policy.paymentScheduleDays as number[] | null,
        };
      }
      const pay = t.lastPayment;
      if (pay) {
        const date = pay.transDate.toISOString();
        if (!f.lastPayment || date > f.lastPayment.date)
          f.lastPayment = { date, amount: pay.amount };
      }
    }
    for (const f of out.values()) {
      f.debt = Math.round(f.debt);
      if (!f.status && f.debt > 0) f.status = 'NO_TERM';
    }
    return [...out.values()];
  }
}
