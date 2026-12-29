import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as lark from '@larksuiteoapi/node-sdk';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { LARK_CLIENT } from '../lark-sync/lark-client.provider';
import {
  FRONTEND_PATH,
  NPP_EVENT,
  NPP_GROUP,
  NPP_STAGE,
  STAGE_GROUP,
  STAGE_LABELS,
  NppGroup,
  NppStage,
} from './new-product-price.constants';
import { isManufactured } from './new-product-price.rules';
import { NewProductPriceConfigService } from './new-product-price-config.service';
import {
  BuiltCard,
  NppNotifyKind,
  ReminderItem,
  buildReminderCard,
  buildShopeeNoticeCard,
  buildShopeeNoticeReply,
  buildTicketCard,
  buildTopicReply,
  buildTopicRootCard,
} from './new-product-price-lark-cards';
import { pickTopicRoot, postToTopic } from '../lark-sync/lark-topic';
import type { PriceNoticeChange } from '../lark-sync/price-notice';
import { buildReviewCard, buildReviewReply } from '../lark-sync/review-request';

export interface NotifyContext {
  actorId?: number | null;
  reason?: string | null;
  decision?: 'APPROVED' | 'REJECTED';
  decidedByName?: string | null;
  ended?: boolean;
  /** Có = áp dụng vào sản phẩm đã có; tên các mục đã cập nhật. */
  updatedFields?: string[];
  /** Bước nhận lại phiếu khi trả về / CEO từ chối. */
  toStage?: string;
}

export interface NotifyPerson {
  id: number;
  name: string;
  larkUserId: string | null;
}

type DeliveryStatus = 'SENT' | 'NO_LARK' | 'ERROR';
interface Delivery {
  userId: number;
  name: string;
  status: DeliveryStatus;
  error?: string;
}

interface LarkSendResult {
  status: 'SENT' | 'ERROR';
  error?: string;
}

const NOTIFICATION_TYPE = 'new_product_price';

/** Người nhận: bỏ trùng và bỏ người đang thao tác (không tự báo cho mình). */
export function resolveRecipients(
  intended: number[],
  actorId: number | null | undefined,
): number[] {
  return [...new Set(intended)].filter((id) => id && id !== actorId);
}

/**
 * Link phiếu trên POS. `open` = tin cần người nhận làm việc → trang mở sẵn
 * modal thao tác chính (Xử lý bước / Duyệt) nếu người xem có quyền.
 */
export function nppTicketPath(code: string, open = false): string {
  return `${FRONTEND_PATH}?Code=${encodeURIComponent(code)}${open ? '&open=1' : ''}`;
}

/** Gửi thông báo trong app + tin Lark riêng (open_id = users.lark_user_id). */
@Injectable()
export class NewProductPriceNotifyService {
  private readonly logger = new Logger(NewProductPriceNotifyService.name);

