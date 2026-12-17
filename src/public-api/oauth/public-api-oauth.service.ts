import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../prisma/prisma.service';
import { isKnownScope, normalizeScopes } from '../core/public-api-scopes';
import {
  clampTokenTtl,
  getPublicApiTokenSecret,
  PUBLIC_API_TOKEN_ALGORITHM,
  PUBLIC_API_TOKEN_AUDIENCE,
  PUBLIC_API_TOKEN_ISSUER,
} from '../core/public-api-token';

/** Hash giả để so sánh khi client không tồn tại: thời gian phản hồi không lộ client_id nào có thật. */
const DUMMY_HASH =
  '$2b$10$I26FdQzxNW8Tytokll.37O53NE93nlerGICumR35dtiHVn8Rn5c2K';

export interface IssueTokenInput {
  grantType?: string;
  clientId?: string;
  clientSecret?: string;
  scope?: string;
}

@Injectable()
export class PublicApiOAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  /**
   * OAuth 2.0 client_credentials.
   *
   * `scope` xin lên được hiểu theo danh mục scope của POS (`products:read`…):
   *  - không gửi, hoặc chỉ gửi giá trị lạ/cũ (`public_api.read`, `PublicApi.Access`)
   *    → token mang toàn bộ scope client đang được cấp (giữ hành vi bản cũ);
   *  - gửi scope hợp lệ → token chỉ mang đúng các scope đó (phải nằm trong
   *    scope được cấp, nếu không trả `invalid_scope`).
   */
  async issueToken(input: IssueTokenInput) {
    if (input.grantType !== 'client_credentials') {
      throw new BadRequestException({
        error: 'unsupported_grant_type',
        error_description: 'Only client_credentials is supported',
      });
    }
    if (!input.clientId || !input.clientSecret) {
      throw new UnauthorizedException({
        error: 'invalid_client',
        error_description: 'client_id and client_secret are required',
      });
    }

    const client = await this.prisma.publicApiClient.findUnique({
      where: { clientId: input.clientId },
      select: {
        id: true,
        clientId: true,
        clientSecret: true,
        isActive: true,
        accessTokenTtl: true,
        tokenVersion: true,
        scopes: true,
      },
    });
    const secretMatches = await bcrypt.compare(
      input.clientSecret,
      client?.clientSecret ?? DUMMY_HASH,
    );
    if (!client || !client.isActive || !secretMatches) {
      throw new UnauthorizedException({
        error: 'invalid_client',
        error_description: 'Client authentication failed',
      });
    }

    const granted = normalizeScopes(client.scopes);
    const requested = (input.scope || '')
      .split(/[\s,]+/)
      .map((scope) => scope.trim())
      .filter((scope) => isKnownScope(scope));
    const missing = requested.filter((scope) => !granted.includes(scope));
    if (missing.length) {
      throw new BadRequestException({
        error: 'invalid_scope',
        error_description: `Client is not granted: ${missing.join(' ')}`,
      });
    }
    const effective = requested.length ? normalizeScopes(requested) : granted;

    const expiresIn = clampTokenTtl(client.accessTokenTtl);
    const accessToken = await this.jwtService.signAsync(
      {
        sub: client.id,
        clientId: client.clientId,
        tokenVersion: client.tokenVersion ?? 1,
        typ: 'public_api',
        ...(requested.length ? { scp: effective } : {}),
      },
      {
        secret: getPublicApiTokenSecret(),
        algorithm: PUBLIC_API_TOKEN_ALGORITHM,
        issuer: PUBLIC_API_TOKEN_ISSUER,
        audience: PUBLIC_API_TOKEN_AUDIENCE,
        expiresIn,
      },
    );

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: expiresIn,
      scope: effective.join(' '),
    };
  }
}
