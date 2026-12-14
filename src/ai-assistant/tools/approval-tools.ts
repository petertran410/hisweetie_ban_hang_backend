import { Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service';
import { SmaxChatService } from '../../smax/smax-chat.service';
import type { ClientInfo, ClientThread } from '../agent-client';
import type { AiScope } from './common';

/** Ngữ cảnh một công cụ cần duyệt: người hỏi, client (hội thoại đang mở). */
export type ApprovalContext = { scope: AiScope; info: ClientInfo };

/** Chuẩn bị xong: hoặc trả kết quả ngay cho model (không cần duyệt), hoặc hỏi người duyệt. */
export type Prepared =
  | { result: unknown }
  | {
      interrupt: {
        message: string;
        preview: unknown;
        responseSchema: Record<string, unknown>;
      };
    };

/**
 * Công cụ thay đổi dữ liệu: model gọi → server dựng bản xem trước, dừng lượt chạy bằng interrupt
 * (`reason: "confirmation"`) → người dùng duyệt / từ chối ở client → lượt sau thực hiện (`commit`)
 * hoặc báo model là bị từ chối. Không bao giờ thực hiện khi chưa có câu trả lời `approved: true`.
 */
export type ApprovalTool = {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  available: (ctx: ApprovalContext) => boolean;
  prepare: (
    ctx: ApprovalContext,
    args: Record<string, unknown>,
  ) => Promise<Prepared>;
  commit: (
    ctx: ApprovalContext,
    args: Record<string, unknown>,
    preview: unknown,
    payload: Record<string, unknown>,
  ) => Promise<unknown>;
};

const APPROVE_SCHEMA = {
  type: 'object',
  properties: { approved: { type: 'boolean' } },
  required: ['approved'],
};

/** Số Zalo / id hội thoại lưu ở customer_zalo_contacts.zalo_id (bỏ tiền tố kênh Zalo cá nhân). */
export const zaloIdOfTid = (tid: string) =>
  /^zlw\d+$/.test(tid) ? tid.slice(3) : tid;

/** Chuyển AiScope sang người bấm của `AiComposeService` (soạn tin / đọc đơn). */
export function composeActor(scope: AiScope) {
  return {
    id: scope.userId,
    name: scope.userName,
    canViewOtherStaffData: scope.user.canViewOtherStaffData,
    branchId: scope.branchId,
    can: scope.can,
  };
}

type OrderComposer = {
  run(
    actor: ReturnType<typeof composeActor>,
    input: Record<string, unknown>,
  ): Promise<unknown>;
};

@Injectable()
export class AiApprovalTools {
  private readonly logger = new Logger(AiApprovalTools.name);
  readonly tools: ApprovalTool[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly smax: SmaxChatService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {
    this.tools = [this.linkCustomer(), this.proposeOrder()];
  }

  /**
   * Hội thoại đang mở thuộc tài khoản Zalo cá nhân ("zlw" + uid) đăng nhập Salo / Salo2 đã liên kết tài khoản POS của
   * người hỏi (`salo/links`): là kênh của người hỏi dù không phải kênh Smax.
   */
  private async isSaloThread(scope: AiScope, thread: ClientThread) {
    return (
      /^zlw\d+$/.test(thread.pagePid) &&
      /^zlw\d+$/.test(thread.tid) &&
      this.smax.isSaloZaloAccount(scope.userId, thread.pagePid)
    );
  }

  /** `AiComposeService` phụ thuộc `AiChatService` → lấy lúc chạy, không tiêm vào constructor. */
  private composer(): OrderComposer | null {
    if (!this.moduleRef) return null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { AiComposeService } = require('../compose/ai-compose.service') as {
        AiComposeService: new (...args: never[]) => OrderComposer;
      };
      return this.moduleRef.get(AiComposeService, { strict: false });
    } catch (error) {
      this.logger.warn(`Không lấy được AiComposeService: ${String(error)}`);
      return null;
    }
  }

  available(ctx: ApprovalContext): ApprovalTool[] {
    if (!ctx.info.capabilities.has('interrupts')) return [];
    return this.tools.filter((t) => t.available(ctx));
  }

  private linkCustomer(): ApprovalTool {
    return {
      name: 'link_customer',
      label: 'Gắn hội thoại với khách',
      description:
        'Gắn hội thoại đang mở trong app với một khách POS (theo mã khách KH…), để lần sau mở hội thoại là thấy khách. Người dùng phải duyệt. Chỉ dùng khi người hỏi muốn gắn và đã rõ đúng khách.',
      parameters: {
        type: 'object',
        properties: {
          customerCode: {
            type: 'string',
            description: 'Mã khách POS, ví dụ KH001234',
          },
        },
        required: ['customerCode'],
      },
      available: ({ scope, info }) =>
        !!info.thread && scope.can('smax_chat:manage_contacts'),
      prepare: async ({ info }, args) => {
        const code =
          typeof args.customerCode === 'string'
            ? args.customerCode.trim().slice(0, 40)
            : '';
        if (!code) return { result: { error: 'missing_customer_code' } };
        const customer = await this.prisma.customer.findFirst({
          where: { code: { equals: code, mode: 'insensitive' } },
          select: { id: true, code: true, name: true },
        });
        if (!customer) return { result: { error: 'customer_not_found', code } };
        const thread = info.thread!;
        const linked = await this.prisma.customerZaloContact.findFirst({
          where: { customerId: customer.id, zaloId: zaloIdOfTid(thread.tid) },
          select: { id: true },
        });
        if (linked) return { result: { alreadyLinked: true, customer } };
        return {
          interrupt: {
            message: `Gắn ${thread.isGroup ? 'nhóm' : 'hội thoại'} "${thread.name || thread.tid}" với khách ${customer.name} (${customer.code ?? customer.id})?`,
            preview: {
              kind: 'link_customer',
              customer,
              thread: { name: thread.name, isGroup: thread.isGroup },
            },
            responseSchema: APPROVE_SCHEMA,
          },
        };
      },
      commit: async ({ scope, info }, _args, preview) => {
        const thread = info.thread!;
        const customer = (
          preview as {
            customer: { id: number; code: string | null; name: string };
          }
        ).customer;
        // Kênh Smax của người hỏi, hoặc tài khoản Zalo đăng nhập Salo2 đã liên kết tài khoản POS này
        if (!(await this.isSaloThread(scope, thread)))
          await this.smax.assertOwnChannel(scope.userId, thread.pagePid);
        const contact = await this.smax.createContact(
          customer.id,
          { id: scope.userId, name: scope.userName },
          {
            kind: thread.isGroup ? 'group' : 'user',
            zaloId: zaloIdOfTid(thread.tid),
            name: thread.name.slice(0, 255) || undefined,
            pagePid: thread.pagePid,
            // Mã chung Zalo: tài khoản Zalo khác cùng thấy người / nhóm này cũng khớp
            ...(thread.globalId ? { globalId: thread.globalId } : {}),
          },
        );
        return {
          linked: true,
          contactId: (contact as { id: number }).id,
          customer,
        };
      },
    };
  }

  private proposeOrder(): ApprovalTool {
    return {
      name: 'propose_order',
      label: 'Đọc hội thoại và dựng đơn nháp',
      description:
        'Đọc các tin gần đây của hội thoại đang mở, trích món khách đặt, khớp sản phẩm POS và tính giá như POS, rồi đưa người dùng xem lại. Người dùng duyệt thì app mở đơn nháp trên POS (không tự tạo đơn). Dùng khi người hỏi muốn lên đơn cho khách đang chat.',
      parameters: { type: 'object', properties: {} },
      available: ({ scope, info }) =>
        !!info.thread && scope.can('smax_chat:view'),
      prepare: async ({ scope, info }) => {
        const composer = this.composer();
        if (!composer) return { result: { error: 'order_unavailable' } };
        const thread = info.thread!;
        const match = await this.prisma.customerZaloContact.findFirst({
          where: { zaloId: zaloIdOfTid(thread.tid) },
          orderBy: { createdAt: 'asc' },
          select: { customerId: true },
        });
        const order = (await composer.run(composeActor(scope), {
          mode: 'order',
          pagePid: thread.pagePid,
          tid: thread.tid,
          customerId: match?.customerId ?? null,
          // Tin Salo2 gửi kèm: AI soạn tin dùng thay cho Smax khi tài khoản Zalo liên kết POS qua Salo
          ...(thread.messages?.length ? { messages: thread.messages } : {}),
        })) as { lines?: unknown[]; customer?: { name?: string } | null };
        const lines = Array.isArray(order?.lines) ? order.lines.length : 0;
        if (!lines)
          return {
            result: {
              error: 'no_items',
              note: 'Chưa thấy khách đặt món nào trong các tin gần đây.',
            },
          };
        return {
          interrupt: {
            message: `Đơn nháp ${lines} dòng${order.customer?.name ? ` cho ${order.customer.name}` : ''}: xem lại và duyệt để mở trên POS.`,
            preview: { kind: 'order', order },
            responseSchema: {
              type: 'object',
              properties: {
                approved: { type: 'boolean' },
                lines: { type: 'array', items: { type: 'string' } },
                total: { type: 'number' },
              },
              required: ['approved'],
            },
          },
        };
      },
      // App đã mở đơn nháp trên POS sau khi người dùng duyệt; server chỉ ghi nhận cho model.
      commit: (_ctx, _args, _preview, payload) =>
        Promise.resolve({
          draftOpened: true,
          lines: Array.isArray(payload.lines)
            ? payload.lines.slice(0, 30).map((l) => String(l).slice(0, 200))
            : [],
          total: typeof payload.total === 'number' ? payload.total : null,
        }),
    };
  }
}

