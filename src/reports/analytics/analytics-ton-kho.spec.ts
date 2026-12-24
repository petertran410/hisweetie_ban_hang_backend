import { stockKey } from '../../misa-sync/misa-stock.util';
import {
  buildTonKhoWorkbook,
  describeFilters,
} from './analytics-ton-kho-excel';
import {
  matchesMisaCompare,
  misaTotalQty,
  misaTotals,
  MisaComparison,
} from './analytics-ton-kho-misa';
import {
  AnalyticsTonKhoService,
  STOCK_LOG_START,
  matchesStockState,
  resolveStockDate,
} from './analytics-ton-kho.service';

describe('Tồn Kho Theo Ngày', () => {
  const today = '2026-12-23';

  it('ngày xem: bỏ trống / tương lai = hôm nay, trước mốc thẻ kho = mốc đầu', () => {
    expect(resolveStockDate(undefined, today)).toBe(today);
    expect(resolveStockDate('2026-12-31', today)).toBe(today);
    expect(resolveStockDate('2026-12-21', today)).toBe('2026-12-21');
    expect(resolveStockDate('2026-01-01', today)).toBe(STOCK_LOG_START);
  });

  it('lọc tồn kho theo từng chi nhánh, không theo tổng', () => {
    // +5 và -5: tổng bằng 0 nhưng vẫn là có tồn / có chi nhánh âm.
    expect(matchesStockState([5, -5])).toBe(true);
    expect(matchesStockState([5, -5], 'negative')).toBe(true);
    expect(matchesStockState([5, -5], 'positive')).toBe(true);
    expect(matchesStockState([5, -5], 'zero')).toBe(false);
    expect(matchesStockState([], 'zero')).toBe(true);
    expect(matchesStockState([])).toBe(false);
    expect(matchesStockState([], 'all')).toBe(true);
  });

  it('dòng bộ lọc trong file chỉ ghi mục đang chọn', () => {
    expect(describeFilters({}, [])).toBe('Bộ lọc: Tồn kho: Khác 0');
    expect(
      describeFilters(
        { branchIds: [1], brands: ['A', '__blank__'], stock: 'negative' },
        [{ id: 1, name: 'Kho A' }],
      ),
    ).toBe(
      'Bộ lọc: Chi nhánh: Kho A · Thương hiệu: A, (Trống) · Tồn kho: Tồn âm',
    );
  });
});

describe('Báo cáo Tồn Kho Theo Ngày', () => {
  const HCM = 1;
  const product = (id: number, code: string, qty: number) => ({
    id,
    code,
    misa_code: `M-${code}`,
    misa_company: 1,
    name: code,
    unit: 'Bao',
    base_price: 100,
    is_active: true,
    branch_id: HCM,
    qty,
  });

  it('chỉ BSA1 hiện tồn POS theo kg (× 25), tổng và so với Misa cùng số đó', async () => {
    const service = new AnalyticsTonKhoService(
      {
        $queryRaw: () => Promise.resolve([{ id: HCM, name: 'Kho A' }]),
        misaInventoryItem: { findMany: () => Promise.resolve([]) },
      } as never,
      {
        getStockAt: () =>
          Promise.resolve({
            status: 'ok',
            takenAt: null,
            quantities: new Map([[stockKey('KHOHCM', 'M-BSA1'), 60]]),
            items: new Map(),
          }),
      } as never,
    );
    const stub = service as unknown as Record<string, unknown>;
    stub.stockRows = () =>
      Promise.resolve([product(1, 'BSA1', 2.5), product(2, 'BSA2', 3)]);
    stub.priceMap = () => Promise.resolve(new Map());
    stub.qr = () => Promise.resolve([]);

    const report = await service.getReport({}, '2026-12-23');
    const { rows, totals } = report;
    expect(rows.map((r) => [r.code, r.unit, r.stock[HCM], r.total])).toEqual([
      ['BSA1', 'Kg', 62.5, 62.5],
      ['BSA2', 'Bao', 3, 3],
    ]);
    expect(totals).toEqual({ stock: { [HCM]: 65.5 }, total: 65.5 });
    // Giá giữ nguyên, chênh lệch không bị nhân 25 thêm lần nữa.
    expect(rows[0].prices.base).toBe(100);
    expect(rows[0].misa?.cells[HCM]).toMatchObject({ qty: 60, diff: 2.5 });

    // File Excel: Tổng tồn Misa đứng ngay sau Tổng tồn.
    const ws = buildTonKhoWorkbook(report, {}).getWorksheet('Tổng hợp')!;
    const header = ws.getRow(5).values as string[];
    const col = header.indexOf('Tổng tồn');
    expect(header[col + 1]).toBe('Tổng tồn Misa');
    expect([ws.getCell(6, col).value, ws.getCell(6, col + 1).value]).toEqual([
      62.5, 60,
    ]);
  });
});

