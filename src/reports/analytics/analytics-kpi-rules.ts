import { Prisma } from '@prisma/client';
import { IsoDate, addDays, daxDate } from './analytics-period';

// ═══════════════════════════════════════════════════════════════════════════
// Quy tắc tính KPI (Phân tích › Cấu hình › KPI Sale › Quy tắc tính KPI), dùng chung
// cho KPI Sale, Kinh Doanh, Định Kì, Hằng Tuần — thay cách gán theo nhóm khách mang
// mã sale / theo team của Power BI, từ hoá đơn ngày KPI_RULES_FROM.
//   • Dòng KPI (unit): tên hiển thị + nhân viên gắn chỉ tiêu (sale_code = phần trước @
//     của email). Xếp theo priority; một hoá đơn chỉ thuộc MỘT dòng: dòng xếp trên thắng.
//   • Mỗi dòng có nhiều điều kiện (rule) nối bằng HOẶC. Trong một điều kiện, các ô
//     (người bán, Sale PIC, nhóm khách, tên khách, ngày) phải CÙNG đúng; ô trống = không
//     xét; trong một ô đúng một giá trị là đủ.
//   • Sale PIC = customer_debt_policies.sale_pic_id (ô Sale PIC trên khách hàng).
//   • Chuỗi trong tên khách / tên nhóm khớp NGUYÊN CỤM: A2 không khớp A20, BA2.
//   • Hoá đơn của tháng đã chốt lấy dòng KPI đã lưu (kể cả "không thuộc dòng nào").
//   • Chưa khai quy tắc nào → mọi báo cáo chạy cách cũ.
// ═══════════════════════════════════════════════════════════════════════════

/** Ngày hoá đơn đầu tiên tính theo quy tắc; trước đó giữ cách cũ. */
export const KPI_RULES_FROM: IsoDate = '2026-11-01';
/** rep của hoá đơn không khớp quy tắc nào (không trùng mã nhân viên). */
export const KPI_UNMATCHED = '__chua_khop__';
export const KPI_UNMATCHED_LABEL = 'Chưa khớp quy tắc';

export interface KpiRule {
  id: number;
  sellerIds: number[];
  salePicIds: number[];
  customerGroupIds: number[];
  groupNameContains: string[];
  nameContains: string[];
  validFrom: IsoDate | null;
  validTo: IsoDate | null;
  isActive: boolean;
}

export interface KpiUnit {
  id: number;
  priority: number;
  name: string;
  userId: number;
  /** Mã nhân viên (phần trước @ của email) — nối với chỉ tiêu và quy tắc thu nhập. */
  code: string;
  /** Team sale của nhân viên gắn dòng KPI (null = không thuộc team nào). */
  teamId: number | null;
  teamName: string | null;
  isActive: boolean;
  rules: KpiRule[];
}

export interface KpiRuleSet {
  /** Mọi dòng KPI, kể cả dòng đã tắt (tháng đã chốt vẫn cần tên). Rỗng = chạy cách cũ. */
  units: KpiUnit[];
  /** Dòng KPI có trong tháng đã chốt. */
  lockedUnits: { unitId: number; year: number; month: number }[];
  /** Quan hệ (invoice_id, unit_id, rule_id) của các tháng đã chốt; null = chưa chốt tháng nào. */
  lockedSql: Prisma.Sql | null;
}

export const KPI_RULES_OFF: KpiRuleSet = {
  units: [],
  lockedUnits: [],
  lockedSql: null,
};

/** Bật cách tính mới: có ít nhất một điều kiện đang dùng, hoặc đã chốt tháng nào đó. */
export function kpiRulesOn(set: KpiRuleSet): boolean {
  return !!set.lockedSql || hasActiveRules(set);
}

/** Kỳ kết thúc ở `to` có hoá đơn tính theo quy tắc không. */
export function kpiRulesApply(set: KpiRuleSet, to: IsoDate): boolean {
  return to >= KPI_RULES_FROM && kpiRulesOn(set);
}

/** Có ít nhất một điều kiện đang bật của dòng KPI đang bật. */
export function hasActiveRules(set: KpiRuleSet): boolean {
  return set.units.some((u) => u.isActive && u.rules.some((r) => r.isActive));
}

/**
 * Vì sao chưa chốt được tháng (null = chốt được). Chỉ chốt khi tháng đã kết thúc (giờ VN):
 * chốt sớm thì hoá đơn bán sau đó nằm ngoài bản chốt.
 */
