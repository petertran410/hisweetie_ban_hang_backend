/**
 * `price-book-details`: từng dòng giá của bảng giá. Sửa giá chỉ ghi vào dòng
 * giá (bảng giá không đổi `updatedAt`), nên đồng bộ và webhook phải đi theo
 * `updatedAt` của chính dòng giá thì mới bắt được lúc giá đổi.
 */
import 'reflect-metadata';
import { Prisma } from '@prisma/client';
import { PublicApiClientContext } from '../core/public-api-context';
import {
  PUBLIC_READ_RESOURCES,
  PUBLIC_SCOPE_PRESETS,
  SMAX_RESOURCES,
} from '../core/public-api-scopes';
import { PublicApiListQueryDto } from '../dto/public-api-list-query.dto';
import { PublicApiReadService } from '../read/public-api-read.service';
import { FakePrisma, fakeRow } from '../testing/fake-prisma';
import * as F from './resource-fields';
import {
  RESOURCES,
  isAppendOnly,
  supportsSync,
  supportsWebhook,
} from './resource-registry';

const day = (n: number) => new Date(Date.UTC(2026, 11, n, 3, 0));
const money = (value: number) => new Prisma.Decimal(value);

function buildDb() {
  const products = [
    fakeRow('Product', 1, { id: 1, code: 'SP000001', name: 'Trà sữa', unit: 'Ly' }),
    fakeRow('Product', 2, { id: 2, code: 'SP000002', name: 'Cà phê', unit: 'Ly' }),
  ];
  // Bảng giá 7 không đổi updatedAt dù giá dòng 3 vừa sửa (ngày 9).
  const priceBooks = [
    fakeRow('PriceBook', 1, { id: 7, name: 'Giá sỉ', isActive: true, updatedAt: day(1) }),
    fakeRow('PriceBook', 2, { id: 8, name: 'Giá lẻ', isActive: true, updatedAt: day(1) }),
  ];
  const details = [
    fakeRow('PriceBookDetail', 1, {
      id: 1, priceBookId: 7, productId: 1, price: money(45000), isActive: true,
      createdAt: day(1), updatedAt: day(2),
    }),
    fakeRow('PriceBookDetail', 2, {
      id: 2, priceBookId: 8, productId: 1, price: money(50000), isActive: true,
      createdAt: day(1), updatedAt: day(3),
    }),
    fakeRow('PriceBookDetail', 3, {
      id: 3, priceBookId: 7, productId: 2, price: money(30000), isActive: true,
      createdAt: day(1), updatedAt: day(9),
    }),
    fakeRow('PriceBookDetail', 4, {
      id: 4, priceBookId: 8, productId: 2, price: money(35000), isActive: false,
      createdAt: day(1), updatedAt: day(4),
    }),
  ];
  return new FakePrisma(
    { product: products, priceBook: priceBooks, priceBookDetail: details },
    {
      priceBookDetail: {
        product: { model: 'product', foreignKey: 'productId', isList: false, belongsTo: true },
      },
      priceBook: {
        priceBookDetails: { model: 'priceBookDetail', foreignKey: 'priceBookId', isList: true },
      },
    },
  );
}

const client: PublicApiClientContext = {
  id: 'client-uuid',
  clientId: 'hpa_test',
  name: 'Website test',
  scopes: new Set(['price-book-details:read', 'price-books:read']),
  allowedBranchIds: [],
  actingUserId: 1,
  rateLimitPerHour: 5000,
};

const dto = (query: Record<string, unknown>) =>
  Object.assign(new PublicApiListQueryDto(), query);

const service = () => new PublicApiReadService(buildDb() as any, {} as any);

const ids = (result: { data: any[] }) => result.data.map((row) => row.id);

