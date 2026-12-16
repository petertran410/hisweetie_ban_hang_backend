import { AiChatService, AUDIT_ASK, AUDIT_CONTINUE } from './ai-chat.service';
import type { AiChatConfig } from './ai.config';
import type { AiScope } from './ai-scope';
import type {
  CompletionRequest,
  CompletionResult,
  LlmClient,
} from './llm/openai-chat-client';
import type { AiTool } from './tools/common';
import type { ApprovalTool } from './tools/approval-tools';
import {
  cardData,
  clientInfo,
  clientTools,
  clientToolResults,
  PENDING_ROLE,
  resumeAnswers,
} from './agent-client';

const CONFIG: AiChatConfig = {
  enabled: true,
  configured: true,
  assistantModels: ['claude-sonnet-5-5'],
  maxToolRounds: 5,
  maxToolConcurrency: 2,
  timeoutMs: 10_000,
  rateLimitPerHour: 20,
  retentionDays: 90,
  historyMessages: 12,
};
const NOW = new Date('2026-12-08T03:00:00.000Z');

const SCOPE: AiScope = {
  userId: 7,
  userName: 'Sale A',
  can: () => true,
  user: {
    id: 7,
    name: 'Sale A',
    canViewOtherStaffData: true,
    branchId: 1,
    branchIds: [1],
    roles: [],
  },
  branchId: null,
  leadActor: { id: 7, name: 'Sale A', ownOnly: false },
  quoteActor: { id: 7, name: 'Sale A', ownOnly: false },
};

const debtsTool: AiTool = {
  name: 'customer_debts',
  label: 'Đang tra công nợ',
  description: 'Công nợ',
  parameters: { type: 'object', properties: {} },
  available: () => true,
  run: jest.fn(async () => ({
    total: 3_450_000,
    phone: '0909',
    items: [{ code: 'HD1', amount: 1 }],
  })),
};

type Row = Record<string, any>;

/** Bảng giả tôn trọng bộ lọc role / id như Prisma, để lượt chạy dừng – chạy tiếp đúng như thật. */
function store() {
  const conversations: Row[] = [];
  const messages: Row[] = [];
  const audits: Row[] = [];
  let seq = 100;
  const match = (r: Row, where: Row) =>
    (where.conversationId === undefined ||
      r.conversationId === where.conversationId) &&
    (where.role === undefined ||
      (typeof where.role === 'string'
        ? r.role === where.role
        : where.role.in.includes(r.role))) &&
    (where.id === undefined ||
      (typeof where.id === 'number'
        ? r.id === where.id
        : (where.id.lt === undefined || r.id < where.id.lt) &&
          (where.id.in === undefined || where.id.in.includes(r.id))));
  const prisma = {
    auditLog: { count: jest.fn(async () => 0) },
    branch: { findUnique: jest.fn(async () => null) },
    customer: { findUnique: jest.fn(async () => null) },
    aiChatConversation: {
      findFirst: jest.fn(
        async ({ where }: Row) =>
          conversations.find(
            (r) => r.id === where.id && r.userId === where.userId,
          ) ?? null,
      ),
      create: jest.fn(async ({ data }: Row) => {
        const row = { id: ++seq, ...data };
        conversations.push(row);
        return { id: row.id, title: row.title };
      }),
      update: jest.fn(async () => ({})),
    },
    aiChatMessage: {
      count: jest.fn(
        async ({ where }: Row) =>
          messages.filter((r) => match(r, where)).length,
      ),
      findMany: jest.fn(async ({ where, orderBy, skip = 0, take }: Row) => {
        const rows = messages.filter((r) => match(r, where));
        if (orderBy && !Array.isArray(orderBy) && orderBy.id === 'desc')
          rows.reverse();
        return rows.slice(skip, take === undefined ? undefined : skip + take);
      }),
      findFirst: jest.fn(
        async ({ where }: Row) => messages.find((r) => match(r, where)) ?? null,
      ),
      create: jest.fn(async ({ data }: Row) => {
        const row = { id: ++seq, ...data };
        messages.push(row);
        return row;
      }),
      deleteMany: jest.fn(async ({ where }: Row) => {
        const gone = messages.filter((r) => match(r, where));
        for (const r of gone) messages.splice(messages.indexOf(r), 1);
        return { count: gone.length };
      }),
    },
  };
  const audit = { create: jest.fn(async (d: Row) => (audits.push(d), d)) };
  return { prisma, audit, messages, audits };
}