export function kpiLockBlocker(
  year: number,
  month: number,
  today: IsoDate,
  set: KpiRuleSet,
): string | null {
  const last = daxDate(year, month + 1, 0);
  if (today <= last) {
    const next = addDays(last, 1).split('-').reverse().join('/');
    return `Tháng ${month}/${year} chưa kết thúc, chốt được từ ngày ${next}`;
  }
  return hasActiveRules(set) ? null : 'Chưa khai quy tắc tính KPI';
}

/** Bỏ khoảng trắng thừa, chuỗi rỗng và chuỗi trùng (không phân biệt hoa thường). */
export function cleanTexts(list: string[] | null | undefined): string[] {
  const out = new Map<string, string>();
  for (const s of list ?? []) {
    const v = s.normalize('NFC').trim().replace(/\s+/g, ' ');
    if (v && !out.has(v.toLowerCase())) out.set(v.toLowerCase(), v);
  }
  return [...out.values()];
}

/**
 * Biểu thức (cú pháp regex của Postgres, dùng với ~*) khớp nguyên cụm một trong các
 * chuỗi: hai bên không được dính chữ / số khác. null = không có chuỗi nào.
 */
export function nameRegex(list: string[] | null | undefined): string | null {
  const parts = cleanTexts(list).map((s) =>
    s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'),
  );
  return parts.length
    ? `(^|[^[:alnum:]])(${parts.join('|')})([^[:alnum:]]|$)`
    : null;
}

type RuleConds = Pick<
  KpiRule,
  | 'sellerIds'
  | 'salePicIds'
  | 'customerGroupIds'
  | 'groupNameContains'
  | 'nameContains'
>;

/** Điều kiện có ô nào liên quan tới khách (PIC, nhóm, tên) không. */
export function hasCustomerCond(r: Omit<RuleConds, 'sellerIds'>): boolean {
  return (
    r.salePicIds.length > 0 ||
    r.customerGroupIds.length > 0 ||
    cleanTexts(r.groupNameContains).length > 0 ||
    cleanTexts(r.nameContains).length > 0
  );
}

/** Điều kiện phải có ít nhất một ô, nếu không sẽ khớp mọi hoá đơn. */
export function isEmptyRule(r: RuleConds): boolean {
  return r.sellerIds.length === 0 && !hasCustomerCond(r);
}

const orNull = <T>(list: T[]): T[] | null => (list.length ? list : null);

const ruleRow = (r: KpiRule, u: KpiUnit) => ({
  id: r.id,
  unit_id: u.id,
  pri: u.priority,
  sellers: orNull(r.sellerIds),
  pics: orNull(r.salePicIds),
  grps: orNull(r.customerGroupIds),
  grx: nameRegex(r.groupNameContains),
  nrx: nameRegex(r.nameContains),
  has_cust: hasCustomerCond(r),
  has_grp:
    r.customerGroupIds.length > 0 || cleanTexts(r.groupNameContains).length > 0,
  f: r.validFrom,
  t: r.validTo,
});

/** kpi_rule: các điều kiện đang dùng của các dòng KPI đang bật. */
function ruleCte(units: KpiUnit[]): Prisma.Sql {
  const rows = units
    .filter((u) => u.isActive)
    .flatMap((u) =>
      u.rules
        .filter((r) => r.isActive && !isEmptyRule(r))
        .map((r) => ruleRow(r, u)),
    );
  return Prisma.sql`
      kpi_rule AS MATERIALIZED (
        SELECT * FROM json_to_recordset(${JSON.stringify(rows)}::json) AS r(
          id int, unit_id int, pri int, sellers int[], pics int[], grps int[],
          grx text, nrx text, has_cust boolean, has_grp boolean, f date, t date)
      )`;
}

/** kpi_rc: (điều kiện, khách) với khách thoả hết các ô liên quan tới khách. Cần kpi_rule. */
export function kpiCustomerCtes(): Prisma.Sql {
  return Prisma.sql`
      kpi_gc AS MATERIALIZED (
        SELECT DISTINCT r.id AS rule_id, d."customerId" AS customer_id
        FROM kpi_rule r
        JOIN customer_groups cg
          ON (cg.id = ANY(r.grps) OR normalize(cg.name, NFC) ~* r.grx)
        JOIN customer_group_details d ON d."customerGroupId" = cg.id
        WHERE r.has_grp
      ),
      kpi_cust AS MATERIALIZED (
        SELECT c.id, normalize(c.name, NFC) AS name, p.sale_pic_id
        FROM customers c LEFT JOIN customer_debt_policies p ON p.customer_id = c.id
      ),
      kpi_rc AS MATERIALIZED (
        SELECT r.id AS rule_id, c.id AS customer_id
        FROM kpi_rule r
        JOIN kpi_cust c ON (r.pics IS NULL OR c.sale_pic_id = ANY(r.pics))
                       AND (r.nrx IS NULL OR c.name ~* r.nrx)
        LEFT JOIN kpi_gc g ON g.rule_id = r.id AND g.customer_id = c.id
        WHERE r.has_cust AND (NOT r.has_grp OR g.customer_id IS NOT NULL)
      )`;
}

