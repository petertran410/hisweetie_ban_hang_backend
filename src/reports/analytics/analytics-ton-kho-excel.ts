import * as ExcelJS from 'exceljs';
import {
  TON_KHO_BLANK,
  type StockState,
  type TonKhoQueryDto,
} from './analytics-ton-kho.dto';
import {
  misaTotal,
  type MisaCell,
  type MisaOnlyRow,
} from './analytics-ton-kho-misa';
import {
  PRICE_COLUMNS,
  UNPUSHED_DAYS,
  type TonKhoReport,
  type TonKhoRow,
} from './analytics-ton-kho.service';

// File Excel của Phân tích › Tồn Kho Theo Ngày: đúng các dòng đang lọc trên màn hình.
//   Sheet "Tổng hợp": 1 dòng / sản phẩm, mỗi chi nhánh 1 cột.
//   Sheet "Chi tiết theo chi nhánh": 1 dòng / sản phẩm × chi nhánh có tồn.
//   Sheet "Chỉ có trên Misa": mã còn tồn trên Misa mà chưa gắn với sản phẩm POS nào.

// Số nguyên không có phần thập phân (tránh hiện "2,000."); số lẻ tối đa 4 chữ số.
const INT_FMT = '#,##0;[Red]-#,##0';
const DEC_FMT = '#,##0.####;[Red]-#,##0.####';
const HEADER_ROW = 5;

const STOCK_STATE_LABELS: Record<StockState, string> = {
  nonzero: 'Khác 0',
  positive: 'Còn hàng',
  negative: 'Tồn âm',
  zero: 'Hết hàng',
  all: 'Tất cả sản phẩm',
};

const dateVn = (iso: string) => iso.split('-').reverse().join('/');
const timeVn = (iso: string) =>
  new Date(iso).toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    dateStyle: 'short',
    timeStyle: 'short',
  });

function misaNote({ misa }: TonKhoReport): string {
  if (misa.status !== 'ok') return ' Chưa có số tồn trên Misa của ngày này.';
  return (
    ` Tồn Misa ${misa.takenAt ? `lấy lúc ${timeVn(misa.takenAt)}` : 'là số đã lưu cuối ngày'}, tính theo đơn vị Misa; Chênh lệch = tồn POS − tồn Misa,` +
    ' so theo mã Misa (các mã POS dùng chung 1 mã Misa được cộng lại, nên cùng số ở các dòng đó).' +
    ' Chênh lệch tổng tồn tính cả chi nhánh không có kho trên Misa.' +
    ` Bán, chưa đẩy Misa: hóa đơn bán trong ${UNPUSHED_DAYS} ngày gần nhất mà đến hết ngày xem chưa đẩy sang Misa.`
  );
}

type Kind = 'text' | 'total' | 'number';
interface Col<T> {
  header: string;
  width: number;
  /** total: số có dòng TỔNG · number: số không cộng (giá). */
  kind: Kind;
  value: (row: T) => string | number | null | undefined;
}

/** Bộ lọc đang áp dụng, ghi vào đầu file. */
export function describeFilters(
  q: TonKhoQueryDto,
  branches: { id: number; name: string }[],
): string {
  const list = (values?: string[]) =>
    values?.map((v) => (v === TON_KHO_BLANK ? '(Trống)' : v)).join(', ');
  const parts: [string, string | undefined][] = [
    [
      'Chi nhánh',
      q.branchIds?.length ? branches.map((b) => b.name).join(', ') : undefined,
    ],
    ['Loại hàng', list(q.productTypes)],
    ['Nguồn gốc', list(q.origins)],
    ['Danh mục', list(q.categories)],
    ['Thương hiệu', list(q.brands)],
    ['Sản phẩm', list(q.productCodes)],
    [
      'Trạng thái',
      q.status &&
        (q.status === 'active' ? 'Đang kinh doanh' : 'Ngừng kinh doanh'),
    ],
    [
      'Mã Misa',
      q.hasMisaCode && (q.hasMisaCode === 'yes' ? 'Đã có' : 'Chưa có'),
    ],
    ['Tồn kho', STOCK_STATE_LABELS[q.stock ?? 'nonzero']],
    ['So với Misa', q.misa && (q.misa === 'diff' ? 'Đang lệch' : 'Khớp')],
  ];
  return `Bộ lọc: ${parts
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join(' · ')}`;
}

