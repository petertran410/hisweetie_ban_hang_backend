import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomBytes, randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { defaultActingUserId } from '../core/public-api-context';
import { isValidIpRule } from '../core/public-api-ip.util';
import {
  ALL_PUBLIC_SCOPES,
  PUBLIC_READ_RESOURCES,
  PUBLIC_SCOPE_PRESETS,
  PUBLIC_SPECIAL_SCOPES,
  RESOURCE_LABELS,
  SMAX_RESOURCES,
  isKnownScope,
  normalizeScopes,
  readScope,
} from '../core/public-api-scopes';
import { WebhookDeliveriesQueryDto } from '../webhooks/dto/public-webhook.dto';
import { PublicApiWebhookService } from '../webhooks/public-api-webhook.service';
import {
  CreatePublicApiClientDto,
  PublicApiLogsQueryDto,
  PublicApiUsageQueryDto,
  UpdatePublicApiClientDto,
} from './dto/public-api-admin.dto';

/** Chỉ trả các trường an toàn; `clientSecret` (hash) không bao giờ rời khỏi server. */
const CLIENT_FIELDS = {
  id: true,
  name: true,
  description: true,
  clientId: true,
  isActive: true,
  accessTokenTtl: true,
  tokenVersion: true,
  scopes: true,
  allowedBranchIds: true,
  ipAllowlist: true,
  rateLimitPerHour: true,
  actingUserId: true,
  lastUsedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const VN_TZ = 'Asia/Ho_Chi_Minh';

/**
 * API quản trị nội bộ (JWT nhân viên + quyền `public_api:manage`) cho trang
 * Cài đặt › Tích hợp API. Không phải endpoint cho đối tác.
 */
@Injectable()
export class PublicApiAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: PublicApiWebhookService,
  ) {}

  /** Danh mục scope + bộ gợi ý cho form tạo/sửa client. */
  meta() {
    return {
      data: {
        resources: PUBLIC_READ_RESOURCES.map((resource) => ({
          resource,
          label: RESOURCE_LABELS[resource],
          scope: readScope(resource),
          group: SMAX_RESOURCES.includes(resource) ? 'smax' : 'pos',
        })),
        specialScopes: Object.entries(PUBLIC_SPECIAL_SCOPES).map(
          ([scope, label]) => ({ scope, label }),
        ),
        presets: Object.entries(PUBLIC_SCOPE_PRESETS).map(([key, preset]) => ({
          key,
          ...preset,
        })),
        defaults: {
          accessTokenTtl: 3600,
          rateLimitPerHour: 5000,
          actingUserId: defaultActingUserId(),
        },
      },
    };
  }

  async findAll() {
    const [clients, webhookStats] = await Promise.all([
      this.prisma.publicApiClient.findMany({
        select: CLIENT_FIELDS,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.publicApiWebhook.findMany({
        select: { clientId: true, isActive: true, pausedAt: true, failureCount: true },
      }),
    ]);
    const stats = new Map<string, { total: number; failing: number }>();
    for (const webhook of webhookStats) {
      const entry = stats.get(webhook.clientId) ?? { total: 0, failing: 0 };
      entry.total += 1;
      if (webhook.isActive && (webhook.pausedAt || webhook.failureCount > 0)) entry.failing += 1;
      stats.set(webhook.clientId, entry);
    }
    return {
      total: clients.length,
      data: clients.map((client) => ({
        ...client,
        webhookCount: stats.get(client.id)?.total ?? 0,
        failingWebhookCount: stats.get(client.id)?.failing ?? 0,
      })),
    };
  }

  async findOne(id: string) {
    const client = await this.prisma.publicApiClient.findUnique({
      where: { id },
      select: CLIENT_FIELDS,
    });
    if (!client) throw new NotFoundException('Không tìm thấy OAuth client');
    return { data: client };
  }

  /**
   * Secret thô chỉ có trong phản hồi này; DB chỉ lưu bcrypt hash nên không ai
   * xem lại được. Mất thì phải cấp lại.
   */
  async create(dto: CreatePublicApiClientDto) {
    const settings = await this.validateSettings(dto);
    const clientSecret = randomBytes(32).toString('base64url');
    const client = await this.prisma.publicApiClient.create({
      data: {
        name: dto.name.trim(),
        description: dto.description,
        clientId: `hpa_${randomUUID().replace(/-/g, '')}`,
        clientSecret: await bcrypt.hash(clientSecret, 10),
        accessTokenTtl: dto.accessTokenTtl ?? 3600,
        ...settings,
      },
      select: CLIENT_FIELDS,
    });
    return { data: { ...client, clientSecret } };
  }

  /**
   * Đổi scope/chi nhánh/IP có hiệu lực ngay ở request kế tiếp (guard đọc từ DB
   * mỗi lần), không cần thu hồi token.
   */
  async update(id: string, dto: UpdatePublicApiClientDto) {
    await this.assertExists(id);
    const settings = await this.validateSettings(dto);
    const client = await this.prisma.publicApiClient.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.accessTokenTtl !== undefined ? { accessTokenTtl: dto.accessTokenTtl } : {}),
        ...settings,
      },
      select: CLIENT_FIELDS,
    });
    return { data: client };
  }

  /** Secret mới; secret cũ và mọi token đã phát mất hiệu lực ngay. */
  async rotateSecret(id: string) {
    await this.assertExists(id);
    const clientSecret = randomBytes(32).toString('base64url');
    const client = await this.prisma.publicApiClient.update({
      where: { id },
      data: {
        clientSecret: await bcrypt.hash(clientSecret, 10),
        tokenVersion: { increment: 1 },
      },
      select: CLIENT_FIELDS,
    });
    return { data: { ...client, clientSecret } };
  }

  /** Không có xoá: client gắn với nhật ký, webhook, idempotency key để đối soát. */
  async setActive(id: string, isActive: boolean) {
    await this.assertExists(id);
    const client = await this.prisma.publicApiClient.update({
      where: { id },
      data: { isActive, ...(isActive ? {} : { tokenVersion: { increment: 1 } }) },
      select: CLIENT_FIELDS,
    });
    return { data: client };
  }

  // ── Thống kê & nhật ký ────────────────────────────────────────────────────

  async usage(id: string, query: PublicApiUsageQueryDto) {
    await this.assertExists(id);
    const days = query.days ?? 7;
    const since = this.startOfVnDay(days - 1);
    const sinceSql = Prisma.sql`(${since.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
    const localDay = Prisma.sql`date_trunc('day', (created_at AT TIME ZONE 'UTC') AT TIME ZONE ${VN_TZ})`;
    const lastHour = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    const [daily, byStatus, topPaths, totals] = await Promise.all([
      this.prisma.$queryRaw<{ day: Date; calls: number; errors: number; avg_ms: number | null }[]>`
        SELECT ${localDay} AS day, count(*)::int AS calls,
               count(*) FILTER (WHERE status_code >= 400)::int AS errors,
               round(avg(duration_ms))::int AS avg_ms
        FROM public_api_audit_logs
        WHERE client_id = ${id} AND created_at >= ${sinceSql}
        GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<{ status_code: number; calls: number }[]>`
        SELECT status_code, count(*)::int AS calls
        FROM public_api_audit_logs
        WHERE client_id = ${id} AND created_at >= ${sinceSql}
        GROUP BY 1 ORDER BY 2 DESC`,
      this.prisma.$queryRaw<{ method: string; path: string; calls: number; errors: number; avg_ms: number | null }[]>`
        -- Gộp tham số đường dẫn để top endpoint không vỡ theo từng mã/id:
        -- /code/<mã> → /code/{code}, UUID (webhook) và số → /{id}.
        SELECT method, regexp_replace(regexp_replace(regexp_replace(path,
                 '/code/[^/]+', '/code/{code}', 'g'),
                 '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=/|$)', '/{id}', 'gi'),
                 '/[0-9]+(?=/|$)', '/{id}', 'g') AS path,
               count(*)::int AS calls,
               count(*) FILTER (WHERE status_code >= 400)::int AS errors,
               round(avg(duration_ms))::int AS avg_ms
        FROM public_api_audit_logs
        WHERE client_id = ${id} AND created_at >= ${sinceSql}
        GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 10`,
      this.prisma.$queryRaw<{ calls: number; errors: number; p95_ms: number | null; last_hour: number }[]>`
        SELECT count(*)::int AS calls,
               count(*) FILTER (WHERE status_code >= 400)::int AS errors,
               round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms))::int AS p95_ms,
               count(*) FILTER (WHERE created_at >= (${lastHour}::timestamptz AT TIME ZONE 'UTC'))::int AS last_hour
        FROM public_api_audit_logs
        WHERE client_id = ${id} AND created_at >= ${sinceSql}`,
    ]);

    const byDay = new Map(daily.map((row) => [this.dayKey(row.day), row]));
    const series = Array.from({ length: days }, (_, index) => {
      const key = this.vnDateKey(days - 1 - index);
      const row = byDay.get(key);
      return { date: key, calls: row?.calls ?? 0, errors: row?.errors ?? 0, avgMs: row?.avg_ms ?? null };
    });
    const total = totals[0] ?? { calls: 0, errors: 0, p95_ms: null, last_hour: 0 };
    return {
      data: {
        days,
        totals: {
          calls: total.calls,
          errors: total.errors,
          p95Ms: total.p95_ms,
          lastHourCalls: total.last_hour,
        },
        daily: series,
        byStatus: byStatus.map((row) => ({ statusCode: row.status_code, calls: row.calls })),
        topPaths: topPaths.map((row) => ({
          method: row.method,
          path: row.path,
          calls: row.calls,
          errors: row.errors,
          avgMs: row.avg_ms,
        })),
      },
    };
  }

  async logs(id: string, query: PublicApiLogsQueryDto) {
    await this.assertExists(id);
    const where: Prisma.PublicApiAuditLogWhereInput = { clientId: id };
    if (query.method) where.method = query.method;
    if (query.status) where.statusCode = this.statusFilter(query.status);
    if (query.path) where.path = { contains: query.path, mode: 'insensitive' };
    if (query.requestId) where.requestId = query.requestId.trim();
    if (query.from || query.to) {
      where.createdAt = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lte: new Date(query.to) } : {}),
      };
    }
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.publicApiAuditLog.count({ where }),
      this.prisma.publicApiAuditLog.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true,
          method: true,
          path: true,
          query: true,
          statusCode: true,
          ipAddress: true,
          requestId: true,
          durationMs: true,
          userAgent: true,
          createdAt: true,
        },
      }),
    ]);
    return {
      total,
      page: query.page,
      pageSize: query.pageSize,
      data: rows.map((row) => ({ ...row, id: row.id.toString() })),
    };
  }

  // ── Webhook của client ────────────────────────────────────────────────────

  async listWebhooks(id: string) {
    await this.assertExists(id);
    return this.webhooks.list(id);
  }

  webhookDeliveries(id: string, webhookId: string, query: WebhookDeliveriesQueryDto) {
    return this.webhooks.listDeliveries(id, webhookId, query);
  }

  pauseWebhook(id: string, webhookId: string) {
    return this.webhooks.pause(id, webhookId, 'Quản trị viên tạm dừng');
  }

  resumeWebhook(id: string, webhookId: string) {
    return this.webhooks.resume(id, webhookId);
  }

  removeWebhook(id: string, webhookId: string) {
    return this.webhooks.remove(id, webhookId);
  }

  // ── Kiểm tra dữ liệu ──────────────────────────────────────────────────────

  private async validateSettings(dto: UpdatePublicApiClientDto) {
    const data: {
      scopes?: string[];
      allowedBranchIds?: number[];
      ipAllowlist?: string[];
      rateLimitPerHour?: number;
      actingUserId?: number | null;
    } = {};

    if (dto.scopes !== undefined) {
      const unknown = dto.scopes.filter((scope) => !isKnownScope(scope.trim()));
      if (unknown.length) {
        throw new BadRequestException({
          message: `Scope không hợp lệ: ${unknown.join(', ')}`,
          unknown,
          allowed: ALL_PUBLIC_SCOPES,
        });
      }
      data.scopes = normalizeScopes(dto.scopes);
    }

    if (dto.allowedBranchIds !== undefined) {
      const ids = [...new Set(dto.allowedBranchIds)];
      if (ids.length) {
        const found = await this.prisma.branch.findMany({
          where: { id: { in: ids } },
          select: { id: true },
        });
        const missing = ids.filter((branchId) => !found.some((row) => row.id === branchId));
        if (missing.length) {
          throw new BadRequestException(`Chi nhánh không tồn tại: ${missing.join(', ')}`);
        }
      }
      data.allowedBranchIds = ids.sort((a, b) => a - b);
    }

    if (dto.ipAllowlist !== undefined) {
      const rules = [...new Set(dto.ipAllowlist.map((rule) => rule.trim()).filter(Boolean))];
      const invalid = rules.filter((rule) => !isValidIpRule(rule));
      if (invalid.length) {
        throw new BadRequestException(`IP/CIDR không hợp lệ: ${invalid.join(', ')}`);
      }
      data.ipAllowlist = rules;
    }

    if (dto.rateLimitPerHour !== undefined) data.rateLimitPerHour = dto.rateLimitPerHour;

    if (dto.actingUserId !== undefined) {
      if (dto.actingUserId !== null) {
        const user = await this.prisma.user.findUnique({
          where: { id: dto.actingUserId },
          select: { id: true, isActive: true },
        });
        if (!user?.isActive) {
          throw new BadRequestException('Nhân viên đứng tên thao tác không tồn tại hoặc đã ngừng hoạt động');
        }
      }
      data.actingUserId = dto.actingUserId;
    }
    return data;
  }

  private statusFilter(value: string): Prisma.IntFilter | number {
    const klass = /^([1-5])xx$/i.exec(value);
    if (klass) {
      const base = Number(klass[1]) * 100;
      return { gte: base, lt: base + 100 };
    }
    if (/^\d{3}$/.test(value)) return Number(value);
    throw new BadRequestException('status phải là 2xx/4xx/5xx hoặc mã 3 chữ số');
  }

  private async assertExists(id: string) {
    const client = await this.prisma.publicApiClient.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!client) throw new NotFoundException('Không tìm thấy OAuth client');
  }

  /** 00:00 giờ VN của `daysAgo` ngày trước, dạng Date UTC. */
  private startOfVnDay(daysAgo: number) {
    const key = this.vnDateKey(daysAgo);
    return new Date(`${key}T00:00:00+07:00`);
  }

  /** `YYYY-MM-DD` theo giờ VN của `daysAgo` ngày trước. */
  private vnDateKey(daysAgo: number) {
    const shifted = new Date(Date.now() + 7 * 60 * 60 * 1000 - daysAgo * 86_400_000);
    return shifted.toISOString().slice(0, 10);
  }

  /** `date_trunc` trả timestamp không múi giờ → driver đọc như UTC → lấy phần ngày. */
  private dayKey(day: Date) {
    return new Date(day).toISOString().slice(0, 10);
  }
}
