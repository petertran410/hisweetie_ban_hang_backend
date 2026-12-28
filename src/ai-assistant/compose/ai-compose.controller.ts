import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  RequireAnyPermission,
  RequirePermissions,
} from '../../auth/decorators/permissions.decorator';
import { requestHasPermission } from '../../auth/request-permissions';
import {
  AiComposeService,
  COMPOSE_MODES,
  REWRITE_STYLES,
  THREAD_LABELS,
  type ThreadLabel,
  type ComposeActor,
  type ComposeMode,
  type RewriteStyle,
} from './ai-compose.service';
import type { Request, Response } from 'express';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BadRequestException, HttpException, Res } from '@nestjs/common';
import { EventEncoder } from '@ag-ui/encoder';
import { EventType, type BaseEvent } from '@ag-ui/core';
import { UpsellService } from './upsell.service';
import { DailyReportService } from './daily-report.service';

/** Tệp / ảnh của một tin client gửi kèm. */
export class ComposeAttachmentDto {
  @IsIn(['image', 'photo', 'video', 'gif', 'file', 'voice', 'link', 'location'])
  type: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  url?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;
}

/**
 * Một tin của hội thoại do client gửi kèm (Salo2 đọc từ máy): tài khoản Zalo đăng nhập Salo2 không phải kênh Smax
 * thì POS không đọc được tin trên Smax.
 */
export class ComposeMessageDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  id?: string;

  @IsString()
  @MaxLength(4000)
  text: string;

  @IsBoolean()
  fromMe: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  senderName?: string;

  @IsISO8601()
  createdAt: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ComposeAttachmentDto)
  attachments?: ComposeAttachmentDto[];

  @IsOptional()
  @IsBoolean()
  sticker?: boolean;

  @IsOptional()
  @IsBoolean()
  recalled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  quoteText?: string;
}

export class ComposeDto {
  @IsIn(COMPOSE_MODES)
  mode: ComposeMode;

  @IsString()
  @MaxLength(64)
  pagePid: string;

  @IsString()
  @Matches(/^[a-z]{2,4}[A-Za-z0-9_-]{3,64}$/)
  tid: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  customerId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  draft?: string;

  @IsOptional()
  @IsIn(Object.keys(REWRITE_STYLES))
  style?: RewriteStyle;

  /** Viết lại theo yêu cầu nhân viên tự gõ (thay cho `style`). */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  instruction?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  facts?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  unreadCount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  messageId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  imageUrl?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @Matches(/^[a-z]{2,4}[A-Za-z0-9_-]{3,64}$/, { each: true })
  tids?: string[];

  /** Nhắc đặt lại: chỉ nhắc các món Sale chọn (Báo cáo → Nhắc khách đặt hàng). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  productIds?: number[];

  /**
   * Tin gần đây của hội thoại (cũ → mới) do Salo2 gửi kèm: dùng thay cho đọc Smax khi tài khoản Zalo (Zalo cá
   * nhân "zlw" + uid) đã liên kết tài khoản POS qua Salo — không cần là kênh Smax.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(150)
  @ValidateNested({ each: true })
  @Type(() => ComposeMessageDto)
  messages?: ComposeMessageDto[];
}

export class ThreadLabelDto {
  @IsString()
  @MaxLength(64)
  pagePid: string;

  @IsString()
  @Matches(/^[a-z]{2,4}[A-Za-z0-9_-]{3,64}$/)
  tid: string;

  @IsIn(THREAD_LABELS)
  label: ThreadLabel;
}

/** Bước tiến trình của từng chế độ soạn (STEP_STARTED của `ai/compose/agent`). */
const COMPOSE_STEPS: Partial<Record<ComposeMode, string>> = {
  reply: 'Đang đọc hội thoại và soạn trả lời',
  order: 'Đang đọc hội thoại và dựng đơn',
  reminder: 'Đang soạn tin nhắc công nợ',
  reorder: 'Đang soạn tin nhắc đặt lại',
  complaint: 'Đang soạn trả lời khiếu nại',
  rewrite: 'Đang viết lại',
  quick: 'Đang soạn trả lời nhanh',
  summary: 'Đang tóm tắt hội thoại',
  classify: 'Đang phân loại hội thoại',
  lead: 'Đang đọc thông tin lead',
  image: 'Đang đọc ảnh',
};

type ComposeRequest = {
  user: { id: number; name: string; canViewOtherStaffData?: boolean };
  headers?: Record<string, string | string[] | undefined>;
};

/**
 * `/api/ai/compose`: AI soạn nháp tin trong ô chat Smax. Ai gửi được tin (smax_chat:send) thì
 * dùng được; chỉ trả nháp, không gửi gì cho khách.
 */
@ApiTags('AI Assistant')
@ApiBearerAuth()
@RequirePermissions('smax_chat:send')
@Controller('ai/compose')
export class AiComposeController {
  constructor(
    private readonly compose: AiComposeService,
    private readonly upsell: UpsellService,
    private readonly daily: DailyReportService,
  ) {}

