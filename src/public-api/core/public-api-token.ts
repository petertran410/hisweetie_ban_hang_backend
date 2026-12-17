/** Claim cố định của access token Public API (khác hẳn token nhân viên POS). */
export const PUBLIC_API_TOKEN_ISSUER = 'hisweetie-pos';
export const PUBLIC_API_TOKEN_AUDIENCE = 'public-api';
export const PUBLIC_API_TOKEN_ALGORITHM = 'HS256' as const;

export interface PublicApiTokenPayload {
  sub: string;
  clientId: string;
  tokenVersion?: number;
  typ: 'public_api';
  /** Scope đã thu hẹp khi xin token. Không có (token kiểu cũ) = toàn bộ scope được cấp. */
  scp?: string[];
  iss?: string;
  aud?: string | string[];
}

export function getPublicApiTokenSecret(): string {
  const secret = process.env.PUBLIC_API_JWT_SECRET;
  if (!secret) throw new Error('PUBLIC_API_JWT_SECRET must be configured');
  return secret;
}

/** TTL nằm trong 5 phút – 24 giờ dù DB lưu giá trị nào. */
export function clampTokenTtl(seconds: number | null | undefined): number {
  return Math.max(300, Math.min(Number(seconds) || 3600, 86400));
}
