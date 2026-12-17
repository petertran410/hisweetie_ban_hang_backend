/**
 * Nhóm Smax / chat của Public API: mở toàn bộ cột các bảng Smax (chỉ đọc),
 * trừ token Smax. Bảng không có `updatedAt` đồng bộ theo `id`; kênh Smax
 * (khóa `pagePid`) chỉ tra theo mã.
 */
import 'reflect-metadata';
import { Prisma } from '@prisma/client';
import { PublicApiClientContext } from '../core/public-api-context';
import {
  PUBLIC_READ_RESOURCES,
  PUBLIC_SCOPE_PRESETS,
  SMAX_RESOURCES,
} from '../core/public-api-scopes';
import { PublicApiListQueryDto } from '../dto/public-api-list-query.dto';
import { PublicApiReadService } from '../read/public-api-read.service';
import { FakePrisma, fakeRow } from '../testing/fake-prisma';
import * as F from './resource-fields';
import {
  RESOURCES,
  isAppendOnly,
  supportsSync,
  supportsWebhook,
} from './resource-registry';

const day = (n: number) => new Date(Date.UTC(2026, 11, n, 3, 0));

function buildDb() {
  const leads = [
    fakeRow('Lead', 1, {
      id: 1,
      name: 'Quán A',
      phone: '0901 234 567',
      phoneNormalized: '0901234567',
      zaloPhone: null,
      status: 'new',
      channelPid: 'P1',
      salePicId: 5,
      createdAt: day(1),
      updatedAt: day(2),
    }),
    fakeRow('Lead', 2, {
      id: 2,
      name: 'Chuỗi B',
      phone: null,
      phoneNormalized: null,
      zaloPhone: '0988777666',
      status: 'converted',
      channelPid: 'P2',
      salePicId: 6,
      createdAt: day(1),
      updatedAt: day(3),
    }),
  ];
  const leadConversations = [
    fakeRow('LeadConversation', 1, { id: 11, leadId: 1, pagePid: 'P1', tid: 'T1' }),
    fakeRow('LeadConversation', 2, { id: 12, leadId: 2, pagePid: 'P2', tid: 'T2' }),
  ];
  // Tin 103 được đồng bộ bù sau (id lớn nhất) dù gửi sớm nhất.
  const messages = [
    fakeRow('SmaxMessage', 1, { id: BigInt(101), pagePid: 'P1', tid: 'T1', text: 'Chào shop', createdAt: day(5) }),
    fakeRow('SmaxMessage', 2, { id: BigInt(102), pagePid: 'P1', tid: 'T1', text: 'Giá bao nhiêu', createdAt: day(6) }),
    fakeRow('SmaxMessage', 3, { id: BigInt(103), pagePid: 'P2', tid: 'T2', text: 'Tin cũ lấy bù', createdAt: day(1) }),
  ];
  const channels = [
    fakeRow('SmaxSyncChannel', 1, { pagePid: 'P1', name: 'Zalo Sale 1', updatedAt: day(2) }),
    fakeRow('SmaxSyncChannel', 2, { pagePid: 'P2', name: 'Fanpage', updatedAt: day(4) }),
  ];
  const labels = [
    fakeRow('AiThreadLabel', 1, { id: 1, pagePid: 'P1', tid: 'T1', labeledAt: day(7) }),
    fakeRow('AiThreadLabel', 2, { id: 2, pagePid: 'P2', tid: 'T2', labeledAt: day(3) }),
  ];
  return new FakePrisma(
    {
      lead: leads,
      leadConversation: leadConversations,
      smaxMessage: messages,
      smaxSyncChannel: channels,
      aiThreadLabel: labels,
    },
    {
      lead: {
        conversations: { model: 'leadConversation', foreignKey: 'leadId', isList: true },
      },
    },
  );
}

const SMAX_SCOPES = SMAX_RESOURCES.map((resource) => `${resource}:read`);

const client: PublicApiClientContext = {
  id: 'client-uuid',
  clientId: 'hpa_test',
  name: 'CRM test',
  scopes: new Set(SMAX_SCOPES),
  // Bảng Smax không có chi nhánh: giới hạn chi nhánh không lọc mất dữ liệu.
  allowedBranchIds: [3],
  actingUserId: 1,
  rateLimitPerHour: 5000,
};

const dto = (query: Record<string, unknown>) =>
  Object.assign(new PublicApiListQueryDto(), query);

const service = () => new PublicApiReadService(buildDb() as any, {} as any);

const ids = (result: { data: any[] }) => result.data.map((row) => row.id ?? row.pagePid);

