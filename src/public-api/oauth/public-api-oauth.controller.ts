import { Body, Controller, Headers, Post } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../auth/decorators/public.decorator';
import { PublicApiOAuthService } from './public-api-oauth.service';

/**
 * `POST /public/v1/oauth/token` — OAuth 2.0 client_credentials.
 *
 * Nhận client credentials theo cả hai cách của RFC 6749 §2.3.1: header
 * `Authorization: Basic base64(client_id:client_secret)` hoặc trong body
 * (form-urlencoded hay JSON). Giữ status 201 như bản cũ vì đối tác đang dùng.
 */
@ApiTags('Xác thực')
@Controller('public/v1/oauth')
export class PublicApiOAuthController {
  constructor(private readonly oauthService: PublicApiOAuthService) {}

  // Hạn mức giữ như cũ: throttle mặc định toàn cục (chưa có token nên đếm theo
  // IP). Không siết thêm vì không đo được đối tác hiện tại gọi endpoint này dày
  // tới mức nào (nhật ký chỉ ghi request đã có token).
  @Public()
  @ApiOperation({ summary: 'Lấy access token (OAuth 2.0 client_credentials)' })
  @Post('token')
  @ApiConsumes('application/x-www-form-urlencoded', 'application/json')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['grant_type'],
      properties: {
        grant_type: { type: 'string', enum: ['client_credentials'] },
        client_id: { type: 'string', description: 'Bỏ trống nếu gửi qua header Authorization: Basic' },
        client_secret: { type: 'string' },
        scope: { type: 'string', description: 'Tùy chọn: thu hẹp quyền, cách nhau bằng dấu cách' },
      },
    },
  })
  issueToken(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: Record<string, unknown>,
  ) {
    const basic = parseBasicAuth(authorization);
    return this.oauthService.issueToken({
      grantType: String(body?.grant_type || ''),
      clientId: basic?.clientId || String(body?.client_id || ''),
      clientSecret: basic?.clientSecret || String(body?.client_secret || ''),
      scope: body?.scope ? String(body.scope) : undefined,
    });
  }
}

export function parseBasicAuth(
  header: string | undefined,
): { clientId: string; clientSecret: string } | null {
  if (!header?.startsWith('Basic ')) return null;
  try {
    const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString(
      'utf8',
    );
    const separator = decoded.indexOf(':');
    if (separator <= 0) return null;
    // RFC 6749 yêu cầu client_id/secret được form-urlencode trước khi base64.
    return {
      clientId: decodeURIComponent(decoded.slice(0, separator)),
      clientSecret: decodeURIComponent(decoded.slice(separator + 1)),
    };
  } catch {
    return null;
  }
}
