import {
  MisaReceiptService,
  ReceiptRow,
  parseCallbackItems,
} from './misa-receipt.service';

const baseRow = (over: Partial<ReceiptRow> = {}): ReceiptRow => ({
  key: 'sepay:289471',
  sourceType: 'SEPAY',
  sourceId: 289471,
  date: '2026-12-14 09:49:02',
  refno: '20568',
  content: null,
  bank: { accountNumber: '616233666', bankName: 'ACB', subAccount: null },
  cashFlows: [{ id: 1, code: 'TT089949' }],
  customers: [],
  lines: [
    {
      accountObjectId: 'phucan-id',
      accountObjectCode: '5801463270',
      accountObjectName: 'CÔNG TY TNHH PHÚC ÂN F&B',
      amount: 217683000,
      customerIds: [10, 11],
    },
  ],
  amount: 217683000,
  memo: 'Thu tiền của CÔNG TY TNHH PHÚC ÂN F&B',
  debitAccount: '11211',
  misaBankAccountId: 'acb-id',
  blockReasons: [],
  warnings: [],
  sync: {
    status: 'NOT_PUSHED',
    orgRefId: null,
    refno: null,
    syncedAt: null,
    callbackReceivedAt: null,
    errorMessage: null,
    note: null,
    unblockedAt: null,
    retries: 0,
  },
  changedAfterPush: false,
  invalid: false,
  payloadHash: 'hash-1',
  ...over,
});

