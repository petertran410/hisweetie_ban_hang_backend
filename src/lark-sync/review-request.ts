import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import type { PrismaService } from '../prisma/prisma.service';
import {
  TopicMention,
  TopicPost,
  actorText,
  buildTopicReplyPost,
} from './lark-topic';

/**
 * "Nhắc xem lại": người đang xử lý bước soạn nội dung và tag người cần xem lại dữ liệu.
 * Gửi tin riêng cho từng người và trả lời trong chủ đề của phiếu ở nhóm Lark.
 * Dùng chung cho Bảng giá SP mới và Thay đổi giá. Phiếu KHÔNG đổi bước.
 */
export const REVIEW_EVENT = 'REVIEW_REQUESTED';
export const REVIEW_TITLE = 'Đề nghị xem lại dữ liệu phiếu';
const MAX_MENTIONS = 10;

export class ReviewRequestDto {
  @IsString()
  @IsNotEmpty({ message: 'Vui lòng nhập nội dung cần xem lại' })
  @MaxLength(2000)
  content: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'Vui lòng chọn người xem lại' })
  @ArrayMaxSize(MAX_MENTIONS, {
    message: `Chỉ tag tối đa ${MAX_MENTIONS} người mỗi lần`,
  })
  @IsInt({ each: true })
  @Min(1, { each: true })
  mentionUserIds: number[];
}

export interface ReviewCandidate {
  id: number;
  name: string;
  larkUserId: string | null;
  /** null = tag được. */
  blockedReason: string | null;
}

/** Người đang hoạt động, kèm lý do chưa tag được (không xem được phiếu / chưa gắn Lark). */
export async function reviewCandidates(
  prisma: PrismaService,
  viewPermission: string,
  ids?: number[],
): Promise<ReviewCandidate[]> {
  const permission = { name: viewPermission };
  const role = {
    select: {
      name: true,
      rolePermissions: { where: { permission }, select: { roleId: true } },
      roleBranchPermissions: {
        where: { permission },
        select: { roleId: true },
      },
    },
  };
  const users = await prisma.user.findMany({
    where: { isActive: true, ...(ids ? { id: { in: ids } } : {}) },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      larkUserId: true,
      userRoles: { select: { role } },
      userBranchRoles: { select: { role } },
      userPermissions: { where: { permission }, select: { type: true } },
      branchPermissions: {
        where: { permission, granted: true },
        select: { userId: true },
      },
    },
  });
  return users.map((u) => {
    const roles = [...u.userRoles, ...u.userBranchRoles].map((r) => r.role);
    const superAdmin = roles.some((r) => r.name === 'Super Admin');
    const granted =
      roles.some(
        (r) => r.rolePermissions.length || r.roleBranchPermissions.length,
      ) ||
      u.branchPermissions.length > 0 ||
      u.userPermissions.some((p) => p.type === 'grant');
    const denied = u.userPermissions.some((p) => p.type === 'deny');
    const canView = superAdmin || (granted && !denied);
    return {
      id: u.id,
      name: u.name,
      larkUserId: u.larkUserId,
      blockedReason: !canView
        ? 'Thiếu quyền xem trang này'
        : !u.larkUserId
          ? 'Chưa gắn Lark'
          : null,
    };
  });
}

/** Tin riêng. Nội dung người gửi soạn đặt trong khối chữ thường (không bị hiểu thành định dạng / tag). */
export function buildReviewCard(opts: {
  /** Các dòng đầu tin ("**Mã phiếu:** …"). */
  head: string[];
  authorName: string;
  content: string;
  /** "Mã phiếu — tên" cho thông báo trong app. */
  summary: string;
  link: string;
}) {
  return {
    title: REVIEW_TITLE,
    body: `${opts.summary}. ${opts.authorName}: ${opts.content}`,
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: REVIEW_TITLE },
        template: 'orange',
      },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: [
              ...opts.head,
              `**${opts.authorName}** nhờ bạn xem lại:`,
            ].join('\n'),
          },
        },
        { tag: 'div', text: { tag: 'plain_text', content: opts.content } },
        {
          tag: 'action',
          actions: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: 'Mở phiếu để xem lại' },
              type: 'primary',
              url: opts.link,
            },
          ],
        },
      ],
    } as Record<string, unknown>,
  };
}

/** Tin trong chủ đề của phiếu: tag người xem lại + nguyên văn nội dung. */
export function buildReviewReply(opts: {
  authorName: string;
  authorRole: string;
  content: string;
  mentions: TopicMention[];
  link: string;
}): TopicPost {
  return buildTopicReplyPost({
    title: REVIEW_TITLE,
    mentions: opts.mentions,
    lines: [
      `${actorText(opts.authorName, opts.authorRole)} nhờ xem lại:`,
      ...opts.content.split('\n'),
    ],
    link: { label: 'Xem phiếu', url: opts.link },
  });
}
