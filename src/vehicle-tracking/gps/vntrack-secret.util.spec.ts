import {
  decryptVntrackToken,
  encryptVntrackToken,
} from './vntrack-secret.util';

describe('vntrack-secret.util', () => {
  const prev = { ...process.env };
  afterEach(() => {
    process.env = { ...prev };
  });

  it('mã hoá / giải mã bằng VNTRACK_TOKEN_ENCRYPTION_KEY, định dạng enc:v1', () => {
    process.env.VNTRACK_TOKEN_ENCRYPTION_KEY = 'k1';
    const enc = encryptVntrackToken('abcDEF123');
    expect(enc).toMatch(/^enc:v1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
    expect(enc).not.toContain('abcDEF123');
    expect(decryptVntrackToken(enc)).toBe('abcDEF123');
    // iv ngẫu nhiên → mỗi lần khác nhau
    expect(encryptVntrackToken('abcDEF123')).not.toBe(enc);
  });

  it('thiếu key riêng → dùng JWT_SECRET', () => {
    delete process.env.VNTRACK_TOKEN_ENCRYPTION_KEY;
    process.env.JWT_SECRET = 'jwt';
    const enc = encryptVntrackToken('tok');
    expect(decryptVntrackToken(enc)).toBe('tok');
  });

  it('sai khoá / dữ liệu hỏng / thiếu khoá → null', () => {
    process.env.VNTRACK_TOKEN_ENCRYPTION_KEY = 'k1';
    const enc = encryptVntrackToken('tok');
    process.env.VNTRACK_TOKEN_ENCRYPTION_KEY = 'k2';
    expect(decryptVntrackToken(enc)).toBeNull();
    expect(decryptVntrackToken('tok')).toBeNull();
    expect(decryptVntrackToken('enc:v1:zz:yy:xx')).toBeNull();
    delete process.env.VNTRACK_TOKEN_ENCRYPTION_KEY;
    delete process.env.JWT_SECRET;
    expect(decryptVntrackToken(enc)).toBeNull();
    expect(() => encryptVntrackToken('tok')).toThrow(
      /VNTRACK_TOKEN_ENCRYPTION_KEY/,
    );
  });
});
