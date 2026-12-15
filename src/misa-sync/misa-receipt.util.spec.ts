import {
  buildDepositVoucher,
  buildReceiptMemo,
  formatNaiveVn,
  formatUtcAsVn,
  groupLinesByMisaObject,
  parseReceiptKey,
  pickHeaderLine,
  receiptKey,
  receiptPayloadHash,
  sepayRefno,
  shortenRefno,
} from './misa-receipt.util';

const LINHLY = {
  accountObjectId: 'linhly-id',
  accountObjectCode: 'LINHLY',
  accountObjectName: 'CÔNG TY TNHH HTV LINH LY',
  address: 'SN 75-77, Đường Hải Thượng Lãn Ông, Phường Hoa Lư, Ninh Bình',
};
const PHUC_AN = {
  accountObjectId: 'phucan-id',
  accountObjectCode: '5801463270',
  accountObjectName: 'CÔNG TY TNHH PHÚC ÂN F&B',
  address: null,
};

describe('misa-receipt.util', () => {
  it('ví dụ TT089928: 1 khách → 1 dòng Nợ 11217 / Có 131, lý do = diễn giải', () => {
    const lines = groupLinesByMisaObject([
      { customerId: 1, amount: 5160000, misa: LINHLY },
    ]);
    const voucher = buildDepositVoucher({
      orgRefId: 'ref-1',
      refno: 'FT26348748420636',
      date: '2026-12-13 00:20:00',
      branchId: 'branch',
      amount: 5160000,
      lines,
      headerAddress: LINHLY.address,
      bankAccount: {
        misaBankAccountId: 'mb-id',
        accountNumber: '3095686868',
        bankName: 'MBBank',
      },
      debitAccount: '11217',
    });
    expect(voucher).toMatchObject({
      voucher_type: 1,
      reftype: 1500,
      reason_type_id: 29,
      org_refno: 'FT26348748420636',
      refno_finance: 'FT26348748420636',
      posted_date: '2026-12-13 00:20:00',
      refdate: '2026-12-13 00:20:00',
      account_object_code: 'LINHLY',
      account_object_address: LINHLY.address,
      bank_account_id: 'mb-id',
      bank_account_number: '3095686868',
      journal_memo: 'Thu tiền của CÔNG TY TNHH HTV LINH LY',
      total_amount: 5160000,
      total_amount_oc: 5160000,
    });
    expect(voucher.detail).toEqual([
      {
        description: 'Thu tiền của CÔNG TY TNHH HTV LINH LY',
        debit_account: '11217',
        credit_account: '131',
        amount: 5160000,
        amount_oc: 5160000,
        account_object_id: 'linhly-id',
        account_object_code: 'LINHLY',
        sort_order: 1,
      },
    ]);
    expect(voucher).not.toHaveProperty('employee_id');
  });

  it('ví dụ ACB 20568: 2 phiếu cùng đối tượng → 1 dòng 217.683.000', () => {
    const lines = groupLinesByMisaObject([
      { customerId: 10, amount: 76336000, misa: PHUC_AN },
      { customerId: 11, amount: 141347000, misa: PHUC_AN },
    ]);
    expect(lines).toEqual([
      {
        accountObjectId: 'phucan-id',
        accountObjectCode: '5801463270',
        accountObjectName: 'CÔNG TY TNHH PHÚC ÂN F&B',
        amount: 217683000,
        customerIds: [10, 11],
      },
    ]);
    expect(buildReceiptMemo(lines)).toBe(
      'Thu tiền của CÔNG TY TNHH PHÚC ÂN F&B',
    );
  });

  it('khách chưa ghép: để trống đối tượng, lý do thu ghi "{mã KH POS} - {tên POS}"', () => {
    const lines = groupLinesByMisaObject([
      { customerId: 1, amount: 100, misa: PHUC_AN },
      {
        customerId: 2,
        amount: 300,
        misa: null,
        posCode: 'KH050001',
        posName: 'Cà Phê Mót - Quận 8',
      },
      {
        customerId: 3,
        amount: 200,
        misa: null,
        posCode: 'KH050002',
        posName: 'Hani Cakes',
      },
      {
        customerId: 2,
        amount: 50,
        misa: null,
        posCode: 'KH050001',
        posName: 'Cà Phê Mót - Quận 8',
      },
    ]);
    expect(
      lines.map((l) => [l.accountObjectId, l.accountObjectCode, l.amount]),
    ).toEqual([
      ['phucan-id', '5801463270', 100],
      [null, null, 350],
      [null, null, 200],
    ]);
    expect(buildReceiptMemo(lines)).toBe(
      'Thu tiền của CÔNG TY TNHH PHÚC ÂN F&B, KH050001 - Cà Phê Mót - Quận 8, KH050002 - Hani Cakes',
    );
    expect(pickHeaderLine(lines)?.accountObjectId).toBe('phucan-id');
  });

  it('không khách nào ghép MISA → mã, tên đối tượng để trống', () => {
    const lines = groupLinesByMisaObject([
      {
        customerId: 5,
        amount: 1320000,
        misa: null,
        posCode: 'KH051332',
        posName: 'Cà Phê Mót (557 Bến Bình Đông) - Quận 8, HCM (Sale 4)',
      },
    ]);
    const memo =
      'Thu tiền của KH051332 - Cà Phê Mót (557 Bến Bình Đông) - Quận 8, HCM (Sale 4)';
    expect(buildReceiptMemo(lines)).toBe(memo);
    expect(pickHeaderLine(lines)).toBeNull();
    const voucher = buildDepositVoucher({
      orgRefId: 'r',
      refno: '2026121596351874',
      date: '2026-12-15 04:08:55',
      branchId: 'b',
      amount: 1320000,
      lines,
      headerAddress: null,
      bankAccount: {
        misaBankAccountId: 'bidv',
        accountNumber: '8601539888',
        bankName: 'BIDV',
      },
      debitAccount: '11216',
    });
    expect(voucher).not.toHaveProperty('account_object_id');
    expect(voucher).not.toHaveProperty('account_object_code');
    expect(voucher).not.toHaveProperty('account_object_name');
    expect(voucher.journal_memo).toBe(memo);
    expect(voucher.detail[0]).not.toHaveProperty('account_object_id');
    expect(voucher.detail[0]).not.toHaveProperty('account_object_code');
    expect(voucher.detail[0].description).toBe(memo);
  });

  it('không có tên khách nào → "Thu tiền của khách"', () => {
    const lines = groupLinesByMisaObject([
      { customerId: null, amount: 10, misa: null },
    ]);
    expect(buildReceiptMemo(lines)).toBe('Thu tiền của khách');
    expect(pickHeaderLine(lines)).toBeNull();
  });

  it('số chứng từ SePay: mã tham chiếu; trống hoặc trùng → {mã|SP}-{sepayId}', () => {
    expect(sepayRefno('FT123', '999', false)).toBe('FT123');
    expect(sepayRefno('FT123', '999', true)).toBe('FT123-999');
    expect(sepayRefno('', '999', false)).toBe('SP-999');
    expect(sepayRefno(null, '999', false)).toBe('SP-999');
  });

  it('số chứng từ > 20 ký tự (BIDV, VCB) → phần trước dấu "-" đầu tiên', () => {
    expect(
      sepayRefno('202612152a9dc71b-a8e5-4f2c-bfec-58e9daa0f28b', '1', false),
    ).toBe('202612152a9dc71b');
    expect(sepayRefno('ef794d86-5793-4fe3-b0a3', '1', false)).toBe('ef794d86');
    // Đúng 20 ký tự hoặc ít hơn: giữ nguyên, kể cả có dấu "-".
    expect(sepayRefno('FT26348748420636', '1', false)).toBe('FT26348748420636');
    expect(shortenRefno('abcd-efgh')).toBe('abcd-efgh');
    // Không có dấu "-" mà vẫn dài → cắt còn 20 ký tự.
    expect(shortenRefno('0'.repeat(25))).toBe('0'.repeat(20));
    // Trùng mã: thêm -{sepayId} nhưng vẫn ≤ 20 ký tự.
    const dup = sepayRefno('FT26348168661910', '289481', true);
    expect(dup).toBe('FT26348168661-289481');
    expect(dup.length).toBeLessThanOrEqual(20);
  });

  it('đổi giờ: SePay lưu giờ VN không múi giờ, phiếu tay lưu UTC thật', () => {
    expect(formatNaiveVn(new Date('2026-12-14T10:17:41Z'))).toBe(
      '2026-12-14 10:17:41',
    );
    // Phiếu nhập lúc 23:30 giờ VN ngày 13/12 (16:30 UTC) không được lệch sang ngày khác.
    expect(formatUtcAsVn(new Date('2026-12-13T16:30:00Z'))).toBe(
      '2026-12-13 23:30:00',
    );
    expect(formatUtcAsVn(new Date('2026-12-13T17:30:00Z'))).toBe(
      '2026-12-14 00:30:00',
    );
  });

  it('khoá dòng', () => {
    expect(receiptKey('SEPAY', 289471)).toBe('sepay:289471');
    expect(parseReceiptKey('cf:52303')).toEqual({
      sourceType: 'CASH_FLOW',
      id: 52303,
    });
    expect(parseReceiptKey('bad')).toBeNull();
  });

  it('hash đổi khi đối tượng hoặc số tiền dòng đổi', () => {
    const base = {
      refno: 'R',
      date: '2026-12-14 09:49:02',
      accountNumber: '616233666',
      debitAccount: '1121',
    };
    const unmatched = groupLinesByMisaObject([
      { customerId: 1, amount: 10, misa: null },
    ]);
    const matched = groupLinesByMisaObject([
      { customerId: 1, amount: 10, misa: PHUC_AN },
    ]);
    expect(receiptPayloadHash({ ...base, lines: unmatched })).not.toBe(
      receiptPayloadHash({ ...base, lines: matched }),
    );
    expect(receiptPayloadHash({ ...base, lines: matched })).toBe(
      receiptPayloadHash({ ...base, lines: matched }),
    );
  });
});
