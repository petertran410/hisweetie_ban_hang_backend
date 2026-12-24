/**
 * HỢP ĐỒNG ĐÓNG BĂNG: đối tác đang gọi `products` + `price-books`. Bản đọc mới
 * phải trả JSON giống hệt bản cũ (`testing/legacy-products-contract.ts`) với
 * mọi tổ hợp tham số họ có thể đang dùng. Test này đỏ = đối tác bị ảnh hưởng.
 */
import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PublicApiClientContext } from '../core/public-api-context';
import { PublicApiListQueryDto } from '../dto/public-api-list-query.dto';
import { PublicApiReadService } from '../read/public-api-read.service';
import { FakePrisma, fakeRow } from '../testing/fake-prisma';
import {
  LegacyListQuery,
  LegacyProductsContract,
} from '../testing/legacy-products-contract';
import * as F from './resource-fields';

function buildDb() {
  const day = (n: number) => new Date(Date.UTC(2026, 10, n, 3, 0));
  const products = [
    fakeRow('Product', 1, { id: 1, code: 'SP001', name: 'Bánh quy bơ', isActive: true, updatedAt: day(5) }),
    fakeRow('Product', 2, { id: 2, code: 'SP002', name: 'Kẹo dẻo', isActive: false, updatedAt: day(3) }),
    fakeRow('Product', 3, { id: 3, code: 'SP003', name: 'bánh gạo', isActive: true, updatedAt: day(3) }),
    fakeRow('Product', 4, { id: 4, code: 'KM004', name: 'Quà tặng', isActive: true, updatedAt: day(9) }),
    fakeRow('Product', 5, { id: 5, code: 'SP005', name: 'Socola', isActive: true, updatedAt: day(1) }),
  ];
  const images = [
    fakeRow('ProductImage', 1, { id: 11, productId: 1 }),
    fakeRow('ProductImage', 2, { id: 12, productId: 1 }),
    fakeRow('ProductImage', 3, { id: 13, productId: 3 }),
  ];
  const attributes = [
    fakeRow('ProductAttribute', 1, { id: 21, productId: 1 }),
    fakeRow('ProductAttribute', 2, { id: 22, productId: 4 }),
  ];
  const inventories = [
    fakeRow('Inventory', 1, { id: 31, productId: 1, branchId: 1 }),
    fakeRow('Inventory', 2, { id: 32, productId: 1, branchId: 2 }),
    fakeRow('Inventory', 3, { id: 33, productId: 3, branchId: 1 }),
  ];
  const priceBooks = [
    fakeRow('PriceBook', 1, { id: 1, name: 'Giá sỉ', isActive: true, updatedAt: day(2) }),
    fakeRow('PriceBook', 2, { id: 2, name: 'Giá cũ', isActive: false, updatedAt: day(4) }),
    fakeRow('PriceBook', 3, { id: 3, name: 'Giá lẻ', isActive: true, updatedAt: day(2) }),
  ];
  const details = [
    fakeRow('PriceBookDetail', 1, { id: 41, priceBookId: 1, productId: 1 }),
    fakeRow('PriceBookDetail', 2, { id: 42, priceBookId: 1, productId: 3 }),
    fakeRow('PriceBookDetail', 3, { id: 43, priceBookId: 3, productId: 1 }),
  ];
  return new FakePrisma(
    {
      product: products,
      productImage: images,
      productAttribute: attributes,
      inventory: inventories,
      priceBook: priceBooks,
      priceBookDetail: details,
    },
    {
      product: {
        images: { model: 'productImage', foreignKey: 'productId', isList: true },
        attributes: { model: 'productAttribute', foreignKey: 'productId', isList: true },
        inventories: { model: 'inventory', foreignKey: 'productId', isList: true },
      },
      priceBook: {
        priceBookDetails: { model: 'priceBookDetail', foreignKey: 'priceBookId', isList: true },
      },
    },
  );
}

const client = (scopes: string[]): PublicApiClientContext => ({
  id: 'client-uuid',
  clientId: 'hpa_test',
  name: 'Đối tác test',
  scopes: new Set(scopes),
  allowedBranchIds: [],
  actingUserId: 1,
  rateLimitPerHour: 5000,
});

/** Client cũ sau khi chạy SQL backfill: products + price-books (+ giá vốn nếu họ dùng tồn kho). */
const LEGACY_CLIENT = client([
  'products:read',
  'price-books:read',
  'inventory-cost:read',
]);

const dto = (query: LegacyListQuery) =>
  Object.assign(new PublicApiListQueryDto(), query);

const withoutTimestamp = ({ timestamp, ...rest }: any) => rest;

