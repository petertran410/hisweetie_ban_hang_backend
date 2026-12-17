import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Logger,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { randomBytes } from 'crypto';
import { EventEncoder } from '@ag-ui/encoder';
import { EventType } from '@ag-ui/core';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { coalesceText } from './ai-stream.util';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { buildAiScope, type AiRequest } from './ai-scope';
import {
  AiChatService,
  MAX_QUESTION_CHARS,
  type AgentEvent,
} from './ai-chat.service';
import {
  CHAT_ROLES,
  clientInfo,
  clientToolResults,
  resumeAnswers,
} from './agent-client';
import type { ChatDocument, ChatImage } from './llm/openai-chat-client';

// `@ag-ui/core/schemas` chỉ khai báo qua "exports" — TS (moduleResolution node) không đọc được
// subpath này, nên lấy kiểu từ file dist và require lúc chạy.
const { RunAgentInputSchema } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@ag-ui/core/schemas') as typeof import('@ag-ui/core/dist/schemas');

/** Tin user cuối của input AG-UI: chuỗi, hoặc các phần text ghép lại. */
export function lastUserText(
  messages: ReadonlyArray<{ role: string; content?: unknown }>,
): string {
  const message = [...messages].reverse().find((item) => item.role === 'user');
  if (!message) return '';
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content
    .map((part: unknown) => {
      const p = part as { type?: unknown; text?: unknown } | null;
      return p && typeof p === 'object' && p.type === 'text'
        ? typeof p.text === 'string'
          ? p.text
          : ''
        : '';
    })
    .join('');
}

/** Số ảnh tối đa đọc từ một câu hỏi. */
export const MAX_QUESTION_IMAGES = 4;
/** Base64 tối đa của một ảnh (~3,75 MB ảnh). */
const MAX_IMAGE_BASE64 = 5_000_000;
const IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
]);
/** Số tài liệu tối đa đọc từ một câu hỏi. */
export const MAX_QUESTION_DOCUMENTS = 3;
/** Base64 tối đa của một PDF (~10 MB tệp; thân request tối đa 20 MB). */
const MAX_PDF_BASE64 = 14_000_000;
/** Base64 tối đa của chữ lấy từ tài liệu; chữ dài hơn {@link MAX_DOCUMENT_TEXT} thì cắt. */
const MAX_TEXT_BASE64 = 2_000_000;
export const MAX_DOCUMENT_TEXT = 150_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

type DataPart = { value: string; mimeType: string; metadata: unknown };

/** Các phần `{type, source: {type: "data", value, mimeType}}` loại `type` của tin user cuối. */
function lastUserDataParts(
  messages: ReadonlyArray<{ role: string; content?: unknown }>,
  type: 'image' | 'document',
): DataPart[] {
  const message = [...messages].reverse().find((item) => item.role === 'user');
  if (!message || !Array.isArray(message.content)) return [];
  const out: DataPart[] = [];
  for (const part of message.content as unknown[]) {
    const p = part as {
      type?: unknown;
      source?: Record<string, unknown>;
      metadata?: unknown;
    } | null;
    if (!p || typeof p !== 'object' || p.type !== type || !p.source) continue;
    const { type: sourceType, value, mimeType } = p.source;
    if (
      sourceType === 'data' &&
      typeof value === 'string' &&
      typeof mimeType === 'string' &&
      value.length > 0 &&
      BASE64.test(value)
    )
      out.push({ value, mimeType, metadata: p.metadata });
  }
  return out;
}

/**
 * Ảnh của tin user cuối (phần AG-UI `{type: "image", source: {type: "data", value, mimeType}}`):
 * chỉ JPEG / PNG / GIF / WebP base64, tối đa {@link MAX_QUESTION_IMAGES} ảnh, ảnh sai dạng hay quá lớn thì bỏ.
 */
export function lastUserImages(
  messages: ReadonlyArray<{ role: string; content?: unknown }>,
): ChatImage[] {
  return lastUserDataParts(messages, 'image')
    .filter(
      (part) =>
        IMAGE_TYPES.has(part.mimeType) && part.value.length <= MAX_IMAGE_BASE64,
    )
    .slice(0, MAX_QUESTION_IMAGES)
    .map((part) => ({ mediaType: part.mimeType, data: part.value }));
}

