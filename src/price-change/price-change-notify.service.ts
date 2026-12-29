import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import * as lark from '@larksuiteoapi/node-sdk';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { LARK_CLIENT } from '../lark-sync/lark-client.provider';
import {
  TopicDelivery,
  TopicMention,
  TopicPost,
  pickTopicRoot,
  postToTopic,
} from '../lark-sync/lark-topic';
import {
  CostLine,
  FRONTEND_PATH,
  isShopeePriceBook,
  PC_EVENT,
  PC_GROUP,
  PcGroup,
  PcStage,
  PriceLine,
  STAGE_GROUP,
  STAGE_LABELS,
} from './price-change.constants';
import { buildReviewCard, buildReviewReply } from '../lark-sync/review-request';
import { PriceChangeConfigService } from './price-change-config.service';
import {
  AppliedRow,
  costChangeRows,
  hasShopeeChange,
  shopeeTeamRows,
} from './price-change.calc';
import type { PriceNoticeRow } from '../lark-sync/price-notice';
import {
  BuiltCard,
  CardTicket,
  PcNotifyKind,
  ReminderItem,
  PcPriceNotice,
  buildPriceNoticeCard,
  buildPriceNoticeReply,
  buildGroupReply,
  buildReminderCard,
  buildGroupRootCard,
  buildTicketCard,
} from './price-change-lark-cards';

export interface PcNotifyContext {
  actorId?: number | null;
  reason?: string | null;
  decidedByName?: string | null;
  decidedByRole?: string | null;
  ended?: boolean;
  /** Bước nhận lại phiếu khi trả về / từ chối. */
  toStage?: string;
}

type DeliveryStatus = 'SENT' | 'NO_LARK' | 'ERROR';
interface Delivery {
  userId: number;
  name: string;
  status: DeliveryStatus;
  error?: string;
}

interface NotifyUser {
  id: number;
  name: string;
  larkUserId: string | null;
}

/** Dữ liệu phiếu cho card / tin mở chủ đề. */
function toCardTicket(
  t: Prisma.PriceChangeTicketGetPayload<{ include: { items: true } }>,
): CardTicket {
  return {
    code: t.code,
    createdByName: t.createdByName,
    createdAt: t.createdAt,
    note: t.note,
    hasCost: t.hasCost,
    hasSale: t.hasSale,
    items: t.items.map((i) => ({
      productCode: i.productCode,
      productName: i.productName,
      costs: (i.costs as unknown as CostLine[]) ?? [],
      prices: (i.prices as unknown as PriceLine[]) ?? [],
    })),
  };
}

const NOTIFICATION_TYPE = 'price_change';
/** Tin chỉ để xem (không cần người nhận làm việc) → link không mở sẵn modal. */
const VIEW_ONLY: PcNotifyKind[] = ['APPLIED'];

/** Link phiếu trên POS; `open` = mở sẵn modal thao tác chính nếu người xem có quyền. */
export function pcTicketPath(code: string, open = false): string {
  return `${FRONTEND_PATH}?Code=${encodeURIComponent(code)}${open ? '&open=1' : ''}`;
}

/**
 * Thông báo trong app + tin Lark riêng (open_id = users.lark_user_id), song song là topic
 * của phiếu trong nhóm Lark (Cấu hình duyệt → nhóm chat) tag người phụ trách từng bước.
 */
@Injectable()
export class PriceChangeNotifyService {
  private readonly logger = new Logger(PriceChangeNotifyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
    private readonly pcConfig: PriceChangeConfigService,
    @Optional() @Inject(LARK_CLIENT) private readonly larkClient?: lark.Client,
  ) {}

  private base(): string {
    return (
      this.config.get<string>('FRONTEND_URL') || 'http://localhost:3050'
    ).replace(/\/$/, '');
  }

  /** Không chờ kết quả — lỗi gửi tin không làm hỏng thao tác chính. */
  send(kind: PcNotifyKind, ticketId: number, ctx: PcNotifyContext = {}): void {
    void this.notify(kind, ticketId, ctx).catch((err) =>
      this.logger.error(
        `Gửi thông báo ${kind} phiếu #${ticketId} lỗi: ${err?.message}`,
      ),
    );
  }