const LIST_QUERIES: LegacyListQuery[] = [
  {},
  { includeInactive: true },
  { search: 'bánh' },
  { search: 'SP00' },
  { search: 'khong-co' },
  { lastModifiedFrom: '2026-11-03T03:00:00.000Z' },
  { lastModifiedFrom: '2026-11-02T00:00:00Z', lastModifiedTo: '2026-11-05T00:00:00Z' },
  { orderBy: 'name', orderDirection: 'desc' },
  { orderBy: 'id', orderDirection: 'desc' },
  { orderBy: 'createdAt' },
  { orderBy: 'updatedAt', includeInactive: true },
  { pageSize: 2 },
  { pageSize: 2, currentItem: 2, includeInactive: true },
  { currentItem: 50 },
  { include: 'images' },
  { include: 'images,attributes,inventories' },
  { include: ' inventories , images ' },
  { include: 'details,foo' },
  { include: 'images', includeInactive: true, search: 'SP', pageSize: 3 },
];

describe('Hợp đồng đóng băng products / price-books', () => {
  let legacy: LegacyProductsContract;
  let current: PublicApiReadService;

  beforeEach(() => {
    const prisma = buildDb();
    legacy = new LegacyProductsContract(prisma);
    current = new PublicApiReadService(prisma as any, {} as any);
  });

  describe.each(['products', 'price-books'] as const)('%s', (resource) => {
    it.each(LIST_QUERIES)('danh sách với %j giống bản cũ', async (query) => {
      const before = await legacy.list(resource, dto(query));
      const after = await current.list(resource, dto(query), LEGACY_CLIENT);
      expect(withoutTimestamp(after)).toEqual(withoutTimestamp(before));
      expect(typeof after.timestamp).toBe('string');
    });

    it.each([undefined, '', 'inventories', 'images', 'details', 'inventories,details'])(
      'chi tiết theo id, include=%s, giống bản cũ',
      async (include) => {
        for (const id of [1, 2, 3]) {
          const before = await legacy.get(resource, id, include);
          const after = await current.get(resource, id, include, LEGACY_CLIENT);
          expect(withoutTimestamp(after)).toEqual(withoutTimestamp(before));
        }
      },
    );

    it('id không tồn tại → 404 "Resource not found" như cũ', async () => {
      await expect(legacy.get(resource, 999)).rejects.toBeInstanceOf(NotFoundException);
      await expect(current.get(resource, 999, undefined, LEGACY_CLIENT)).rejects.toMatchObject({
        status: 404,
        response: expect.objectContaining({ message: 'Resource not found', error: 'Not Found' }),
      });
    });
  });

  it('includeInactive=false vẫn hiểu là true như bản cũ (implicit conversion)', () => {
    // ValidationPipe toàn cục bật enableImplicitConversion: "false" → true trước
    // @Transform. Bản cũ vì vậy trả cả SP ngừng bán; giữ nguyên để đối tác
    // không thấy dữ liệu đổi. Tài liệu chỉ hướng dẫn includeInactive=true.
    const { plainToInstance } = require('class-transformer');
    const parsed = plainToInstance(
      PublicApiListQueryDto,
      { includeInactive: 'false' },
      { enableImplicitConversion: true },
    );
    expect(parsed.includeInactive).toBe(true);
  });

  it('client không có inventory-cost:read thì tồn kho trong SP không còn giá vốn', async () => {
    const after = await current.list(
      'products',
      dto({ include: 'inventories' }),
      client(['products:read']),
    );
    const inventories = after.data.flatMap((row: any) => row.inventories);
    expect(inventories.length).toBeGreaterThan(0);
    for (const inventory of inventories) expect(inventory).not.toHaveProperty('cost');
  });

  it('whitelist products = mọi cột Product trừ đúng các cột bản cũ đã ẩn', () => {
    const hidden = [
      'kiotVietId',
      'lastSyncedAt',
      'misa_code',
      'misa_company',
      'misa_name',
      'misa_unit',
      'larkRecordId',
      'larkSyncRetries',
      'larkSyncStatus',
      'larkSyncedAt',
    ];
    expect(new Set(F.PRODUCT)).toEqual(
      new Set(scalarColumns('Product').filter((name) => !hidden.includes(name))),
    );
    expect(new Set(F.PRICE_BOOK)).toEqual(
      new Set(
        scalarColumns('PriceBook').filter(
          (name) => !['kiotVietId', 'lastSyncedAt'].includes(name),
        ),
      ),
    );
    expect(new Set(F.PRODUCT_IMAGE)).toEqual(new Set(scalarColumns('ProductImage')));
    expect(new Set(F.PRODUCT_ATTRIBUTE)).toEqual(new Set(scalarColumns('ProductAttribute')));
    expect(new Set(F.INVENTORY)).toEqual(new Set(scalarColumns('Inventory')));
    expect(new Set(F.PRICE_BOOK_DETAIL)).toEqual(new Set(scalarColumns('PriceBookDetail')));
  });
});

/**
 * Nếu test trên đỏ vì schema có CỘT MỚI: bản cũ sẽ tự trả cột đó, bản mới thì
 * không. Quyết định có mở cho đối tác không rồi thêm vào resource-fields.ts.
 */
function scalarColumns(model: string): string[] {
  return Prisma.dmmf.datamodel.models
    .find((item) => item.name === model)!
    .fields.filter((field) => field.kind !== 'object')
    .map((field) => field.name);
}
