import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

/** Refresh token app giữ trong Keychain (32 byte base64url = 43 ký tự). */
export class MobileRefreshDto {
  @IsString()
  @MaxLength(256)
  refreshToken: string;
}

/** Mã một lần Lark trả về app + code_verifier PKCE app tự sinh. */
export class MobileLarkExchangeDto {
  @IsString()
  @MaxLength(4096)
  code: string;

  @IsString()
  @Matches(/^[A-Za-z0-9._~-]{43,128}$/, {
    message: 'code_verifier không hợp lệ',
  })
  codeVerifier: string;
}

/** Trình duyệt đang đăng nhập POS xin mã kết nối cho app desktop trên cùng máy. */
export class MobileHandoffStartDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'code_challenge không hợp lệ' })
  codeChallenge: string;

  @IsOptional()
  @IsIn(['S256'])
  codeChallengeMethod?: string;

  @IsString()
  @MaxLength(64)
  redirectUri: string;
}

/** Mã kết nối trình duyệt trả về app + code_verifier PKCE app tự sinh. */
export class MobileHandoffExchangeDto {
  @IsString()
  @MaxLength(4096)
  code: string;

  @IsString()
  @Matches(/^[A-Za-z0-9._~-]{43,128}$/, {
    message: 'code_verifier không hợp lệ',
  })
  codeVerifier: string;
}
