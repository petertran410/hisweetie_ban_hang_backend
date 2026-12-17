import { Prisma } from '@prisma/client';
import { originCond, productMultiConds } from '../analytics-reports.service';

const text = (s: Prisma.Sql) => s.sql.replace(/\s+/g, ' ').trim();

describe('Lọc Nguồn gốc (products.middle_name)', () => {
  it('lọc theo mã hàng, không phân biệt hoa thường / khoảng trắng', () => {
    const c = originCond(Prisma.raw('l.product_code'), [
      ' Nhật Bản ',
      'Đài Loan',
    ]);
    expect(text(c)).toBe(
      'l.product_code IN (SELECT po.code FROM products po WHERE lower(btrim(po.middle_name)) IN (?,?))',
    );
    expect(c.values).toEqual(['nhật bản', 'đài loan']);
  });

  it('productMultiConds: thêm điều kiện nguồn gốc theo cột mã hàng, bỏ qua khi rỗng', () => {
    expect(
      productMultiConds({ origins: [] }, 'x', 'x.product_code'),
    ).toHaveLength(0);
    const conds = productMultiConds(
      { brands: ['Lermao'], origins: ['Nhật Bản'] },
      'x',
      'x.product_code',
    );
    expect(conds).toHaveLength(2);
    expect(text(conds[1])).toContain(
      'x.product_code IN (SELECT po.code FROM products po',
    );
  });
});
