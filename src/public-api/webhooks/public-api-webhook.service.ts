import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createHash, createHmac, randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { LOCK_TTL_SHORT, runExclusive } from '../../redis/redis.service';
import { PublicApiClientContext, defaultActingUserId } from '../core/public-api-context';
import {
  assertSafeWebhookUrl,
  decryptSecret,
  encryptSecret,
} from '../core/public-api-crypto.util';
import {
  PublicApiException,
  badRequest,
  insufficientScope,
  notFound,
} from '../core/public-api-errors';
import {
  PublicResource,
  normalizeResource,
  normalizeScopes,
  readScope,
} from '../core/public-api-scopes';
import { KeysetPosition } from '../read/public-api-cursor';
import {
  RESOURCES,
  isAppendOnly,
  supportsWebhook,
} from '../resources/resource-registry';
import { PublicApiReadService } from '../read/public-api-read.service';
import {
  RegisterWebhookDto,
  UpdateWebhookDto,
  WebhookDeliveriesQueryDto,
} from './dto/public-webhook.dto';

/** Endpoint đối tác phải phản hồi trong 5 giây (như KiotViet). */
const DELIVERY_TIMEOUT_MS = 5000;
const MAX_ITEMS_PER_DELIVERY = 100;
const MAX_BATCHES_PER_DISPATCH = 3;
const LEASE_MINUTES = 5;
/**
 * Chỉ gửi thay đổi cũ hơn mốc này. `updatedAt` được gán lúc chạy câu lệnh chứ
 * không phải lúc commit: giao dịch dài commit muộn với `updatedAt` nhỏ hơn con
 * trỏ sẽ bị bỏ sót nếu quét sát hiện tại.
 */
const SAFETY_LAG_MS = 2 * 60 * 1000;
/** Lịch thử lại sau lỗi (phút), lần sau cùng lặp lại. */
const BACKOFF_MINUTES = [1, 2, 5, 15, 30, 60, 120, 240, 360];
/** Lỗi liên tục lâu hơn ngần này → tạm dừng, chờ đối tác/quản trị bật lại. */
const PAUSE_AFTER_MS = 24 * 60 * 60 * 1000;

type WebhookRow = Awaited<
  ReturnType<PrismaService['publicApiWebhook']['findUniqueOrThrow']>
>;

interface SendResult {
  success: boolean;
  statusCode?: number;
  error?: string;
  durationMs: number;
}

export function backoffMinutes(failureCount: number): number {
  return BACKOFF_MINUTES[Math.min(Math.max(failureCount, 1), BACKOFF_MINUTES.length) - 1];
}

