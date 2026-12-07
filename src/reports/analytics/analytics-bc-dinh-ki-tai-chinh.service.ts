import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { INTERNAL_FUND_SCOPE_BRANCHES } from '../../internal-fund/internal-fund.constants';
import { analyticsSettings } from '../analytics-reports.service';
import { AnalyticsPrismaService } from './analytics-prisma.service';
import {
  dkPeriods,
  dkTrendBuckets,
  type DkPeriods,
} from './analytics-bc-dinh-ki.service';
import type { BcDinhKiQueryDto } from './analytics-kinh-doanh.dto';
import { addDays, diffDays, type IsoDate } from './analytics-period';

// ═════════════════════════════════════════════════════════════════════════════
// Phân tích › Kinh Doanh › BC Định Kì › tab Tài chính — mỗi phần một quyền báo cáo gốc:
//   Tiền (sổ quỹ + quỹ nội bộ) · Công nợ phải thu · Công nợ phải trả.
// (Chi phí hoạt động + Lãi thuần: getFinance của AnalyticsBcDinhKiService / analytics-expenses.ts.)
// Số dư đầu / cuối kỳ dựng lại theo ngày bằng ĐÚNG công thức đang lưu số dư hiện tại
// (recalcCustomerDebt, calculateSupplierDebt, sổ quỹ) → cuối kỳ tính tới hôm nay = số đang lưu.
// Ngày = ngày giờ Việt Nam của cột TIMESTAMP lưu UTC (+7 giờ), như sổ bán hàng.
// ═════════════════════════════════════════════════════════════════════════════

/** Ngày VN của cột TIMESTAMP lưu UTC. */
const vnd = (col: string) => Prisma.raw(`((${col}) + interval '7 hour')::date`);

/** Nhóm quỹ tiền mặt nội bộ → tên hiển thị. */
const FUND_LABELS: Record<keyof typeof INTERNAL_FUND_SCOPE_BRANCHES, string> = {
  hn: 'Kho HN',
  sg: 'Kho SG',
  vp: 'Văn phòng',
};

interface Range {
  k: string;
  from: IsoDate;
  to: IsoDate;
}
interface Boundary {
  k: string;
  /** Số dư cuối ngày d. */
  d: IsoDate;
}

export interface Triple {
  current: number;
  previous: number;
  lastYear: number;
}

const num = (v: unknown) => Number(v ?? 0);

@Injectable()
export class AnalyticsBcDinhKiFinanceService {
  constructor(private prisma: AnalyticsPrismaService) {}

  private async qr<T>(sql: Prisma.Sql): Promise<T> {
    const [, rows] = await this.prisma.$transaction([
      this.prisma.$queryRaw(analyticsSettings(sql)),
      this.prisma.$queryRaw<T>(sql),
    ]);
    return rows;
  }

  /** Kỳ + khoảng c / p / y + các mốc xu hướng (t0…tn) của kỳ. */
  private setup(q: BcDinhKiQueryDto) {
    const p = dkPeriods(q.unit, q.refDate);
    const buckets = dkTrendBuckets(p);
    const R: Range[] = [
      { k: 'c', ...p.current },
      { k: 'p', ...p.previous },
      { k: 'y', ...p.lastYear },
    ];
    const T: Range[] = buckets.map((b, i) => ({ k: `t${i}`, ...b.cur }));
    return { p, buckets, R, T };
  }

  private head(q: BcDinhKiQueryDto, p: DkPeriods) {
    return {
      unit: q.unit,
      today: p.today,
      updatedAt: new Date().toISOString(),
    };
  }

  private rangeValues(ranges: Range[]): Prisma.Sql {
    return Prisma.join(
      ranges.map(
        (r) => Prisma.sql`(${r.k}::text, ${r.from}::date, ${r.to}::date)`,
      ),
    );
  }

  private boundaryValues(bs: Boundary[]): Prisma.Sql {
    return Prisma.join(bs.map((b) => Prisma.sql`(${b.k}::text, ${b.d}::date)`));
  }

