/**
 * BẢN SAO logic đọc `products` + `price-books` của Public API trước khi viết lại
 * (public-api.service.ts, 2026-12). KHÔNG dùng khi chạy thật — chỉ để test hợp
 * đồng và script so sánh `prisma/scripts/compare-public-api-products.ts` chứng
 * minh bản mới trả dữ liệu giống hệt cho đối tác đang dùng.
 *
 * Không sửa file này: nó là "đáp án" của hợp đồng cũ.
 */
import { NotFoundException } from '@nestjs/common';

export interface LegacyListQuery {
  lastModifiedFrom?: string;
  lastModifiedTo?: string;
  pageSize?: number;
  currentItem?: number;
  orderBy?: string;
  orderDirection?: 'asc' | 'desc';
  includeInactive?: boolean;
  search?: string;
  include?: string;
}

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

export class LegacyProductsContract {
  constructor(private readonly prisma: any) {}

  async list(resource: 'products' | 'price-books', query: LegacyListQuery) {
    const pageSize = Math.min(
      Math.max(query.pageSize || DEFAULT_PAGE_SIZE, 1),
      MAX_PAGE_SIZE,
    );
    const currentItem = Math.max(query.currentItem || 0, 0);
    const include = new Set(
      (query.include || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    );
    const result =
      resource === 'products'
        ? await this.listProducts(query, currentItem, pageSize, include)
        : await this.listPriceBooks(query, currentItem, pageSize, include);
    return {
      total: result.total,
      pageSize,
      currentItem,
      data: result.rows.map((row: any) => this.mapResource(resource, row)),
      timestamp: new Date().toISOString(),
    };
  }

  async get(
    resource: 'products' | 'price-books',
    id: number,
    includeParam?: string,
  ) {
    const include = new Set(
      (includeParam || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    );
    const data =
      resource === 'products'
        ? await this.prisma.product.findUnique({
            where: { id },
            include: {
              images: true,
              attributes: true,
              inventories: include.has('inventories'),
            },
          })
        : await this.prisma.priceBook.findUnique({
            where: { id },
            include: { priceBookDetails: include.has('details') },
          });
    if (!data) throw new NotFoundException('Resource not found');
    return {
      data: this.mapResource(resource, data),
      timestamp: new Date().toISOString(),
    };
  }

  private async listProducts(
    query: LegacyListQuery,
    skip: number,
    take: number,
    include: Set<string>,
  ) {
    const where = this.timestampWhere(query, {
      ...(query.includeInactive ? {} : { isActive: true }),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { code: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    });
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        include: {
          images: include.has('images'),
          attributes: include.has('attributes'),
          inventories: include.has('inventories'),
        },
        orderBy: this.orderBy(query),
        skip,
        take,
      }),
    ]);
    return { total, rows };
  }

  private async listPriceBooks(
    query: LegacyListQuery,
    skip: number,
    take: number,
    include: Set<string>,
  ) {
    const where = this.timestampWhere(
      query,
      query.includeInactive ? {} : { isActive: true },
    );
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.priceBook.count({ where }),
      this.prisma.priceBook.findMany({
        where,
        include: { priceBookDetails: include.has('details') },
        orderBy: this.orderBy(query),
        skip,
        take,
      }),
    ]);
    return { total, rows };
  }

  private orderBy(query: LegacyListQuery) {
    const direction: 'asc' | 'desc' =
      query.orderDirection === 'desc' ? 'desc' : 'asc';
    const field = query.orderBy || 'updatedAt';
    if (field === 'id') return [{ id: direction }];
    return [{ [field]: direction }, { id: direction }] as any;
  }

  private mapResource(resource: 'products' | 'price-books', row: any): any {
    const base = this.toJson(row);
    if (resource === 'products') {
      const {
        kiotVietId,
        lastSyncedAt,
        misa_code,
        misa_company,
        misa_name,
        misa_unit,
        larkRecordId,
        larkSyncRetries,
        larkSyncStatus,
        larkSyncedAt,
        ...product
      } = base;
      return product;
    }
    const { kiotVietId, lastSyncedAt, ...rest } = base;
    return rest;
  }

  private timestampWhere(
    query: LegacyListQuery,
    extra: Record<string, unknown> = {},
  ) {
    const and: Record<string, unknown>[] = [extra];
    if (query.lastModifiedFrom || query.lastModifiedTo) {
      and.push({
        updatedAt: {
          ...(query.lastModifiedFrom
            ? { gte: new Date(query.lastModifiedFrom) }
            : {}),
          ...(query.lastModifiedTo
            ? { lte: new Date(query.lastModifiedTo) }
            : {}),
        },
      });
    }
    return { AND: and } as any;
  }

  private toJson(value: any): any {
    if (typeof value === 'bigint') return value.toString();
    if (value === null || value === undefined || typeof value !== 'object')
      return value;
    if (typeof value.toNumber === 'function') return value.toNumber();
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map((item) => this.toJson(item));
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, this.toJson(item)]),
    );
  }
}
