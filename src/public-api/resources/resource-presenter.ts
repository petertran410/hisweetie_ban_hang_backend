import { RelationDef, ResourceDef } from './resource-registry';

export interface PresentContext {
  /** Có scope `inventory-cost:read`. */
  canSeeCost: boolean;
  /** Rỗng = mọi chi nhánh. */
  allowedBranchIds: readonly number[];
}

function fieldSelect(
  fields: readonly string[],
  costFields: readonly string[] | undefined,
  ctx: PresentContext,
) {
  const select: Record<string, true> = {};
  for (const field of fields) {
    if (!ctx.canSeeCost && costFields?.includes(field)) continue;
    select[field] = true;
  }
  return select;
}

function relationSelect(
  relation: RelationDef,
  ctx: PresentContext,
  extraWhere?: Record<string, unknown>,
) {
  const out: Record<string, unknown> = {};
  if (relation.through) {
    out.select = {
      [relation.through.relation]: {
        select: fieldSelect(relation.through.fields, undefined, ctx),
      },
    };
  } else {
    out.select = fieldSelect(relation.fields, relation.costFields, ctx);
  }
  if (relation.isList && relation.orderBy) out.orderBy = relation.orderBy;
  const where: Record<string, unknown> = { ...(extraWhere ?? {}) };
  if (
    relation.isList &&
    relation.branchField &&
    ctx.allowedBranchIds.length
  ) {
    where[relation.branchField] = { in: [...ctx.allowedBranchIds] };
  }
  if (relation.isList && Object.keys(where).length) out.where = where;
  return out;
}

/** Prisma `select` chỉ gồm trường trong whitelist (+ quan hệ được xin). */
export function buildSelect(
  def: ResourceDef,
  includeKeys: readonly string[],
  ctx: PresentContext,
  /** Điều kiện lọc thêm cho quan hệ con, theo khóa include. */
  relationWhere: Record<string, Record<string, unknown>> = {},
) {
  const select: Record<string, unknown> = fieldSelect(
    def.fields,
    def.costFields,
    ctx,
  );
  for (const key of includeKeys) {
    const relation = def.includes?.[key];
    if (relation) {
      select[relation.relation] = relationSelect(
        relation,
        ctx,
        relationWhere[key],
      );
    }
  }
  return select;
}

/** Chỉ giữ include hợp lệ của resource; giá trị lạ bị bỏ qua như bản cũ. */
export function resolveIncludes(
  def: ResourceDef,
  requested: Iterable<string>,
  extra: readonly string[] = [],
): string[] {
  const keys = new Set<string>(extra);
  for (const key of requested) keys.add(key);
  return [...keys].filter((key) => def.includes?.[key]);
}

export function parseList(value: string | undefined | null): string[] {
  return String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Đổi dòng Prisma sang JSON công khai (Decimal→số, BigInt→chuỗi, Date→ISO). */
export function present(
  def: ResourceDef,
  row: unknown,
  includeKeys: readonly string[],
) {
  const json = toPublicJson(row);
  if (!json || typeof json !== 'object') return json;
  for (const key of includeKeys) {
    const relation = def.includes?.[key];
    if (!relation) continue;
    const outputKey = relation.outputKey ?? relation.relation;
    let value = json[relation.relation];
    if (relation.through && Array.isArray(value)) {
      value = value
        .map((item: any) => item?.[relation.through!.relation])
        .filter(Boolean);
    }
    if (outputKey !== relation.relation) delete json[relation.relation];
    json[outputKey] = value;
  }
  return json;
}

export function toPublicJson(value: any): any {
  if (typeof value === 'bigint') return value.toString();
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (typeof value.toNumber === 'function') return value.toNumber();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => toPublicJson(item));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, toPublicJson(item)]),
  );
}
