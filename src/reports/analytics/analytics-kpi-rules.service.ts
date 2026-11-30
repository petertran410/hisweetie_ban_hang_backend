import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AnalyticsPrismaService } from './analytics-prisma.service';
import { AnalyticsReportsService } from '../analytics-reports.service';
import { KPI_PRODUCT_GROUPS } from './analytics-kpi-sale.service';
import { daxDate, parts, todayVn } from './analytics-period';
import {
  KPI_RULES_FROM,
  KpiRule,
  cleanTexts,
  hasCustomerCond,
  isEmptyRule,
  kpiLockBlocker,
  kpiOwnerCtes,
  kpiPreviewCtes,
  kpiPreviewSet,
  kpiRulesOn,
} from './analytics-kpi-rules';
import {
  KpiRuleDto,
  KpiRulePreviewQueryDto,
  KpiRuleUpdateDto,
  KpiUnitDto,
  KpiUnitTargetsDto,
  KpiUnitUpdateDto,
} from './analytics-kpi-sale.dto';

// Cấu hình › KPI Sale › Quy tắc tính KPI + Chốt tháng (quyền reports:analytics_config).
// Cách dò quy tắc: analytics-kpi-rules.ts. Mọi lần ghi phải gọi changed() để các báo cáo
// đọc lại quy tắc ngay (cache kết quả do AnalyticsCacheInterceptor xoá khi POST/PATCH/DELETE).

const CUSTOMER_TYPE_GROUPS = ['Khách chuỗi', 'Khách lẻ', 'Khách buôn'];
const PREVIEW_LIMIT = 50;

type RuleRow = KpiRule & { unitId: number; note: string | null };

@Injectable()
export class AnalyticsKpiRulesService {
  constructor(
    private prisma: AnalyticsPrismaService,
    private base: AnalyticsReportsService,
  ) {}

