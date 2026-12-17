import { InvoicesService } from './invoices.service';

// Prisma gọi $executeRaw/$queryRaw dạng tagged template:
// fn(strings, ...values) → ghép lại để kiểm tra câu SQL và tham số.
const sqlOf = (call: any[]) => (call[0] as string[]).join('?');
const paramsOf = (call: any[]) => call.slice(1);

const buildTx = (maxNumber: number | null) => ({
  $executeRaw: jest.fn().mockResolvedValue(0),
  $queryRaw: jest.fn().mockResolvedValue([{ maxNumber }]),
  invoice: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
  },
});

const buildService = () =>
  new InvoicesService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );

const generate = (tx: any, prefix?: string): Promise<string> =>
  (buildService() as any).generateSafeInvoiceCode(tx, prefix);

describe('InvoicesService.generateSafeInvoiceCode', () => {
  it('khóa theo prefix rồi mới đọc số lớn nhất, trả HD + 6 số', async () => {
    const tx = buildTx(123);

    await expect(generate(tx)).resolves.toBe('HD000124');

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const lockCall = tx.$executeRaw.mock.calls[0];
    expect(sqlOf(lockCall)).toContain('pg_advisory_xact_lock(hashtext(');
    expect(paramsOf(lockCall)).toEqual(['invoices.generateCode:HD']);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.$queryRaw.mock.invocationCallOrder[0],
    );
  });

  it('chỉ tính mã đúng dạng prefix + 6 số, bằng 1 truy vấn SQL', async () => {
    const tx = buildTx(5);

    await generate(tx);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const queryCall = tx.$queryRaw.mock.calls[0];
    expect(sqlOf(queryCall)).toMatch(/max\(substring\(code from \?::text\)::int\)/);
    expect(sqlOf(queryCall)).toMatch(/FROM invoices/);
    expect(paramsOf(queryCall)).toEqual(['^HD([0-9]{6})$', 'HD%']);
    // Không còn tải toàn bộ mã HD… về JS.
    expect(tx.invoice.findMany).not.toHaveBeenCalled();
    expect(tx.invoice.findFirst).not.toHaveBeenCalled();
  });

  it('chưa có hóa đơn nào → HD000001', async () => {
    await expect(generate(buildTx(null))).resolves.toBe('HD000001');
  });

  it('HDKG dùng khóa riêng và đếm riêng', async () => {
    const tx = buildTx(45);

    await expect(generate(tx, 'HDKG')).resolves.toBe('HDKG000046');

    expect(paramsOf(tx.$executeRaw.mock.calls[0])).toEqual([
      'invoices.generateCode:HDKG',
    ]);
    expect(paramsOf(tx.$queryRaw.mock.calls[0])).toEqual([
      '^HDKG([0-9]{6})$',
      'HDKG%',
    ]);
  });

  it('giữ đủ 6 số khi số lớn', async () => {
    await expect(generate(buildTx(131251))).resolves.toBe('HD131252');
  });

  it('mẫu regex khớp đúng như cách lọc cũ (^HD\\d{6}$)', () => {
    // substring(code from '^HD([0-9]{6})$') trong Postgres = regex này.
    const pattern = new RegExp('^HD([0-9]{6})$');
    expect('HD000123'.match(pattern)?.[1]).toBe('000123');
    expect(pattern.test('HD000123.01')).toBe(false);
    expect(pattern.test('HDKG000045')).toBe(false);
    expect(pattern.test('HD12345')).toBe(false);
  });
});
