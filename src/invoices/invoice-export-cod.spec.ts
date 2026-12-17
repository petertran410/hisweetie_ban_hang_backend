import { PassThrough } from 'stream';
import * as ExcelJS from 'exceljs';
import { InvoicesService } from './invoices.service';

// "Xuất chi tiết" hóa đơn: cột "Còn cần thu (COD)".
const user = { id: 1, canViewOtherStaffData: true };

const invoice = (
  id: number,
  usingCod: boolean,
  debtAmount: number,
  delivery: any = null,
) => ({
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
  debtAmount,
  statusValue: 'Hoàn thành',
  description: null,
  priceBookName: null,
  usingCod,
  branchId: 1,
  branch: { name: 'CN' },
  order: null,
  customer: null,
  soldBy: null,
  creator: null,
  delivery,
  payments: [],
  details: [
    {
      productId: 10,
      productCode: 'SP10',
      productName: 'SP10',
      note: null,
      quantity: 1,
      price: 1000,
      discount: 0,
      discountRatio: 0,
      totalPrice: 1000,
    },
  ],
});

const runExport = async (invoices: any[]) => {
  const prisma: any = {
    invoice: {
      findMany: jest.fn().mockResolvedValueOnce(invoices),
      count: jest.fn().mockResolvedValue(0),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const service: any = Object.create(InvoicesService.prototype);
  service.prisma = prisma;
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on('data', (c: Buffer) => chunks.push(c));
  await service.exportDetail(
    {},
    ['invoiceCode', 'codAmount'],
    stream,
    user,
    false,
  );
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.concat(chunks) as any);
  const rows: any[][] = [];
  wb.worksheets[0].eachRow((r) => rows.push((r.values as any[]).slice(1)));
  return { header: rows[0], body: rows.slice(1) };
};

describe('InvoicesService.exportDetail: cột Còn cần thu (COD)', () => {
  it('HĐ COD chưa thu: ra số còn nợ, không phải 0', async () => {
    const { header, body } = await runExport([
      invoice(1, true, 250000, { weight: null, priceCodPayment: null }),
      invoice(2, true, 180000), // HĐ COD không có dòng giao hàng
    ]);
    expect(header).toEqual(['STT', 'Mã hóa đơn', 'Còn cần thu (COD)']);
    expect(body.map((r) => [r[1], r[2]])).toEqual([
      ['HD1', 250000],
      ['HD2', 180000],
    ]);
  });

  it('HĐ COD đã thu xong và HĐ thường: giữ như cũ', async () => {
    const { body } = await runExport([
      invoice(1, true, 0),
      invoice(2, false, 50000),
    ]);
    expect(body.map((r) => [r[1], r[2]])).toEqual([
      ['HD1', 0],
      ['HD2', 50000],
    ]);
  });

  it('có tiền COD riêng (nếu sau này được lưu): ưu tiên số đó', async () => {
    const { body } = await runExport([
      invoice(1, true, 250000, { weight: null, priceCodPayment: 200000 }),
    ]);
    expect(body[0][2]).toBe(200000);
  });
});
