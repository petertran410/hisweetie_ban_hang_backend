/**
 * Prisma giả lập trong bộ nhớ, đủ dùng cho test đọc của Public API: hiểu
 * `where` (AND/OR, bằng, in, contains, gte/lte/gt/lt), `orderBy`, `skip/take`,
 * `include` và `select` (kể cả select lồng có where/orderBy).
 * Dữ liệu sinh từ `Prisma.dmmf` nên luôn có ĐỦ cột như bảng thật.
 */
import { Prisma } from '@prisma/client';

type Row = Record<string, any>;

export interface FakeRelation {
  model: string;
  /** Cột trên bảng con trỏ về `id` của bảng cha. */
  foreignKey: string;
  isList: boolean;
  /**
   * Quan hệ ngược (dòng này trỏ tới bảng kia, vd dòng giá → sản phẩm): khi có,
   * lấy dòng bảng kia có `id` = cột `foreignKey` của dòng này.
   */
  belongsTo?: boolean;
}

export type FakeRelations = Record<string, Record<string, FakeRelation>>;

const comparable = (value: any) =>
  value instanceof Date
    ? value.getTime()
    : typeof value?.toNumber === 'function'
      ? value.toNumber()
      : value;

function matches(row: Row, where: any): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]: [string, any]) => {
    if (key === 'AND') return (condition as any[]).every((c) => matches(row, c));
    if (key === 'OR') return (condition as any[]).some((c) => matches(row, c));
    if (key === 'NOT') {
      const list = Array.isArray(condition) ? condition : [condition];
      return !list.some((c) => matches(row, c));
    }
    const value = row[key];
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Date)
    ) {
      return Object.entries(condition).every(([op, operand]: [string, any]) => {
        switch (op) {
          case 'in':
            return (operand as any[]).some(
              (item) => comparable(item) === comparable(value),
            );
          case 'contains': {
            if (value === null || value === undefined) return false;
            const insensitive = condition.mode === 'insensitive';
            const haystack = insensitive ? String(value).toLowerCase() : String(value);
            const needle = insensitive ? String(operand).toLowerCase() : String(operand);
            return haystack.includes(needle);
          }
          case 'startsWith':
            return value != null && String(value).startsWith(operand);
          case 'mode':
            return true;
          case 'not':
            return comparable(value) !== comparable(operand);
          case 'gte':
            return value != null && comparable(value) >= comparable(operand);
          case 'lte':
            return value != null && comparable(value) <= comparable(operand);
          case 'gt':
            return value != null && comparable(value) > comparable(operand);
          case 'lt':
            return value != null && comparable(value) < comparable(operand);
          case 'equals':
            return comparable(value) === comparable(operand);
          default:
            throw new Error(`fake-prisma: chưa hỗ trợ toán tử ${op}`);
        }
      });
    }
    return comparable(value) === comparable(condition);
  });
}

function sortRows(rows: Row[], orderBy: any): Row[] {
  if (!orderBy) return rows;
  const keys: Array<[string, 'asc' | 'desc']> = (
    Array.isArray(orderBy) ? orderBy : [orderBy]
  ).flatMap((item: any) => Object.entries(item) as any);
  return [...rows].sort((left, right) => {
    for (const [field, direction] of keys) {
      const a = comparable(left[field]);
      const b = comparable(right[field]);
      if (a === b) continue;
      // Postgres: NULL đứng cuối khi tăng dần.
      if (a === null || a === undefined) return direction === 'asc' ? 1 : -1;
      if (b === null || b === undefined) return direction === 'asc' ? -1 : 1;
      const result = a < b ? -1 : 1;
      return direction === 'asc' ? result : -result;
    }
    return 0;
  });
}

export class FakePrisma {
  constructor(
    readonly tables: Record<string, Row[]>,
    private readonly relations: FakeRelations,
  ) {
    for (const model of Object.keys(tables)) {
      (this as any)[model] = this.delegate(model);
    }
  }