function scripted(
  steps: Array<(r: CompletionRequest) => CompletionResult>,
): LlmClient & { calls: CompletionRequest[] } {
  const calls: CompletionRequest[] = [];
  return {
    calls,
    async complete(r) {
      calls.push({ ...r, messages: [...r.messages] });
      const step = steps.shift();
      if (!step) throw new Error('unexpected call');
      return step(r);
    },
  };
}
const say =
  (text: string) =>
  (r: CompletionRequest): CompletionResult => {
    r.onText?.(text);
    return {
      content: text,
      toolCalls: [],
      finishReason: 'stop',
      usage: null,
      model: r.model,
    };
  };
const call =
  (name: string, args = '{}') =>
  (r: CompletionRequest): CompletionResult => ({
    content: '',
    toolCalls: [
      { id: 'call_1', type: 'function', function: { name, arguments: args } },
    ],
    finishReason: 'tool_calls',
    usage: null,
    model: r.model,
  });

const linkTool = (
  commit = jest.fn(async () => ({ linked: true })),
): ApprovalTool => ({
  name: 'link_customer',
  label: 'Gắn hội thoại với khách',
  description: 'Gắn khách',
  parameters: { type: 'object', properties: {} },
  available: () => true,
  prepare: async () => ({
    interrupt: {
      message: 'Gắn nhóm với khách A?',
      preview: { kind: 'link_customer', customer: { id: 5 } },
      responseSchema: { type: 'object' },
    },
  }),
  commit,
});

const SALO = {
  client: 'salo',
  capabilities: ['tools', 'interrupts', 'cards', 'steps'],
  thread: { pagePid: 'zlw1', tid: 'zlw9', name: 'Nhóm A', isGroup: true },
};
const INSERT_DRAFT = [
  {
    name: 'insert_draft',
    description: 'Chèn vào ô soạn',
    parameters: { type: 'object', properties: { text: { type: 'string' } } },
  },
];

function service(
  s: ReturnType<typeof store>,
  llm: LlmClient,
  approvals: ApprovalTool[] = [],
) {
  const svc = new AiChatService(
    s.prisma as any,
    { tools: [debtsTool], deps: {} } as any,
    s.audit as any,
    {
      available: ({ info }: any) =>
        info.capabilities.has('interrupts') ? approvals : [],
    } as any,
  );
  svc.config = CONFIG;
  svc.llm = llm;
  return svc;
}

async function run(
  svc: AiChatService,
  input: Partial<Parameters<AiChatService['ask']>[1]> & { forwarded?: unknown },
) {
  const events: Row[] = [];
  const { forwarded, ...rest } = input;
  await svc.ask(
    SCOPE,
    {
      threadId: 't',
      runId: 'r',
      conversationId: null,
      question: '',
      client: clientInfo(forwarded),
      ...rest,
    },
    (e) => events.push(e as Row),
    undefined,
    () => NOW,
  );
  return events;
}
const types = (events: Row[]) => events.map((e) => e.type);