  /** Mốc số dư: đầu (cuối ngày trước đầu kỳ) / cuối của c, p, y + cuối mỗi mốc xu hướng. */
  private boundaries(R: Range[], T: Range[]): Boundary[] {
    return [
      ...R.flatMap((r) => [
        { k: `${r.k}_open`, d: addDays(r.from, -1) },
        { k: `${r.k}_close`, d: r.to },
      ]),
      ...T.map((t) => ({ k: `${t.k}_close`, d: t.to })),
    ];
  }

  private triple(get: (k: string) => number): Triple {
    return { current: get('c'), previous: get('p'), lastYear: get('y') };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 1. Tiền: sổ quỹ (cash_flows) + quỹ tiền mặt nội bộ (internal_fund_transactions)
  // ───────────────────────────────────────────────────────────────────────────
  async getCash(q: BcDinhKiQueryDto) {
    const { p, buckets, R, T } = this.setup(q);
    // Sổ quỹ: như trang Sổ quỹ — bỏ phiếu bản sao TTTU* / PCTU*; trong kỳ status <> 2,
    // tồn đầu chỉ phiếu status = 0.
    const cf = Prisma.sql`
      cf AS (
        SELECT ${vnd('c."transDate"')} AS d, c."isReceipt" AS rec, c.amount::float8 AS amt, c.status,
               CASE lower(COALESCE(c.method, 'cash'))
                 WHEN 'transfer' THEN 'transfer' WHEN 'ewallet' THEN 'ewallet' ELSE 'cash' END AS method,
               c."cashFlowGroupId" AS gid
        FROM cash_flows c
        WHERE c.code NOT LIKE 'TTTU%' AND c.code NOT LIKE 'PCTU%'
      )`;
    const ranges = [...R, ...T];
    const opens = R.map((r) => ({ k: r.k, d: r.from }));
    const fundScopes = Object.entries(INTERNAL_FUND_SCOPE_BRANCHES) as [
      keyof typeof INTERNAL_FUND_SCOPE_BRANCHES,
      readonly number[],
    ][];
    const scopeCase = Prisma.join(
      fundScopes.map(
        ([s, ids]) =>
          Prisma.sql`WHEN t."branchId" IN (${Prisma.join([...ids])}) THEN ${s}`,
      ),
      ' ',
    );

    const [flows, openings, groups, funds] = await Promise.all([
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH ${cf}, rr AS (SELECT * FROM (VALUES ${this.rangeValues(ranges)}) v(k, f, t))
        SELECT rr.k, cf.method,
               COALESCE(SUM(cf.amt) FILTER (WHERE cf.rec), 0)::float8 AS thu,
               COALESCE(SUM(cf.amt) FILTER (WHERE NOT cf.rec), 0)::float8 AS chi
        FROM cf JOIN rr ON cf.d BETWEEN rr.f AND rr.t
        WHERE cf.status <> 2
        GROUP BY rr.k, cf.method`),
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH ${cf},
        daily AS (
          SELECT d, SUM(CASE WHEN rec THEN amt ELSE -amt END) AS net
          FROM cf WHERE status = 0 GROUP BY d
        ),
        bb AS (SELECT * FROM (VALUES ${this.boundaryValues(opens)}) v(k, d))
        SELECT bb.k, COALESCE(SUM(daily.net), 0)::float8 AS v
        FROM bb LEFT JOIN daily ON daily.d < bb.d
        GROUP BY bb.k`),
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH ${cf}, rr AS (SELECT * FROM (VALUES ${this.rangeValues(R.slice(0, 2))}) v(k, f, t))
        SELECT rr.k, cf.rec, COALESCE(g.name, '(Không nhóm)') AS name, SUM(cf.amt)::float8 AS v
        FROM cf JOIN rr ON cf.d BETWEEN rr.f AND rr.t
        LEFT JOIN cash_flow_groups g ON g.id = cf.gid
        WHERE cf.status <> 2
        GROUP BY rr.k, cf.rec, 3`),
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH f AS (
          SELECT ${vnd('t."occurredAt"')} AS d, CASE ${scopeCase} END AS scope,
                 t."transactionType" AS ty, t.amount::float8 AS amt
          FROM internal_fund_transactions t
          WHERE t.status = 'POSTED'
        )
        SELECT f.scope,
               COALESCE(SUM(CASE WHEN f.ty IN ('RECEIPT', 'TRANSFER_IN') THEN f.amt ELSE -f.amt END)
                 FILTER (WHERE f.d < ${p.current.from}::date), 0)::float8 AS opening,
               COALESCE(SUM(f.amt) FILTER (WHERE f.ty = 'RECEIPT' AND f.d BETWEEN ${p.current.from}::date AND ${p.current.to}::date), 0)::float8 AS thu,
               COALESCE(SUM(f.amt) FILTER (WHERE f.ty = 'EXPENSE' AND f.d BETWEEN ${p.current.from}::date AND ${p.current.to}::date), 0)::float8 AS chi,
               COALESCE(SUM(CASE WHEN f.ty = 'TRANSFER_IN' THEN f.amt WHEN f.ty = 'TRANSFER_OUT' THEN -f.amt ELSE 0 END)
                 FILTER (WHERE f.d BETWEEN ${p.current.from}::date AND ${p.current.to}::date), 0)::float8 AS transfers
        FROM f WHERE f.scope IS NOT NULL AND f.d <= ${p.current.to}::date
        GROUP BY f.scope`),
    ]);