  /** Gửi vào nhóm theo thứ tự từng phiếu: bước sau phải thấy chủ đề bước trước vừa mở. */
  private readonly topicQueue = new Map<number, Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
    private readonly nppConfig: NewProductPriceConfigService,
    @Optional() @Inject(LARK_CLIENT) private readonly larkClient?: lark.Client,
  ) {}

  private base(): string {
    return (
      this.config.get<string>('FRONTEND_URL') || 'http://localhost:3050'
    ).replace(/\/$/, '');
  }

  ticketPath(code: string, open = false): string {
    return nppTicketPath(code, open);
  }

  /** Không chờ kết quả — lỗi gửi tin không làm hỏng thao tác chính. */
  send(kind: NppNotifyKind, ticketId: number, ctx: NotifyContext = {}): void {
    void this.notify(kind, ticketId, ctx).catch((err) =>
      this.logger.error(
        `Gửi thông báo ${kind} phiếu #${ticketId} lỗi: ${err?.message}`,
      ),
    );
  }

  async notify(kind: NppNotifyKind, ticketId: number, ctx: NotifyContext = {}) {
    const ticket = await this.prisma.newProductPriceTicket.findUnique({
      where: { id: ticketId },
    });
    if (!ticket) return;
    const cfg = await this.nppConfig.get();
    const group = (g: NppGroup) => cfg.approvers[g] ?? [];

    /** Người phụ trách bước nhận lại phiếu (Đề xuất = người tạo). */
    const stageUsers = (stage: string = NPP_STAGE.PURCHASING): number[] => {
      if (stage === NPP_STAGE.PROPOSAL)
        return ticket.createdById ? [ticket.createdById] : [];
      const g = STAGE_GROUP[stage as NppStage];
      return [
        ...(g ? group(g) : []),
        ...(stage === NPP_STAGE.PURCHASING && ticket.costApproverId
          ? [ticket.costApproverId]
          : []),
      ];
    };

    let primary: number[] = [];
    let extra: number[] = [];
    switch (kind) {
      case 'ENTER_PURCHASING':
        primary = group(NPP_GROUP.PURCHASING);
        if (ticket.costApproverId) extra = [ticket.costApproverId];
        break;
      case 'SENT_BACK':
        primary = stageUsers(ctx.toStage);
        break;
      case 'ENTER_ACCOUNTING':
      case 'KTT_DECIDED':
        primary = group(NPP_GROUP.ACCOUNTING);
        break;
      case 'KTT_REQUEST':
        primary = group(NPP_GROUP.CHIEF_ACCOUNTANT);
        break;
      case 'ENTER_CEO':
        primary = group(NPP_GROUP.CEO);
        break;
      case 'TO_DATA':
        primary = group(NPP_GROUP.DATA);
        break;
      case 'CEO_REJECTED':
        primary = ticket.createdById ? [ticket.createdById] : [];
        extra = ctx.ended
          ? group(NPP_GROUP.PURCHASING)
          : stageUsers(ctx.toStage);
        break;
      case 'PRODUCT_CREATED':
        primary = ticket.createdById ? [ticket.createdById] : [];
        break;
    }

    // Người phụ trách bước mới (thứ tự: nhóm chính trước). Tin riêng bỏ người vừa
    // thao tác; chủ đề nhóm tag đủ người phụ trách (chuẩn chung lark-sync/lark-topic.ts).
    const owners = [...new Set([...primary, ...extra])].filter(Boolean);
    const sendTo = resolveRecipients(owners, ctx.actorId);
    const lookup = [
      ...new Set([...owners, ...(ctx.actorId ? [ctx.actorId] : [])]),
    ];
    const found = lookup.length
      ? await this.prisma.user.findMany({
          where: { id: { in: lookup }, isActive: true },
          select: { id: true, name: true, larkUserId: true },
        })
      : [];
    const byId = new Map(found.map((u) => [u.id, u]));
    const ownerUsers = owners.flatMap((id) => byId.get(id) ?? []);
    const users = ownerUsers.filter((u) => sendTo.includes(u.id));
    const actorName = ctx.actorId
      ? (byId.get(ctx.actorId)?.name ?? null)
      : null;
    const greetingNames = users
      .filter((u) => primary.includes(u.id))
      .map((u) => u.name);

    // Tin báo "đã tạo sản phẩm" chỉ để xem; các tin khác cần người nhận làm việc
    const path = this.ticketPath(ticket.code, kind !== 'PRODUCT_CREATED');
    const link = `${this.base()}${path}`;
    const built = buildTicketCard(kind, ticket, {
      link,
      greetingNames,
      reason: ctx.reason,
      decision: ctx.decision,
      decidedByName: ctx.decidedByName,
      ended: ctx.ended,
      manufactured: isManufactured(ticket),
      updatedFields: ctx.updatedFields,
      toStage: ctx.toStage,
    });

    const deliveries = await this.deliver(users, built, {
      link: path,
      dedupeKey: `${kind}_${ticket.id}_${Date.now()}`,
    });

    // Nhóm Lark dạng chủ đề: song song với tin riêng, tag người phụ trách bước.
    const chatId = cfg.larkChatId;
    await this.serial(ticket.id, async () => {
      const group = chatId
        ? await postToTopic(this.larkClient, {
            chatId,
            existingRootId: await this.findTopicRoot(ticket.id, chatId),
            rootCard: buildTopicRootCard(
              ticket,
              `${this.base()}${this.ticketPath(ticket.code)}`,
            ),
            replyPost: buildTopicReply(kind, built, {
              link,
              mentions: ownerUsers.map((u) => ({
                name: u.name,
                openId: u.larkUserId,
              })),
              actorName,
              reason: ctx.reason,
              decision: ctx.decision,
              decidedByName: ctx.decidedByName,
              ended: ctx.ended,
              manufactured: isManufactured(ticket),
              productCode: ticket.productCode,
              updatedFields: ctx.updatedFields,
            }),
            mentioned: ownerUsers.map((u) => u.name),
            onRootBroken: (rootId, err) =>
              this.logger.warn(
                `Chủ đề ${rootId} của phiếu ${ticket.code} không dùng được (${err.message}) → mở chủ đề mới`,
              ),
          })
        : undefined;
      await this.prisma.newProductPriceEvent.create({
        data: {
          ticketId: ticket.id,
          type: NPP_EVENT.NOTIFY,
          content: built.title,
          data: {
            kind,
            recipients: deliveries,
            ...(group ? { group } : {}),
          } as any,
        },
      });
    });
  }

  /**
   * Tạo sản phẩm xong: báo người đề xuất, rồi báo người theo dõi giá Shopee (giá vốn, giá lẻ
   * HCM, giá Shopee) — lần lượt để tin vào cùng một chủ đề và đúng thứ tự. Không chờ kết quả.
   */
  sendProductCreated(
    ticketId: number,
    ctx: NotifyContext,
    prices: PriceNoticeChange[],
  ): void {
    const logError = (what: string) => (err: Error) =>
      this.logger.error(
        `Gửi thông báo ${what} phiếu #${ticketId} lỗi: ${err?.message}`,
      );
    void this.notify('PRODUCT_CREATED', ticketId, ctx)
      .catch(logError('PRODUCT_CREATED'))
      .then(() => this.notifyShopeeTeam(ticketId, prices, !!ctx.updatedFields))
      .catch(logError('giá vốn / giá lẻ HCM / giá Shopee'));
  }

  /**
   * Giá vốn, giá lẻ HCM, giá Shopee của sản phẩm mới → báo người được chọn ở Cấu hình duyệt:
   * tin Lark riêng + trong app, và tag họ trong chủ đề của phiếu ở nhóm Lark. Chỉ để biết:
   * không nút, không link; gửi đủ kể cả người vừa áp dụng.
   */
  async notifyShopeeTeam(
    ticketId: number,
    prices: PriceNoticeChange[],
    updated = false,
  ) {
    if (!prices.some((p) => !p.unchanged)) return;
    const cfg = await this.nppConfig.get();
    if (!cfg.shopeeNotifyUserIds.length) return;
    const ticket = await this.prisma.newProductPriceTicket.findUnique({
      where: { id: ticketId },
    });
    if (!ticket?.productCode) return;
    const users = await this.prisma.user.findMany({
      where: { id: { in: cfg.shopeeNotifyUserIds }, isActive: true },
      select: { id: true, name: true, larkUserId: true },
    });
    const info = {
      code: ticket.code,
      productCode: ticket.productCode,
      productName: ticket.productName,
      createdByName: ticket.createdByName,
      createdAt: ticket.createdAt,
      appliedByName: ticket.appliedByName,
      appliedAt: ticket.appliedAt,
      updated,
    };
    const built = buildShopeeNoticeCard(info, prices);
    const recipients = await this.deliver(users, built, {
      link: null,
      dedupeKey: `SHOPEE_CHANGED_${ticket.id}`,
    });

    const chatId = cfg.larkChatId;
    await this.serial(ticket.id, async () => {
      const group = chatId
        ? await postToTopic(this.larkClient, {
            chatId,
            existingRootId: await this.findTopicRoot(ticket.id, chatId),
            rootCard: buildTopicRootCard(
              ticket,
              `${this.base()}${this.ticketPath(ticket.code)}`,
            ),
            replyPost: buildShopeeNoticeReply(
              info,
              prices,
              users.map((u) => ({ name: u.name, openId: u.larkUserId })),
            ),
            mentioned: users.map((u) => u.name),
            onRootBroken: (rootId, err) =>
              this.logger.warn(
                `Chủ đề ${rootId} của phiếu ${ticket.code} không dùng được (${err.message}) → mở chủ đề mới`,
              ),
          })
        : undefined;
      await this.prisma.newProductPriceEvent.create({
        data: {
          ticketId: ticket.id,
          type: NPP_EVENT.NOTIFY,
          content: built.title,
          data: {
            kind: 'SHOPEE_CHANGED',
            recipients,
            skippedActor: [],
            ...(group ? { group } : {}),
          } as any,
        },
      });
    });
  }

  /**
   * Nhắc xem lại: tin riêng cho người được tag + trả lời trong chủ đề của phiếu, nguyên văn
   * nội dung người gửi soạn. Lưu lịch sử trước, lỗi gửi Lark không làm mất nội dung.
   */
  async requestReview(
    ticketId: number,
    content: string,
    people: NotifyPerson[],
    author: { id: number; name: string },
  ) {
    const ticket = (await this.prisma.newProductPriceTicket.findUnique({
      where: { id: ticketId },
    }))!;
    const cfg = await this.nppConfig.get();
    const role = STAGE_LABELS[ticket.stage as NppStage];
    const path = this.ticketPath(ticket.code);
    const link = `${this.base()}${path}`;
    const event = await this.prisma.newProductPriceEvent.create({
      data: {
        ticketId,
        type: NPP_EVENT.REVIEW_REQUESTED,
        content,
        data: { mentioned: people.map((p) => p.name) },
        actorId: author.id,
        actorName: author.name,
      },
    });
    const recipients = await this.deliver(
      people,
      buildReviewCard({
        head: [
          `**Mã phiếu:** ${ticket.code}`,
          `**Tên hàng hóa:** <font color='green'>${ticket.productName}</font>`,
          `**Đang ở bước:** ${role}`,
        ],
        authorName: author.name,
        content,
        summary: `${ticket.code} — ${ticket.productName}`,
        link,
      }),
      { link: path, dedupeKey: `REVIEW_${event.id}` },
    );
    const chatId = cfg.larkChatId;
    return this.serial(ticketId, async () => {
      const group = chatId
        ? await postToTopic(this.larkClient, {
            chatId,
            existingRootId: await this.findTopicRoot(ticketId, chatId),
            rootCard: buildTopicRootCard(ticket, link),
            replyPost: buildReviewReply({
              authorName: author.name,
              authorRole: role,
              content,
              mentions: people.map((p) => ({
                name: p.name,
                openId: p.larkUserId,
              })),
              link,
            }),
            mentioned: people.map((p) => p.name),
            onRootBroken: (rootId, err) =>
              this.logger.warn(
                `Chủ đề ${rootId} của phiếu ${ticket.code} không dùng được (${err.message}) → mở chủ đề mới`,
              ),
          })
        : undefined;
      await this.prisma.newProductPriceEvent.update({
        where: { id: event.id },
        data: { data: { recipients, ...(group ? { group } : {}) } as any },
      });
      const sent = recipients.filter((r) => r.status === 'SENT').length;
      return {
        sent,
        failed: recipients.length - sent,
        groupError: group?.error ?? null,
      };
    });
  }

  /** Chạy lần lượt theo phiếu (event ghi chủ đề xong mới tới lượt sau). */
  private serial<T>(ticketId: number, fn: () => Promise<T>): Promise<T> {
    const prev = this.topicQueue.get(ticketId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.topicQueue.set(ticketId, next);
    const cleanup = () => {
      if (this.topicQueue.get(ticketId) === next)
        this.topicQueue.delete(ticketId);
    };
    next.then(cleanup, cleanup);
    return next;
  }

  /** Tin mở chủ đề của phiếu trong nhóm (đọc từ lịch sử gửi). */
  private async findTopicRoot(
    ticketId: number,
    chatId: string,
  ): Promise<string | null> {
    const events = await this.prisma.newProductPriceEvent.findMany({
      where: {
        ticketId,
        type: { in: [NPP_EVENT.NOTIFY, NPP_EVENT.REVIEW_REQUESTED] },
        data: { path: ['group', 'chatId'], equals: chatId },
      },
      select: { data: true },
      orderBy: { id: 'asc' },
    });
    return pickTopicRoot(events, chatId);
  }

  /** Nhắc việc hằng ngày của một bước tới danh sách người nhận. */
  async sendReminder(
    stage: NppStage,
    userIds: number[],
    items: ReminderItem[],
    dateKey: string,
  ) {
    const sendTo = resolveRecipients(userIds, null);
    if (!items.length || !sendTo.length) return [];
    const users = await this.prisma.user.findMany({
      where: { id: { in: sendTo }, isActive: true },
      select: { id: true, name: true, larkUserId: true },
    });
    const listPath = `${FRONTEND_PATH}?stage=${stage}`;
    const built = buildReminderCard(
      stage,
      items,
      `${this.base()}${listPath}`,
      users.map((u) => u.name),
    );
    return this.deliver(users, built, {
      link: listPath,
      dedupeKey: `reminder_${stage}_${dateKey}`,
    });
  }

  private async deliver(
    users: { id: number; name: string; larkUserId: string | null }[],
    built: BuiltCard,
    opts: { link: string | null; dedupeKey: string },
  ): Promise<Delivery[]> {
    if (!users.length) return [];
    await this.notifications
      .createForUsers(
        users.map((u) => u.id),
        {
          type: NOTIFICATION_TYPE,
          title: built.title,
          body: built.body,
          link: opts.link,
          dedupeKey: opts.dedupeKey,
        },
      )
      .catch((err) =>
        this.logger.warn(`Thông báo trong app lỗi: ${err?.message}`),
      );

    return Promise.all(
      users.map(async (u): Promise<Delivery> => {
        if (!u.larkUserId)
          return { userId: u.id, name: u.name, status: 'NO_LARK' };
        const { status, error } = await this.sendLark(
          'open_id',
          u.larkUserId,
          'interactive',
          built.card,
        );
        return {
          userId: u.id,
          name: u.name,
          status,
          ...(error ? { error } : {}),
        };
      }),
    );
  }

  private async sendLark(
    receiveIdType: 'open_id' | 'chat_id',
    receiveId: string,
    msgType: 'interactive' | 'post',
    content: Record<string, unknown>,
  ): Promise<LarkSendResult> {
    if (!this.larkClient)
      return { status: 'ERROR', error: 'Chưa cấu hình Lark' };
    return this.larkCall(() =>
      this.larkClient!.im.message.create({
        params: { receive_id_type: receiveIdType },
        data: {
          receive_id: receiveId,
          msg_type: msgType,
          content: JSON.stringify(content),
        },
      }),
    );
  }

  private async larkCall(
    call: () => Promise<{
      code?: number;
      msg?: string;
      data?: { message_id?: string };
    }>,
  ): Promise<LarkSendResult> {
    try {
      const response = await call();
      if (response?.code && response.code !== 0) {
        return {
          status: 'ERROR',
          error: `Lark ${response.code}: ${response.msg || ''}`.trim(),
        };
      }
      return { status: 'SENT' };
    } catch (err: any) {
      return {
        status: 'ERROR',
        error: String(err?.message || err).slice(0, 300),
      };
    }
  }
}