  private changed() {
    this.base.invalidateKpiRules();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Dòng KPI + điều kiện
  // ─────────────────────────────────────────────────────────────────────────
  /** Danh sách để chọn trong form: nhân viên (người bán, Sale PIC, gắn chỉ tiêu), nhóm khách. */
  async options() {
    const [people, groups] = await Promise.all([
      this.prisma.$queryRaw<
        { id: number; name: string; code: string; isActive: boolean }[]
      >`
        SELECT id, name, split_part(email, '@', 1) AS code, "isActive"
        FROM users WHERE email NOT LIKE '%@placeholder.local'
        ORDER BY "isActive" DESC, name`,
      this.prisma.$queryRaw<{ id: number; name: string }[]>`
        SELECT id, name FROM customer_groups WHERE is_active ORDER BY name`,
    ]);
    return { people, groups, rulesFrom: KPI_RULES_FROM };
  }

  /** Mọi dòng KPI kèm điều kiện. ready = false: chưa chạy SQL tạo bảng. */
  async list() {
    if (!(await this.base.kpiTablesReady()))
      return { ready: false, rulesFrom: KPI_RULES_FROM, units: [] };
    const [units, rules] = await Promise.all([
      this.prisma.$queryRaw<
        {
          id: number;
          priority: number;
          name: string;
          userId: number;
          userName: string;
          code: string;
          teamName: string | null;
          isActive: boolean;
          note: string | null;
        }[]
      >`
        SELECT k.id, k.priority, k.name, k.user_id AS "userId", u.name AS "userName",
               split_part(u.email, '@', 1) AS code, t.name AS "teamName",
               k.is_active AS "isActive", k.note
        FROM analytics_kpi_units k
        JOIN users u ON u.id = k.user_id
        LEFT JOIN analytics_sale_team_members m ON m.user_id = u.id
        LEFT JOIN analytics_sale_teams t ON t.id = m.team_id AND t.is_sale
        ORDER BY k.priority, k.id`,
      this.rules(),
    ]);
    return {
      ready: true,
      rulesFrom: KPI_RULES_FROM,
      units: units.map((u) => ({
        ...u,
        rules: rules.filter((r) => r.unitId === u.id),
      })),
    };
  }

  private rules(id?: number) {
    return this.prisma.$queryRaw<RuleRow[]>`
      SELECT id, unit_id AS "unitId", COALESCE(seller_ids, '{}') AS "sellerIds",
             COALESCE(sale_pic_ids, '{}') AS "salePicIds",
             COALESCE(customer_group_ids, '{}') AS "customerGroupIds",
             COALESCE(group_name_contains, '{}') AS "groupNameContains",
             COALESCE(name_contains, '{}') AS "nameContains",
             valid_from::text AS "validFrom", valid_to::text AS "validTo",
             is_active AS "isActive", note
      FROM analytics_kpi_rules
      WHERE ${id === undefined ? Prisma.sql`true` : Prisma.sql`id = ${id}`}
      ORDER BY id`;
  }

  async createUnit(d: KpiUnitDto) {
    await this.ensureTables();
    return this.write(Prisma.sql`
      INSERT INTO analytics_kpi_units (priority, name, user_id, is_active, note)
      SELECT COALESCE(MAX(priority), 0) + 1, ${d.name.trim()}, ${d.userId}::int,
             ${d.isActive ?? true}, ${this.blank(d.note)}
      FROM analytics_kpi_units
      RETURNING id`);
  }

  async updateUnit(id: number, d: KpiUnitUpdateDto) {
    await this.ensureTables();
    const has = (k: keyof KpiUnitUpdateDto) =>
      Object.prototype.hasOwnProperty.call(d, k) as boolean;
    return this.write(Prisma.sql`
      UPDATE analytics_kpi_units SET
        name = COALESCE(${d.name?.trim() ?? null}::text, name),
        user_id = COALESCE(${d.userId ?? null}::int, user_id),
        is_active = COALESCE(${d.isActive ?? null}::boolean, is_active),
        note = CASE WHEN ${has('note')} THEN ${this.blank(d.note)}::text ELSE note END,
        updated_at = now()
      WHERE id = ${id} RETURNING id`);
  }

  /** Xếp lại thứ tự ưu tiên theo danh sách id (trên xuống dưới). */
  async reorderUnits(ids: number[]) {
    await this.ensureTables();
    await this.prisma.$executeRaw`
      UPDATE analytics_kpi_units k SET priority = o.pos::int, updated_at = now()
      FROM unnest(${ids}::int[]) WITH ORDINALITY AS o(id, pos)
      WHERE k.id = o.id`;
    this.changed();
    return { success: true };
  }

  async deleteUnit(id: number) {
    await this.ensureTables();
    const [{ n }] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM analytics_kpi_locked_invoices WHERE unit_id = ${id}`;
    if (n > 0)
      throw new BadRequestException(
        'Dòng KPI này có trong tháng đã chốt nên không xoá được. Hãy tắt dòng thay vì xoá.',
      );
    return this.write(
      Prisma.sql`DELETE FROM analytics_kpi_units WHERE id = ${id} RETURNING id`,
    );
  }

  async createRule(d: KpiRuleDto) {
    await this.ensureTables();
    const r = this.checked({
      sellerIds: d.sellerIds ?? [],
      salePicIds: d.salePicIds ?? [],
      customerGroupIds: d.customerGroupIds ?? [],
      groupNameContains: d.groupNameContains ?? [],
      nameContains: d.nameContains ?? [],
      validFrom: d.validFrom || null,
      validTo: d.validTo || null,
    });
    return this.write(Prisma.sql`
      INSERT INTO analytics_kpi_rules
        (unit_id, seller_ids, sale_pic_ids, customer_group_ids, group_name_contains,
         name_contains, valid_from, valid_to, is_active, note)
      SELECT k.id, ${r.sellerIds}::int[], ${r.salePicIds}::int[], ${r.customerGroupIds}::int[],
             ${r.groupNameContains}::text[], ${r.nameContains}::text[],
             ${r.validFrom}::text::date, ${r.validTo}::text::date, ${d.isActive ?? true}, ${this.blank(d.note)}
      FROM analytics_kpi_units k WHERE k.id = ${d.unitId}
      RETURNING id`);
  }

  async updateRule(id: number, d: KpiRuleUpdateDto) {
    await this.ensureTables();
    const [old] = await this.rules(id);
    if (!old) throw new NotFoundException('Không tìm thấy dòng cấu hình');
    // Trường có trong body (kể cả null) mới được ghi; thiếu = giữ nguyên.
    const r = this.checked({
      sellerIds: d.sellerIds ?? old.sellerIds,
      salePicIds: d.salePicIds ?? old.salePicIds,
      customerGroupIds: d.customerGroupIds ?? old.customerGroupIds,
      groupNameContains: d.groupNameContains ?? old.groupNameContains,
      nameContains: d.nameContains ?? old.nameContains,
      validFrom: d.validFrom === undefined ? old.validFrom : d.validFrom,
      validTo: d.validTo === undefined ? old.validTo : d.validTo,
    });
    return this.write(Prisma.sql`
      UPDATE analytics_kpi_rules SET
        seller_ids = ${r.sellerIds}::int[], sale_pic_ids = ${r.salePicIds}::int[],
        customer_group_ids = ${r.customerGroupIds}::int[],
        group_name_contains = ${r.groupNameContains}::text[],
        name_contains = ${r.nameContains}::text[],
        valid_from = ${r.validFrom}::text::date, valid_to = ${r.validTo}::text::date,
        is_active = COALESCE(${d.isActive ?? null}::boolean, is_active),
        note = CASE WHEN ${d.note !== undefined} THEN ${this.blank(d.note)}::text ELSE note END,
        updated_at = now()
      WHERE id = ${id} RETURNING id`);
  }

  async deleteRule(id: number) {
    await this.ensureTables();
    return this.write(
      Prisma.sql`DELETE FROM analytics_kpi_rules WHERE id = ${id} RETURNING id`,
    );
  }

  /** Chuẩn hoá + kiểm tra một điều kiện trước khi ghi. */
  private checked(
    r: Omit<KpiRule, 'id' | 'isActive'>,
  ): Omit<KpiRule, 'id' | 'isActive'> {
    const ids = (l: number[]) => [...new Set(l)];
    const out = {
      sellerIds: ids(r.sellerIds),
      salePicIds: ids(r.salePicIds),
      customerGroupIds: ids(r.customerGroupIds),
      groupNameContains: cleanTexts(r.groupNameContains),
      nameContains: cleanTexts(r.nameContains),
      validFrom: r.validFrom || null,
      validTo: r.validTo || null,
    };
    if (isEmptyRule(out))
      throw new BadRequestException(
        'Điều kiện phải có ít nhất một ô: người bán, Sale PIC, nhóm khách hoặc tên khách',
      );
    if (out.validFrom && out.validTo && out.validFrom > out.validTo)
      throw new BadRequestException('"Từ ngày" phải trước "Đến ngày"');
    return out;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Xem thử khách khớp / kiểm tra quy tắc theo tháng (chỉ đếm, không có doanh số)
  // ─────────────────────────────────────────────────────────────────────────
  /** Khách khớp điều kiện đang nhập + số hoá đơn khớp trong tháng (chưa xét các dòng khác). */
  async preview(q: KpiRulePreviewQueryDto) {
    const rule = {
      sellerIds: q.sellerIds ?? [],
      salePicIds: q.salePicIds ?? [],
      customerGroupIds: q.customerGroupIds ?? [],
      groupNameContains: cleanTexts(q.groupNameContains),
      nameContains: cleanTexts(q.nameContains),
      validFrom: q.validFrom || null,
      validTo: q.validTo || null,
    };
    if (isEmptyRule(rule)) return { total: 0, rows: [], invoices: 0 };
    const set = kpiPreviewSet(rule);
    const { from, to } = this.monthRange(q.year, q.month);
    const [{ n: invoices }] = await this.base.q<{ n: number }[]>(Prisma.sql`
      WITH ${kpiOwnerCtes(set, { from, to })}
      SELECT COUNT(*)::int AS n FROM kpi_own WHERE unit_id IS NOT NULL`);
    if (!hasCustomerCond(rule)) return { total: 0, rows: [], invoices };
    const rows = await this.base.q<
      {
        code: string | null;
        name: string;
        salePic: string | null;
        groups: string | null;
        total: number;
      }[]
    >(Prisma.sql`
      WITH ${kpiPreviewCtes(set)},
      m AS (
        SELECT c.id, c.code, c.name, kc.sale_pic_id, COUNT(*) OVER ()::int AS total
        FROM kpi_rc rc
        JOIN customers c ON c.id = rc.customer_id AND c."isActive"
        JOIN kpi_cust kc ON kc.id = c.id
        ORDER BY c.name LIMIT ${PREVIEW_LIMIT}
      )
      SELECT m.code, m.name, u.name AS "salePic", m.total,
        (SELECT string_agg(cg.name, ', ' ORDER BY cg.name)
         FROM customer_group_details g JOIN customer_groups cg ON cg.id = g."customerGroupId"
         WHERE g."customerId" = m.id) AS groups
      FROM m LEFT JOIN users u ON u.id = m.sale_pic_id
      ORDER BY m.name`);
    return {
      invoices,
      total: rows[0]?.total ?? 0,
      rows: rows.map(({ code, name, salePic, groups }) => ({
        code,
        name,
        salePic,
        groups,
      })),
    };
  }

  /** Quy tắc hiện tại áp lên hoá đơn một tháng: mỗi dòng bao nhiêu, trùng, không ai nhận. */
  async check(year: number, month: number) {
    const { from, to } = this.monthRange(year, month);
    const set = await this.base.kpiRules();
    if (!kpiRulesOn(set))
      return { year, month, total: 0, units: [], overlaps: [], unmatched: [] };
    const ctes = kpiOwnerCtes(set, { from, to }, { ignoreLocks: true });
    const [row] = await this.base.q<
      {
        total: number;
        owned: { unitId: number; ruleId: number; n: number }[];
        hits: { ruleId: number; n: number }[];
        overlaps: { unitIds: number[]; n: number; samples: string[] }[];
        unmatched: {
          salePic: string | null;
          customerType: string | null;
          n: number;
          customers: number;
          samples: string[];
        }[];
      }[]
    >(Prisma.sql`
      WITH ${ctes},
      owned AS (
        SELECT unit_id AS "unitId", rule_id AS "ruleId", COUNT(*)::int AS n
        FROM kpi_own WHERE unit_id IS NOT NULL GROUP BY 1, 2
      ),
      hits AS (
        SELECT rule_id AS "ruleId", COUNT(*)::int AS n FROM kpi_hit GROUP BY 1
      ),
      multi AS (
        SELECT invoice_id, array_agg(unit_id ORDER BY pri, unit_id) AS ids
        FROM (SELECT DISTINCT invoice_id, unit_id, pri FROM kpi_hit) h
        GROUP BY 1 HAVING COUNT(*) > 1
      ),
      dup AS (
        SELECT m.ids AS "unitIds", COUNT(*)::int AS n,
               (array_agg(i.code ORDER BY i.id DESC))[1:5] AS samples
        FROM multi m JOIN invoices i ON i.id = m.invoice_id GROUP BY 1
      ),
      ctype AS (
        SELECT DISTINCT ON (g."customerId") g."customerId" AS cid, cg.name
        FROM customer_group_details g JOIN customer_groups cg ON cg.id = g."customerGroupId"
        WHERE cg.name IN (${Prisma.join(CUSTOMER_TYPE_GROUPS)})
        ORDER BY g."customerId", cg.name
      ),
      unmatched AS (
        SELECT pu.name AS "salePic", ct.name AS "customerType", COUNT(*)::int AS n,
               COUNT(DISTINCT v.customer_id)::int AS customers,
               (array_agg(i.code ORDER BY i.id DESC))[1:3] AS samples
        FROM kpi_own o
        JOIN kpi_inv v ON v.id = o.invoice_id
        JOIN invoices i ON i.id = v.id
        LEFT JOIN kpi_cust kc ON kc.id = v.customer_id
        LEFT JOIN users pu ON pu.id = kc.sale_pic_id
        LEFT JOIN ctype ct ON ct.cid = v.customer_id
        WHERE o.unit_id IS NULL
        GROUP BY 1, 2
      )
      SELECT (SELECT COUNT(*)::int FROM kpi_own) AS total,
        (SELECT COALESCE(json_agg(owned), '[]'::json) FROM owned) AS owned,
        (SELECT COALESCE(json_agg(hits), '[]'::json) FROM hits) AS hits,
        (SELECT COALESCE(json_agg(dup ORDER BY n DESC), '[]'::json) FROM dup) AS overlaps,
        (SELECT COALESCE(json_agg(unmatched ORDER BY n DESC), '[]'::json) FROM unmatched) AS unmatched`);
    const name = new Map(set.units.map((u) => [u.id, u.name]));
    return {
      year,
      month,
      total: row.total,
      units: set.units
        .filter((u) => u.isActive)
        .map((u) => {
          const mine = row.owned.filter((o) => o.unitId === u.id);
          return {
            unitId: u.id,
            name: u.name,
            invoices: mine.reduce((s, o) => s + o.n, 0),
            // hits: hoá đơn khớp điều kiện; invoices: hoá đơn được tính nhờ điều kiện
            // (trừ phần đã thuộc dòng xếp trên hoặc điều kiện trước).
            rules: u.rules
              .filter((r) => r.isActive)
              .map((r) => ({
                ruleId: r.id,
                hits: row.hits.find((h) => h.ruleId === r.id)?.n ?? 0,
                invoices: mine.find((o) => o.ruleId === r.id)?.n ?? 0,
              })),
          };
        }),
      overlaps: row.overlaps.map((o) => ({
        names: o.unitIds.map((id) => name.get(id) ?? `#${id}`),
        invoices: o.n,
        samples: o.samples,
      })),
      unmatched: row.unmatched.map((r) => ({
        salePic: r.salePic,
        customerType: r.customerType,
        invoices: r.n,
        customers: r.customers,
        samples: r.samples,
      })),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Chỉ tiêu KPI của từng dòng (bảng analytics_kpi_revenue_targets / _product_targets)
  // ─────────────────────────────────────────────────────────────────────────
  /** Chỉ tiêu cả năm: productGroup null = KPI doanh số, còn lại = KPI nhóm hàng 2026. */
  async targets(year: number) {
    if (!(await this.base.kpiTablesReady())) return [];
    return this.prisma.$queryRaw<
      {
        unitId: number;
        month: number;
        productGroup: string | null;
        kpiValue: number;
      }[]
    >`
      WITH u AS (
        SELECT k.id, split_part(us.email, '@', 1) AS code
        FROM analytics_kpi_units k JOIN users us ON us.id = k.user_id
      )
      SELECT u.id AS "unitId", t.month, NULL::text AS "productGroup", t.kpi_value::float8 AS "kpiValue"
      FROM analytics_kpi_revenue_targets t JOIN u ON u.code = t.sale_code WHERE t.year = ${year}
      UNION ALL
      SELECT u.id, t.month, t.product_group, t.kpi_value::float8
      FROM analytics_kpi_product_targets t JOIN u ON u.code = t.sale_code WHERE t.year = ${year}
      ORDER BY 1, 2, 3`;
  }

  /** Ghi chỉ tiêu của một dòng KPI (chỉ các ô gửi lên); lương cơ bản đã nhập giữ nguyên. */
  async saveTargets(id: number, d: KpiUnitTargetsDto) {
    await this.ensureTables();
    const [unit] = await this.prisma.$queryRaw<{ code: string }[]>`
      SELECT split_part(u.email, '@', 1) AS code
      FROM analytics_kpi_units k JOIN users u ON u.id = k.user_id WHERE k.id = ${id}`;
    if (!unit) throw new NotFoundException('Không tìm thấy dòng KPI');
    for (const v of d.values) {
      this.monthRange(d.year, v.month);
      if (v.productGroup && !KPI_PRODUCT_GROUPS.includes(v.productGroup))
        throw new BadRequestException(
          `Nhóm hàng "${v.productGroup}" không hợp lệ`,
        );
    }
    const key = (v: { month: number; productGroup?: string | null }) =>
      `${v.month}|${v.productGroup ?? ''}`;
    // Một ô gửi 2 lần: lấy giá trị cuối (ON CONFLICT không ghi 1 dòng 2 lần được).
    const values = [...new Map(d.values.map((v) => [key(v), v])).values()];
    const json = (rows: typeof values) =>
      JSON.stringify(
        rows.map((v) => ({
          m: v.month,
          g: v.productGroup ?? null,
          v: v.kpiValue,
        })),
      );
    await this.prisma.$transaction([
      this.prisma.$executeRaw`
        INSERT INTO analytics_kpi_revenue_targets (year, month, sale_code, kpi_value)
        SELECT ${d.year}::int, r.m, ${unit.code}::text, r.v
        FROM json_to_recordset(${json(values.filter((v) => !v.productGroup))}::json)
          AS r(m int, v float8)
        ON CONFLICT (year, month, sale_code)
        DO UPDATE SET kpi_value = EXCLUDED.kpi_value, updated_at = now()`,
      this.prisma.$executeRaw`
        INSERT INTO analytics_kpi_product_targets (year, month, sale_code, product_group, kpi_value)
        SELECT ${d.year}::int, r.m, ${unit.code}::text, r.g, r.v
        FROM json_to_recordset(${json(values.filter((v) => v.productGroup))}::json)
          AS r(m int, g text, v float8)
        ON CONFLICT (year, month, sale_code, product_group)
        DO UPDATE SET kpi_value = EXCLUDED.kpi_value, updated_at = now()`,
    ]);
    this.changed();
    return { success: true };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Chốt tháng
  // ─────────────────────────────────────────────────────────────────────────
  /**
   * Các tháng từ 11/2026 tới nay: đã chốt chưa, số hoá đơn, hoá đơn phát sinh sau khi chốt.
   * blocker: lý do chưa chốt được (null = chốt được hoặc đã chốt).
   */
  async locks() {
    if (!(await this.base.kpiTablesReady()))
      return { ready: false, months: [] };
    const today = todayVn();
    const now = parts(today);
    const set = await this.base.kpiRules();
    const first = parts(KPI_RULES_FROM);
    const months: { year: number; month: number }[] = [];
    for (
      let y = first.y, m = first.m;
      y * 100 + m <= now.y * 100 + now.m;
      m === 12 ? (y++, (m = 1)) : m++
    )
      months.push({ year: y, month: m });
    const [locked, invoices] = await Promise.all([
      this.prisma.$queryRaw<
        {
          year: number;
          month: number;
          n: number;
          matched: number;
          lockedAt: Date;
          lockedBy: string | null;
        }[]
      >`
        SELECT l.year, l.month, COUNT(*)::int AS n, COUNT(l.unit_id)::int AS matched,
               MAX(l.locked_at) AS "lockedAt", MAX(u.name) AS "lockedBy"
        FROM analytics_kpi_locked_invoices l LEFT JOIN users u ON u.id = l.locked_by
        GROUP BY 1, 2`,
      this.prisma.$queryRaw<
        { year: number; month: number; n: number; late: number }[]
      >`
        SELECT extract(year FROM d)::int AS year, extract(month FROM d)::int AS month,
               COUNT(*)::int AS n, COUNT(*) FILTER (WHERE l.invoice_id IS NULL)::int AS late
        FROM (SELECT id, ("purchaseDate" + interval '7 hour')::date AS d FROM invoices
              WHERE status <> 2
                AND "purchaseDate" >= (${KPI_RULES_FROM}::date - interval '7 hour')) i
        LEFT JOIN analytics_kpi_locked_invoices l ON l.invoice_id = i.id
        GROUP BY 1, 2`,
    ]);
    const at = <T extends { year: number; month: number }>(
      rows: T[],
      k: { year: number; month: number },
    ) => rows.find((r) => r.year === k.year && r.month === k.month);
    return {
      ready: true,
      months: months.reverse().map((k) => {
        const l = at(locked, k);
        const i = at(invoices, k);
        const blocker =
          kpiLockBlocker(k.year, k.month, today, set) ??
          (i?.n ? null : `Tháng ${k.month}/${k.year} chưa có hoá đơn nào`);
        return {
          ...k,
          blocker: l ? null : blocker,
          invoices: i?.n ?? 0,
          locked: !!l,
          lockedAt: l?.lockedAt ?? null,
          lockedBy: l?.lockedBy ?? null,
          lockedInvoices: l?.n ?? 0,
          matchedInvoices: l?.matched ?? 0,
          lateInvoices: l ? (i?.late ?? 0) : 0,
        };
      }),
    };
  }

  async lock(year: number, month: number, userId?: number) {
    await this.ensureTables();
    const { from, to } = this.monthRange(year, month);
    this.changed();
    const set = await this.base.kpiRules();
    const blocker = kpiLockBlocker(year, month, todayVn(), set);
    if (blocker) throw new BadRequestException(blocker);
    if (await this.isLocked(year, month))
      throw new BadRequestException(`Tháng ${month}/${year} đã chốt`);
    const n = await this.prisma.$executeRaw(Prisma.sql`
      WITH ${kpiOwnerCtes(set, { from, to }, { ignoreLocks: true })}
      INSERT INTO analytics_kpi_locked_invoices
        (invoice_id, year, month, unit_id, rule_id, locked_by)
      SELECT invoice_id, ${year}::int, ${month}::int, unit_id, rule_id, ${userId ?? null}::int
      FROM kpi_own
      ON CONFLICT (invoice_id) DO NOTHING`);
    this.changed();
    if (!n)
      throw new BadRequestException(
        `Tháng ${month}/${year} chưa có hoá đơn nào`,
      );
    return { success: true, invoices: n };
  }

  async unlock(year: number, month: number) {
    await this.ensureTables();
    const n = await this.prisma.$executeRaw`
      DELETE FROM analytics_kpi_locked_invoices WHERE year = ${year} AND month = ${month}`;
    this.changed();
    if (!n)
      throw new NotFoundException(`Tháng ${month}/${year} chưa được chốt`);
    return { success: true, invoices: n };
  }

  private async isLocked(year: number, month: number) {
    const [{ ok }] = await this.prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM analytics_kpi_locked_invoices
                     WHERE year = ${year} AND month = ${month}) AS ok`;
    return ok;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Tiện ích
  // ─────────────────────────────────────────────────────────────────────────
  private monthRange(year: number, month: number) {
    const from = daxDate(year, month, 1);
    const to = daxDate(year, month + 1, 0);
    if (to < KPI_RULES_FROM)
      throw new BadRequestException(
        'Quy tắc tính KPI chỉ áp dụng từ tháng 11/2026',
      );
    return { from, to };
  }

  private async ensureTables() {
    if (!(await this.base.kpiTablesReady()))
      throw new BadRequestException(
        'Chưa tạo bảng quy tắc tính KPI trong cơ sở dữ liệu',
      );
  }

  private blank(v?: string | null): string | null {
    const s = v?.trim();
    return s ? s : null;
  }

  private async write(sql: Prisma.Sql) {
    try {
      const rows = await this.prisma.$queryRaw<{ id: number }[]>(sql);
      if (!rows.length)
        throw new NotFoundException('Không tìm thấy dòng cấu hình');
      this.changed();
      return { id: rows[0].id, success: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('duplicate key') || msg.includes('23505'))
        throw new BadRequestException(
          'Nhân viên này đã gắn với một dòng KPI khác',
        );
      throw e;
    }
  }
}
