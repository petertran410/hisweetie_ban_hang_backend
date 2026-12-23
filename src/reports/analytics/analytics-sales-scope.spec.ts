import 'reflect-metadata';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { DebtTrackingService } from '../../debt-tracking/debt-tracking.service';
import { SalesScopeQueryDto } from '../dto/sales-scope.dto';
import { AnalyticsDebtService } from './analytics-debt.service';
import type { AnalyticsPrismaService } from './analytics-prisma.service';
import {
  customerScopeConds,
  hasCustomerScope,
  hasSalesScope,
} from './analytics-sales-scope';

/** Như ValidationPipe của main.ts. */
const parse = (query: Record<string, unknown>) =>
  plainToInstance(SalesScopeQueryDto, query, {
    enableImplicitConversion: true,
  });

describe('SalesScopeQueryDto', () => {
  it('nhận 1 giá trị, nhiều giá trị và chuỗi ngăn bởi dấu phẩy', () => {
    expect(parse({ sellerIds: '7' }).sellerIds).toEqual([7]);
    expect(parse({ sellerIds: ['7', '9', '7'] }).sellerIds).toEqual([7, 9]);
    expect(parse({ customerGroupIds: '1,2' }).customerGroupIds).toEqual([1, 2]);
    expect(parse({ debtStatus: 'OVERDUE' }).debtStatus).toEqual(['OVERDUE']);
  });

  it('bỏ trống = không lọc', () => {
    const q = parse({ sellerIds: '', debtStatus: '' });
    expect(q.sellerIds).toBeUndefined();
    expect(q.debtStatus).toBeUndefined();
    expect(hasSalesScope(q)).toBe(false);
  });

  it('chặn giá trị lạ', () => {
    expect(validateSync(parse({ debtStatus: ['OVERDUE', 'X'] }))).toHaveLength(
      1,
    );
    expect(validateSync(parse({ keyCustomer: 'vip' }))).toHaveLength(1);
    expect(
      validateSync(parse({ debtState: 'owing', keyCustomer: 'key' })),
    ).toHaveLength(0);
  });
});

describe('customerScopeConds', () => {
  const col = { id: Prisma.sql`c.id`, code: Prisma.sql`c.code` };

  it('không lọc → không thêm điều kiện; người bán không phải điều kiện khách', () => {
    expect(customerScopeConds({}, col)).toHaveLength(0);
    expect(customerScopeConds({ sellerIds: [1] }, col)).toHaveLength(0);
    expect(hasCustomerScope({ sellerIds: [1] })).toBe(false);
    expect(hasSalesScope({ sellerIds: [1] })).toBe(true);
  });

  it('đích danh khách → so theo mã gốc, lấy cả tài khoản phụ', () => {
    const q = parse({ customerIds: ['5', '8'] });
    expect(q.customerIds).toEqual([5, 8]);
    expect(hasCustomerScope(q)).toBe(true);
    const [cond] = customerScopeConds(q, col);
    expect(cond.sql).toMatch(/^regexp_replace\(c\.code/);
    expect(cond.values).toEqual([5, 8]);
  });

  it('khách thường / không nợ giữ cả hoá đơn không có khách', () => {
    const [normal] = customerScopeConds({ keyCustomer: 'normal' }, col);
    expect(normal.sql).toMatch(/^NOT EXISTS/);
    const [none] = customerScopeConds({ debtState: 'none' }, col, {
      exclude: ['KH1'],
    });
    expect(none.sql).toContain('c.code IS NULL OR');
  });
});

describe('AnalyticsDebtService', () => {
  const account = (id: number, base: string, main: boolean, debt: number) => ({
    id,
    base,
    name: `${base}${main ? '' : ' phụ'}`,
    is_main: main,
    debt,
    groups: null,
  });
  const tracked = (
    customerId: number,
    debtStatus: string,
    overdue: number,
  ) => ({
    customerId,
    debtStatus,
    requiredPaymentAmount: overdue,
    overdueAmount: overdue,
    dueAmount: 0,
    limitOverdueAmount: 0,
    maxDaysOverdue: overdue ? 12 : 0,
    lastPayment: null,
    policy: {
      debtRuleType: 'TERM_DAYS',
      creditLimit: null,
      termDays: 15,
      paymentScheduleDays: null,
      salePic: null,
    },
  });
  const service = new AnalyticsDebtService(
    {
      $queryRaw: () =>
        Promise.resolve([
          account(1, 'KH1', true, 100),
          account(2, 'KH1', false, 50),
          account(3, 'KH2', true, 70),
          account(4, 'KH3', true, -40),
          account(5, 'KH4', true, 30),
        ]),
    } as unknown as AnalyticsPrismaService,
    {
      findAll: () =>
        Promise.resolve({
          data: [
            tracked(1, 'NORMAL', 0),
            tracked(2, 'OVERDUE', 50),
            tracked(5, 'DUE', 0),
          ],
        }),
    } as unknown as DebtTrackingService,
  );

  it('gộp tài khoản chính + phụ: cộng nợ, lấy tình trạng nặng nhất', async () => {
    const kh1 = (await service.families()).find((f) => f.base === 'KH1');
    expect(kh1).toMatchObject({
      name: 'KH1',
      debt: 150,
      required: 50,
      overdue: 50,
      maxDaysOverdue: 12,
      status: 'OVERDUE',
    });
  });

  it('còn nợ mà chưa đặt hạn nợ → NO_TERM; trả trước → không có tình trạng', async () => {
    const list = await service.families();
    expect(list.find((f) => f.base === 'KH2')?.status).toBe('NO_TERM');
    expect(list.find((f) => f.base === 'KH3')?.status).toBeNull();
  });

  it('đổi bộ lọc công nợ thành danh sách mã gốc', async () => {
    expect(await service.bases({})).toBeNull();
    expect(await service.bases({ debtState: 'owing' })).toEqual({
      include: ['KH1', 'KH2', 'KH4'],
    });
    expect(await service.bases({ debtState: 'none' })).toEqual({
      exclude: ['KH1', 'KH2', 'KH4'],
    });
    expect(await service.bases({ debtStatus: ['OVERDUE', 'DUE'] })).toEqual({
      include: ['KH1', 'KH4'],
    });
    // "Không nợ" + "Quá hạn" không có khách nào → lọc ra rỗng, không phải bỏ lọc.
    expect(
      await service.bases({ debtState: 'none', debtStatus: ['OVERDUE'] }),
    ).toEqual({ include: [] });
  });
});