    const flowOf = (k: string, col: 'thu' | 'chi') =>
      flows.filter((r) => r.k === k).reduce((t, r) => t + num(r[col]), 0);
    const openOf = (k: string) => num(openings.find((r) => r.k === k)?.v);
    const book = (k: string) => {
      const opening = openOf(k);
      const receipts = flowOf(k, 'thu');
      const payments = flowOf(k, 'chi');
      return {
        opening,
        receipts,
        payments,
        closing: opening + receipts - payments,
      };
    };
    const groupList = (rec: boolean) => {
      const m = new Map<
        string,
        { key: string; current: number; previous: number }
      >();
      for (const r of groups.filter((g) => Boolean(g.rec) === rec)) {
        const key = String(r.name);
        const o = m.get(key) ?? { key, current: 0, previous: 0 };
        if (r.k === 'c') o.current += num(r.v);
        else o.previous += num(r.v);
        m.set(key, o);
      }
      return [...m.values()]
        .sort((a, b) => b.current - a.current || b.previous - a.previous)
        .slice(0, 8);
    };

    return {
      ...this.head(q, p),
      book: {
        current: book('c'),
        previous: book('p'),
        lastYear: book('y'),
        byMethod: (['cash', 'transfer', 'ewallet'] as const).map((m) => ({
          key: m,
          receipts: num(flows.find((r) => r.k === 'c' && r.method === m)?.thu),
          payments: num(flows.find((r) => r.k === 'c' && r.method === m)?.chi),
        })),
        receiptGroups: groupList(true),
        paymentGroups: groupList(false),
      },
      funds: fundScopes.map(([s]) => {
        const r = funds.find((x) => x.scope === s);
        const opening = num(r?.opening);
        const receipts = num(r?.thu);
        const payments = num(r?.chi);
        const transfers = num(r?.transfers);
        return {
          key: s,
          label: FUND_LABELS[s],
          opening,
          receipts,
          payments,
          transfers,
          closing: opening + receipts - payments + transfers,
        };
      }),
      trend: buckets.map((b, i) => ({
        key: b.key,
        label: b.label,
        receipts: flowOf(`t${i}`, 'thu'),
        payments: flowOf(`t${i}`, 'chi'),
      })),
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 2. Công nợ phải thu — đúng công thức recalcCustomerDebt (customers.totalDebt)
  // ───────────────────────────────────────────────────────────────────────────
  async getReceivables(q: BcDinhKiQueryDto) {
    const { p, buckets, R, T } = this.setup(q);
    const daily = Prisma.sql`
      ev AS (
        SELECT ${vnd('i."purchaseDate"')} AS d, i."grandTotal"::float8 AS sale,
               0::float8 AS rec, 0::float8 AS pay, 0::float8 AS ret
        FROM invoices i WHERE i."customerId" IS NOT NULL AND i.status <> 2
        UNION ALL
        SELECT ${vnd('c."transDate"')},  0,
               CASE WHEN c."isReceipt" AND c.code NOT LIKE 'TTTUHD%' THEN c.amount ELSE 0 END::float8,
               CASE WHEN NOT c."isReceipt" THEN c.amount ELSE 0 END::float8, 0
        FROM cash_flows c
        WHERE c."partnerType" = 'C' AND c."partnerId" IS NOT NULL AND c.status <> 2
        UNION ALL
        SELECT ${vnd('r."createdAt"')}, 0, 0, 0, r."refundAmount"::float8
        FROM return_orders r
        WHERE r."customerId" IS NOT NULL
          AND (r.status = 2 OR (r.status = 4 AND r."refundType" IN ('debt_offset', 'cash_refund')))
      ),
      daily AS (
        SELECT d, SUM(sale) AS sale, SUM(rec) AS rec, SUM(pay) AS pay, SUM(ret) AS ret
        FROM ev GROUP BY d
      )`;
    const bs = this.boundaries(R, T);
    const [bal, flows, top, now] = await Promise.all([
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH ${daily}, bb AS (SELECT * FROM (VALUES ${this.boundaryValues(bs)}) v(k, d))
        SELECT bb.k, COALESCE(SUM(daily.sale - daily.rec + daily.pay - daily.ret), 0)::float8 AS v
        FROM bb LEFT JOIN daily ON daily.d <= bb.d GROUP BY bb.k`),
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH ${daily}, rr AS (SELECT * FROM (VALUES ${this.rangeValues(R)}) v(k, f, t))
        SELECT rr.k, COALESCE(SUM(daily.sale), 0)::float8 AS sale, COALESCE(SUM(daily.rec), 0)::float8 AS rec,
               COALESCE(SUM(daily.pay), 0)::float8 AS pay, COALESCE(SUM(daily.ret), 0)::float8 AS ret
        FROM rr LEFT JOIN daily ON daily.d BETWEEN rr.f AND rr.t GROUP BY rr.k`),
      // Top khách đang nợ (hiện tại) — gộp tài khoản chính / phụ (KH005032 ↔ KH005032.1).
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH c AS (
          SELECT regexp_replace(COALESCE(code, ''), '\\.\\d+$', '') AS base, code, name, "totalDebt"::float8 AS debt
          FROM customers WHERE "totalDebt" <> 0
        )
        SELECT c.base AS code,
               COALESCE(MAX(c.name) FILTER (WHERE c.code = c.base), MAX(c.name)) AS name,
               SUM(c.debt)::float8 AS debt
        FROM c GROUP BY c.base HAVING SUM(c.debt) > 0
        ORDER BY 3 DESC LIMIT 10`),
      this.qr<{ v: number }[]>(Prisma.sql`
        SELECT COALESCE(SUM("totalDebt"), 0)::float8 AS v FROM customers`),
    ]);

    const b = (k: string) => num(bal.find((r) => r.k === k)?.v);
    const f = (k: string) => flows.find((r) => r.k === k);
    const days = (r: Range) => diffDays(r.from, r.to) + 1;
    const per = (r: Range) => {
      const x = f(r.k);
      const closing = b(`${r.k}_close`);
      const sales = num(x?.sale);
      return {
        opening: b(`${r.k}_open`),
        sales,
        collected: num(x?.rec),
        refunded: num(x?.pay),
        returns: num(x?.ret),
        closing,
        dso: sales ? closing / (sales / days(r)) : null,
      };
    };
    return {
      ...this.head(q, p),
      current: per(R[0]),
      previous: per(R[1]),
      lastYear: per(R[2]),
      trend: buckets.map((bk, i) => ({
        key: bk.key,
        label: bk.label,
        closing: b(`t${i}_close`),
      })),
      top: top.map((r) => ({
        key: (r.code as string | null) ?? '',
        name: (r.name as string | null) ?? null,
        debt: num(r.debt),
      })),
      /** Σ customers.totalDebt hiện tại (đối chiếu với nợ cuối kỳ khi kỳ tới hôm nay). */
      storedTotal: num(now[0]?.v),
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 3. Công nợ phải trả — đúng công thức calculateSupplierDebt + tài khoản nhà sản xuất (M)
  // ───────────────────────────────────────────────────────────────────────────
  async getPayables(q: BcDinhKiQueryDto) {
    const { p, buckets, R, T } = this.setup(q);
    // acct = 'S:<supplierId>' | 'M:<manufacturerId>'; mỗi dòng 1 loại phát sinh.
    const ev = Prisma.sql`
      ev AS (
        SELECT ${vnd('po."purchaseDate"')} AS d, 'S:' || po."supplierId" AS acct,
               (po.total - po.discount)::float8 AS buy, 0::float8 AS prod, 0::float8 AS fx,
               0::float8 AS recv, 0::float8 AS paid, 0::float8 AS ret
        FROM purchase_orders po
        WHERE po."isDraft" = false AND po.status <> 2 AND po.code NOT LIKE '%{DEL}%'
        UNION ALL
        SELECT ${vnd('COALESCE(rc."receivedDate", pr."completedDate", pr."updatedAt")')},
               CASE WHEN pr."supplierId" IS NOT NULL THEN 'S:' || pr."supplierId" ELSE 'M:' || pr."manufacturerId" END,
               0, COALESCE(rc."totalPayable", pr."totalPayable")::float8, 0, 0, 0, 0
        FROM productions pr
        LEFT JOIN production_receipts rc ON rc."productionId" = pr.id AND rc.status = 1
        WHERE pr."isExternal" AND pr."manufacturerId" IS NOT NULL AND pr.status IN (2, 5)
          AND (rc."productionId" IS NOT NULL
               OR NOT EXISTS (SELECT 1 FROM production_receipts x WHERE x."productionId" = pr.id AND x.status = 1))
        UNION ALL
        SELECT ${vnd('b."transDate"')}, b."accountType" || ':' || b."accountId",
               0, 0, a."fxAdjustment"::float8, 0, 0, 0
        FROM payable_allocations a JOIN payable_payment_batches b ON b.id = a."batchId"
        WHERE a.status = 1 AND b.status = 1 AND a."fxAdjustment" <> 0 AND b."accountType" IN ('S', 'M')
        UNION ALL
        SELECT ${vnd('c."transDate"')}, c."partnerType" || ':' || c."partnerId", 0, 0, 0,
               CASE WHEN c."isReceipt" THEN c.amount ELSE 0 END::float8,
               CASE WHEN NOT c."isReceipt" AND NOT (c."partnerType" = 'S' AND c.code LIKE 'PCTUPN%')
                    THEN c.amount ELSE 0 END::float8, 0
        FROM cash_flows c
        WHERE c."partnerType" IN ('S', 'M') AND c."partnerId" IS NOT NULL AND c.status <> 2
        UNION ALL
        SELECT ${vnd('CASE WHEN sr.status = 3 THEN COALESCE(sr."refundConfirmedAt", sr."createdAt") ELSE COALESCE(sr."exportedAt", sr."createdAt") END')},
               'S:' || sr."supplierId", 0, 0, 0, 0, 0,
               (CASE WHEN sr.status = 3 THEN sr."refundedAmount" ELSE sr."refundAmount" END)::float8
        FROM supplier_returns sr
        WHERE sr.status = 2 OR (sr.status = 3 AND sr."refundType" IN ('cash_refund', 'debt_offset'))
      ),
      daily AS (
        SELECT d, SUM(buy) AS buy, SUM(prod) AS prod, SUM(fx) AS fx, SUM(recv) AS recv,
               SUM(paid) AS paid, SUM(ret) AS ret
        FROM ev GROUP BY d
      )`;
    const bs = this.boundaries(R, T);
    const [bal, flows, mAccts, suppliers, stored] = await Promise.all([
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH ${ev}, bb AS (SELECT * FROM (VALUES ${this.boundaryValues(bs)}) v(k, d))
        SELECT bb.k, COALESCE(SUM(daily.buy + daily.prod + daily.fx + daily.recv - daily.paid - daily.ret), 0)::float8 AS v
        FROM bb LEFT JOIN daily ON daily.d <= bb.d GROUP BY bb.k`),
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH ${ev}, rr AS (SELECT * FROM (VALUES ${this.rangeValues(R)}) v(k, f, t))
        SELECT rr.k, COALESCE(SUM(daily.buy), 0)::float8 AS buy, COALESCE(SUM(daily.prod), 0)::float8 AS prod,
               COALESCE(SUM(daily.fx), 0)::float8 AS fx, COALESCE(SUM(daily.recv), 0)::float8 AS recv,
               COALESCE(SUM(daily.paid), 0)::float8 AS paid, COALESCE(SUM(daily.ret), 0)::float8 AS ret
        FROM rr LEFT JOIN daily ON daily.d BETWEEN rr.f AND rr.t GROUP BY rr.k`),
      // Nợ hiện tại từng nhà sản xuất không gắn NCC (tài khoản M, không có cột lưu sẵn).
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        WITH ${ev}
        SELECT split_part(ev.acct, ':', 2)::int AS id, m.name,
               SUM(ev.buy + ev.prod + ev.fx + ev.recv - ev.paid - ev.ret)::float8 AS debt
        FROM ev JOIN manufacturers m ON m.id = split_part(ev.acct, ':', 2)::int
        WHERE ev.acct LIKE 'M:%' AND ev.d <= ${p.today}::date
        GROUP BY 1, 2`),
      this.qr<Record<string, unknown>[]>(Prisma.sql`
        SELECT code, name, debt::float8 AS debt FROM suppliers WHERE debt > 0
        ORDER BY debt DESC LIMIT 10`),
      this.qr<{ v: number }[]>(Prisma.sql`
        SELECT COALESCE(SUM(debt), 0)::float8 AS v FROM suppliers`),
    ]);

    const b = (k: string) => num(bal.find((r) => r.k === k)?.v);
    const days = (r: Range) => diffDays(r.from, r.to) + 1;
    const per = (r: Range) => {
      const x = flows.find((y) => y.k === r.k);
      const closing = b(`${r.k}_close`);
      const purchases = num(x?.buy);
      const production = num(x?.prod);
      return {
        opening: b(`${r.k}_open`),
        purchases,
        production,
        fx: num(x?.fx),
        refundsReceived: num(x?.recv),
        paid: num(x?.paid),
        returns: num(x?.ret),
        closing,
        dpo:
          purchases + production
            ? closing / ((purchases + production) / days(r))
            : null,
      };
    };
    const mList = mAccts.map((r) => ({
      key: `NSX ${(r.name as string | null) ?? ''}`,
      name: (r.name as string | null) ?? null,
      debt: num(r.debt),
    }));
    const top = [
      ...suppliers.map((r) => ({
        key: (r.code as string | null) ?? '',
        name: (r.name as string | null) ?? null,
        debt: num(r.debt),
      })),
      ...mList.filter((m) => m.debt > 0),
    ]
      .sort((a, c) => c.debt - a.debt)
      .slice(0, 10);
    return {
      ...this.head(q, p),
      current: per(R[0]),
      previous: per(R[1]),
      lastYear: per(R[2]),
      trend: buckets.map((bk, i) => ({
        key: bk.key,
        label: bk.label,
        closing: b(`t${i}_close`),
      })),
      top,
      /** Σ suppliers.debt + Σ nợ tài khoản nhà sản xuất hiện tại (đối chiếu). */
      storedTotal: num(stored[0]?.v) + mList.reduce((t, m) => t + m.debt, 0),
    };
  }
}
