import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { PublicApiAuditService } from './public-api-audit.service';
import {
  defaultActingUserId,
  PUBLIC_API_SCOPE_KEY,
  PublicApiRequest,
  ScopeRequirement,
} from './public-api-context';
import {
  badRequest,
  insufficientScope,
  PublicApiException,
} from './public-api-errors';
import { isIpAllowed } from './public-api-ip.util';
import { normalizeResource, normalizeScopes } from './public-api-scopes';
import {
  getPublicApiTokenSecret,
  PUBLIC_API_TOKEN_ALGORITHM,
  PUBLIC_API_TOKEN_AUDIENCE,
  PUBLIC_API_TOKEN_ISSUER,
  PublicApiTokenPayload,
} from './public-api-token';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

/**
 * Cửa vào duy nhất của mọi route `/public/v1` (trừ `/oauth/token`).
 *
 * Mỗi request đều đọc lại client trong DB (khóa chính, rất rẻ): tắt client,
 * xoay secret, bớt scope hay đổi IP allowlist có hiệu lực ngay ở request kế
 * tiếp, trên cả hai slot blue/green, không chờ token hết hạn.
 */
@Injectable()
export class PublicApiAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
    private readonly audit: PublicApiAuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<PublicApiRequest>();
    const response = context.switchToHttp().getResponse();
    this.assignRequestId(request, response);

    const payload = await this.verifyToken(request.headers?.authorization);

    const client = await this.prisma.publicApiClient.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        clientId: true,
        name: true,
        isActive: true,
        tokenVersion: true,
        scopes: true,
        allowedBranchIds: true,
        ipAllowlist: true,
        rateLimitPerHour: true,
        actingUserId: true,
      },
    });
    if (!client?.isActive) {
      throw new UnauthorizedException('Public API client is inactive');
    }
    if (payload.tokenVersion !== client.tokenVersion) {
      throw new UnauthorizedException('Public API token has been revoked');
    }

    const granted = normalizeScopes(client.scopes);
    const effective = Array.isArray(payload.scp)
      ? granted.filter((scope) => payload.scp!.includes(scope))
      : granted;

    request.publicApiClient = {
      id: client.id,
      clientId: client.clientId,
      name: client.name,
      scopes: new Set(effective),
      allowedBranchIds: client.allowedBranchIds ?? [],
      actingUserId: client.actingUserId ?? defaultActingUserId(),
      rateLimitPerHour: client.rateLimitPerHour,
    };
    // Từ đây client đã xác định → mọi kết quả (kể cả 403/429) đều vào nhật ký.
    this.audit.track(request, response);

    if (!isIpAllowed(request.ip, client.ipAllowlist ?? [])) {
      throw new PublicApiException(
        HttpStatus.FORBIDDEN,
        'ip_not_allowed',
        `IP ${request.ip} không nằm trong danh sách được phép của client`,
      );
    }

    this.assertScope(context, request);
    return true;
  }

  private assignRequestId(request: PublicApiRequest, response: any) {
    const incoming = String(request.headers?.['x-request-id'] || '').trim();
    const requestId = REQUEST_ID_PATTERN.test(incoming)
      ? incoming
      : `req_${randomUUID().replace(/-/g, '')}`;
    request.publicApiRequestId = requestId;
    request.publicApiStartedAt = Date.now();
    response?.setHeader?.('X-Request-Id', requestId);
  }

  private async verifyToken(
    authorization: string | undefined,
  ): Promise<PublicApiTokenPayload> {
    if (!authorization?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing public API bearer token');
    }
    const token = authorization.slice('Bearer '.length).trim();

    let payload: PublicApiTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<PublicApiTokenPayload>(
        token,
        {
          secret: getPublicApiTokenSecret(),
          algorithms: [PUBLIC_API_TOKEN_ALGORITHM],
        },
      );
    } catch {
      throw new UnauthorizedException(
        'Invalid or expired public API bearer token',
      );
    }

    // Token phát từ bản mới luôn có iss/aud. Token kiểu cũ (không có hai claim
    // này) vẫn được nhận tới khi tự hết hạn (≤ 24h) để đối tác đang chạy không
    // bị 401 đúng lúc deploy; chúng vẫn phải đúng chữ ký và tokenVersion.
    if (payload.iss !== undefined || payload.aud !== undefined) {
      const audiences = Array.isArray(payload.aud)
        ? payload.aud
        : [payload.aud];
      if (
        payload.iss !== PUBLIC_API_TOKEN_ISSUER ||
        !audiences.includes(PUBLIC_API_TOKEN_AUDIENCE)
      ) {
        throw new UnauthorizedException('Invalid public API bearer token');
      }
    }
    if (
      payload.typ !== 'public_api' ||
      !payload.sub ||
      !payload.clientId ||
      payload.tokenVersion === undefined
    ) {
      throw new UnauthorizedException('Invalid public API bearer token');
    }
    return payload;
  }

  private assertScope(context: ExecutionContext, request: PublicApiRequest) {
    const requirement = this.reflector.getAllAndOverride<ScopeRequirement>(
      PUBLIC_API_SCOPE_KEY,
      [context.getHandler(), context.getClass()],
    );
    // Mặc định chặn: route quên khai báo scope thì không ai gọi được, thay vì
    // vô tình mở cho mọi client.
    if (!requirement) {
      throw new PublicApiException(
        HttpStatus.FORBIDDEN,
        'forbidden',
        'Route chưa được cấu hình quyền truy cập',
      );
    }

    let scope: string;
    if (typeof requirement === 'string') {
      scope = requirement;
    } else {
      const raw = String(request.params?.[requirement.resourceParam] ?? '');
      const resource = normalizeResource(raw);
      if (!resource) {
        throw badRequest(`Unsupported public API resource: ${raw}`);
      }
      scope = `${resource}:read`;
    }

    if (!request.publicApiClient!.scopes.has(scope)) {
      throw insufficientScope(scope);
    }
  }
}
