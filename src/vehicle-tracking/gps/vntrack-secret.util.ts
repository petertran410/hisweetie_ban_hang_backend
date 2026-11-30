import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'crypto';

/**
 * Mã hoá token VN Track lưu ở vehicle_tracking_runtime.token_enc (AES-256-GCM, định dạng enc:v1:iv:tag:data
 * như smax-secret.util). Khoá: VNTRACK_TOKEN_ENCRYPTION_KEY, thiếu thì JWT_SECRET. Đổi khoá → token cũ không
 * giải mã được → dán lại token ở tab Cấu hình.
 */
function key(): Buffer {
  const secret =
    process.env.VNTRACK_TOKEN_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!secret)
    throw new Error(
      'Thiếu VNTRACK_TOKEN_ENCRYPTION_KEY (hoặc JWT_SECRET) để mã hoá token VN Track',
    );
  return createHash('sha256').update(`vntrack-token:${secret}`).digest();
}

export function encryptVntrackToken(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `enc:v1:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${data.toString('hex')}`;
}

/** null = không giải mã được (sai khoá / dữ liệu hỏng / thiếu khoá) */
export function decryptVntrackToken(stored: string): string | null {
  const parts = stored.split(':');
  if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1')
    return null;
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key(),
      Buffer.from(parts[2], 'hex'),
    );
    decipher.setAuthTag(Buffer.from(parts[3], 'hex'));
    return Buffer.concat([
      decipher.update(Buffer.from(parts[4], 'hex')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}