  private actor(req: ComposeRequest): ComposeActor {
    const raw = req.headers?.['x-branch-id'];
    const branchId = raw ? parseInt(String(raw), 10) : NaN;
    return {
      id: req.user.id,
      name: req.user.name,
      canViewOtherStaffData: !!req.user.canViewOtherStaffData,
      branchId: Number.isFinite(branchId) ? branchId : null,
      can: (permission) => requestHasPermission(req, permission),
    };
  }

  /** Bật hay không + số lượt còn lại hôm nay. */
  @Get('status')
  async status(@Req() req: ComposeRequest) {
    const used = await this.compose.usedToday(req.user.id);
    return {
      enabled: this.compose.ready,
      limitPerDay: this.compose.limitPerDay,
      remaining: Math.max(0, this.compose.limitPerDay - used),
    };
  }

  /** Gợi ý bán thêm (thống kê hoá đơn, không gọi AI) — ai xem được chat là xem được. */
  @Get('upsell/:customerId')
  @RequirePermissions('smax_chat:view')
  upsellFor(
    @Param('customerId', ParseIntPipe) customerId: number,
    @Req() req: ComposeRequest,
  ) {
    return this.upsell.forCustomer(this.actor(req), customerId);
  }

  /**
   * Xem trước báo cáo chat cuối ngày (không gửi Lark). POST bắt đầu (chạy nền vài phút),
   * GET lấy kết quả. Quyền dùng Trợ lý AI (Admin / Trưởng BP Sale).
   */
  @Post('daily-report/preview')
  @RequirePermissions('ai_assistant:use')
  startDailyPreview(@Query('date') date?: string) {
    return this.daily.startPreview(
      date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined,
    );
  }

  @Get('daily-report/preview')
  @RequirePermissions('ai_assistant:use')
  dailyPreview() {
    return this.daily.getPreview();
  }

  /** Gửi bản xem trước đang có vào nhóm Lark (nhân viên bấm "Gửi vào Lark" ở POS). */
  @Post('daily-report/preview/send')
  @RequirePermissions('ai_assistant:use')
  sendDailyPreview(@Req() req: ComposeRequest) {
    const { id, name } = this.actor(req);
    return this.daily.sendPreview({ id, name });
  }

  /**
   * Báo cáo chat cuối ngày đã gửi Lark / đã lưu: danh sách các bản, và nội dung một bản (theo id).
   * Chỉ xem: quyền "Xem báo cáo Smax chat" (reports:smax) hoặc dùng Trợ lý AI.
   * `@RequirePermissions()` rỗng để bỏ quyền smax_chat:send của cả controller (guard kiểm cả hai).
   */
  @Get('daily-report/saved')
  @RequirePermissions()
  @RequireAnyPermission('reports:smax', 'ai_assistant:use')
  dailySavedReports() {
    return this.daily.savedReports();
  }

  @Get('daily-report/saved/:id')
  @RequirePermissions()
  @RequireAnyPermission('reports:smax', 'ai_assistant:use')
  async dailySaved(@Param('id', ParseIntPipe) id: number) {
    return (
      (await this.daily.savedReport(id)) ?? {
        at: null,
        sent: false,
        by: null,
        report: null,
      }
    );
  }

  /** Gửi một bản đã lưu vào nhóm Lark (mỗi bản lưu gửi một lần). */
  @Post('daily-report/saved/:id/send')
  @RequirePermissions('ai_assistant:use')
  sendDailySaved(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: ComposeRequest,
  ) {
    const { id: userId, name } = this.actor(req);
    return this.daily.sendSaved(id, { id: userId, name });
  }