  async notify(
    kind: PcNotifyKind,
    ticketId: number,
    ctx: PcNotifyContext = {},
  ) {
    const ticket = await this.prisma.priceChangeTicket.findUnique({
      where: { id: ticketId },
      include: { items: { orderBy: { sort: 'asc' } } },
    });
    if (!ticket) return;
    const cfg = await this.pcConfig.get();
    const group = (g: PcGroup) => cfg.approvers[g] ?? [];

    let primary: number[] = [];
    switch (kind) {
      case 'TO_KTT':
        primary = group(PC_GROUP.CHIEF_ACCOUNTANT);
        break;
      case 'TO_CEO':
        primary = group(PC_GROUP.CEO);
        break;
      case 'TO_DATA':
        primary = group(PC_GROUP.DATA);
        break;
      case 'REJECTED':
      case 'SENT_BACK':
      case 'APPLIED': {
        const g = STAGE_GROUP[ctx.toStage as PcStage];
        primary = [
          ...(g ? group(g) : []),
          // Trả về phòng khác: người đề xuất chỉ cần biết khi bị từ chối
          ...(ticket.createdById && !(g && kind === 'SENT_BACK')
            ? [ticket.createdById]
            : []),
        ];
        break;
      }
    }

    const owners = [...new Set(primary)];
    const ownerUsers = owners.length
      ? await this.prisma.user.findMany({
          where: { id: { in: owners }, isActive: true },
          select: { id: true, name: true, larkUserId: true },
        })
      : [];
    // Tin riêng: không gửi cho chính người vừa thao tác. Topic nhóm: vẫn tag đủ người phụ trách bước.
    const users = ownerUsers.filter((u) => u.id !== ctx.actorId);

    const path = pcTicketPath(ticket.code, !VIEW_ONLY.includes(kind));
    const cardTicket = toCardTicket(ticket);
    const built = buildTicketCard(kind, cardTicket, {
      link: `${this.base()}${path}`,
      greetingNames: users.map((u) => u.name),
      reason: ctx.reason,
      decidedByName: ctx.decidedByName,
      decidedByRole: ctx.decidedByRole,
      ended: ctx.ended,
      toStage: ctx.toStage,
    });

    const deliveries = await this.deliver(users, built, {
      link: path,
      dedupeKey: `pc_${kind}_${ticket.id}_${Date.now()}`,
    });

    // Luồng song song: topic của phiếu trong nhóm Lark, tag người phụ trách bước mới
    const groupPost = cfg.larkChatId
      ? await this.postToGroup(
          cfg.larkChatId,
          ticket.id,
          cardTicket,
          ownerUsers,
          (mentions, hasTopic) =>
            buildGroupReply(kind, {
              link: `${this.base()}${path}`,
              mentions,
              resubmit: kind === 'TO_KTT' && hasTopic,
              reason: ctx.reason,
              decidedByName: ctx.decidedByName,
              decidedByRole: ctx.decidedByRole,
              ended: ctx.ended,
              toStage: ctx.toStage,
            }),
        )
      : null;

    await this.prisma.priceChangeEvent.create({
      data: {
        ticketId: ticket.id,
        type: PC_EVENT.NOTIFY,
        content: built.title,
        data: {
          kind,
          recipients: deliveries,
          // Lý do không nhắn riêng — lịch sử phiếu phân biệt với "chưa cấu hình nhóm duyệt"
          skippedActor: ownerUsers
            .filter((u) => u.id === ctx.actorId)
            .map((u) => u.name),
          ...(groupPost ? { group: groupPost } : {}),
        } as any,
      },
    });
  }

  /**
   * Topic của phiếu trong nhóm (tin mở đầu lưu ở `data.group` của sự kiện NOTIFY trước),
   * rồi gửi trả lời tag người phụ trách — bố cục & cách gửi chung: lark-sync/lark-topic.ts.
   */
  private async postToGroup(
    chatId: string,
    ticketId: number,
    t: CardTicket,
    users: NotifyUser[],
    replyOf: (mentions: TopicMention[], hasTopic: boolean) => TopicPost,
  ): Promise<TopicDelivery> {
    const events = await this.prisma.priceChangeEvent.findMany({
      where: {
        ticketId,
        type: { in: [PC_EVENT.NOTIFY, PC_EVENT.REVIEW_REQUESTED] },
      },
      orderBy: { createdAt: 'desc' },
      select: { data: true },
    });
    const existingRootId = pickTopicRoot(events, chatId);
    return postToTopic(this.larkClient, {
      chatId,
      existingRootId,
      rootCard: buildGroupRootCard(t, `${this.base()}${pcTicketPath(t.code)}`),
      replyPost: replyOf(
        users.map((u) => ({ name: u.name, openId: u.larkUserId })),
        !!existingRootId,
      ),
      mentioned: users.map((u) => u.name),
      onRootBroken: (rootId, err) =>
        this.logger.warn(
          `Topic ${rootId} của phiếu #${ticketId} không dùng được (${err.message}) → tạo topic mới`,
        ),
    });
  }

