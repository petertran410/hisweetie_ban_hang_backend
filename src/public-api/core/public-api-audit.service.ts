import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PublicApiRequest } from './public-api-context';

const LAST_USED_TOUCH_MS = 60_000;

/**
 * Ghi nhật ký mỗi request của client đã xác thực.
 *
 * Gắn vào sự kiện `finish` của response (thay cho interceptor cũ) để ghi đúng
 * status cuối cùng — kể cả 403/429 do guard chặn và lỗi đã qua exception
 * filter — và đo được thời gian xử lý thật.
 */
@Injectable()
export class PublicApiAuditService {
  private readonly logger = new Logger(PublicApiAuditService.name);
  private readonly lastTouched = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  track(request: PublicApiRequest, response: any) {
    if (!response?.once) return;
    response.once('finish', () => {
      const client = request.publicApiClient;
      if (!client?.id) return;
      const startedAt = request.publicApiStartedAt ?? Date.now();
      const query =
        request.query && Object.keys(request.query).length
          ? request.query
          : undefined;
      void this.prisma.publicApiAuditLog
        .create({
          data: {
            clientId: client.id,
            method: String(request.method || '').slice(0, 10),
            path: String(
              request.originalUrl?.split('?')[0] || request.path || '',
            ).slice(0, 500),
            query,
            statusCode: Number(response.statusCode) || 0,
            ipAddress: request.ip || null,
            requestId: request.publicApiRequestId ?? null,
            durationMs: Math.max(0, Date.now() - startedAt),
            userAgent:
              String(request.headers?.['user-agent'] || '').slice(0, 255) ||
              null,
          },
        })
        .catch((error: Error) =>
          this.logger.warn(`Không ghi được audit log: ${error.message}`),
        );
      this.touchLastUsed(client.id);
    });
  }

  /** Cập nhật `lastUsedAt` tối đa 1 lần/phút/client để không ghi DB mỗi request. */
  private touchLastUsed(clientId: string) {
    const now = Date.now();
    if (now - (this.lastTouched.get(clientId) ?? 0) < LAST_USED_TOUCH_MS) {
      return;
    }
    this.lastTouched.set(clientId, now);
    void this.prisma.publicApiClient
      .update({
        where: { id: clientId },
        data: { lastUsedAt: new Date(now) },
        select: { id: true },
      })
      .catch(() => undefined);
  }
}
