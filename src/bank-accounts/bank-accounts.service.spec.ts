import { BankAccountsService } from './bank-accounts.service';

describe('BankAccountsService.findMine', () => {
  const make = (mapping: unknown) => {
    const findUnique = jest.fn().mockResolvedValue(mapping);
    const prisma = { userBankAccount: { findUnique } };
    return { service: new BankAccountsService(prisma as any, {} as any), findUnique };
  };

  it("trả TK gắn với chính người gọi kèm QR không số tiền", async () => {
    const { service, findUnique } = make({
      bankAccount: {
        bankName: 'Vietcombank',
        accountNumber: '0123456789',
        accountHolder: 'NGUYEN VAN A',
        bankCode: 'VCB',
      },
    });
    const mine = await service.findMine(7);
    expect(findUnique.mock.calls[0][0].where).toEqual({ userId: 7 });
    expect(mine.bank).toEqual({
      bankName: 'Vietcombank',
      accountNumber: '0123456789',
      accountHolder: 'NGUYEN VAN A',
    });
    expect(mine.qrUrl).toBe(
      'https://img.vietqr.io/image/VCB-0123456789-compact1.png?accountName=NGUYEN+VAN+A',
    );
  });

  it('chưa gắn TK hoặc TK thiếu mã ngân hàng → bank null', async () => {
    expect(await make(null).service.findMine(7)).toEqual({ bank: null, qrUrl: null });
    const noCode = make({
      bankAccount: { bankName: 'X', accountNumber: '1', accountHolder: 'A', bankCode: '' },
    });
    expect(await noCode.service.findMine(7)).toEqual({ bank: null, qrUrl: null });
  });
});