/** kpi_hit: mọi cặp (hoá đơn, điều kiện) khớp. Cần kpi_rule, kpi_rc, kpi_inv. */
function hitCte(): Prisma.Sql {
  const dates = Prisma.sql`(r.f IS NULL OR i.d >= r.f) AND (r.t IS NULL OR i.d <= r.t)`;
  return Prisma.sql`
      kpi_rs AS MATERIALIZED (
        SELECT DISTINCT r.id AS rule_id, s.seller_id
        FROM kpi_rule r CROSS JOIN LATERAL unnest(r.sellers) AS s(seller_id)
      ),
      kpi_hit AS (
        SELECT i.id AS invoice_id, r.unit_id, r.id AS rule_id, r.pri
        FROM kpi_inv i
        JOIN kpi_rc rc ON rc.customer_id = i.customer_id
        JOIN kpi_rule r ON r.id = rc.rule_id
        WHERE (r.sellers IS NULL OR i.seller_id = ANY(r.sellers)) AND ${dates}
        UNION ALL
        SELECT i.id, r.unit_id, r.id, r.pri
        FROM kpi_inv i
        JOIN kpi_rs rs ON rs.seller_id = i.seller_id
        JOIN kpi_rule r ON r.id = rs.rule_id
        WHERE NOT r.has_cust AND ${dates}
      )`;
}

/**
 * Các CTE của bộ dò quy tắc cho hoá đơn từ KPI_RULES_FROM (nối dấu phẩy ở giữa, không ở cuối):
 *   kpi_unit — dòng KPI (id, code, name, user_id, team_id, team_name)
 *   kpi_inv  — hoá đơn cần dò (id, customer_id, seller_id, d)
 *   kpi_hit  — mọi (hoá đơn, điều kiện) khớp, chưa xét thứ tự
 *   kpi_own  — mỗi hoá đơn một dòng: unit_id, rule_id (NULL = không thuộc dòng KPI nào)
 * ignoreLocks: bỏ qua bản chốt (màn kiểm tra quy tắc, lúc chốt tháng).
 */
export function kpiOwnerCtes(
  set: KpiRuleSet,
  range: { from?: IsoDate; to?: IsoDate } = {},
  opts: { ignoreLocks?: boolean } = {},
): Prisma.Sql {
  const from =
    range.from && range.from > KPI_RULES_FROM ? range.from : KPI_RULES_FROM;
  const toCond = range.to
    ? Prisma.sql`AND i."purchaseDate" < (${range.to}::date + 1 - interval '7 hour')`
    : Prisma.empty;
  const units = set.units.map((u) => ({
    id: u.id,
    pri: u.priority,
    code: u.code,
    name: u.name,
    user_id: u.userId,
    team_id: u.teamId,
    team_name: u.teamName,
  }));
  const locked = opts.ignoreLocks ? null : set.lockedSql;
  const own = locked
    ? Prisma.sql`
        SELECT i.id AS invoice_id,
               CASE WHEN l.invoice_id IS NOT NULL THEN l.unit_id ELSE b.unit_id END AS unit_id,
               CASE WHEN l.invoice_id IS NOT NULL THEN l.rule_id ELSE b.rule_id END AS rule_id
        FROM kpi_inv i
        LEFT JOIN (${locked}) l ON l.invoice_id = i.id
        LEFT JOIN kpi_best b ON b.invoice_id = i.id`
    : Prisma.sql`
        SELECT i.id AS invoice_id, b.unit_id, b.rule_id
        FROM kpi_inv i LEFT JOIN kpi_best b ON b.invoice_id = i.id`;
  return Prisma.sql`
      kpi_unit AS MATERIALIZED (
        SELECT * FROM json_to_recordset(${JSON.stringify(units)}::json) AS u(
          id int, pri int, code text, name text, user_id int, team_id int, team_name text)
      ),
      ${ruleCte(set.units)},
      ${kpiCustomerCtes()},
      kpi_inv AS MATERIALIZED (
        SELECT i.id, i."customerId" AS customer_id, i."soldById" AS seller_id,
               (i."purchaseDate" + interval '7 hour')::date AS d
        FROM invoices i
        WHERE i.status <> 2
          AND i."purchaseDate" >= (${from}::date - interval '7 hour')
          ${toCond}
      ),
      ${hitCte()},
      kpi_best AS (
        SELECT DISTINCT ON (invoice_id) invoice_id, unit_id, rule_id
        FROM kpi_hit ORDER BY invoice_id, pri, unit_id, rule_id
      ),
      kpi_own AS MATERIALIZED (${own})`;
}