describe('Public API — giá từng sản phẩm trong bảng giá (price-book-details)', () => {
  describe('danh mục', () => {
    it('whitelist = đủ mọi cột của dòng giá', () => {
      const model = Prisma.dmmf.datamodel.models.find((m) => m.name === 'PriceBookDetail')!;
      const columns = model.fields.filter((f) => f.kind !== 'object').map((f) => f.name);
      expect([...RESOURCES['price-book-details'].fields].sort()).toEqual([...columns].sort());
      // Cùng danh sách với `price-books?include=details` (hợp đồng đối tác cũ).
      expect(RESOURCES['price-book-details'].fields).toBe(F.PRICE_BOOK_DETAIL);
    });

    it('thuộc nhóm bán hàng, có trong mẫu Website / sàn TMĐT', () => {
      expect(PUBLIC_READ_RESOURCES).toContain('price-book-details');
      expect(SMAX_RESOURCES).not.toContain('price-book-details');
      expect(PUBLIC_SCOPE_PRESETS.website.scopes).toContain('price-book-details:read');
    });

    it('có con trỏ và webhook; dòng sửa được gửi lại (không chỉ dòng mới)', () => {
      const def = RESOURCES['price-book-details'];
      expect(supportsSync(def)).toBe(true);
      expect(supportsWebhook(def)).toBe(true);
      expect(isAppendOnly(def)).toBe(false);
    });
  });

  describe('đọc danh sách', () => {
    it('mặc định ẩn dòng giá đã tắt; includeInactive=true thì có', async () => {
      const read = service();
      expect(ids(await read.list('price-book-details', dto({}), client))).toEqual([1, 2, 3]);
      expect(
        ids(await read.list('price-book-details', dto({ includeInactive: true }), client)),
      ).toEqual([1, 2, 4, 3]);
    });

    it('lọc theo bảng giá và sản phẩm (id hoặc mã)', async () => {
      const read = service();
      expect(
        ids(await read.list('price-book-details', dto({ priceBookIds: '7' }), client)),
      ).toEqual([1, 3]);
      expect(
        ids(await read.list('price-book-details', dto({ productCodes: 'SP000002' }), client)),
      ).toEqual([3]);
      expect(
        ids(await read.list('price-book-details', dto({ priceBookIds: '8', productIds: '1' }), client)),
      ).toEqual([2]);
    });

    it('giá là số; include=product kèm mã, tên, đơn vị sản phẩm', async () => {
      const { data }: any = await service().list(
        'price-book-details',
        dto({ priceBookIds: '7', include: 'product' }),
        client,
      );
      expect(data[0]).toMatchObject({ priceBookId: 7, productId: 1, price: 45000 });
      expect(data[0].product).toEqual({ id: 1, code: 'SP000001', name: 'Trà sữa', unit: 'Ly' });
    });

    it('bộ lọc Smax không áp dụng → lỗi rõ ràng', async () => {
      await expect(
        service().list('price-book-details', dto({ pagePids: 'P1' }), client),
      ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'unsupported_filter' }) });
    });
  });

  describe('đồng bộ khi giá đổi', () => {
    it('lastModifiedFrom bắt được dòng giá vừa sửa dù bảng giá không đổi', async () => {
      const read = service();
      const changed = await read.list(
        'price-book-details',
        dto({ lastModifiedFrom: '2026-12-05T00:00:00Z' }),
        client,
      );
      expect(ids(changed)).toEqual([3]);
      const books = await read.list(
        'price-books',
        dto({ lastModifiedFrom: '2026-12-05T00:00:00Z' }),
        client,
      );
      expect(books.data).toEqual([]);
    });

    it('con trỏ theo updatedAt: trang sau chỉ còn dòng sửa sau mốc', async () => {
      const read = service();
      const first: any = await read.list(
        'price-book-details',
        dto({ mode: 'cursor', pageSize: 2, includeInactive: true }),
        client,
      );
      expect(ids(first)).toEqual([1, 2]);
      const second: any = await read.list(
        'price-book-details',
        dto({ cursor: first.nextCursor, pageSize: 2, includeInactive: true }),
        client,
      );
      expect(ids(second)).toEqual([4, 3]);
      expect(second.hasMore).toBe(false);
    });

    it('webhook: gửi cả dòng bị tắt, kèm sản phẩm, chờ độ trễ an toàn', async () => {
      const batch = await service().listChanges('price-book-details', {
        after: { updatedAt: day(2), id: 1 },
        until: day(5),
        client,
      });
      // Dòng 3 sửa ngày 9 > mốc an toàn (ngày 5) → lần quét sau mới gửi.
      expect(batch.rows.map((row) => row.id)).toEqual([2, 4]);
      expect(batch.rows[1]).toMatchObject({ isActive: false, product: { code: 'SP000002' } });
      expect(batch.last).toEqual({ updatedAt: day(4), id: 4 });
    });
  });
});