  async $transaction(work: Promise<unknown>[]) {
    return Promise.all(work);
  }

  private children(model: string, relationName: string, parent: Row, arg: any) {
    const relation = this.relations[model]?.[relationName];
    if (!relation) throw new Error(`fake-prisma: không có quan hệ ${model}.${relationName}`);
    let rows = this.tables[relation.model].filter((row) =>
      relation.belongsTo
        ? row.id === parent[relation.foreignKey]
        : row[relation.foreignKey] === parent.id,
    );
    if (arg && typeof arg === 'object') {
      rows = sortRows(rows.filter((row) => matches(row, arg.where)), arg.orderBy);
      rows = rows.map((row) => this.shape(relation.model, row, arg));
    } else {
      rows = rows.map((row) => ({ ...row }));
    }
    return relation.isList ? rows : (rows[0] ?? null);
  }

  /** Áp include/select như Prisma. */
  private shape(model: string, row: Row, arg: any): Row {
    if (arg?.select) {
      const out: Row = {};
      for (const [key, value] of Object.entries(arg.select)) {
        if (!value) continue;
        if (value === true && !this.relations[model]?.[key]) {
          out[key] = row[key];
        } else {
          out[key] = this.children(model, key, row, value === true ? {} : value);
        }
      }
      return out;
    }
    const out: Row = { ...row };
    for (const [key, value] of Object.entries(arg?.include ?? {})) {
      if (!value) continue;
      out[key] = this.children(model, key, row, value === true ? undefined : value);
    }
    return out;
  }

  private delegate(model: string) {
    const table = () => this.tables[model];
    const findMany = async (arg: any = {}) => {
      let rows = sortRows(table().filter((row) => matches(row, arg.where)), arg.orderBy);
      if (arg.skip) rows = rows.slice(arg.skip);
      if (arg.take !== undefined) rows = rows.slice(0, arg.take);
      return rows.map((row) => this.shape(model, row, arg));
    };
    return {
      findMany,
      count: async (arg: any = {}) =>
        table().filter((row) => matches(row, arg.where)).length,
      findFirst: async (arg: any = {}) => (await findMany({ ...arg, take: 1 }))[0] ?? null,
      findUnique: async (arg: any = {}) => (await findMany({ ...arg, take: 1 }))[0] ?? null,
    };
  }
}

const enumValues = new Map(
  Prisma.dmmf.datamodel.enums.map((item) => [item.name, item.values.map((v) => v.name)]),
);

/**
 * 1 dòng đủ mọi cột scalar của `modelName` theo schema thật. Cột cho phép null
 * thì cứ 3 dòng có 1 dòng null, để test cả cách tuần tự hóa null.
 */
export function fakeRow(modelName: string, seq: number, overrides: Row = {}): Row {
  const model = Prisma.dmmf.datamodel.models.find((m) => m.name === modelName);
  if (!model) throw new Error(`fake-prisma: không có model ${modelName}`);
  const row: Row = {};
  for (const field of model.fields) {
    if (field.kind === 'object') continue;
    let value: any;
    switch (field.type) {
      case 'Int':
        value = seq * 10 + 1;
        break;
      case 'BigInt':
        value = BigInt(seq * 1000 + 7);
        break;
      case 'Float':
        value = seq + 0.5;
        break;
      case 'Decimal':
        value = new Prisma.Decimal(seq * 1000 + 0.25);
        break;
      case 'Boolean':
        value = seq % 2 === 0;
        break;
      case 'DateTime':
        value = new Date(Date.UTC(2026, 0, seq + 1, 8, 30));
        break;
      case 'Json':
        value = { seq };
        break;
      case 'String':
        value = `${field.name}-${seq}`;
        break;
      default:
        value = enumValues.get(field.type)?.[0] ?? `${field.name}-${seq}`;
    }
    if (field.isList) value = [value];
    if (!field.isRequired && seq % 3 === 0) value = null;
    row[field.name] = value;
  }
  return { ...row, ...overrides };
}