const makeService = () => {
  const prisma = {
    misaReceiptSync: {
      upsert: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
    },
    customer: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const client = {
    save: jest.fn().mockResolvedValue({ success: true, message: 'queued' }),
    delete: jest.fn(),
    branchId: 'branch-id',
  };
  const service = new MisaReceiptService(
    prisma as any,
    {} as any,
    client as any,
    {} as any,
  );
  return { service, prisma, client };
};

describe('MisaReceiptService', () => {
  it('đẩy: gửi Thu tiền gửi rồi lưu PENDING kèm orgRefId, số chứng từ, hash', async () => {
    const { service, prisma, client } = makeService();
    jest.spyOn(service, 'collectRows').mockResolvedValue([baseRow()]);

    const res = await service.create('sepay:289471', { userId: 7 });

    expect(res.success).toBe(true);
    const voucher = client.save.mock.calls[0][0];
    expect(voucher).toMatchObject({
      voucher_type: 1,
      reftype: 1500,
      reason_type_id: 29,
      org_refno: '20568',
      branch_id: 'branch-id',
      bank_account_id: 'acb-id',
      total_amount: 217683000,
    });
    expect(voucher.detail).toHaveLength(1);
    const upsert = prisma.misaReceiptSync.upsert.mock.calls[0][0];
    expect(upsert.where).toEqual({ sepayTransactionId: 289471 });
    expect(upsert.create).toMatchObject({
      sourceType: 'SEPAY',
      sepayTransactionId: 289471,
      status: 'PENDING',
      misaOrgRefId: voucher.org_refid,
      misaRefno: '20568',
      payloadHash: 'hash-1',
      updatedById: 7,
    });
  });

  it('không đẩy dòng bị chặn, dòng đã nhập tay, hoặc đã đẩy (trừ khi Đẩy lại)', async () => {
    const { service, client } = makeService();
    const spy = jest.spyOn(service, 'collectRows');

    spy.mockResolvedValueOnce([
      baseRow({ blockReasons: ['Tài khoản ngân hàng chưa cấu hình MISA'] }),
    ]);
    expect((await service.create('sepay:289471')).message).toContain(
      'chưa cấu hình',
    );

    spy.mockResolvedValueOnce([
      baseRow({ sync: { ...baseRow().sync, status: 'SKIP' } }),
    ]);
    expect((await service.create('sepay:289471')).message).toContain(
      'nhập tay',
    );

    spy.mockResolvedValueOnce([
      baseRow({
        sync: { ...baseRow().sync, status: 'SYNCED', orgRefId: 'old' },
      }),
    ]);
    expect((await service.create('sepay:289471')).success).toBe(false);
    expect(client.save).not.toHaveBeenCalled();

    spy.mockResolvedValueOnce([
      baseRow({
        sync: { ...baseRow().sync, status: 'SYNCED', orgRefId: 'old' },
      }),
    ]);
    expect(
      (await service.create('sepay:289471', { force: true })).success,
    ).toBe(true);
    expect(client.save.mock.calls[0][0].org_refid).toBe('old');
  });

  it('khách chưa ghép vẫn đẩy được (chỉ cảnh báo)', async () => {
    const { service, client } = makeService();
    jest.spyOn(service, 'collectRows').mockResolvedValue([
      baseRow({
        warnings: ['Chưa ghép khách MISA'],
        lines: [
          {
            accountObjectId: null,
            accountObjectCode: null,
            accountObjectName: null,
            amount: 4820000,
            customerIds: [5],
          },
        ],
        amount: 4820000,
      }),
    ]);
    expect((await service.create('sepay:289471')).success).toBe(true);
    expect(client.save.mock.calls[0][0].journal_memo).toBe(
      'Thu tiền của khách',
    );
  });

  it('Misa từ chối → FAILED kèm lỗi, vẫn giữ orgRefId để đẩy lại', async () => {
    const { service, prisma, client } = makeService();
    client.save.mockResolvedValue({
      success: false,
      message: 'InvalidParam: bad',
    });
    jest.spyOn(service, 'collectRows').mockResolvedValue([baseRow()]);
    const res = await service.create('sepay:289471');
    expect(res).toMatchObject({ success: false, message: 'InvalidParam: bad' });
    expect(prisma.misaReceiptSync.upsert.mock.calls[0][0].create).toMatchObject(
      {
        status: 'FAILED',
        errorMessage: 'InvalidParam: bad',
      },
    );
  });

  it('đánh dấu đã nhập tay trên AMIS → SKIP; không cho khi đã đẩy', async () => {
    const { service, prisma } = makeService();
    prisma.misaReceiptSync.findUnique.mockResolvedValueOnce(null);
    await service.markManual('sepay:289324', undefined, 3);
    expect(prisma.misaReceiptSync.upsert.mock.calls[0][0].create).toMatchObject(
      {
        sourceType: 'SEPAY',
        sepayTransactionId: 289324,
        status: 'SKIP',
        note: 'Đã nhập tay trên AMIS',
      },
    );

    prisma.misaReceiptSync.findUnique.mockResolvedValueOnce({
      status: 'SYNCED',
    });
    await expect(service.markManual('sepay:289324', undefined)).rejects.toThrow(
      'đã đẩy',
    );
  });

  it('callback: thành công → SYNCED; thất bại → FAILED; orgRefId lạ → false', async () => {
    const { service, prisma } = makeService();
    prisma.misaReceiptSync.findUnique.mockResolvedValueOnce({
      id: 1,
      status: 'PENDING',
      confirmed: false,
    });
    expect(await service.handleCallback('ref', true)).toBe(true);
    expect(prisma.misaReceiptSync.update.mock.calls[0][0].data).toMatchObject({
      status: 'SYNCED',
      confirmed: true,
    });

    prisma.misaReceiptSync.findUnique.mockResolvedValueOnce({
      id: 1,
      status: 'PENDING',
      confirmed: false,
    });
    await service.handleCallback(
      'ref',
      false,
      'InvalidParam',
      'Thiếu đối tượng',
    );
    expect(prisma.misaReceiptSync.update.mock.calls[1][0].data).toMatchObject({
      status: 'FAILED',
      errorMessage: 'InvalidParam: Thiếu đối tượng',
    });

    prisma.misaReceiptSync.findUnique.mockResolvedValueOnce(null);
    expect(await service.handleCallback('unknown', true)).toBe(false);
  });

  it('callback tạo đối tượng thất bại → gỡ liên kết khỏi khách', async () => {
    const { service, prisma } = makeService();
    await service.handleDictionaryCallback('obj-id', false, 'Trùng mã');
    expect(prisma.customer.updateMany).toHaveBeenCalledWith({
      where: { misaAccountObjectId: 'obj-id' },
      data: { misaAccountObjectId: null, misaAccountObjectCode: null },
    });
  });

  it('lọc theo nhiều tài khoản ngân hàng', () => {
    const { service } = makeService();
    const acb = baseRow();
    const vcb = baseRow({
      key: 'sepay:2',
      bank: { accountNumber: '3095686868', bankName: 'VCB', subAccount: null },
    });
    const mb = baseRow({
      key: 'sepay:3',
      bank: { accountNumber: '0868123456', bankName: 'MB', subAccount: null },
    });
    const rows = [acb, vcb, mb];
    const keys = (accountNumber?: string[]) =>
      service.applyFilters(rows, { accountNumber }).map((r) => r.key);

    expect(keys(['616233666', '3095686868'])).toEqual([acb.key, vcb.key]);
    expect(keys(['0868123456'])).toEqual([mb.key]);
    expect(keys([])).toHaveLength(3);
    expect(keys(undefined)).toHaveLength(3);
  });

  it('đọc kết quả get_call_back_detail_error ở nhiều dạng', () => {
    const item = { org_refid: 'a', success: true };
    expect(parseCallbackItems(JSON.stringify([item]))).toEqual([item]);
    expect(parseCallbackItems([{ data: JSON.stringify([item]) }])).toEqual([
      item,
    ]);
    expect(parseCallbackItems({ data: [item] })).toEqual([item]);
    expect(parseCallbackItems('not json')).toEqual([]);
  });
});
