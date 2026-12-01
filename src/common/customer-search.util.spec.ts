import { PrismaService } from '../prisma/prisma.service';
import {
  searchCustomerIds,
  searchCustomersAndSavedNames,
} from './customer-search.util';

// Tên, mã đều là dữ liệu giả.
const SOURCE = { table: 'cash_flows', column: 'partnerName' };

function prismaWith(
  customers: { id: number; name: string; isActive?: boolean }[],
  names: string[] = [],
) {
  // Câu lấy tên chép sẵn là câu duy nhất có DISTINCT.
  const $queryRaw = jest.fn((strings: readonly string[]) =>
    Promise.resolve(
      strings.join(' ').includes('DISTINCT')
        ? names.map((name) => ({ name }))
        : customers.map((c) => ({
            code: `KH${c.id}`,
            contactNumber: null,
            phone: null,
            isActive: true,
            ...c,
          })),
    ),
  );
  return { prisma: { $queryRaw } as unknown as PrismaService, $queryRaw };
}

describe('searchCustomerIds', () => {
  it('khách ngừng hoạt động khớp chặt không che khách đang hoạt động', async () => {
    const { prisma } = prismaWith([
      { id: 1, name: 'Ms Thanh Hà - HN', isActive: false },
      { id: 2, name: 'Ms Thanh Hằng - HN' },
    ]);
    expect(await searchCustomerIds(prisma, 'thanh ha')).toEqual([2, 1]);
  });

  it('câu rỗng hoặc toàn dấu câu thì không hỏi DB', async () => {
    const { prisma, $queryRaw } = prismaWith([{ id: 1, name: 'Ms Thanh Hà' }]);
    expect(await searchCustomerIds(prisma, ' - () ')).toEqual([]);
    expect($queryRaw).not.toHaveBeenCalled();
  });
});

describe('searchCustomersAndSavedNames', () => {
  it('tên chép khác tên hiện tại, hoặc phiếu không gắn khách, vẫn ra', async () => {
    const { prisma } = prismaWith(
      [{ id: 1, name: 'Ms Thanh Hằng - Gò Vấp (Sale 4)' }],
      ['Ms Thanh Hằng - Gò Vấp (Sale 1)', 'Chị Hằng Thanh'],
    );
    expect(
      await searchCustomersAndSavedNames(prisma, 'hằng thanh', SOURCE),
    ).toEqual({
      customerIds: [1],
      names: ['Ms Thanh Hằng - Gò Vấp (Sale 1)', 'Chị Hằng Thanh'],
    });
  });

  it('đã có khách khớp đúng dấu thì không lấy tên chép chỉ giống khi bỏ dấu', async () => {
    const { prisma } = prismaWith(
      [{ id: 1, name: 'Ms Thanh Hằng - Gò Vấp' }],
      ['Chị Thành Hàng'],
    );
    expect(
      await searchCustomersAndSavedNames(prisma, 'thanh hằng', SOURCE),
    ).toEqual({ customerIds: [1], names: [] });
  });

  it('không có khách nào thì tên chép được nới như thường', async () => {
    const { prisma } = prismaWith([], ['Chị Thanh Hàng']);
    expect(
      await searchCustomersAndSavedNames(prisma, 'thanh hằng', SOURCE),
    ).toEqual({ customerIds: [], names: ['Chị Thanh Hàng'] });
  });

  it('không khớp gì thì rỗng cả hai', async () => {
    const { prisma } = prismaWith([], []);
    expect(
      await searchCustomersAndSavedNames(prisma, 'HD123456', SOURCE),
    ).toEqual({ customerIds: [], names: [] });
  });
});