function addSheet<T>(
  wb: ExcelJS.Workbook,
  name: string,
  cols: Col<T>[],
  rows: T[],
  head: { title: string; note: string; filters: string },
  frozenCols: number,
) {
  const ws = wb.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: HEADER_ROW, xSplit: frozenCols }],
  });
  ws.columns = cols.map((c) => ({ width: c.width }));

  const lines: [string, Partial<ExcelJS.Font>][] = [
    [head.title, { bold: true, size: 14 }],
    [head.note, { italic: true, size: 9, color: { argb: 'FF666666' } }],
    [head.filters, { size: 10 }],
  ];
  lines.forEach(([value, font], i) => {
    const cell = ws.getCell(i + 1, 1);
    cell.value = value;
    cell.font = font;
  });

  const header = ws.getRow(HEADER_ROW);
  header.height = 30;
  cols.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1F6FB2' },
    };
    cell.alignment = {
      vertical: 'middle',
      horizontal: 'center',
      wrapText: true,
    };
  });

  const sums = cols.map(() => 0);
  const hasDecimal = cols.map(() => false);
  for (const r of rows) {
    const row = ws.addRow(cols.map((c) => c.value(r) ?? null));
    cols.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      if (c.kind === 'text' || typeof cell.value !== 'number') return;
      const isInt = Number.isInteger(cell.value);
      cell.numFmt = isInt ? INT_FMT : DEC_FMT;
      if (!isInt) hasDecimal[i] = true;
      sums[i] += cell.value;
    });
  }

  const last = HEADER_ROW + rows.length;
  if (rows.length) {
    const total = ws.addRow(['TỔNG']);
    total.font = { bold: true };
    cols.forEach((c, i) => {
      if (c.kind !== 'total') return;
      const letter = ws.getColumn(i + 1).letter;
      const cell = total.getCell(i + 1);
      // SUBTOTAL: lọc thêm trong Excel thì tổng đổi theo.
      cell.value = {
        formula: `SUBTOTAL(9,${letter}${HEADER_ROW + 1}:${letter}${last})`,
        result: Math.round(sums[i] * 10_000) / 10_000,
      };
      cell.numFmt = hasDecimal[i] ? DEC_FMT : INT_FMT;
      if (!hasDecimal[i]) return;
      const ref = `${letter}${total.number}`;
      ws.addConditionalFormatting({
        ref,
        rules: [
          {
            type: 'expression',
            priority: 1,
            formulae: [`MOD(ROUND(${ref},4),1)=0`],
            style: { numFmt: INT_FMT },
          },
        ],
      });
    });
  }
  ws.autoFilter = {
    from: { row: HEADER_ROW, column: 1 },
    to: { row: last, column: cols.length },
  };
}