/** Cùng đoạn dữ liệu (webhook + khoảng con trỏ) → cùng eventId, kể cả khi gửi lại. */
export function stableEventId(
  webhookId: string,
  from: KeysetPosition | null,
  to: KeysetPosition,
) {
  const key = [
    webhookId,
    from ? `${from.updatedAt.toISOString()}#${from.id}` : '-',
    `${to.updatedAt.toISOString()}#${to.id}`,
  ].join('|');
  return `evt_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

export function signPayload(secret: string, timestamp: string, body: string) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/**
 * Webhook: quét thay đổi theo `(updatedAt, id)` mỗi phút rồi POST cho đối tác.
 * Không chèn hook vào service POS — thay đổi từ giao diện POS lẫn từ API đều
 * được bắt như nhau. Đổi lại tin báo trễ ~2–3 phút.
 */
@Injectable()
export class PublicApiWebhookService {
  private readonly logger = new Logger(PublicApiWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly read: PublicApiReadService,
  ) {}

  // ── Quản lý (đối tác, scope webhooks:manage) ─────────────────────────────

  async register(client: PublicApiClientContext, dto: RegisterWebhookDto) {
    const resource = this.resourceFor(dto.resource, client);
    const events = this.normalizeEvents(resource, dto.events);
    await assertSafeWebhookUrl(dto.url);
    const generated = dto.secret ? null : `whsec_${randomBytes(24).toString('base64url')}`;
    const start = await this.read.startPosition(resource);
    const secret = dto.secret ?? generated!;

    const existing = await this.prisma.publicApiWebhook.findUnique({
      where: {
        clientId_resource_url: { clientId: client.id, resource, url: dto.url },
      },
      select: { id: true },
    });
    const webhook = existing
      ? await this.prisma.publicApiWebhook.update({
          where: { id: existing.id },
          data: {
            secret: encryptSecret(secret),
            events,
            description: dto.description,
            isActive: dto.isActive ?? true,
            ...this.resetFailures(),
          },
        })
      : await this.prisma.publicApiWebhook.create({
          data: {
            clientId: client.id,
            resource,
            url: dto.url,
            secret: encryptSecret(secret),
            events,
            description: dto.description,
            isActive: dto.isActive ?? true,
            // Bắt đầu từ lúc đăng ký: không dội lại toàn bộ lịch sử.
            cursorAt: start.updatedAt,
            cursorId: start.id ? BigInt(start.id) : null,
          },
        });
    return {
      data: {
        ...this.toPublicShape(webhook),
        // Chỉ trả 1 lần, ngay lúc tạo. Mất thì xoay khóa mới.
        ...(generated ? { secret: generated } : {}),
      },
      timestamp: new Date().toISOString(),
    };
  }

  async list(clientId: string) {
    const rows = await this.prisma.publicApiWebhook.findMany({
      where: { clientId },
      orderBy: { createdAt: 'asc' },
    });
    return {
      total: rows.length,
      data: rows.map((row) => this.toPublicShape(row)),
      timestamp: new Date().toISOString(),
    };
  }

  async get(clientId: string, id: string) {
    const webhook = await this.find(clientId, id);
    const recent = await this.prisma.publicApiWebhookDelivery.findMany({
      where: { webhookId: id },
      orderBy: { id: 'desc' },
      take: 10,
      select: this.deliverySelect(),
    });
    return {
      data: {
        ...this.toPublicShape(webhook),
        recentDeliveries: recent.map((row) => this.deliveryShape(row)),
      },
      timestamp: new Date().toISOString(),
    };
  }

  async update(client: PublicApiClientContext, id: string, dto: UpdateWebhookDto) {
    const webhook = await this.find(client.id, id);
    if (dto.url) await assertSafeWebhookUrl(dto.url);
    const updated = await this.prisma.publicApiWebhook.update({
      where: { id },
      data: {
        ...(dto.url ? { url: dto.url } : {}),
        ...(dto.events ? { events: this.normalizeEvents(webhook.resource as PublicResource, dto.events) } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        // Đổi URL / bật lại = cơ hội mới cho endpoint: xóa trạng thái lỗi.
        ...(dto.url || dto.isActive ? this.resetFailures() : {}),
      },
    });
    return { data: this.toPublicShape(updated), timestamp: new Date().toISOString() };
  }

  async remove(clientId: string, id: string) {
    await this.find(clientId, id);
    await this.prisma.publicApiWebhook.delete({ where: { id } });
    return {
      message: 'Huỷ đăng ký webhook thành công',
      timestamp: new Date().toISOString(),
    };
  }

  async rotateSecret(clientId: string, id: string) {
    await this.find(clientId, id);
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    const updated = await this.prisma.publicApiWebhook.update({
      where: { id },
      data: { secret: encryptSecret(secret) },
    });
    return {
      data: { ...this.toPublicShape(updated), secret },
      timestamp: new Date().toISOString(),
    };
  }

  /** Bật lại webhook tạm dừng; gửi ở chu kỳ cron kế tiếp (không gửi ngay để giữ lease). */
  async resume(clientId: string, id: string) {
    await this.find(clientId, id);
    const updated = await this.prisma.publicApiWebhook.update({
      where: { id },
      data: { isActive: true, ...this.resetFailures() },
    });
    return {
      message: 'Đã bật lại webhook, lần gửi kế tiếp trong vòng 1 phút',
      data: this.toPublicShape(updated),
      timestamp: new Date().toISOString(),
    };
  }

  async pause(clientId: string, id: string, reason: string) {
    await this.find(clientId, id);
    const updated = await this.prisma.publicApiWebhook.update({
      where: { id },
      data: { pausedAt: new Date(), pausedReason: reason },
    });
    return { data: this.toPublicShape(updated), timestamp: new Date().toISOString() };
  }

  /** Gửi sự kiện `webhook.ping` để đối tác kiểm tra endpoint + chữ ký. Không đụng con trỏ. */
  async test(clientId: string, id: string) {
    const webhook = await this.find(clientId, id);
    const now = new Date();
    const payload = {
      eventId: `evt_ping_${randomBytes(12).toString('hex')}`,
      eventType: 'webhook.ping',
      schemaVersion: '1.1',
      occurredAt: now.toISOString(),
      resource: webhook.resource,
      total: 0,
      data: [],
      events: [],
      timestamp: now.toISOString(),
    };
    const result = await this.send(webhook, payload);
    const delivery = await this.recordDelivery(webhook, payload, result, 1);
    return { data: this.deliveryShape(delivery), timestamp: new Date().toISOString() };
  }

  async listDeliveries(clientId: string, id: string, query: WebhookDeliveriesQueryDto) {
    await this.find(clientId, id);
    const rows = await this.prisma.publicApiWebhookDelivery.findMany({
      where: {
        webhookId: id,
        ...(query.before ? { id: { lt: BigInt(query.before) } } : {}),
      },
      orderBy: { id: 'desc' },
      take: query.pageSize + 1,
      select: this.deliverySelect(),
    });
    const hasMore = rows.length > query.pageSize;
    const page = rows.slice(0, query.pageSize);
    return {
      pageSize: query.pageSize,
      hasMore,
      nextBefore: hasMore ? page[page.length - 1].id.toString() : null,
      data: page.map((row) => this.deliveryShape(row)),
      timestamp: new Date().toISOString(),
    };
  }

  async getDelivery(clientId: string, id: string, deliveryId: string) {
    await this.find(clientId, id);
    const delivery = await this.prisma.publicApiWebhookDelivery.findFirst({
      where: { id: this.parseDeliveryId(deliveryId), webhookId: id },
      select: { ...this.deliverySelect(), payload: true },
    });
    if (!delivery) throw notFound();
    return {
      data: { ...this.deliveryShape(delivery), payload: delivery.payload },
      timestamp: new Date().toISOString(),
    };
  }

  /** Gửi lại đúng payload cũ (cùng eventId) — đối tác khử trùng theo eventId. */
  async redeliver(clientId: string, id: string, deliveryId: string) {
    const webhook = await this.find(clientId, id);
    const original = await this.prisma.publicApiWebhookDelivery.findFirst({
      where: { id: this.parseDeliveryId(deliveryId), webhookId: id },
      select: { payload: true, attempt: true },
    });
    if (!original) throw notFound();
    const result = await this.send(webhook, original.payload as Record<string, any>);
    const delivery = await this.recordDelivery(
      webhook,
      original.payload as Record<string, any>,
      result,
      original.attempt + 1,
    );
    return { data: this.deliveryShape(delivery), timestamp: new Date().toISOString() };
  }

  // ── Bộ phát (cron) ────────────────────────────────────────────────────────

  @Cron(CronExpression.EVERY_MINUTE)
  dispatchPendingScheduled() {
    return runExclusive('public-api-webhook-dispatch', LOCK_TTL_SHORT, () =>
      this.dispatchPending(),
    );
  }

  async dispatchPending(now = new Date()) {
    const workerId = `${process.env.HOSTNAME || 'worker'}:${process.pid}`.slice(0, 100);
    const leaseCutoff = new Date(now.getTime() - LEASE_MINUTES * 60 * 1000);
    const free = { OR: [{ lockedAt: null }, { lockedAt: { lt: leaseCutoff } }] };
    const due = { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] };

    const webhooks = await this.prisma.publicApiWebhook.findMany({
      where: { isActive: true, pausedAt: null, AND: [free, due] },
      orderBy: { updatedAt: 'asc' },
      take: 50,
    });
    for (const webhook of webhooks) {
      const claimed = await this.prisma.publicApiWebhook.updateMany({
        where: { id: webhook.id, isActive: true, pausedAt: null, ...free },
        data: { lockedAt: new Date(), lockedBy: workerId },
      });
      if (claimed.count === 0) continue;
      try {
        await this.dispatchOne(webhook, now);
      } catch (error) {
        this.logger.error(`Webhook ${webhook.id} lỗi: ${(error as Error).message}`);
      } finally {
        await this.prisma.publicApiWebhook
          .update({ where: { id: webhook.id }, data: { lockedAt: null, lockedBy: null } })
          .catch(() => undefined);
      }
    }
  }

  async dispatchOne(webhook: WebhookRow, now = new Date()) {
    const client = await this.loadClient(webhook.clientId);
    if (!client) return; // client tắt → chờ bật lại, không mất con trỏ
    const resource = normalizeResource(webhook.resource);
    if (!resource || !client.scopes.has(readScope(resource))) {
      await this.prisma.publicApiWebhook.update({
        where: { id: webhook.id },
        data: {
          pausedAt: now,
          pausedReason: `Client không còn quyền ${resource ? readScope(resource) : webhook.resource}`,
        },
      });
      return;
    }

    const until = new Date(now.getTime() - SAFETY_LAG_MS);
    let cursor: KeysetPosition | null = webhook.cursorAt
      ? { updatedAt: webhook.cursorAt, id: Number(webhook.cursorId ?? 0) }
      : null;

    for (let batch = 0; batch < MAX_BATCHES_PER_DISPATCH; batch++) {
      const page = await this.read.listChanges(resource, {
        after: cursor,
        until,
        take: MAX_ITEMS_PER_DELIVERY,
        client,
      });
      if (!page.last) return;

      const appendOnly = isAppendOnly(RESOURCES[resource]);
      const events = page.rows.map((row) => ({
        type: `${resource}.${appendOnly || this.isCreated(row, cursor) ? 'created' : 'updated'}`,
        id: row.id,
      }));
      const wanted = new Set(webhook.events ?? []);
      const keep = events.map((event) => !wanted.size || wanted.has(event.type));
      let lastStatus: number | undefined;

      if (keep.some(Boolean)) {
        const payload = {
          eventId: stableEventId(webhook.id, cursor, page.last),
          eventType: `${resource}.sync`,
          schemaVersion: '1.1',
          occurredAt: until.toISOString(),
          resource,
          total: keep.filter(Boolean).length,
          data: page.rows.filter((_, index) => keep[index]),
          events: events.filter((_, index) => keep[index]),
          timestamp: until.toISOString(),
        };
        const result = await this.send(webhook, payload);
        await this.recordDelivery(webhook, payload, result, webhook.failureCount + 1);
        if (!result.success) {
          await this.markFailure(webhook, result, now);
          return;
        }
        webhook.failureCount = 0;
        lastStatus = result.statusCode;
      }

      cursor = page.last;
      await this.prisma.publicApiWebhook.update({
        where: { id: webhook.id },
        data: {
          cursorAt: cursor.updatedAt,
          cursorId: BigInt(cursor.id),
          ...(lastStatus !== undefined
            ? { lastSuccessAt: new Date(), lastStatus }
            : {}),
          ...this.resetFailures(),
        },
      });
      if (!page.hasMore) return;
    }
  }

  private isCreated(row: Record<string, any>, cursor: KeysetPosition | null) {
    if (!row.createdAt) return false;
    if (!cursor) return true;
    return new Date(row.createdAt).getTime() > cursor.updatedAt.getTime();
  }

  private async markFailure(webhook: WebhookRow, result: SendResult, now: Date) {
    const failureCount = webhook.failureCount + 1;
    const failingSince = webhook.lastSuccessAt ?? webhook.createdAt;
    const pause =
      failureCount >= BACKOFF_MINUTES.length &&
      now.getTime() - failingSince.getTime() > PAUSE_AFTER_MS;
    await this.prisma.publicApiWebhook.update({
      where: { id: webhook.id },
      data: {
        failureCount,
        lastStatus: result.statusCode ?? null,
        lastError: result.error?.slice(0, 1000) ?? null,
        nextAttemptAt: new Date(now.getTime() + backoffMinutes(failureCount) * 60_000),
        ...(pause
          ? {
              pausedAt: now,
              pausedReason: 'Gửi lỗi liên tục hơn 24 giờ — sửa endpoint rồi bật lại (resume)',
            }
          : {}),
      },
    });
  }

  private async send(
    webhook: { url: string; secret: string | null },
    payload: Record<string, any>,
  ): Promise<SendResult> {
    const startedAt = Date.now();
    const body = JSON.stringify(payload);
    // Thời điểm của LẦN GỬI này (kể cả gửi lại), ISO 8601 — đối tác từ chối nếu
    // lệch > 5 phút. Giữ đúng định dạng 1.0 (ISO + hex trần) để bộ xác minh chữ
    // ký đối tác đã viết không phải sửa.
    const timestamp = new Date(startedAt).toISOString();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'HisweetiePOS-Webhook/1.1',
      'X-Webhook-Id': String(payload.eventId),
      'X-Webhook-Timestamp': timestamp,
    };
    const secret = decryptSecret(webhook.secret);
    if (secret) headers['X-Webhook-Signature'] = signPayload(secret, timestamp, body);

    try {
      await assertSafeWebhookUrl(webhook.url);
    } catch (error: any) {
      return { success: false, statusCode: undefined, error: `SSRF_BLOCKED: ${error.message}`, durationMs: 0 };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS);
    try {
      // Không theo redirect: 3xx có thể dẫn sang địa chỉ nội bộ (SSRF).
      const response = await fetch(webhook.url, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: controller.signal,
      });
      await response.body?.cancel().catch(() => undefined);
      const durationMs = Date.now() - startedAt;
      if (response.status >= 300 && response.status < 400) {
        return { success: false, statusCode: response.status, error: `Redirect HTTP ${response.status} bị chặn`, durationMs };
      }
      return {
        success: response.ok,
        statusCode: response.status,
        error: response.ok ? undefined : `HTTP ${response.status}`,
        durationMs,
      };
    } catch (error) {
      const message =
        (error as Error).name === 'AbortError'
          ? `Không phản hồi trong ${DELIVERY_TIMEOUT_MS}ms`
          : (error as Error).message;
      return { success: false, error: message, durationMs: Date.now() - startedAt };
    } finally {
      clearTimeout(timer);
    }
  }

  private recordDelivery(
    webhook: { id: string; resource: string },
    payload: Record<string, any>,
    result: SendResult,
    attempt: number,
  ) {
    return this.prisma.publicApiWebhookDelivery.create({
      data: {
        webhookId: webhook.id,
        resource: webhook.resource,
        payload: payload as never,
        statusCode: result.statusCode,
        success: result.success,
        errorMessage: result.error?.slice(0, 1000),
        eventId: String(payload.eventId).slice(0, 120),
        eventType: String(payload.eventType).slice(0, 100),
        attempt,
      },
      select: this.deliverySelect(),
    });
  }

  // ── Tiện ích ──────────────────────────────────────────────────────────────

  private async loadClient(id: string): Promise<PublicApiClientContext | null> {
    const client = await this.prisma.publicApiClient.findUnique({
      where: { id },
      select: {
        id: true,
        clientId: true,
        name: true,
        isActive: true,
        scopes: true,
        allowedBranchIds: true,
        actingUserId: true,
        rateLimitPerHour: true,
      },
    });
    if (!client?.isActive) return null;
    return {
      id: client.id,
      clientId: client.clientId,
      name: client.name,
      scopes: new Set(normalizeScopes(client.scopes)),
      allowedBranchIds: client.allowedBranchIds,
      actingUserId: client.actingUserId ?? defaultActingUserId(),
      rateLimitPerHour: client.rateLimitPerHour,
    };
  }

  private resourceFor(value: string, client: PublicApiClientContext): PublicResource {
    const resource = normalizeResource(value);
    if (!resource) throw badRequest(`Unsupported public API resource: ${value}`, { field: 'resource' });
    if (!client.scopes.has(readScope(resource))) throw insufficientScope(readScope(resource));
    if (!supportsWebhook(RESOURCES[resource])) {
      throw new PublicApiException(
        HttpStatus.BAD_REQUEST,
        'webhook_not_supported',
        `Resource ${resource} không hỗ trợ webhook, đọc định kỳ bằng GET /${resource}`,
      );
    }
    return resource;
  }

  private normalizeEvents(resource: PublicResource, events?: string[]) {
    const unique = [...new Set(events ?? [])];
    const invalid = unique.filter((event) => !event.startsWith(`${resource}.`));
    if (invalid.length) {
      throw new PublicApiException(
        HttpStatus.BAD_REQUEST,
        'invalid_event',
        `Sự kiện không thuộc resource ${resource}: ${invalid.join(', ')}`,
        { allowed: [`${resource}.created`, `${resource}.updated`] },
      );
    }
    return unique;
  }

  private resetFailures() {
    return {
      failureCount: 0,
      nextAttemptAt: null,
      pausedAt: null,
      pausedReason: null,
      lastError: null,
    };
  }

  private async find(clientId: string, id: string) {
    const webhook = await this.prisma.publicApiWebhook.findFirst({ where: { id, clientId } });
    if (!webhook) throw notFound();
    return webhook;
  }

  private parseDeliveryId(value: string) {
    if (!/^\d{1,18}$/.test(value)) throw notFound();
    return BigInt(value);
  }

  private deliverySelect() {
    return {
      id: true,
      eventId: true,
      eventType: true,
      attempt: true,
      statusCode: true,
      success: true,
      errorMessage: true,
      createdAt: true,
    } as const;
  }

  private deliveryShape(row: { id: bigint; createdAt: Date } & Record<string, any>) {
    const { payload: _payload, ...rest } = row;
    return { ...rest, id: row.id.toString(), createdAt: row.createdAt.toISOString() };
  }

  /** Không trả secret và trường điều phối nội bộ. */
  toPublicShape(webhook: Record<string, any>) {
    const { secret, clientId: _c, lockedAt: _l, lockedBy: _b, cursorId: _i, ...rest } = webhook;
    return {
      ...rest,
      status: !rest.isActive ? 'inactive' : rest.pausedAt ? 'paused' : rest.failureCount ? 'failing' : 'active',
      hasSecret: Boolean(secret),
    };
  }
}