describe('Public API — nhóm Smax / chat', () => {
  describe('danh mục', () => {
    const models = new Map(
      Prisma.dmmf.datamodel.models.map((model) => [
        model.name[0].toLowerCase() + model.name.slice(1),
        model,
      ]),
    );

    it.each(SMAX_RESOURCES)('%s: model có thật, whitelist = đủ mọi cột của bảng', (resource) => {
      const def = RESOURCES[resource];
      const model = models.get(def.model);
      expect(model).toBeDefined();
      const columns = model!.fields
        .filter((field) => field.kind !== 'object')
        .map((field) => field.name);
      expect([...def.fields].sort()).toEqual([...columns].sort());
    });

    it('không resource nào đọc token Smax', () => {
      const usedModels = Object.values(RESOURCES).map((def) => def.model);
      expect(usedModels).not.toContain('smaxUserToken');
      expect(PUBLIC_READ_RESOURCES.join(',')).not.toMatch(/token/i);
    });

    it('mẫu quyền Smax / Chat chọn đủ mọi resource Smax', () => {
      expect(PUBLIC_SCOPE_PRESETS.smax.scopes).toEqual(
        expect.arrayContaining(SMAX_SCOPES),
      );
    });
  });

  describe('khách tiềm năng', () => {
    it('trả đủ cột, kèm hội thoại khi xem chi tiết', async () => {
      const { data } = await service().get('leads', 1, undefined, client);
      expect(Object.keys(data).filter((key) => key !== 'conversations').sort()).toEqual(
        [...F.LEAD].sort(),
      );
      expect(data.conversations.map((c: any) => c.tid)).toEqual(['T1']);
    });

    it('lọc phone theo SĐT, SĐT chuẩn và SĐT Zalo', async () => {
      const read = service();
      expect(ids(await read.list('leads', dto({ phone: '0901234' }), client))).toEqual([1]);
      expect(ids(await read.list('leads', dto({ phone: '0988-777' }), client))).toEqual([2]);
    });

    it('lọc theo kênh, Sale PIC và trạng thái', async () => {
      const read = service();
      expect(ids(await read.list('leads', dto({ pagePids: 'P2' }), client))).toEqual([2]);
      expect(ids(await read.list('leads', dto({ userIds: '5' }), client))).toEqual([1]);
      expect(ids(await read.list('leads', dto({ status: 'converted' }), client))).toEqual([2]);
    });

    it('bộ lọc không áp dụng cho resource → lỗi rõ ràng', async () => {
      await expect(
        service().list('leads', dto({ tids: 'T1' }), client),
      ).rejects.toMatchObject({ code: 'unsupported_filter' });
    });
  });

  describe('tin nhắn (bảng chỉ thêm dòng, đồng bộ theo id)', () => {
    it('mặc định sắp theo id, id BigInt trả dạng chuỗi', async () => {
      const result: any = await service().list('smax-messages', dto({}), client);
      expect(ids(result)).toEqual(['101', '102', '103']);
      expect(result.total).toBe(3);
    });

    it('con trỏ theo id: tin lấy bù (gửi sớm, lưu muộn) không bị sót', async () => {
      const read = service();
      const first: any = await read.list('smax-messages', dto({ mode: 'cursor', pageSize: 2 }), client);
      expect(ids(first)).toEqual(['101', '102']);
      expect(first.hasMore).toBe(true);
      const second: any = await read.list('smax-messages', dto({ cursor: first.nextCursor, pageSize: 2 }), client);
      expect(ids(second)).toEqual(['103']);
      expect(second.hasMore).toBe(false);
    });

    it('lọc theo kênh / hội thoại / ngày gửi; lastModifiedFrom không áp dụng', async () => {
      const read = service();
      expect(ids(await read.list('smax-messages', dto({ pagePids: 'P1', tids: 'T1' }), client))).toEqual(['101', '102']);
      expect(ids(await read.list('smax-messages', dto({ fromDate: '2026-12-04T00:00:00Z' }), client))).toEqual(['101', '102']);
      await expect(
        read.list('smax-messages', dto({ lastModifiedFrom: '2026-12-01T00:00:00Z' }), client),
      ).rejects.toMatchObject({ code: 'unsupported_filter' });
    });

    it('webhook: không áp độ trễ theo giờ, mốc kế tiếp là id cuối', async () => {
      const batch = await service().listChanges('smax-messages', {
        after: { updatedAt: day(30), id: 101 },
        until: day(2),
        client,
      });
      expect(batch.rows.map((row) => row.id)).toEqual(['102', '103']);
      expect(batch.last).toEqual({ updatedAt: day(1), id: 103 });
    });

    it('webhook mới bắt đầu sau id lớn nhất hiện có', async () => {
      const prisma = {
        smaxMessage: { aggregate: jest.fn().mockResolvedValue({ _max: { id: BigInt(597078) } }) },
      };
      const read = new PublicApiReadService(prisma as any, {} as any);
      await expect(read.startPosition('smax-messages')).resolves.toMatchObject({ id: 597078 });
      expect(isAppendOnly(RESOURCES['smax-messages'])).toBe(true);
      expect(isAppendOnly(RESOURCES.leads)).toBe(false);
    });
  });

  it('nhãn hội thoại: con trỏ theo thời điểm gắn nhãn', async () => {
    const result: any = await service().list(
      'smax-conversation-labels',
      dto({ mode: 'cursor' }),
      client,
    );
    expect(ids(result)).toEqual([2, 1]);
  });

  describe('kênh Smax (khóa pagePid)', () => {
    it('tra theo mã, không tra theo id', async () => {
      const read = service();
      const { data } = await read.getByCode('smax-channels', 'P2', undefined, client);
      expect(data).toMatchObject({ pagePid: 'P2', name: 'Fanpage' });
      await expect(read.get('smax-channels', 1, undefined, client)).rejects.toMatchObject({
        code: 'lookup_not_supported',
      });
    });

    it('danh sách sắp theo updatedAt; không có con trỏ / webhook', async () => {
      const read = service();
      expect(ids(await read.list('smax-channels', dto({}), client))).toEqual(['P1', 'P2']);
      await expect(
        read.list('smax-channels', dto({ mode: 'cursor' }), client),
      ).rejects.toMatchObject({ code: 'cursor_not_supported' });
      expect(supportsSync(RESOURCES['smax-channels'])).toBe(false);
      expect(supportsWebhook(RESOURCES['smax-channels'])).toBe(false);
      expect(supportsSync(RESOURCES['smax-messages'])).toBe(true);
      expect(supportsWebhook(RESOURCES['smax-messages'])).toBe(true);
      // Resource cũ không có con trỏ vẫn đăng ký webhook được như trước.
      expect(supportsSync(RESOURCES['customer-groups'])).toBe(false);
      expect(supportsWebhook(RESOURCES['customer-groups'])).toBe(true);
    });
  });
});