describe('AG-UI cho client ngoài web POS (Salo)', () => {
  it('web POS: không có công cụ client, công cụ cần duyệt, bước hay thẻ', async () => {
    const s = store();
    const llm = scripted([call('customer_debts'), say('Còn nợ 3.450.000 đ')]);
    const events = await run(service(s, llm, [linkTool()]), {
      question: 'Nợ bao nhiêu?',
      clientTools: INSERT_DRAFT,
    });
    const names = (llm.calls[0].tools ?? []).map((t) => t.function.name);
    expect(names).toEqual(['customer_debts']);
    expect(types(events)).not.toContain('STEP_STARTED');
    expect(types(events)).not.toContain('CUSTOM');
    expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED' });
    expect(events.at(-1)!.outcome).toBeUndefined();
  });

  it('Salo: bước tiến trình và thẻ dữ liệu không có trường liên hệ', async () => {
    const s = store();
    const llm = scripted([call('customer_debts'), say('Còn nợ 3.450.000 đ')]);
    const events = await run(service(s, llm), {
      question: 'Nợ bao nhiêu?',
      forwarded: SALO,
    });
    expect(types(events)).toEqual(
      expect.arrayContaining(['STEP_STARTED', 'STEP_FINISHED', 'CUSTOM']),
    );
    const card = events.find((e) => e.type === 'CUSTOM')!;
    expect(card.name).toBe('salo.card');
    expect(card.value).toMatchObject({
      tool: 'customer_debts',
      data: { total: 3_450_000, items: [{ code: 'HD1' }] },
    });
    expect(card.value.data.phone).toBeUndefined();
  });

  it('công cụ client: lượt chạy dừng với pendingToolCallIds, lượt sau nhận kết quả rồi trả lời', async () => {
    const s = store();
    const llm = scripted([
      call('insert_draft', '{"text":"Dạ chị"}'),
      say('Đã chèn tin vào ô soạn, bạn xem rồi bấm Gửi.'),
    ]);
    const svc = service(s, llm);
    const first = await run(svc, {
      question: 'Soạn tin báo nợ',
      forwarded: SALO,
      clientTools: INSERT_DRAFT,
    });
    expect(llm.calls[0].tools!.map((t) => t.function.name)).toEqual([
      'customer_debts',
      'insert_draft',
    ]);
    expect(first.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: { type: 'success', pendingToolCallIds: ['call_1'] },
      result: { paused: true },
    });
    expect(s.messages.filter((m) => m.role === PENDING_ROLE)).toHaveLength(1);
    expect(s.messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
    const conversationId = first.find((e) => e.type === 'STATE_SNAPSHOT')!
      .snapshot.conversation.id;

    const second = await run(svc, {
      conversationId,
      forwarded: SALO,
      clientTools: INSERT_DRAFT,
      toolResults: [{ toolCallId: 'call_1', content: '{"inserted":true}' }],
    });
    expect(second.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      result: { conversationId },
    });
    // Model nhận lại câu hỏi, lời gọi công cụ và kết quả app trả.
    const sent = llm.calls[1].messages;
    expect(
      sent.find((m) => m.role === 'user' && m.content === 'Soạn tin báo nợ'),
    ).toBeTruthy();
    expect(sent.at(-1)).toEqual({
      role: 'tool',
      tool_call_id: 'call_1',
      content: '{"inserted":true}',
    });
    expect(s.messages.filter((m) => m.role === PENDING_ROLE)).toHaveLength(0);
    expect(s.messages.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(s.messages.filter((m) => m.role === 'assistant')).toHaveLength(1);
    // Lượt chạy tiếp không tính là câu hỏi mới.
    expect(s.audits.map((a) => a.actionCode)).toEqual([
      AUDIT_ASK,
      AUDIT_CONTINUE,
    ]);
  });

  it('câu hỏi kèm ảnh và tài liệu: model thấy cả hai ở lượt chạy tiếp, lịch sử chỉ lưu chữ, số ảnh và tên tệp', async () => {
    const s = store();
    const llm = scripted([
      call('insert_draft', '{"text":"Dạ chị"}'),
      say('Ảnh là phiếu giao hàng.'),
    ]);
    const svc = service(s, llm);
    const image = { mediaType: 'image/jpeg', data: 'QUJD' };
    const documents = [
      { name: 'bao-gia.pdf', kind: 'pdf' as const, data: 'JVBE' },
      { name: 'don.xlsx', kind: 'text' as const, text: 'Mã\tSL\nTS01\t2' },
    ];
    const first = await run(svc, {
      question: '',
      images: [image],
      documents,
      forwarded: SALO,
      clientTools: INSERT_DRAFT,
    });
    const stored =
      'Xem tệp đính kèm.\n[Kèm 1 ảnh]\n[Kèm tài liệu: bao-gia.pdf, don.xlsx]';
    const question = llm.calls[0].messages.find((m) => m.role === 'user')!;
    expect(question).toMatchObject({
      content: stored,
      images: [image],
      documents,
    });
    expect(s.messages.find((m) => m.role === 'user')!.content).toBe(stored);
    const conversationId = first.find((e) => e.type === 'STATE_SNAPSHOT')!
      .snapshot.conversation.id;
    await run(svc, {
      conversationId,
      forwarded: SALO,
      clientTools: INSERT_DRAFT,
      toolResults: [{ toolCallId: 'call_1', content: '{"inserted":true}' }],
    });
    const again = llm.calls[1].messages.find((m) => m.role === 'user')!;
    expect(again).toMatchObject({ images: [image], documents });
  });

  it('công cụ cần duyệt: interrupt, duyệt thì thực hiện, từ chối thì không', async () => {
    for (const approved of [true, false]) {
      const s = store();
      const commit = jest.fn(async () => ({ linked: true }));
      const llm = scripted([
        call('link_customer', '{"customerCode":"KH1"}'),
        say(approved ? 'Đã gắn.' : 'Không gắn.'),
      ]);
      const svc = service(s, llm, [linkTool(commit)]);
      const first = await run(svc, {
        question: 'Gắn nhóm này với KH1',
        forwarded: SALO,
      });
      const finished = first.at(-1)!;
      expect(finished.outcome.type).toBe('interrupt');
      const interrupt = finished.outcome.interrupts[0];
      expect(interrupt).toMatchObject({
        reason: 'confirmation',
        toolCallId: 'call_1',
        message: 'Gắn nhóm với khách A?',
      });
      expect(commit).not.toHaveBeenCalled();

      const conversationId = first.find((e) => e.type === 'STATE_SNAPSHOT')!
        .snapshot.conversation.id;
      const second = await run(svc, {
        conversationId,
        forwarded: SALO,
        resume: [
          {
            interruptId: interrupt.id,
            status: approved ? 'resolved' : 'cancelled',
            payload: { approved },
          },
        ],
      });
      expect(commit).toHaveBeenCalledTimes(approved ? 1 : 0);
      expect(second.find((e) => e.type === 'TOOL_CALL_RESULT')).toMatchObject({
        toolCallId: 'call_1',
      });
      const tool = llm.calls[1].messages.at(-1) as { content: string };
      expect(JSON.parse(tool.content)).toEqual(
        approved
          ? { linked: true }
          : { declined: true, note: 'Người dùng không duyệt.' },
      );
    }
  });

  it('chạy tiếp khi không còn lượt dừng thì báo hết hạn', async () => {
    const s = store();
    const svc = service(s, scripted([call('insert_draft'), say('ok')]));
    const first = await run(svc, {
      question: 'Soạn tin',
      forwarded: SALO,
      clientTools: INSERT_DRAFT,
    });
    const conversationId = first.find((e) => e.type === 'STATE_SNAPSHOT')!
      .snapshot.conversation.id;
    await run(svc, {
      conversationId,
      forwarded: SALO,
      toolResults: [{ toolCallId: 'call_1', content: '{}' }],
    });
    const again = await run(svc, {
      conversationId,
      forwarded: SALO,
      toolResults: [{ toolCallId: 'call_1', content: '{}' }],
    });
    expect(again.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      code: 'pending_expired',
    });
  });

  it('câu hỏi mới bỏ lượt đang dừng', async () => {
    const s = store();
    const svc = service(s, scripted([call('insert_draft'), say('Chào bạn')]));
    const first = await run(svc, {
      question: 'Soạn tin',
      forwarded: SALO,
      clientTools: INSERT_DRAFT,
    });
    const conversationId = first.find((e) => e.type === 'STATE_SNAPSHOT')!
      .snapshot.conversation.id;
    await run(svc, {
      conversationId,
      question: 'Thôi, chào',
      forwarded: SALO,
      clientTools: INSERT_DRAFT,
    });
    expect(s.messages.filter((m) => m.role === PENDING_ROLE)).toHaveLength(0);
  });
});