  /** Lưu bản xem trước đang có (không gửi Lark) để xem lại trên POS. */
  @Post('daily-report/preview/save')
  @RequirePermissions('ai_assistant:use')
  saveDailyPreview(@Req() req: ComposeRequest) {
    const { id, name } = this.actor(req);
    return this.daily.savePreview({ id, name });
  }

  /** Sửa nhãn phân loại hội thoại tay. */
  @Patch('labels')
  @RequirePermissions('smax_chat:view')
  setLabel(@Body() dto: ThreadLabelDto, @Req() req: ComposeRequest) {
    return this.compose.setLabel(this.actor(req), dto);
  }

  @Post()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async run(@Body() dto: ComposeDto, @Req() req: ComposeRequest) {
    const actor = this.actor(req);
    // Nhắc đặt lại: lịch sử mua + giá dựng ở server (không nhận số liệu từ client)
    if (dto.mode === 'reorder')
      dto.facts = dto.customerId
        ? await this.upsell.reorderFacts(actor, dto.customerId, dto.productIds)
        : undefined;
    return this.compose.run(actor, dto);
  }

  /**
   * Như `POST /ai/compose` nhưng theo giao thức AG-UI (app Salo): RunAgentInput với
   * `forwardedProps.compose` = thân request cũ; stream RUN_STARTED → STEP_STARTED → CUSTOM
   * `salo.compose` (kết quả y như endpoint cũ) → STEP_FINISHED → RUN_FINISHED, lỗi là RUN_ERROR với
   * thông báo cũ. Client đóng kết nối (bấm Dừng) thì dừng gọi model.
   */
  @Post('agent')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async agent(@Req() req: Request & ComposeRequest, @Res() res: Response) {
    const body = (req.body ?? {}) as {
      threadId?: unknown;
      runId?: unknown;
      forwardedProps?: { compose?: unknown };
    };
    const threadId =
      typeof body.threadId === 'string' ? body.threadId.slice(0, 100) : '';
    const runId =
      typeof body.runId === 'string' ? body.runId.slice(0, 100) : '';
    const dto = plainToInstance(ComposeDto, body.forwardedProps?.compose ?? {});
    const errors = await validate(dto);
    if (!threadId || !runId || errors.length)
      throw new BadRequestException('Dữ liệu gửi AI không hợp lệ');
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
    const send = (event: Record<string, unknown> & { type: EventType }) => {
      if (!res.writableEnded)
        res.write(
          encoder.encodeBinary({
            ...event,
            timestamp: Date.now(),
          } as BaseEvent),
        );
    };
    const sse = encoder.getContentType().startsWith('text/event-stream');
    const heartbeat = setInterval(() => {
      if (sse && !res.writableEnded) res.write(': heartbeat\n\n');
    }, 15_000);
    const stepName = COMPOSE_STEPS[dto.mode] ?? 'Đang soạn bằng AI';
    send({ type: EventType.RUN_STARTED, threadId, runId });
    send({ type: EventType.STEP_STARTED, stepName });
    try {
      const actor = this.actor(req);
      if (dto.mode === 'reorder')
        dto.facts = dto.customerId
          ? await this.upsell.reorderFacts(
              actor,
              dto.customerId,
              dto.productIds,
            )
          : undefined;
      const result = await this.compose.runCancellable(
        actor,
        dto,
        abort.signal,
      );
      send({ type: EventType.STEP_FINISHED, stepName });
      send({
        type: EventType.CUSTOM,
        name: 'salo.compose',
        value: { mode: dto.mode, result },
      });
      send({
        type: EventType.RUN_FINISHED,
        threadId,
        runId,
        result: { mode: dto.mode },
      });
    } catch (error) {
      send({ type: EventType.STEP_FINISHED, stepName });
      const status = error instanceof HttpException ? error.getStatus() : 500;
      const response =
        error instanceof HttpException ? error.getResponse() : null;
      const message = abort.signal.aborted
        ? 'Đã dừng.'
        : typeof response === 'object' && response && 'message' in response
          ? String((response as { message: unknown }).message)
          : error instanceof HttpException
            ? error.message
            : 'AI đang tạm thời không phản hồi. Vui lòng thử lại.';
      send({
        type: EventType.RUN_ERROR,
        code: abort.signal.aborted ? 'cancelled' : String(status),
        message,
      });
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  }
}