it('tổng tồn Misa cộng các kho đang so, không có gì để so thì để trống', () => {
  const cell = (qty: number) => ({ qty, diff: 0, unpushed: 0 });
  const row = { unit: null, sharedWith: [] };
  expect(misaTotalQty({ ...row, cells: { 1: cell(0.1), 6: cell(0.2) } })).toBe(
    0.3,
  );
  expect(misaTotalQty({ ...row, cells: {} })).toBeUndefined();
  expect(misaTotalQty(null)).toBeUndefined();
});

describe('So tồn POS với tồn Misa', () => {
  const HCM = 1;
  const HN = 6;
  const pos = (
    code: string,
    misaCode: string | null,
    branchId: number | null,
    qty: number | null,
  ) => ({ code, misaCode, branchId, qty });
  const comparison = new MisaComparison({
    branches: [
      { id: HCM, stockCode: 'KHOHCM' },
      { id: HN, stockCode: 'KHO1' },
    ],
    pos: [
      pos('A1', 'MA', HCM, 6),
      pos('A2', 'ma ', HCM, 4),
      pos('A1', 'MA', HN, 3),
      pos('BSA1', 'MB', HCM, 2),
      pos('C1', 'MC', null, null),
      // Chi nhánh không có kho Misa: không tính vào chênh lệch.
      pos('A1', 'MA', 4, 99),
    ],
    unpushed: [pos('A2', 'MA', HCM, 1)],
    misa: new Map([
      ['KHOHCM\tMA', 11],
      ['KHO1\tMA', 3],
      ['KHOHCM\tMB', 50],
      ['KHO1\tMC', 7],
      ['KHO1\tMX', 8],
    ]),
    misaItems: new Map([
      ['KHOHCM\tMA', { stockCode: 'KHOHCM', itemCode: 'MA' }],
      ['KHO1\tMA', { stockCode: 'KHO1', itemCode: 'MA' }],
      ['KHOHCM\tMB', { stockCode: 'KHOHCM', itemCode: 'MB' }],
      ['KHO1\tMC', { stockCode: 'KHO1', itemCode: 'MC' }],
      ['KHO1\tMX', { stockCode: 'KHO1', itemCode: 'mx' }],
    ]),
    info: new Map([
      ['MA', { name: 'Hàng A', unit: 'Gói' }],
      ['MB', { name: 'Hàng B', unit: 'Kg' }],
      ['MX', { name: 'Hàng X', unit: 'Cái' }],
    ]),
  });
  const a1 = comparison.row('A1', 'MA', 'gói');
  const a2 = comparison.row('A2', 'ma ', 'Hộp');
  const b = comparison.row('BSA1', 'MB', 'Bao');

  it('cộng các mã POS dùng chung mã Misa rồi mới so', () => {
    expect(a1.cells[HCM]).toEqual({ qty: 11, diff: -1, unpushed: 1 });
    expect(a1.cells[HN]).toEqual({ qty: 3, diff: 0, unpushed: 0 });
    expect(a2.cells).toEqual(a1.cells);
    expect(a1.sharedWith).toEqual(['A2']);
  });

  it('quy đổi đơn vị trước khi so, chỉ ghi ĐVT Misa khi khác POS', () => {
    expect(b.cells[HCM]).toEqual({ qty: 50, diff: 0, unpushed: 0 });
    expect(b.unit).toBe('Kg');
    expect(a1.unit).toBeNull();
    expect(a2.unit).toBe('Gói');
  });

  it('nhận ra hàng chỉ còn trên Misa và mã chưa gắn sản phẩm', () => {
    expect(comparison.onlyOnMisa('MC')).toBe(true);
    expect(comparison.onlyOnMisa('MA')).toBe(false);
    expect(comparison.unlinked()).toEqual([
      { misaCode: 'mx', name: 'Hàng X', unit: 'Cái', stock: { [HN]: 8 } },
    ]);
  });

  it('lọc lệch / khớp, tổng không cộng trùng mã dùng chung', () => {
    expect(matchesMisaCompare(a1, 'diff')).toBe(true);
    expect(matchesMisaCompare(b, 'diff')).toBe(false);
    expect(matchesMisaCompare(b, 'match')).toBe(true);
    expect(matchesMisaCompare(null, 'match')).toBe(false);
    expect(matchesMisaCompare(null)).toBe(true);
    expect(
      misaTotals([
        { misaCode: 'MA', misa: a1 },
        { misaCode: 'ma ', misa: a2 },
        { misaCode: 'MB', misa: b },
        { misaCode: null, misa: null },
      ]),
    ).toEqual({
      [HCM]: { qty: 61, diff: -1, unpushed: 1 },
      [HN]: { qty: 3, diff: 0, unpushed: 0 },
    });
  });
});