describe('agent-client: đọc input', () => {
  it('công cụ client: bỏ tên sai, trùng công cụ server, quá nhiều', () => {
    const tools = clientTools(
      [
        {
          name: 'insert_draft',
          description: 'x',
          parameters: { type: 'object' },
        },
        { name: 'customer_debts', description: 'trùng' },
        { name: 'Bad Name', description: 'x' },
        { name: 'insert_draft', description: 'lặp' },
        ...Array.from({ length: 20 }, (_, i) => ({
          name: `tool_${i}`,
          description: '',
        })),
      ],
      new Set(['customer_debts']),
    );
    expect(tools[0]).toEqual({
      name: 'insert_draft',
      description: 'x',
      parameters: { type: 'object' },
    });
    expect(tools.map((t) => t.name)).not.toContain('customer_debts');
    expect(tools).toHaveLength(12);
  });

  it('khả năng, hội thoại, kết quả công cụ, resume', () => {
    expect(
      clientInfo({
        client: 'salo',
        capabilities: ['tools', 'xyz'],
        thread: {
          pagePid: 'zlw1',
          tid: 'zlw2',
          name: ' Nhóm  A ',
          isGroup: true,
        },
      }),
    ).toEqual({
      name: 'salo',
      capabilities: new Set(['tools']),
      thread: {
        pagePid: 'zlw1',
        tid: 'zlw2',
        name: 'Nhóm A',
        isGroup: true,
        globalId: null,
        messages: null,
      },
    });
    // Salo2 gửi kèm mã chung + tin của hội thoại đang mở: tin sai dạng bị bỏ, độ dài bị cắt
    const withChat = clientInfo({
      client: 'salo',
      thread: {
        pagePid: 'zlw1',
        tid: 'zlw2',
        name: 'A',
        globalId: 'ILTFFOJAMBG50Q5J6T563FQA56C6C400',
        messages: [
          { text: 'chào', fromMe: false, senderName: 'Chị Lan', createdAt: '2026-12-14T02:00:00Z' },
          { text: 'thiếu giờ', fromMe: true },
          { text: 'x'.repeat(5000), fromMe: true, createdAt: '2026-12-14T02:01:00Z', attachments: [{ type: 'image', url: 'https://f1.zdn.vn/a.jpg' }, { type: 'exe' }] },
        ],
      },
    }).thread!;
    expect(withChat.globalId).toBe('ILTFFOJAMBG50Q5J6T563FQA56C6C400');
    expect(withChat.messages).toHaveLength(2);
    expect(withChat.messages![1].text).toHaveLength(4000);
    expect(withChat.messages![1].attachments).toEqual([{ type: 'image', url: 'https://f1.zdn.vn/a.jpg', title: undefined }]);
    expect(clientInfo({ thread: { pagePid: 'zlw1', tid: 'zlw2', globalId: 'bad id' } }).thread!.globalId).toBeNull();
    expect(clientInfo(undefined).capabilities.size).toBe(0);
    expect(
      clientToolResults([
        { role: 'tool', toolCallId: 'c', content: 'ok' },
        { role: 'tool', toolCallId: 'd', content: '', error: 'boom' },
        { role: 'user', content: 'x' },
      ]),
    ).toEqual([
      { toolCallId: 'c', content: 'ok' },
      { toolCallId: 'd', content: '{"error":"boom"}' },
    ]);
    expect(
      resumeAnswers([
        { interruptId: 'i', status: 'resolved', payload: { approved: true } },
        { interruptId: 'j', status: 'maybe' },
      ]),
    ).toHaveLength(1);
    expect(
      cardData({
        name: 'A',
        contactNumber: '09',
        rows: [{ address: 'x', code: 'K' }],
      }),
    ).toEqual({ name: 'A', rows: [{ code: 'K' }] });
  });
});
