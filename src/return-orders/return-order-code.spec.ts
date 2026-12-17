import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { LarkProductSyncService } from '../lark-sync/services/lark-product-sync.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReturnOrdersService } from './return-orders.service';

describe('ReturnOrdersService.generateCode', () => {
  const buildTx = (lastId: number | null) => ({
    $executeRaw: jest.fn().mockResolvedValue(0),
    returnOrder: {
      findFirst: jest
        .fn()
        .mockResolvedValue(lastId === null ? null : { id: lastId }),
    },
  });

  const generate = (tx: ReturnType<typeof buildTx>): Promise<string> =>
    (
      new ReturnOrdersService(
        {} as unknown as PrismaService,
        {} as unknown as AuditLogsService,
        {} as unknown as LarkProductSyncService,
      ) as any
    ).generateCode(tx);

  it('khóa trước khi đọc id lớn nhất, trả TH + 6 số', async () => {
    const tx = buildTx(41);

    await expect(generate(tx)).resolves.toBe('TH000042');

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, ...params] = tx.$executeRaw.mock.calls[0];
    expect((strings as string[]).join('?')).toContain(
      "pg_advisory_xact_lock(hashtext('returnOrders.generateCode'))",
    );
    expect(params).toEqual([]);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.returnOrder.findFirst.mock.invocationCallOrder[0],
    );
  });

  it('chưa có phiếu trả nào → TH000001', async () => {
    await expect(generate(buildTx(null))).resolves.toBe('TH000001');
  });
});