/** Tên tệp từ `metadata.name`: một dòng, bỏ dấu nháy, tối đa 120 ký tự. */
function documentName(metadata: unknown, index: number): string {
  const raw =
    metadata && typeof metadata === 'object'
      ? (metadata as { name?: unknown }).name
      : undefined;
  const name =
    typeof raw === 'string'
      ? raw
          .replace(/[\s"<>]+/g, ' ')
          .trim()
          .slice(0, 120)
      : '';
  return name || `Tài liệu ${index + 1}`;
}

/**
 * Tài liệu của tin user cuối (phần AG-UI `{type: "document", source: {type: "data", value,
 * mimeType}, metadata: {name}}`), tối đa {@link MAX_QUESTION_DOCUMENTS}:
 * - `application/pdf`: PDF nguyên tệp, tối đa ~10 MB.
 * - `text/*`: chữ UTF-8 app đã lấy ra từ Word / Excel / PowerPoint / CSV…, dài quá thì cắt.
 * Loại khác, quá lớn hay rỗng thì bỏ.
 */
export function lastUserDocuments(
  messages: ReadonlyArray<{ role: string; content?: unknown }>,
): ChatDocument[] {
  const out: ChatDocument[] = [];
  for (const part of lastUserDataParts(messages, 'document')) {
    if (out.length >= MAX_QUESTION_DOCUMENTS) break;
    const name = documentName(part.metadata, out.length);
    if (part.mimeType === 'application/pdf') {
      if (part.value.length <= MAX_PDF_BASE64)
        out.push({ name, kind: 'pdf', data: part.value });
    } else if (
      part.mimeType.startsWith('text/') &&
      part.value.length <= MAX_TEXT_BASE64
    ) {
      const full = Buffer.from(part.value, 'base64').toString('utf8').trim();
      if (!full) continue;
      const text =
        full.length > MAX_DOCUMENT_TEXT
          ? `${full.slice(0, MAX_DOCUMENT_TEXT)}\n… (tài liệu dài, phần sau đã bị cắt)`
          : full;
      out.push({ name, kind: 'text', text });
    }
  }
  return out;
}

/** `forwardedProps`: trang đang mở và khách đang chat — cắt gọn, sai dạng thì bỏ. */
export function forwardedContext(forwardedProps: unknown): {
  page: { path: string; title: string } | null;
  chatCustomerId: number | null;
} {
  const props =
    forwardedProps && typeof forwardedProps === 'object'
      ? (forwardedProps as Record<string, unknown>)
      : {};
  const raw = props.page as Record<string, unknown> | undefined;
  const path = typeof raw?.path === 'string' ? raw.path : '';
  const title = typeof raw?.title === 'string' ? raw.title : '';
  const page = /^\/[\w\-/]*$/.test(path)
    ? {
        path: path.slice(0, 100),
        title: title.replace(/\s+/g, ' ').trim().slice(0, 80),
      }
    : null;
  const id = Number(props.chatCustomerId);
  return {
    page,
    chatCustomerId: Number.isInteger(id) && id > 0 ? id : null,
  };
}

/**
 * `/api/ai/*`: Trợ lý AI chỉ đọc. Hội thoại riêng của từng người. `POST /api/ai/agent` là
 * endpoint agent AG-UI: nhận RunAgentInput, stream sự kiện AG-UI; chỉ đọc tin user mới nhất,
 * lịch sử / công cụ / ngữ cảnh do server tự lấy.
 */
@ApiTags('AI Assistant')
@ApiBearerAuth()
@RequirePermissions('ai_assistant:use')
@Controller('ai')
export class AiAssistantController {
  private readonly logger = new Logger(AiAssistantController.name);

  constructor(
    private readonly chat: AiChatService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
  ) {}

  @Get('config')
  async config(@Req() req: AiRequest) {
    const { config, ready } = this.chat;
    const asked = await this.chat.askedLastHour(req.user.id);
    return {
      enabled: ready,
      ready,
      maxQuestionChars: MAX_QUESTION_CHARS,
      rateLimitPerHour: config.rateLimitPerHour,
      remaining: Math.max(0, config.rateLimitPerHour - asked),
      retentionDays: config.retentionDays,
    };
  }

  @Get('conversations')
  async conversations(@Req() req: AiRequest, @Query('search') search?: string) {
    const q = search?.trim().slice(0, 100);
    const items = await this.prisma.aiChatConversation.findMany({
      where: {
        userId: req.user.id,
        ...(q ? { title: { contains: q, mode: 'insensitive' } } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      take: 50,
      select: { id: true, title: true, createdAt: true, updatedAt: true },
    });
    return { items };
  }

  @Get('conversations/:id')
  async conversation(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: AiRequest,
  ) {
    const conversation = await this.prisma.aiChatConversation.findFirst({
      where: { id, userId: req.user.id },
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
        messages: {
          where: { role: { in: CHAT_ROLES } },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            role: true,
            content: true,
            toolNames: true,
            createdAt: true,
          },
        },
        share: { select: { token: true, updatedAt: true } },
      },
    });
    if (!conversation)
      throw new NotFoundException('Không tìm thấy cuộc trò chuyện này');
    return conversation;
  }

  /**
   * Tạo / cập nhật link chia sẻ chỉ đọc (bản chụp tới tin mới nhất). Chia sẻ lại giữ nguyên link,
   * chỉ dời mốc bản chụp.
   */
  @Post('conversations/:id/share')
  async share(@Param('id', ParseIntPipe) id: number, @Req() req: AiRequest) {
    const conversation = await this.prisma.aiChatConversation.findFirst({
      where: { id, userId: req.user.id },
      select: {
        id: true,
        title: true,
        messages: { orderBy: { id: 'desc' }, take: 1, select: { id: true } },
      },
    });
    if (!conversation)
      throw new NotFoundException('Không tìm thấy cuộc trò chuyện này');
    const lastMessageId = conversation.messages[0]?.id;
    if (!lastMessageId)
      throw new BadRequestException('Hội thoại chưa có nội dung để chia sẻ');
    const share = await this.prisma.aiChatShare.upsert({
      where: { conversationId: id },
      create: {
        conversationId: id,
        token: randomBytes(18).toString('base64url'),
        lastMessageId,
      },
      update: { lastMessageId },
      select: { token: true, updatedAt: true },
    });
    await this.recordShare(
      req,
      id,
      'AI_CHAT_SHARE',
      `Chia sẻ hội thoại "${conversation.title}"`,
    );
    return share;
  }

  @Delete('conversations/:id/share')
  async unshare(@Param('id', ParseIntPipe) id: number, @Req() req: AiRequest) {
    const removed = await this.prisma.aiChatShare.deleteMany({
      where: { conversationId: id, conversation: { userId: req.user.id } },
    });
    if (removed.count)
      await this.recordShare(
        req,
        id,
        'AI_CHAT_UNSHARE',
        'Thu hồi link chia sẻ hội thoại',
      );
    return { ok: true };
  }

  private recordShare(
    req: AiRequest,
    id: number,
    actionCode: string,
    message: string,
  ) {
    return this.audit
      .create({
        actionType: 'POST',
        actionCode,
        entityType: 'ai_chat_conversations',
        entityId: String(id),
        category: 'ai_assistant',
        message,
        userId: req.user.id,
        userName: req.user.name,
      })
      .catch((error: unknown) =>
        this.logger.warn(
          `Không ghi được audit ${actionCode}: ${String(error)}`,
        ),
      );
  }

  @Delete('conversations/:id')
  async remove(@Param('id', ParseIntPipe) id: number, @Req() req: AiRequest) {
    const deleted = await this.prisma.aiChatConversation.deleteMany({
      where: { id, userId: req.user.id },
    });
    if (!deleted.count)
      throw new NotFoundException('Không tìm thấy cuộc trò chuyện này');
    return { ok: true };
  }

  // Lượt hỏi đã giới hạn theo giờ (AI_RATE_LIMIT_PER_HOUR); đây chặn bấm dồn.
  @Post('agent')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async agent(@Req() req: Request & AiRequest, @Res() res: Response) {
    if (!this.chat.ready)
      throw new ServiceUnavailableException('Trợ lý AI đang tắt');
    const parsed = RunAgentInputSchema.safeParse(req.body);
    if (
      !parsed.success ||
      parsed.data.threadId.length > 100 ||
      parsed.data.runId.length > 100
    )
      throw new BadRequestException('Dữ liệu gửi trợ lý không hợp lệ');
    const input = parsed.data;
    // threadId là số = hội thoại đã lưu (chỉ khi là của người hỏi — kiểm ở AiChatService);
    // id khác (uuid client) = hội thoại mới.
    const conversationId = /^\d{1,9}$/.test(input.threadId)
      ? Number(input.threadId)
      : null;
    const scope = buildAiScope(req);
    const { page, chatCustomerId } = forwardedContext(input.forwardedProps);
    const client = clientInfo(input.forwardedProps);
    const raw = req.body as {
      messages?: Record<string, unknown>[];
      resume?: unknown;
      tools?: unknown;
    };
    // Lượt chạy tiếp (Salo): kết quả công cụ client là các tin role "tool" sau tin user cuối.
    const messages = Array.isArray(raw.messages) ? raw.messages : [];
    const lastUser = messages.map((m) => m.role).lastIndexOf('user');
    const toolResults = clientToolResults(messages.slice(lastUser + 1));
    const resume = resumeAnswers(raw.resume);

    const encoder = new EventEncoder({
      accept: req.headers.accept ?? 'text/event-stream',
    });
    res.status(200);
    res.setHeader('Content-Type', encoder.getContentType());
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    const write = (event: AgentEvent) => {
      if (!res.writableEnded) res.write(encoder.encodeBinary(event));
    };
    // Gom mẩu chữ: ít lần ghi socket / ít lần trình duyệt vẽ lại hơn, thứ tự sự kiện giữ nguyên.
    const stream = coalesceText(write);
    const emit = (event: AgentEvent) => stream.push(event);
    // Comment SSE giữ cho proxy không cắt luồng im lặng khi công cụ đang chạy.
    const sse = encoder.getContentType().startsWith('text/event-stream');
    const heartbeat = setInterval(() => {
      if (sse && !res.writableEnded) res.write(': heartbeat\n\n');
    }, 15_000);
    let finished = false;
    const track = (event: AgentEvent) => {
      if (
        event.type === EventType.RUN_FINISHED ||
        event.type === EventType.RUN_ERROR
      )
        finished = true;
      emit(event);
    };
    try {
      await this.chat.ask(
        scope,
        {
          threadId: input.threadId,
          runId: input.runId,
          conversationId,
          question: lastUserText(input.messages),
          images: lastUserImages(input.messages),
          documents: lastUserDocuments(input.messages),
          page,
          chatCustomerId,
          client,
          clientTools: raw.tools,
          toolResults,
          resume,
        },
        track,
        abort.signal,
      );
    } catch (error) {
      this.logger.error(
        `Trợ lý AI lỗi: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (!finished)
        emit({
          type: EventType.RUN_ERROR,
          code: 'internal_error',
          message: 'Trợ lý gặp lỗi. Vui lòng thử lại.',
          timestamp: Date.now(),
        } as AgentEvent);
    } finally {
      clearInterval(heartbeat);
      stream.end();
      res.end();
    }
  }
}

/**
 * `/api/ai/shared/:token`: xem hội thoại được chia sẻ. Chỉ cần đăng nhập POS (không cần quyền
 * dùng trợ lý); chỉ thấy các tin tới lúc chia sẻ. Người tạo thu hồi link thì hết xem được.
 */
@ApiTags('AI Assistant')
@ApiBearerAuth()
@Controller('ai/shared')
export class AiSharedController {
  constructor(private readonly prisma: PrismaService) {}

  @Get(':token')
  async shared(@Param('token') token: string) {
    const share = /^[\w-]{16,64}$/.test(token)
      ? await this.prisma.aiChatShare.findUnique({
          where: { token },
          select: {
            lastMessageId: true,
            updatedAt: true,
            conversation: {
              select: {
                title: true,
                user: { select: { name: true } },
              },
            },
            conversationId: true,
          },
        })
      : null;
    if (!share)
      throw new NotFoundException(
        'Link chia sẻ không tồn tại hoặc đã bị thu hồi',
      );
    const messages = await this.prisma.aiChatMessage.findMany({
      where: {
        conversationId: share.conversationId,
        id: { lte: share.lastMessageId },
        role: { in: CHAT_ROLES },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        role: true,
        content: true,
        toolNames: true,
        createdAt: true,
      },
    });
    return {
      title: share.conversation.title,
      ownerName: share.conversation.user.name,
      sharedAt: share.updatedAt,
      messages,
    };
  }
}