export function buildTonKhoWorkbook(
  report: TonKhoReport,
  q: TonKhoQueryDto,
): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'POS HiSweetie';
  const head = {
    title: `TỒN KHO SẢN PHẨM ĐẾN HẾT NGÀY ${dateVn(report.date)}`,
    note:
      'Tồn đang nằm tại chi nhánh cuối ngày, tính theo thẻ kho (gồm hàng tốt, hư, cận date, khuyến mãi; ' +
      'không gồm hàng đang chuyển giữa chi nhánh và nguyên liệu gửi NSX). ' +
      `Giá bán là giá hiện tại ngày ${dateVn(report.today)}; ô trống = chưa có trong bảng giá.` +
      misaNote(report),
    filters: describeFilters(q, report.branches),
  };

  const product: Col<TonKhoRow>[] = [
    { header: 'Mã POS', width: 16, kind: 'text', value: (r) => r.code },
    { header: 'Mã Misa', width: 16, kind: 'text', value: (r) => r.misaCode },
    { header: 'Tên hàng', width: 48, kind: 'text', value: (r) => r.name },
    { header: 'ĐVT', width: 8, kind: 'text', value: (r) => r.unit },
    {
      header: 'Loại hàng',
      width: 18,
      kind: 'text',
      value: (r) => r.productType,
    },
    { header: 'Nguồn gốc', width: 18, kind: 'text', value: (r) => r.origin },
    { header: 'Danh mục', width: 18, kind: 'text', value: (r) => r.category },
    { header: 'Thương hiệu', width: 16, kind: 'text', value: (r) => r.brand },
    {
      header: 'Trạng thái',
      width: 17,
      kind: 'text',
      value: (r) => (r.isActive ? 'Đang kinh doanh' : 'Ngừng kinh doanh'),
    },
  ];
  const prices: Col<TonKhoRow>[] = [
    ...PRICE_COLUMNS.map(
      (c): Col<TonKhoRow> => ({
        header: c.label,
        width: 16,
        kind: 'number',
        value: (r) => r.prices[c.key],
      }),
    ),
    {
      header: 'Bảng giá chung',
      width: 16,
      kind: 'number',
      value: (r) => r.prices.base,
    },
  ];

  const cell = (r: TonKhoRow, id: number, key: keyof MisaCell) =>
    r.misa?.cells[id]?.[key];
  const misaBranches = report.misa.status === 'ok' ? report.misa.branches : [];
  // Không cộng dòng TỔNG: các dòng dùng chung mã Misa có cùng số, cộng lại sẽ bị trùng.
  const misaOf = (b: { id: number; name: string }): Col<TonKhoRow>[] =>
    misaBranches.some((m) => m.id === b.id)
      ? [
          {
            header: `Tồn Misa ${b.name}`,
            width: 14,
            kind: 'number',
            value: (r) => cell(r, b.id, 'qty'),
          },
          {
            header: `Chênh lệch ${b.name}`,
            width: 14,
            kind: 'number',
            value: (r) => cell(r, b.id, 'diff'),
          },
          {
            header: `Bán, chưa đẩy Misa ${b.name}`,
            width: 16,
            kind: 'number',
            value: (r) => cell(r, b.id, 'unpushed') || null,
          },
        ]
      : [];
  const misaSummary: Col<TonKhoRow>[] = misaBranches.length
    ? [
        {
          header: 'Tổng tồn Misa',
          width: 14,
          kind: 'number',
          value: (r) => misaTotal(r.misa)?.qty,
        },
        {
          header: 'Chênh lệch tổng tồn',
          width: 14,
          kind: 'number',
          value: (r) => misaTotal(r.misa)?.diff,
        },
        {
          header: 'ĐVT Misa (nếu khác)',
          width: 12,
          kind: 'text',
          value: (r) => r.misa?.unit,
        },
        {
          header: 'Dùng chung mã Misa với',
          width: 24,
          kind: 'text',
          value: (r) => r.misa?.sharedWith.join(', '),
        },
      ]
    : [];

  addSheet(
    wb,
    'Tổng hợp',
    [
      ...product,
      ...report.branches.flatMap((b): Col<TonKhoRow>[] => [
        {
          header: b.name,
          width: 14,
          kind: 'total',
          value: (r) => r.stock[b.id],
        },
        ...misaOf(b),
      ]),
      { header: 'Tổng tồn', width: 14, kind: 'total', value: (r) => r.total },
      ...misaSummary,
      ...prices,
    ],
    report.rows,
    head,
    3,
  );

  type Line = { row: TonKhoRow; branch: string; qty: number };
  const onRow = (c: Col<TonKhoRow>): Col<Line> => ({
    ...c,
    value: (l) => c.value(l.row),
  });
  const lines = report.rows.flatMap((row) =>
    report.branches
      .filter((b) => b.id in row.stock)
      .map((b): Line => ({ row, branch: b.name, qty: row.stock[b.id] })),
  );
  addSheet<Line>(
    wb,
    'Chi tiết theo chi nhánh',
    [
      {
        header: 'Chi nhánh',
        width: 22,
        kind: 'text',
        value: (l) => l.branch,
      },
      ...product.map(onRow),
      { header: 'Tồn kho', width: 14, kind: 'total', value: (l) => l.qty },
      ...prices.map(onRow),
    ],
    lines,
    head,
    4,
  );
  if (report.misa.unlinked.length)
    addSheet<MisaOnlyRow>(
      wb,
      'Chỉ có trên Misa',
      [
        {
          header: 'Mã Misa',
          width: 18,
          kind: 'text',
          value: (r) => r.misaCode,
        },
        { header: 'Tên hàng', width: 48, kind: 'text', value: (r) => r.name },
        { header: 'ĐVT', width: 10, kind: 'text', value: (r) => r.unit },
        ...misaBranches.map(
          (b): Col<MisaOnlyRow> => ({
            header: `Tồn Misa ${b.name}`,
            width: 16,
            kind: 'number',
            value: (r) => r.stock[b.id],
          }),
        ),
      ],
      report.misa.unlinked,
      {
        ...head,
        title: `MÃ CHỈ CÓ TRÊN MISA, TỒN ĐẾN HẾT NGÀY ${dateVn(report.date)}`,
        filters: 'Mã còn tồn trên Misa nhưng chưa gắn với sản phẩm POS nào',
      },
      2,
    );
  return wb;
}
