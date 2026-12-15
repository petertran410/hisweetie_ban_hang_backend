import {
  nextTransferCode,
  transferBranchCode,
  transferCodeDate,
  transferCodePrefix,
} from './transfer-code.util';

describe('transfer code (CKHN151226.01)', () => {
  it('uses the Vietnam date (UTC+7) as ddMMyy', () => {
    // 15/12/2026 06:00 giờ VN
    expect(transferCodeDate(new Date('2026-12-14T23:00:00Z'))).toBe('151226');
    // 14/12/2026 23:59 giờ VN
    expect(transferCodeDate(new Date('2026-12-14T16:59:00Z'))).toBe('141226');
  });

  it('maps branches: Kho HN → HN, Kho Sài Gòn → HCM, others → code / CN<id>', () => {
    expect(transferBranchCode(6)).toBe('HN');
    expect(transferBranchCode(1)).toBe('HCM');
    expect(transferBranchCode(9, 'dt-01')).toBe('DT01');
    expect(transferBranchCode(9, null)).toBe('CN9');
  });

  it('builds the day prefix from the sending branch', () => {
    const at = new Date('2026-12-15T03:00:00Z');
    expect(transferCodePrefix(6, null, at)).toBe('CKHN151226.');
    expect(transferCodePrefix(1, null, at)).toBe('CKHCM151226.');
  });

  it('starts at .01 and continues the day sequence numerically', () => {
    const prefix = 'CKHN151226.';
    expect(nextTransferCode(prefix, [])).toBe('CKHN151226.01');
    expect(nextTransferCode(prefix, ['CKHN151226.01', 'CKHN151226.02'])).toBe(
      'CKHN151226.03',
    );
    // .100 sau .99 (không so chuỗi)
    expect(nextTransferCode(prefix, ['CKHN151226.99'])).toBe('CKHN151226.100');
    // Bỏ qua mã không đúng dạng
    expect(nextTransferCode(prefix, ['CKHN151226.01x'])).toBe('CKHN151226.01');
  });
});
