import { PackingHangsService } from '../packing-hangs/packing-hangs.service';
import { PackingLoadingsService } from '../packing-loadings/packing-loadings.service';
import { PackingSlipsService } from './packing-slips.service';

// Phiếu kho BD / DDH / DLD: mã = số phiếu mới nhất + 1, có khóa riêng mỗi loại.
const cases = [
  {
    name: 'phiếu giao hàng BD',
    model: 'packingSlip',
    key: 'packingSlips.generateCode',
    last: 'BD000123',
    expected: 'BD000124',
    first: 'BD000001',
    build: () => new PackingSlipsService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any),
  },
  {
    name: 'phiếu đóng hàng DDH',
    model: 'packingHang',
    key: 'packingHangs.generateCode',
    last: 'DDH000045',
    expected: 'DDH000046',
    first: 'DDH000001',
    build: () => new PackingHangsService({} as any, {} as any, {} as any),
  },
  {
    name: 'phiếu loading DLD',
    model: 'packingLoading',
    key: 'packingLoadings.generateCode',
    last: 'DLD000009',
    expected: 'DLD000010',
    first: 'DLD000001',
    build: () => new PackingLoadingsService({} as any, {} as any, {} as any, {} as any, {} as any),
  },
];

describe.each(cases)('$name — generateCode', ({ model, key, last, expected, first, build }) => {
  const buildTx = (code: string | null) => ({
    $executeRaw: jest.fn().mockResolvedValue(0),
    [model]: {
      findFirst: jest.fn().mockResolvedValue(code === null ? null : { code }),
    },
  });

  it('khóa trước khi đọc phiếu mới nhất, giữ định dạng mã', async () => {
    const tx: any = buildTx(last);

    await expect((build() as any).generateCode(tx)).resolves.toBe(expected);

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...params] = tx.$executeRaw.mock.calls[0];
    expect((strings as string[]).join('?')).toContain('pg_advisory_xact_lock(hashtext(');
    expect(params).toEqual([key]);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx[model].findFirst.mock.invocationCallOrder[0],
    );
  });

  it('chưa có phiếu nào → số 1', async () => {
    await expect((build() as any).generateCode(buildTx(null))).resolves.toBe(first);
  });
});