/** Bộ quy tắc chỉ gồm MỘT điều kiện đang nhập (nút "Xem thử" trên form). */
export function kpiPreviewSet(
  rule: Omit<KpiRule, 'id' | 'isActive'>,
): KpiRuleSet {
  return {
    ...KPI_RULES_OFF,
    units: [
      {
        id: 0,
        priority: 0,
        name: '',
        userId: 0,
        code: '',
        teamId: null,
        teamName: null,
        isActive: true,
        rules: [{ ...rule, id: 0, isActive: true }],
      },
    ],
  };
}

/** Các CTE tìm khách khớp điều kiện của kpiPreviewSet. */
export function kpiPreviewCtes(set: KpiRuleSet): Prisma.Sql {
  return Prisma.sql`${ruleCte(set.units)}, ${kpiCustomerCtes()}`;
}

/** Hoá đơn (alias i) tính theo cách cũ: trước KPI_RULES_FROM; rỗng khi chưa có quy tắc. */
export function kpiOldInvoiceCond(set: KpiRuleSet): Prisma.Sql {
  return kpiRulesOn(set)
    ? Prisma.sql`AND i."purchaseDate" < (${KPI_RULES_FROM}::date - interval '7 hour')`
    : Prisma.empty;
}

/** Mã nhân viên có chỉ tiêu được cộng trong tháng (null = mọi chỉ tiêu, cách cũ). */
export function kpiTargetCodes(
  set: KpiRuleSet,
  year: number,
  month: number,
): Set<string> | null {
  if (!kpiRulesOn(set) || daxDate(year, month + 1, 0) < KPI_RULES_FROM)
    return null;
  const locked = new Set(
    set.lockedUnits
      .filter((l) => l.year === year && l.month === month)
      .map((l) => l.unitId),
  );
  return new Set(
    set.units
      .filter((u) => u.isActive || locked.has(u.id))
      .map((u) => u.code.toLowerCase()),
  );
}

/**
 * Điều kiện SQL của kpiTargetCodes trên bảng chỉ tiêu (alias t: year, month, sale_code):
 * từ tháng của KPI_RULES_FROM chỉ lấy chỉ tiêu của nhân viên có dòng KPI. Chưa khai quy
 * tắc → mọi chỉ tiêu (Kinh Doanh, Định Kì chạy cách cũ).
 */
export function kpiTargetCond(set: KpiRuleSet, alias = 't'): Prisma.Sql {
  if (!kpiRulesOn(set)) return Prisma.sql`true`;
  const t = Prisma.raw(alias);
  const fromYm =
    Number(KPI_RULES_FROM.slice(0, 4)) * 100 +
    Number(KPI_RULES_FROM.slice(5, 7));
  return Prisma.sql`(${t}.year * 100 + ${t}.month < ${fromYm} OR ${kpiUnitTargetCond(set, alias)})`;
}

/** Chỉ tiêu của nhân viên gắn dòng KPI: dòng đang bật, hoặc có trong tháng đã chốt. */
export function kpiUnitTargetCond(set: KpiRuleSet, alias = 't'): Prisma.Sql {
  const t = Prisma.raw(alias);
  const active = set.units
    .filter((u) => u.isActive)
    .map((u) => u.code.toLowerCase());
  const byId = new Map(set.units.map((u) => [u.id, u.code.toLowerCase()]));
  const locked = set.lockedUnits
    .filter((l) => byId.has(l.unitId))
    .map((l) => `${l.year * 100 + l.month}|${byId.get(l.unitId)}`);
  return Prisma.sql`(lower(${t}.sale_code) = ANY(${active}::text[])
    OR ((${t}.year * 100 + ${t}.month)::text || '|' || lower(${t}.sale_code)) = ANY(${locked}::text[]))`;
}