  /**
   * Nhắc xem lại: tin riêng cho người được tag + trả lời trong chủ đề của phiếu, nguyên văn
   * nội dung người gửi soạn. Lưu lịch sử trước, lỗi gửi Lark không làm mất nội dung.
   */
  async requestReview(
    ticketId: number,
    content: string,
    people: NotifyUser[],
    author: { id: number; name: string },
  ) {
    const ticket = (await this.prisma.priceChangeTicket.findUnique({
      where: { id: ticketId },
      include: { items: { orderBy: { sort: 'asc' } } },
    }))!;
    const cfg = await this.pcConfig.get();
    const role = STAGE_LABELS[ticket.stage as PcStage];
    const path = pcTicketPath(ticket.code);
    const link = `${this.base()}${path}`;
    const event = await this.prisma.priceChangeEvent.create({
      data: {
        ticketId,
        type: PC_EVENT.REVIEW_REQUESTED,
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
          `**Mã phiếu:** ${ticket.code} (thay đổi giá)`,
          `**Số sản phẩm:** ${ticket.items.length}`,
          `**Đang ở bước:** ${role}`,
        ],
        authorName: author.name,
        content,
        summary: `${ticket.code} — ${ticket.items.length} sản phẩm`,
        link,
      }),
      { link: path, dedupeKey: `pc_REVIEW_${event.id}` },
    );
    const group = cfg.larkChatId
      ? await this.postToGroup(
          cfg.larkChatId,
          ticketId,
          toCardTicket(ticket),
          people,
          (mentions) =>
            buildReviewReply({
              authorName: author.name,
              authorRole: role,
              content,
              mentions,
              link,
            }),
        )
      : null;
    await this.prisma.priceChangeEvent.update({
      where: { id: event.id },
      data: { data: { recipients, ...(group ? { group } : {}) } as any },
    });
    const sent = recipients.filter((r) => r.status === 'SENT').length;
    return {
      sent,
      failed: recipients.length - sent,
      groupError: group?.error ?? null,
    };
  }

  /**
   * Áp dụng xong: báo người đề xuất, rồi giá vốn, rồi giá Shopee — lần lượt, để các tin vào
   * cùng một chủ đề của phiếu và đúng thứ tự. Không chờ kết quả — như send().
   */
  sendApplied(
    ticketId: number,
    ctx: PcNotifyContext,
    applied: AppliedRow[],
  ): void {
    const logError = (what: string) => (err: Error) =>
      this.logger.error(
        `Gửi thông báo ${what} phiếu #${ticketId} lỗi: ${err?.message}`,
      );
    void this.notify('APPLIED', ticketId, ctx)
      .catch(logError('APPLIED'))
      .then(() => this.notifyPriceChanged('COST', ticketId, applied))
      .catch(logError('giá vốn'))
      .then(() => this.notifyPriceChanged('SHOPEE', ticketId, applied))
      .catch(logError('giá Shopee'));
  }

  /**
   * Giá vốn / giá Shopee đã đổi trên POS → báo người được chọn ở Cấu hình duyệt: tin Lark
   * riêng + trong app, và tag họ trong chủ đề của phiếu ở nhóm Lark. Chỉ để biết: không nút,
   * không link; gửi đủ kể cả người vừa áp dụng.
   */
  async notifyPriceChanged(
    kind: PcPriceNotice,
    ticketId: number,
    applied: AppliedRow[],
  ) {
    const changed =
      kind === 'COST' ? costChangeRows(applied) : shopeeTeamRows(applied);
    if (!changed.length) return;
    const cfg = await this.pcConfig.get();
    const userIds =
      kind === 'COST' ? cfg.costNotifyUserIds : cfg.shopeeNotifyUserIds;
    if (!userIds.length) return;
    const rows =
      kind === 'COST' ? changed : await this.withShopeePrice(changed);
    const ticket = await this.prisma.priceChangeTicket.findUnique({
      where: { id: ticketId },
      include: { items: { orderBy: { sort: 'asc' } } },
    });
    if (!ticket) return;
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds }, isActive: true },
      select: { id: true, name: true, larkUserId: true },
    });
    const built = buildPriceNoticeCard(kind, ticket, rows);
    const recipients = await this.deliver(users, built, {
      link: null,
      dedupeKey: `pc_${kind}_CHANGED_${ticketId}`,
    });
    const group = cfg.larkChatId
      ? await this.postToGroup(
          cfg.larkChatId,
          ticketId,
          toCardTicket(ticket),
          users,
          (mentions) => buildPriceNoticeReply(kind, ticket, rows, mentions),
        )
      : null;
    await this.prisma.priceChangeEvent.create({
      data: {
        ticketId,
        type: PC_EVENT.NOTIFY,
        content: built.title,
        data: {
          kind: `${kind}_CHANGED`,
          recipients,
          skippedActor: [],
          ...(group ? { group } : {}),
        } as any,
      },
    });
  }

  /**
   * Tin nhóm Shopee: ghi rõ "Giá vốn <chi nhánh>", và sản phẩm nào không đổi giá Shopee thì
   * kèm giá Shopee hiện tại (bảng giá có chữ "Shopee") để tham khảo.
   */
  private async withShopeePrice(rows: AppliedRow[]): Promise<PriceNoticeRow[]> {
    const missing = rows
      .filter((r) => !hasShopeeChange(r))
      .map((r) => r.productId);
    const books = missing.length
      ? (
          await this.prisma.priceBook.findMany({
            where: { isActive: true },
            select: { id: true, name: true },
            orderBy: { id: 'asc' },
          })
        ).filter((b) => isShopeePriceBook(b.name))
      : [];
    const details = books.length
      ? await this.prisma.priceBookDetail.findMany({
          where: {
            priceBookId: { in: books.map((b) => b.id) },
            productId: { in: missing },
            isActive: true,
          },
          select: { priceBookId: true, productId: true, price: true },
        })
      : [];
    const priceOf = (bookId: number, productId: number) => {
      const d = details.find(
        (x) => x.priceBookId === bookId && x.productId === productId,
      );
      return d ? Number(d.price) : null;
    };
    return rows.map((r) => ({
      code: r.code,
      name: r.name,
      changes: [
        ...r.changes.map((c) =>
          c.kind === 'COST'
            ? { ...c, targetName: `Giá vốn ${c.targetName}` }
            : c,
        ),
        ...(missing.includes(r.productId)
          ? books.map((b) => {
              const price = priceOf(b.id, r.productId);
              return {
                targetName: b.name,
                before: price,
                after: price,
                unchanged: true,
              };
            })
          : []),
      ],
    }));
  }

  /** Nhắc việc hằng ngày của 1 bước: 1 tin tổng hợp tới người trong nhóm (tin riêng + trong app). */
  async sendReminder(
    stage: PcStage,
    userIds: number[],
    items: ReminderItem[],
    dateKey: string,
  ): Promise<Delivery[]> {
    const ids = [...new Set(userIds)];
    if (!items.length || !ids.length) return [];
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids }, isActive: true },
      select: { id: true, name: true, larkUserId: true },
    });
    const listPath = `${FRONTEND_PATH}?stage=${stage}`;
    const built = buildReminderCard(
      STAGE_LABELS[stage],
      items,
      `${this.base()}${listPath}`,
      users.map((u) => u.name),
    );
    return this.deliver(users, built, {
      link: listPath,
      dedupeKey: `pc_reminder_${stage}_${dateKey}`,
    });
  }

  private async deliver(
    users: NotifyUser[],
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
        const res = await this.sendLark(u.larkUserId, built.card);
        return { userId: u.id, name: u.name, ...res };
      }),
    );
  }

  private async sendLark(
    openId: string,
    card: Record<string, unknown>,
  ): Promise<{ status: DeliveryStatus; error?: string }> {
    if (!this.larkClient)
      return { status: 'ERROR', error: 'Chưa cấu hình Lark' };
    try {
      const response = await this.larkClient.im.message.create({
        params: { receive_id_type: 'open_id' },
        data: {
          receive_id: openId,
          msg_type: 'interactive',
          content: JSON.stringify(card),
        },
      });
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
