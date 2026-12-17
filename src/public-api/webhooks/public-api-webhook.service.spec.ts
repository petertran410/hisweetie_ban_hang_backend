import { encryptSecret } from '../core/public-api-crypto.util';
import {
  PublicApiWebhookService,
  backoffMinutes,
  signPayload,
  stableEventId,
} from './public-api-webhook.service';

const NOW = new Date('2026-12-17T10:00:00.000Z');
const minutes = (n: number) => new Date(NOW.getTime() - n * 60_000);

function webhookRow(overrides: Record<string, any> = {}) {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    clientId: 'client-1',
    resource: 'invoices',
    url: 'https://partner.example.com/hook',
    secret: encryptSecret('super-secret-value-123'),
    isActive: true,
    events: [],
    cursorAt: minutes(30),
    cursorId: BigInt(5),
    failureCount: 0,
    lastSuccessAt: minutes(60),
    createdAt: minutes(60 * 24 * 10),
    pausedAt: null,
    ...overrides,
  } as any;
}

function build(rows: any[], options: { status?: number; scopes?: string[] } = {}) {
  const prisma: any = {
    publicApiClient: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'client-1',
        clientId: 'hpa_x',
        name: 'Kế toán',
        isActive: true,
        scopes: options.scopes ?? ['invoices:read'],
        allowedBranchIds: [],
        actingUserId: null,
        rateLimitPerHour: 5000,
      }),
    },
    publicApiWebhook: { update: jest.fn().mockResolvedValue({}) },
    publicApiWebhookDelivery: {
      create: jest.fn().mockImplementation(({ data }) => ({ id: BigInt(1), createdAt: NOW, ...data })),
    },
  };
  const last = rows.length ? { updatedAt: new Date(rows[rows.length - 1].updatedAt), id: rows[rows.length - 1].id } : null;
  const read: any = {
    listChanges: jest.fn().mockResolvedValue({ rows, last, hasMore: false }),
  };
  const fetchMock = jest.fn().mockResolvedValue({
    status: options.status ?? 200,
    ok: (options.status ?? 200) >= 200 && (options.status ?? 200) < 300,
    body: { cancel: jest.fn().mockResolvedValue(undefined) },
  });
  (global as any).fetch = fetchMock;
  return { service: new PublicApiWebhookService(prisma, read), prisma, read, fetchMock };
}

const ROWS = [
  { id: 7, createdAt: minutes(10).toISOString(), updatedAt: minutes(10).toISOString() },
  { id: 3, createdAt: minutes(500).toISOString(), updatedAt: minutes(8).toISOString() },
];

describe('webhook helpers', () => {
  it('backoff 1, 2, 5, 15 … tối đa 360 phút', () => {
    expect([1, 2, 3, 4, 9, 20].map(backoffMinutes)).toEqual([1, 2, 5, 15, 360, 360]);
  });

  it('eventId ổn định cho cùng đoạn dữ liệu, khác khi đoạn khác', () => {
    const from = { updatedAt: minutes(30), id: 5 };
    const to = { updatedAt: minutes(8), id: 3 };
    expect(stableEventId('w', from, to)).toBe(stableEventId('w', from, to));
    expect(stableEventId('w', from, to)).not.toBe(stableEventId('w', null, to));
    expect(stableEventId('w', from, to)).toMatch(/^evt_[0-9a-f]{32}$/);
  });
});

describe('PublicApiWebhookService.dispatchOne', () => {
  beforeAll(() => {
    process.env.PUBLIC_API_ENCRYPTION_KEY ||= 'test-key-for-webhook-secret-encryption-32';
    process.env.ALLOW_INSECURE_WEBHOOK_URLS = 'true';
  });

  it('gửi created/updated, ký HMAC, quét tới now − 2 phút, tiến con trỏ', async () => {
    const { service, prisma, read, fetchMock } = build(ROWS);
    await service.dispatchOne(webhookRow(), NOW);

    expect(read.listChanges).toHaveBeenCalledWith(
      'invoices',
      expect.objectContaining({ until: minutes(2), after: { updatedAt: minutes(30), id: 5 } }),
    );
    const [, init] = fetchMock.mock.calls[0];
    const payload = JSON.parse(init.body);
    expect(payload.events).toEqual([
      { type: 'invoices.created', id: 7 },
      { type: 'invoices.updated', id: 3 },
    ]);
    expect(init.redirect).toBe('manual');
    // Định dạng chữ ký giữ như 1.0: timestamp ISO, HMAC hex trần trên `<timestamp>.<body>`.
    expect(Number.isNaN(Date.parse(init.headers['X-Webhook-Timestamp']))).toBe(false);
    expect(init.headers['X-Webhook-Signature']).toMatch(/^[a-f0-9]{64}$/);
    expect(init.headers['X-Webhook-Signature']).toBe(
      signPayload('super-secret-value-123', init.headers['X-Webhook-Timestamp'], init.body),
    );
    expect(payload.schemaVersion).toBe('1.1');
    expect(prisma.publicApiWebhook.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ cursorId: BigInt(3), failureCount: 0, lastStatus: 200 }),
      }),
    );
  });

  it('lọc events: chỉ gửi bản ghi tạo mới, con trỏ vẫn tiến qua bản ghi bị lọc', async () => {
    const { service, fetchMock, prisma } = build(ROWS);
    await service.dispatchOne(webhookRow({ events: ['invoices.created'] }), NOW);
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.data.map((row: any) => row.id)).toEqual([7]);
    expect(prisma.publicApiWebhook.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cursorId: BigInt(3) }) }),
    );
  });

  it('redirect 3xx = thất bại: không tiến con trỏ, hẹn lại theo backoff', async () => {
    const { service, prisma } = build(ROWS, { status: 302 });
    await service.dispatchOne(webhookRow({ failureCount: 2 }), NOW);
    const update = prisma.publicApiWebhook.update.mock.calls.at(-1)[0];
    expect(update.data).toMatchObject({
      failureCount: 3,
      lastStatus: 302,
      nextAttemptAt: new Date(NOW.getTime() + 5 * 60_000),
    });
    expect(update.data).not.toHaveProperty('cursorAt');
    expect(update.data).not.toHaveProperty('pausedAt');
  });

  it('lỗi liên tục > 24 giờ và đã hết thang backoff → tạm dừng', async () => {
    const { service, prisma } = build(ROWS, { status: 500 });
    await service.dispatchOne(
      webhookRow({ failureCount: 9, lastSuccessAt: minutes(60 * 25) }),
      NOW,
    );
    expect(prisma.publicApiWebhook.update.mock.calls.at(-1)[0].data).toMatchObject({
      pausedAt: NOW,
      failureCount: 10,
    });
  });

  it('client mất quyền đọc resource → tạm dừng, không gửi dữ liệu', async () => {
    const { service, prisma, fetchMock } = build(ROWS, { scopes: ['products:read'] });
    await service.dispatchOne(webhookRow(), NOW);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prisma.publicApiWebhook.update.mock.calls[0][0].data).toMatchObject({ pausedAt: NOW });
  });

  it('không có thay đổi → không gửi, không đổi con trỏ', async () => {
    const { service, prisma, fetchMock } = build([]);
    await service.dispatchOne(webhookRow(), NOW);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prisma.publicApiWebhook.update).not.toHaveBeenCalled();
  });
});
