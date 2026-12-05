import { PassThrough } from 'stream';
import * as ExcelJS from 'exceljs';
import { InvoicesService } from './invoices.service';

// "Xuất chi tiết" hóa đơn: cột Giá vốn theo quyền invoices:view_cost_price.
const user = { id: 1, canViewOtherStaffData: true };

const line = (productId: number, code: string, qty = 1) => ({
  productId,
  productCode: code,
  productName: code,
  note: null,
  quantity: qty,
  price: 1000,
  discount: 0,
  discountRatio: 0,
  totalPrice: 1000 * qty,
});

const invoice = (id: number, branchId: number, details: any[]) => ({
  id,
  code: `HD${id}`,
  purchaseDate: new Date('2026-12-01'),
  createdAt: new Date('2026-12-01'),
  updatedAt: new Date('2026-12-01'),
  totalAmount: 0,
  discount: 0,
  shippingFee: 0,
  grandTotal: 0,
  paidAmount: 0,
  debtAmount: 0,
  statusValue: 'Hoàn thành',
  description: null,
  priceBookName: null,
  usingCod: false,
  branchId,
  branch: { name: 'CN' },
  order: null,
  customer: null,
  soldBy: null,
  creator: null,
  delivery: null,
  payments: [],
  details,
});

const setup = () => {
  const prisma: any = {
    invoice: {
      findMany: jest.fn().mockResolvedValueOnce([
        // SP 10: có thẻ kho lúc bán. SP 20: chỉ có giá vốn tồn kho ở CN 6.
        invoice(1, 6, [line(10, 'SP10', 3), line(20, 'SP20')]),
        // SP 30: CN 6 giá vốn 0 → lấy giá vốn cao nhất các CN.
        invoice(2, 6, [line(30, 'SP30')]),
      ]),
      count: jest.fn().mockResolvedValue(0),
    },
    inventoryLog: {
      findMany: jest.fn().mockResolvedValue([
        { refId: 1, productId: 10, quantity: -2, costPrice: 100 },
        { refId: 1, productId: 10, quantity: -1, costPrice: 130 },
      ]),
    },
    inventory: {
      findMany: jest.fn().mockResolvedValue([
        { productId: 20, branchId: 6, cost: 50 },
        { productId: 20, branchId: 1, cost: 999 },
        { productId: 30, branchId: 6, cost: 0 },
        { productId: 30, branchId: 1, cost: 70 },
      ]),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const service: any = Object.create(InvoicesService.prototype);
  service.prisma = prisma;
  return { prisma, service };
};

const runExport = async (columns: string[], canViewCostPrice: boolean) => {
  const { prisma, service } = setup();
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on('data', (c: Buffer) => chunks.push(c));
  await service.exportDetail({}, columns, stream, user, canViewCostPrice);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.concat(chunks) as any);
  const ws = wb.worksheets[0];
  const rows: any[][] = [];
  ws.eachRow((r) => rows.push((r.values as any[]).slice(1)));
  return { prisma, header: rows[0], body: rows.slice(1) };
};

describe('InvoicesService.exportDetail: cột Giá vốn', () => {
  it('có quyền: thêm cột Giá vốn sau Số lượng, giá lúc bán rồi tới giá tồn kho', async () => {
    const { header, body } = await runExport(
      ['productCode', 'quantity', 'costPrice', 'unitPrice'],
      true,
    );
    expect(header).toEqual([
      'STT',
      'Mã hàng',
      'Số lượng',
      'Giá vốn',
      'Đơn giá',
    ]);
    const cost = Object.fromEntries(body.map((r) => [r[1], r[3]]));
    expect(cost).toEqual({
      SP10: 110, // (2×100 + 1×130) / 3 từ thẻ kho
      SP20: 50, // giá vốn tồn kho ở chi nhánh HĐ
      SP30: 70, // CN HĐ = 0 → cao nhất các CN
    });
  });

  it('không quyền: không có cột Giá vốn và không truy vấn giá', async () => {
    const { prisma, header } = await runExport(
      ['productCode', 'quantity', 'costPrice', 'unitPrice'],
      false,
    );
    expect(header).toEqual(['STT', 'Mã hàng', 'Số lượng', 'Đơn giá']);
    expect(prisma.inventoryLog.findMany).not.toHaveBeenCalled();
    expect(prisma.inventory.findMany).not.toHaveBeenCalled();
  });

  it('không chọn cột nào (xuất tất cả) + không quyền: vẫn không lộ Giá vốn', async () => {
    const { header } = await runExport([], false);
    expect(header).not.toContain('Giá vốn');
  });

  it('đã bỏ các cột Thẻ, Ví, Điểm, Voucher, Mã voucher', async () => {
    const { header } = await runExport([], true);
    for (const h of ['Thẻ', 'Ví', 'Điểm', 'Voucher', 'Mã voucher']) {
      expect(header).not.toContain(h);
    }
    expect(header).toContain('Giá vốn');
  });
});
