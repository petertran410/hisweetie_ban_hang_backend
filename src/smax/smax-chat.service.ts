import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { existsSync } from 'fs';
import { copyFile, mkdir, stat, writeFile } from 'fs/promises';
import { randomBytes } from 'crypto';
import { join } from 'path';
import type { Prisma } from '@prisma/client';
import {
  DELIVERY_BOOKING_CODE,
  DELIVERY_RECALL_CODE,
  DELIVERY_RECALL_WINDOW_MS,
  bookingMeta,
} from '../common/delivery-booking-status.util';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { UploadService } from '../upload/upload.service';
import { assertAllowedExtension } from '../upload/upload-paths.util';
import { matchPublicationPdfRequest } from '../upload/publication-pdf-title';
import { LarkUserDirectoryService } from '../lark-sync/services/lark-user-directory.service';
import { LeadLinkService } from '../leads/lead-link/lead-link.service';
import { repairUploadedFilename } from '../common/uploaded-filename.util';
import { normalizeVnPhone } from '../common/phone.util';
import {
  isAckOnly,
  isCommunityGroup,
  isStaffName,
  looksUpset,
  WAIT_ALERT_MINUTES,
  WAIT_LOOKBACK_DAYS,
  workingMinutes,
} from './wait-alerts';

/** Audit: nhân viên bỏ qua cảnh báo "Cần trả lời gấp" (metadata.since = tin khách đã bỏ qua). */
const AUDIT_WAIT_SKIP = 'SMAX_WAIT_SKIP';
/**
 * "Bỏ qua" ghi mốc tin khách đang chờ (`since`). POS lấy mốc từ Smax, app Olaz từ Zalo → có thể lệch vài giây;
 * cùng 1 tin nếu lệch ≤ 60 giây. Khách nhắn tin mới (mốc sau hơn) thì cảnh báo hiện lại.
 */
const sameWaitSince = (a?: string | null, b?: string | null) => {
  const x = a ? new Date(a).getTime() : NaN;
  const y = b ? new Date(b).getTime() : NaN;
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 60_000;
};
import {
  GROUP_SCAN_LIMIT,
  SmaxApiService,
  SmaxGroupThread,
  SmaxPage,
  SmaxRawMessage,
  SmaxRecentThread,
  ThreadMessagePart,
  ZalowebContent,
} from './smax-api.service';
import { SmaxArchiveService } from './smax-archive.service';
import { MessageIntelQueryService } from '../message-intel/message-intel-query.service';

/** Người dùng đang gọi (rút gọn từ req.user). */
export interface ChatActor {
  id: number;
  name: string;
  canViewOtherStaffData?: boolean;
  canViewDebt: boolean;
  canViewPackingSlips?: boolean;
  canViewLeads?: boolean;
  leadsOwnOnly?: boolean;
}

export interface ChatMessage {
  id: string;
  text: string;
  type: string;
  fromMe: boolean;
  // pid người gửi ("zlw" + uid) — client tra tên/avatar trong `senders`
  senderPid: string | null;
  senderName: string | null;
  attachments: { url: string; thumbnail: string | null; title: string; type: string }[];
  // Mã album Zalo (group_layout_id) — client gom các tin cùng mã thành 1 album
  albumId: string | null;
  // Tin sticker Zalo
  stickerId: string | null;
  // Tin sticker Facebook: URL ảnh sticker
  stickerImage: string | null;
  // Tin trả lời: trích tin gốc (pid để cuộn tới tin gốc)
  quote: { pid: string | null; text: string; senderName: string | null } | null;
  // Cảm xúc gộp theo icon; mine = kênh (tài khoản Zalo của mình) đã thả icon này
  reactions: { icon: string; count: number; mine: boolean; users: { name: string | null; avatar: string | null }[] }[];
  // Tin đã thu hồi (kênh hoặc khách thu hồi) — vẫn giữ nội dung để nhân viên xem
  recalled: boolean;
  createdAt: string;
}

/** Gộp cảm xúc Smax (theo người) thành theo icon, giữ thứ tự xuất hiện. */
function groupReactions(
  raw: NonNullable<SmaxRawMessage['zaloweb']>['customer_reactions'],
  pagePid: string,
  avatars: Record<string, string> = {},
): ChatMessage['reactions'] {
  const byIcon = new Map<string, ChatMessage['reactions'][number]>();
  for (const r of raw ?? []) {
    for (const i of r.icons ?? []) {
      if (!i.name) continue;
      const g = byIcon.get(i.name) ?? { icon: i.name, count: 0, mine: false, users: [] };
      g.count += Math.max(1, Number(i.number) || 1);
      if (r.customer_pid === pagePid) g.mine = true;
      const avatar = (r.customer_pid && avatars[r.customer_pid]) || r.customer_picture || null;
      g.users.push({ name: r.customer_name ?? null, avatar });
      byIcon.set(i.name, g);
    }
  }
  return [...byIcon.values()];
}

// Cảm xúc Zalo theo app Smax; NONE = thu hồi cảm xúc của mình
const REACTIONS = ['NONE', 'LIKE', 'HEART', 'HAHA', 'WOW', 'CRY', 'ANGRY'];

const SEND_LIMIT_PER_MINUTE = 20;
const GROUP_INDEX_TTL_MS = 10 * 60_000;
const RECENT_TTL_MS = 10_000;
// Tên gợi nhớ Zalo theo kênh (Smax đồng bộ từ app Zalo) — đổi trên Zalo sẽ hiện sau tối đa 1 phút
const ALIAS_TTL_MS = 60_000;
const THREAD_NAME_MAX = 100;
// So khớp tên không phân biệt hoa thường / dấu tiếng Việt
const foldVi = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();
// Mã khách POS trong tên nhóm Zalo, vd "… DIỆP TRÀ KH005844", "KH241166031.1"
const CUSTOMER_CODE_IN_NAME = /\bKH\d{3,}(?:\.\d+)?\b/gi;
/** Audit hội thoại đã tự gắn khách POS (mỗi hội thoại 1 lần). */
const AUTO_LINK_AUDIT = 'SMAX_AUTO_LINK';
/** Thương hiệu ghép đầu / cuối tên hội thoại: "Diệp Trà - …", "… - Diệp Trà" (cả "Diep Tra"). */
const BRAND_IN_NAME = /^di[eệ]p tr[aà] ?- ?| ?- ?di[eệ]p tr[aà]$/iu;
/** Nhãn Sale cuối tên khách POS: "(Sale 4)", "(Sale 2 - A2)" — tên nhóm Zalo thường không có. */
const SALE_TAG = /\s*\(\s*sale\s*\d+[^)]*\)$/i;
const normName = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
/** Mã khách bỏ hậu tố ".1" / ".01": KH002453 và KH002453.1 là cặp A1/A2 của cùng khách. */
const baseCustomerCode = (code: string | null) => code?.trim().replace(/\.\d+$/, '').toUpperCase() || null;
/** Từ chung chung không dùng để đối chiếu tên nhóm với tên khách (thương hiệu, xưng hô, khu vực, nhãn Sale). */
const GENERIC_NAME_WORDS = new Set(
  'diep tra lermao gau dt sale ms mr chi anh em hcm hn ha noi quan tp cn nhom bo cua hang chuoi va setup ko vat nl x'.split(' '),
);
const nameWords = (s: string) =>
  new Set(
    foldVi(s)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2 && !/^\d+$/.test(w) && !GENERIC_NAME_WORDS.has(w)),
  );
// SĐT VN khách gõ trong tin (vd "0365692400", "+84 912 345 678", "091.234.5678")
const PHONE_IN_TEXT = /(?:\+?84|0)(?:[\s.-]?\d){9}(?!\d)/g;
const MEDIA_SUBFOLDER = 'smax-chat';
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v']);
const FILE_MIMES = new Set([
  'image/gif',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
  'application/zip',
  'application/x-zip-compressed',
  'application/x-rar-compressed',
]);

// Chỉ nhận ảnh VietQR do getPaymentInfo tạo (img.vietqr.io)
const VIETQR_URL = /^https:\/\/img\.vietqr\.io\/image\/[\w%.-]+-compact1\.png(\?[\w%=&.+-]*)?$/;

export type AttachmentKind = 'image' | 'video' | 'file';

/** Nội dung 1 lượt gửi (chữ + tệp + ảnh QR/sản phẩm + sticker). */
export interface SendContent {
  text?: string;
  attachments?: ChatAttachmentInput[];
  // Ảnh VietQR (getPaymentInfo) — URL công khai của vietqr.io, Smax tự tải
  qrImageUrl?: string;
  // Ảnh sản phẩm (product_images.id) — URL tra trong DB, không nhận URL từ client
  productImageIds?: number[];
  // Ảnh Báo đơn giao hàng (packing_slip_images.id) — cần quyền xem Báo đơn
  packingSlipImageIds?: number[];
  // Gửi ảnh trước chữ (Báo đơn 1 ảnh: ảnh rồi mới tới nội dung, như mẫu báo đơn)
  imagesFirst?: boolean;
  // Sticker Zalo — gửi thành 1 tin riêng (sau cùng)
  stickerId?: string;
  // Trả lời tin (pid); chỉ áp cho phần chữ
  replyToPid?: string;
  // Tag thành viên nhóm Zalo cá nhân: "@Tên" tại pos (len gồm "@") trong text gốc
  mentions?: { uid: string; pos: number; len: number }[];
  // Chuyển tiếp ảnh/tệp đã có trên máy chủ Zalo (chỉ nhận host Zalo)
  forwardMedia?: { url: string; kind: 'image' | 'file' }[];
  // Messenger: gửi với thẻ HUMAN_AGENT → lấy lại quyền trả lời từ Meta Business AI (như "Tự phản hồi" trên Smax)
  humanAgent?: boolean;
  confirmed?: boolean;
}

// Thư viện Smax (https://smax.ai/bizs/<biz>/storages): CDN có chữ ký, chỉ lấy tệp trong thư mục của biz
const SMAX_LIBRARY_URL = /^https:\/\/cdn(-[a-z]+)?\.smax\.in\/[\w-]+\/smaxai\/bizs\/[a-f0-9]{24}\//;
export const isSmaxLibraryUrl = (url: string) => SMAX_LIBRARY_URL.test(url || '');

/**
 * mentionInfo cho Zalo (Smax chuyển nguyên): vị trí tính trên text đã trim như tin gửi đi;
 * bỏ tag lệch (không bắt đầu bằng "@", vượt độ dài, chồng nhau). Không còn tag → undefined.
 */
export function mentionInfoFor(
  rawText: string,
  mentions: { uid: string; pos: number; len: number }[] = [],
): string | undefined {
  const text = rawText.trim();
  const shift = rawText.length - rawText.trimStart().length;
  const out: { pos: number; uid: string; len: number; type: 0 }[] = [];
  for (const m of [...mentions].sort((a, b) => a.pos - b.pos)) {
    const pos = m.pos - shift;
    const last = out[out.length - 1];
    if (pos < 0 || pos + m.len > text.length || text[pos] !== '@') continue;
    if (last && pos < last.pos + last.len) continue;
    out.push({ pos, uid: m.uid, len: m.len, type: 0 });
  }
  return out.length ? JSON.stringify(out) : undefined;
}
const LIBRARY_PAGE = 30;
// PDF công bố sản phẩm: tên lưu "<thời điểm>-<16 hex>.pdf" trong thư mục này
const PUBLICATION_DIR = 'products/cong-bo';
/** Tên file đang lưu của PDF công bố; không phải PDF công bố trên POS → null. */
const publicationFile = (url: string) => {
  const at = url.indexOf('/uploads/');
  return at < 0 ? null : matchPublicationPdfRequest('GET', url.slice(at));
};
// id Mongo của Smax (tệp / album Thư viện)
const SMAX_ID = /^[a-f0-9]{24}$/;
// Máy chủ ảnh/tệp/sticker của Zalo — cho phép chuyển tiếp & tải qua backend
const ZALO_MEDIA_HOST = /^https:\/\/([\w-]+\.)*(zdn\.vn|zadn\.vn|zalo\.me|dlfl\.vn|dlmd\.me)\//;
export const isZaloMediaUrl = (url: string) => ZALO_MEDIA_HOST.test(url || '');
// Ảnh QR VietQR trong mẫu in (chụp bản in hoá đơn/đặt hàng gửi vào chat — host không cho CORS)
const VIETQR_IMAGE_HOST = /^https:\/\/img\.vietqr\.io\//;
export const isProxyableMediaUrl = (url: string) => isZaloMediaUrl(url) || VIETQR_IMAGE_HOST.test(url || '');
export interface ChatAttachmentInput {
  // Đường dẫn trong /uploads do uploadAttachments trả về, vd "smax-chat/123-ab.jpg"
  path: string;
  kind: AttachmentKind;
  name: string;
}
// Kênh Zalo cá nhân: tid / pid hội thoại = "zlw" + ID Zalo (đã kiểm chứng 26/10).
const ZALOWEB_PREFIX = 'zlw';

export type BookingEntity = 'invoices' | 'consignments' | 'orders';
/** 1 chứng từ của tin đặt xe (nhật ký ghi theo entityType). */
export interface BookingDoc {
  id: number;
  code: string;
  entityType: BookingEntity;
}
const DOC_LABEL: Record<BookingEntity, string> = {
  invoices: 'hóa đơn',
  consignments: 'phiếu ký gửi',
  orders: 'đơn đặt hàng',
};

/** 1 tin đặt xe: hóa đơn + phiếu ký gửi (gộp được), hoặc đơn đặt hàng (đi riêng). */
interface DeliveryBookingInput {
  invoiceId?: number;
  invoiceIds?: number[];
  consignmentIds?: number[];
  orderId?: number;
  orderIds?: number[];
  text: string;
  confirmed?: boolean;
}

/** Mã các chứng từ gộp trong 1 tin đặt xe (theo thứ tự người nhận). */
const bookingCodes = (metadata: Prisma.JsonValue): string[] => {
  const meta = bookingMeta(metadata);
  const codes = meta.codes ?? meta.invoiceCodes ?? meta.orderCodes;
  return Array.isArray(codes) ? codes.filter((c): c is string => typeof c === 'string') : [];
};

const normalizeMessageText = (text: string) => text.replace(/\r\n?/g, '\n').trim();

/** pid tin vừa gửi nếu Smax trả kèm (dạng "zlw" + số); không có → tìm lại khi cần. */
const sentMessagePid = (res: unknown): string | null => {
  const body = res as { pid?: unknown; data?: { pid?: unknown } } | null;
  const pid = body?.pid ?? body?.data?.pid;
  return typeof pid === 'string' && /^zlw\d{3,25}$/.test(pid) ? pid : null;
};
// tid mọi kênh: tiền tố nền tảng + id (zlw…, zl…, fb…, ig…, sp…, ttw…, ctm…)
const THREAD_TID = /^[a-z]{2,4}[A-Za-z0-9_-]{3,64}$/;

/**
 * ID hội thoại của khách lưu ở customer_zalo_contacts.zalo_id:
 * - Zalo cá nhân / nhóm Zalo: số Zalo (tid = "zlw" + số) + page_pid = tài khoản Zalo (kênh) thấy số đó.
 *   Cùng 1 người / 1 nhóm, mỗi tài khoản Zalo thấy 1 số khác (kiểm chứng 05/12/2026: 21/21 khách khác
 *   số giữa 2 kênh) → số chỉ đúng trên kênh của nó. page_pid null = ID cũ chưa rõ kênh, dùng như trước.
 * - Kênh khác (Zalo OA, Facebook, Instagram, Tiktok, Shopee, Website): tid đầy đủ có tiền tố chữ
 *   (vd "fb2870…") + page_pid, vì ID khách của các nền tảng này riêng theo từng trang.
 */
const isZaloContact = (c: { zaloId: string }) => /^\d+$/.test(c.zaloId);
/** Số Zalo đã lưu dùng được trên kênh Zalo cá nhân này: đúng kênh, hoặc ID cũ chưa rõ kênh. */
const onZaloPage = (c: { pagePid?: string | null }, pagePid: string) => !c.pagePid || c.pagePid === pagePid;
const contactTid = (c: { zaloId: string }) => (isZaloContact(c) ? `${ZALOWEB_PREFIX}${c.zaloId}` : c.zaloId);
/** Mã chung Zalo (globalId) của người / nhóm: giống nhau trên mọi tài khoản Zalo (khác zaloId). */
const GLOBAL_ID = /^[A-Za-z0-9]{16,64}$/;
const cleanGlobalId = (g?: string | null) => (g && GLOBAL_ID.test(g) ? g : null);

/**
 * Liên kết khách của 1 hội thoại: ID đã lưu trên đúng kênh (Zalo cá nhân: cả ID cũ chưa rõ kênh), rồi liên kết gắn
 * từ tài khoản Zalo khác có cùng mã chung (globalId, cùng loại người / nhóm) — vd nhóm gắn trên Zalo A hiện cả trên
 * Zalo B cũng trong nhóm. Khách đã có liên kết của chính kênh thì không lặp.
 */
export const contactsForThread = <
  C extends { kind: string; zaloId: string; pagePid: string | null; globalId?: string | null; customer: { id: number } },
>(
  contacts: C[],
  t: { zaloId: string; pagePid: string; zaloweb: boolean; isGroup: boolean; globalId?: string | null },
): C[] => {
  const own = contacts.filter(
    (c) => c.zaloId === t.zaloId && (t.zaloweb ? onZaloPage(c, t.pagePid) : c.pagePid === t.pagePid),
  );
  const gid = t.zaloweb ? cleanGlobalId(t.globalId) : null;
  if (!gid) return own;
  const kind = t.isGroup ? 'group' : 'user';
  const seen = new Set(own.map((c) => c.customer.id));
  const shared = contacts.filter((c) => {
    if (c.globalId !== gid || c.kind !== kind || !isZaloContact(c) || own.includes(c) || seen.has(c.customer.id)) {
      return false;
    }
    seen.add(c.customer.id);
    return true;
  });
  return [...own, ...shared];
};

/** 1 bước gửi (dạng zaloweb-messages) → các phần tin gửi vào thread của kênh khác. */
const threadParts = (c: ZalowebContent): ThreadMessagePart[] => [
  ...(c.message ? [{ message: c.message }] : []),
  ...(c.images ?? []).map((picture) => ({ picture })),
  ...(c.file ? [{ file: c.file }] : []),
];

// Người gửi đặt xe theo chi nhánh hóa đơn: nhân sự phòng ban Lark tương ứng + người thêm
// (theo tên POS); chi nhánh khác → mọi nhân sự.
const DELIVERY_SENDER_SCOPES: Record<string, { departments: string[]; users?: string[] }> = {
  'Kho Hà Nội': { departments: ['Kho Hà Nội'], users: ['Nguyễn Huyền Trang'] },
  'Kho Sài Gòn': { departments: ['Kho Sài Gòn'] },
};

/**
 * Sidebar chat Zalo trên POS: chat bằng kênh Zalo đã liên kết với CHÍNH người
 * dùng đang gọi (/cai-dat/smax) — không phụ thuộc Sale PIC.
 */
@Injectable()
export class SmaxChatService {
  private readonly logger = new Logger(SmaxChatService.name);
  private readonly sendLog = new Map<number, number[]>();
  // Chỉ mục nhóm theo kênh (quét Smax ~15s) — dùng chung giữa các khách
  private readonly recentCache = new Map<string, { at: number; threads: Promise<SmaxRecentThread[]> }>();
  /** Khách có nhãn Sale cuối tên, theo tên bỏ nhãn (tự gắn hội thoại) — làm mới 10 phút/lần. */
  private salelessCache?: {
    at: number;
    map: Promise<Map<string, { id: number; code: string | null; name: string }[]>>;
  };
  // Nhóm Zalo: Smax coi tin của nhân viên ở kênh khác trong nhóm là "của khách" → kiểm người gửi tin cuối
  // (chạy nền, cache theo thời điểm tin cuối; null = đang kiểm)
  private readonly groupLastSender = new Map<string, { at: string; fromCustomer: boolean | null }>();
  private readonly aliasCache = new Map<string, { at: number; map: Promise<Map<string, string>> }>();
  private readonly groupIndex = new Map<
    string,
    { at: number; groups: Promise<SmaxGroupThread[]> }
  >();
  // Avatar bạn bè theo kênh (tải ngầm, dùng cho người thả cảm xúc)
  private readonly friendAvatars = new Map<
    string,
    { at: number; map: Record<string, string>; loading: boolean }
  >();
  private readonly confirmBeforeSend: boolean;
  // Đặt xe giao hàng: kênh + nhóm Zalo cố định (mặc định kênh "Diệp Trà Cs", nhóm "Book hộ xe")
  private readonly deliveryBooking: { pagePid: string; tid: string };
  // Domain công khai Smax tải được file đính kèm (localhost thì Smax không tới được)
  private readonly mediaPublicUrl: string | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly smaxApi: SmaxApiService,
    private readonly auditLogs: AuditLogsService,
    private readonly uploads: UploadService,
    config: ConfigService,
    private readonly larkDirectory: LarkUserDirectoryService,
    private readonly leadLink?: LeadLinkService,
    private readonly archive?: SmaxArchiveService,
    private readonly intelQuery?: MessageIntelQueryService,
  ) {
    const base = config.get<string>('SMAX_MEDIA_PUBLIC_URL')?.trim().replace(/\/+$/, '');
    this.mediaPublicUrl = base && /^https:\/\//.test(base) ? base : null;
    const flag = config.get<string>('SMAX_CHAT_CONFIRM_SEND');
    this.confirmBeforeSend =
      flag !== undefined
        ? flag === 'true'
        : config.get<string>('NODE_ENV') !== 'production';
    this.deliveryBooking = {
      pagePid: config.get<string>('SMAX_DELIVERY_PAGE_PID')?.trim() || 'zlw693698651694262958',
      tid: config.get<string>('SMAX_DELIVERY_GROUP_TID')?.trim() || 'zlw612515329498631054',
    };
  }

  /** Tải ảnh/tệp Zalo (hoặc ảnh QR VietQR) qua backend (trình duyệt bị CORS + chặn hotlink). */
  async fetchZaloMedia(url: string) {
    if (!isProxyableMediaUrl(url)) throw new BadRequestException('Chỉ tải được ảnh/tệp trên máy chủ Zalo');
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok || !res.body) throw new NotFoundException('Không tải được tệp từ Zalo');
    return {
      body: Buffer.from(await res.arrayBuffer()),
      contentType: res.headers.get('content-type') || 'application/octet-stream',
    };
  }

  /**
   * Gửi tin trả lời qua thread. Smax có lúc báo 5xx dù tin đã tới Zalo → kiểm tra lại
   * tin mới nhất, thấy tin vừa gửi thì coi là thành công (tránh người dùng thử lại gửi trùng).
   */
  private async sendReply(pagePid: string, tid: string, replyToPid: string, message: string) {
    const startedAt = Date.now();
    try {
      await this.smaxApi.sendThreadMessage(pagePid, tid, { replyToPid, messages: [{ message }] });
    } catch (e) {
      if (!(e instanceof BadGatewayException)) throw e;
      const latest: SmaxRawMessage[] = await this.smaxApi.getMessages(pagePid, tid).catch(() => []);
      const delivered = latest.some(
        (m) =>
          m.sender_pid === pagePid &&
          (m.message ?? '').trim() === message.trim() &&
          new Date(m.created_at).getTime() >= startedAt - 5_000,
      );
      if (!delivered) throw e;
    }
  }

  /** Kênh Zalo của người dùng, kèm tình trạng trên Smax. */
  async myChannels(userId: number) {
    const links = await this.prisma.smaxChannelUser.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
    if (!links.length) return [];
    const pages = await this.smaxApi.listPages();
    const byPid = new Map(pages.map((p) => [p.pid, p]));
    return links.map((l) => {
      const page = byPid.get(l.pagePid);
      return {
        pagePid: l.pagePid,
        name: page?.name ?? l.pageName,
        avatar: page?.picture ?? null,
        platform: page?.platform ?? l.platform,
        connectionError: page?.connectionError ?? null,
        missing: !page,
      };
    });
  }

  async getContext(customerId: number, actor: ChatActor) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: {
        id: true,
        code: true,
        name: true,
        contactNumber: true,
        phone: true,
        totalDebt: true,
        debtPolicy: { select: { salePicId: true } },
        zaloContacts: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!customer) throw new NotFoundException('Khách hàng không tồn tại');

    const salePicId = customer.debtPolicy?.salePicId ?? null;
    const ownOnly = actor.canViewOtherStaffData === false;
    const zaloContacts = customer.zaloContacts.filter(isZaloContact);
    const otherContacts = customer.zaloContacts.filter((c) => !isZaloContact(c));
    // 1 hội thoại (Zalo cá nhân, nhóm, kênh khác) gắn được nhiều khách → lấy khách khác cùng gắn
    const sharedIds = [...zaloContacts.map((c) => c.zaloId), ...otherContacts.map((c) => c.zaloId)];
    const [salePic, channels, orders, invoices, packingSlips, shared, lead] = await Promise.all([
      salePicId
        ? this.prisma.user.findUnique({
            where: { id: salePicId },
            select: { id: true, name: true },
          })
        : null,
      this.myChannels(actor.id),
      this.prisma.order.findMany({
        where: { customerId, ...(ownOnly ? { createdBy: actor.id } : {}) },
        orderBy: { orderDate: 'desc' },
        take: 5,
        select: {
          id: true,
          code: true,
          orderDate: true,
          grandTotal: true,
          statusValue: true,
          orderStatus: true,
        },
      }),
      this.prisma.invoice.findMany({
        where: { customerId, ...(ownOnly ? { createdBy: actor.id } : {}) },
        orderBy: { purchaseDate: 'desc' },
        take: 5,
        select: {
          id: true,
          code: true,
          purchaseDate: true,
          grandTotal: true,
          debtAmount: true,
          statusValue: true,
        },
      }),
      // Báo đơn Giao hàng (PackingSlip) có hóa đơn/ký gửi của khách; Đóng hàng/Loading là bảng khác
      actor.canViewPackingSlips
        ? this.prisma.packingSlip.findMany({
            where: {
              cancelledAt: null,
              invoices: {
                some: { OR: [{ invoice: { customerId } }, { consignment: { customerId } }] },
              },
              ...(ownOnly ? { createdBy: actor.id } : {}),
            },
            orderBy: { createdAt: 'desc' },
            take: 5,
            select: {
              id: true,
              code: true,
              createdAt: true,
              numberOfPackages: true,
              paymentMethod: true,
              cashAmount: true,
              invoices: {
                select: {
                  invoice: {
                    select: {
                      code: true,
                      // Hàng lạnh: có sản phẩm cargoType COLD (như cảnh báo ở Hóa đơn / Báo đơn)
                      details: { where: { product: { cargoType: 'COLD' } }, select: { id: true }, take: 1 },
                    },
                  },
                  consignment: { select: { code: true } },
                },
              },
            },
          })
        : null,
      // Khách khác cùng gắn số Zalo cá nhân / nhóm Zalo / hội thoại kênh khác này (vd chủ nhiều chi nhánh)
      sharedIds.length
        ? this.prisma.customerZaloContact.findMany({
            where: { zaloId: { in: sharedIds }, customerId: { not: customerId } },
            select: { id: true, kind: true, zaloId: true, customer: { select: { id: true, code: true, name: true } } },
            orderBy: { createdAt: 'asc' },
          })
        : Promise.resolve<
            { id: number; kind: string; zaloId: string; customer: { id: number; code: string | null; name: string } }[]
          >(
            [],
          ),
      // Lead nguồn của khách (cần leads:view; Sale chỉ thấy lead giao cho mình)
      this.leadLink?.leadOfCustomer(customerId, {
        canViewLeads: !!actor.canViewLeads,
        ownOnly: actor.leadsOwnOnly !== false,
        userId: actor.id,
      }) ?? null,
    ]);

    const withShared = <T extends { zaloId: string; kind: string }>(c: T) => ({
      ...c,
      sharedWith: shared
        .filter((s) => s.zaloId === c.zaloId && s.kind === c.kind)
        .map((s) => ({ ...s.customer, contactId: s.id })),
    });
    // Tên tài khoản Zalo thấy từng số Zalo (cùng 1 người / 1 nhóm, mỗi tài khoản 1 số)
    const groupContacts = zaloContacts.filter((c) => c.kind === 'group');
    const pageNames = new Map<string, string>(
      zaloContacts.some((c) => c.pagePid)
        ? (await this.smaxApi.listPages().catch(() => [])).map((p) => [p.pid, p.name] as [string, string])
        : [],
    );
    return {
      customer: {
        id: customer.id,
        code: customer.code,
        name: customer.name,
        phone: customer.contactNumber || customer.phone || null,
      },
      salePic,
      lead,
      myChannels: channels,
      contacts: {
        // Cũ: 1 ID cá nhân. Client mới chọn trong `users` theo kênh đang chat (mỗi kênh 1 số Zalo)
        user: zaloContacts.find((c) => c.kind === 'user') ?? null,
        users: zaloContacts
          .filter((c) => c.kind === 'user')
          .map((c) => ({ ...withShared(c), pageName: c.pagePid ? (pageNames.get(c.pagePid) ?? null) : null })),
        groups: groupContacts.map((c) => ({
          ...withShared(c),
          pageName: c.pagePid ? (pageNames.get(c.pagePid) ?? null) : null,
        })),
        // Hội thoại trên kênh khác Zalo cá nhân (mỗi cái gắn với 1 kênh — pagePid)
        others: otherContacts.map(withShared),
      },
      debt: actor.canViewDebt ? Number(customer.totalDebt) : null,
      recentOrders: orders.map((o) => ({
        id: o.id,
        code: o.code,
        date: o.orderDate,
        total: Number(o.grandTotal),
        status: o.statusValue || o.orderStatus,
      })),
      recentInvoices: invoices.map((i) => ({
        id: i.id,
        code: i.code,
        date: i.purchaseDate,
        total: Number(i.grandTotal),
        debt: Number(i.debtAmount),
        status: i.statusValue,
      })),
      // null = không có quyền xem Báo đơn → ẩn mục
      recentPackingSlips:
        packingSlips?.map((p) => ({
          id: p.id,
          code: p.code,
          date: p.createdAt,
          packages: p.numberOfPackages,
          paymentMethod: p.paymentMethod,
          cashAmount: p.cashAmount === null ? null : Number(p.cashAmount),
          documents: p.invoices
            .map((d) => d.invoice?.code ?? d.consignment?.code)
            .filter((c): c is string => !!c),
          hasColdItems: p.invoices.some((d) => (d.invoice?.details.length ?? 0) > 0),
        })) ?? null,
      confirmBeforeSend: this.confirmBeforeSend,
    };
  }

  async getMessages(
    customerId: number,
    actor: ChatActor,
    pagePid: string,
    contactId: number,
    before?: string,
  ) {
    const channel = await this.assertOwnChannel(actor.id, pagePid);
    const contact = await this.getContact(customerId, contactId);
    return this.loadThreadMessages(channel, this.contactThread(contact, channel), before);
  }

  /** Tin của hội thoại chưa gắn khách POS (mở từ "Đang chat gần đây"). */
  async getThreadMessages(actorId: number, pagePid: string, tid: string, before?: string) {
    const channel = await this.assertOwnChannel(actorId, pagePid);
    return this.loadThreadMessages(channel, this.assertTid(tid), before);
  }

  private async loadThreadMessages(channel: SmaxPage, tid: string, before?: string) {
    const [thread, fetched, states] = await Promise.all([
      // Thông tin thread chỉ để lấy tên người gửi — Smax lỗi ở đây (đã gặp 500)
      // thì vẫn trả tin nhắn
      before ? null : this.smaxApi.getThread(channel.pid, tid).catch(() => null),
      this.smaxApi.getMessages(channel.pid, tid, before),
      // Thu hồi / xoá chỉ API nội bộ Smax có (Zalo cá nhân); lỗi thì hiện tin như thường
      channel.platform === 'zaloweb'
        ? this.smaxApi.getMessageStates(channel.pid, tid, before).catch(() => null)
        : null,
    ]);
    const raw = states ? fetched.map((m) => ({ ...m, ...states.get(m.pid) })) : fetched;
    const members = thread?.members ?? {};
    // Ảnh thành viên Smax lưu theo thread không được làm mới (link Zalo có hạn, `time=` là hạn)
    // → Zalo cá nhân ưu tiên ảnh bạn bè của kênh (mới); chưa kết bạn thì dùng ảnh thread
    const friendAvatars =
      thread && channel.platform === 'zaloweb' ? this.peekFriendAvatars(channel.pid) : {};
    // Người gửi khác kênh: tên + avatar (tin cũ tải thêm dùng lại bảng này ở client)
    const senders: Record<string, { name: string | null; avatar: string | null }> = {};
    for (const pid of new Set([...Object.keys(members), ...Object.keys(thread?.memberAvatars ?? {})])) {
      if (pid === channel.pid) continue;
      senders[pid] = {
        name: members[pid] ?? null,
        avatar: friendAvatars[pid] ?? thread?.memberAvatars?.[pid] ?? null,
      };
    }
    const messages = this.normalize(raw, channel.pid, members, {
      // Ảnh trong customer_reactions hay hết hạn → ưu tiên ảnh bạn bè (mới), ảnh kênh
      ...(thread?.memberAvatars ?? {}),
      ...(raw.some((m) => m.zaloweb?.customer_reactions?.length) ? this.peekFriendAvatars(channel.pid) : {}),
      ...(channel.picture ? { [channel.pid]: channel.picture } : {}),
    });
    // Lưu luôn tin vừa tải vào DB (không chờ, lỗi không ảnh hưởng khung chat)
    this.archive?.saveQuietly(
      channel.pid,
      tid,
      messages,
      thread ? { platform: channel.platform, name: thread.name, isGroup: thread.chatType === 'group' } : {},
    );
    return {
      thread: thread ? { name: thread.name, chatType: thread.chatType } : null,
      senders,
      messages,
      hasMore: raw.length >= 20,
      // Thả cảm xúc, thu hồi / xoá tin: Zalo cá nhân + SMAX_USER_TOKEN (API nội bộ Smax)
      canReact: channel.platform === 'zaloweb' && this.smaxApi.canReact,
    };
  }

  /**
   * Avatar bạn bè đã có trong cache; hết hạn / chưa có thì tải ngầm (không chờ:
   * danh sách lớn, lần tải tin sau sẽ có ảnh). Lỗi thì giữ ảnh cũ, thử lại sau TTL.
   */
  private peekFriendAvatars(pagePid: string): Record<string, string> {
    const entry = this.friendAvatars.get(pagePid) ?? { at: 0, map: {}, loading: false };
    this.friendAvatars.set(pagePid, entry);
    if (!entry.loading && Date.now() - entry.at > GROUP_INDEX_TTL_MS) {
      entry.loading = true;
      this.smaxApi
        .listFriendAvatars(pagePid)
        .then((map) => (entry.map = map))
        .catch(() => undefined)
        .finally(() => {
          entry.at = Date.now();
          entry.loading = false;
        });
    }
    return entry.map;
  }

  /** Thả / thu hồi (NONE) cảm xúc 1 tin, với tư cách tài khoản Zalo của kênh. */
  async reactMessage(
    actor: ChatActor,
    dto: { pagePid: string; tid: string; pid: string; reaction: string; confirmed?: boolean },
  ) {
    const tid = this.assertTid(dto.tid);
    if (!/^zlw\d{3,25}$/.test(dto.pid)) throw new BadRequestException('Tin nhắn không hợp lệ');
    if (!REACTIONS.includes(dto.reaction)) throw new BadRequestException('Cảm xúc không hợp lệ');
    const channel = await this.assertOwnChannel(actor.id, dto.pagePid, true);
    if (channel.connectionError) {
      throw new ConflictException(`Kênh "${channel.name}" đang mất kết nối — làm mới kết nối trên Smax trước`);
    }
    if (this.confirmBeforeSend && !dto.confirmed) {
      throw new BadRequestException('Môi trường thử nghiệm: cần xác nhận trước khi thả cảm xúc');
    }
    this.checkRateLimit(actor.id);
    await this.smaxApi.reactMessage(channel.pid, tid, dto.pid, dto.reaction);
    await this.auditLogs.create({
      actionType: 'POST',
      actionCode: 'SMAX_CHAT_REACT',
      entityType: 'smax_threads',
      entityId: tid,
      message: `${dto.reaction === 'NONE' ? 'Thu hồi cảm xúc' : `Thả cảm xúc ${dto.reaction}`} tin Zalo qua kênh "${channel.name}"`,
      userId: actor.id,
      userName: actor.name,
      metadata: { pagePid: channel.pid, tid, pid: dto.pid, reaction: dto.reaction },
    });
    return { ok: true };
  }

  /**
   * Bỏ qua cảnh báo "Cần trả lời gấp" của 1 hội thoại (vd tin khách không cần trả lời). Ghi audit
   * kèm thời điểm tin khách đang chờ; khách nhắn tin mới (thời điểm khác) thì cảnh báo hiện lại.
   */
  async skipWait(actor: ChatActor, dto: { pagePid: string; tid: string; since: string }) {
    const tid = this.assertTid(dto.tid);
    // Kênh Smax của bạn, hoặc tài khoản Zalo đăng nhập Salo2 đã liên kết POS này
    const channel = await this.assertOwnChannelOrSalo(actor.id, dto.pagePid);
    await this.auditLogs.create({
      actionType: 'POST',
      actionCode: AUDIT_WAIT_SKIP,
      entityType: 'smax_threads',
      entityId: `${channel.pid}:${tid}`,
      message: `Bỏ qua cảnh báo khách chờ (kênh "${channel.name}")`,
      userId: actor.id,
      userName: actor.name,
      metadata: { pagePid: channel.pid, tid, since: dto.since },
    });
    return { ok: true };
  }

  /**
   * Các hội thoại của kênh đã bấm "Bỏ qua" cảnh báo khách chờ trong 3 ngày (mốc tin khách lúc bỏ qua, mới nhất mỗi
   * hội thoại) — cho client chat ngoài POS (app Olaz) tự tính cảnh báo, dùng chung "Bỏ qua" với POS.
   */
  async waitSkips(actorId: number, pagePid: string) {
    const channel = await this.assertOwnChannelOrSalo(actorId, pagePid);
    const rows = await this.prisma.auditLog.findMany({
      where: {
        actionCode: AUDIT_WAIT_SKIP,
        entityId: { startsWith: `${channel.pid}:` },
        createdAt: { gte: new Date(Date.now() - WAIT_LOOKBACK_DAYS * 86_400_000) },
      },
      select: { entityId: true, metadata: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
    const latest = new Map<string, { tid: string; since: string; at: Date }>();
    for (const r of rows) {
      const since = (r.metadata as { since?: string } | null)?.since;
      const tid = r.entityId?.slice(channel.pid.length + 1);
      if (tid && since) latest.set(tid, { tid, since, at: r.createdAt });
    }
    return { skips: [...latest.values()] };
  }

  /**
   * Đổi tên hội thoại Zalo cá nhân (1-1 hoặc nhóm) trên Smax — tên hiện trên Smax & POS;
   * Smax lưu luôn làm tên gợi nhớ của kênh. Tên nhóm thật trên Zalo không đổi.
   */
  async renameThread(actor: ChatActor, dto: { pagePid: string; tid: string; name: string }) {
    const tid = this.assertTid(dto.tid);
    const name = (dto.name ?? '').replace(/\s+/g, ' ').trim();
    if (!name) throw new BadRequestException('Tên không được để trống');
    if (name.length > THREAD_NAME_MAX) throw new BadRequestException(`Tên tối đa ${THREAD_NAME_MAX} ký tự`);
    const channel = await this.assertOwnChannel(actor.id, dto.pagePid, true);
    const thread = await this.smaxApi.getThread(channel.pid, tid);
    if (!thread) throw new NotFoundException('Hội thoại không còn trên Smax');
    // Tên đang hiện = tên gợi nhớ (nếu có) hoặc tên Smax
    const shown = (await this.zaloAliases(channel.pid)).get(tid) ?? thread.name;
    if (shown === name) return { name, alias: shown === thread.name ? null : shown };
    this.checkRateLimit(actor.id);
    const saved = await this.smaxApi.renameCustomer(channel.pid, tid, name);
    // Smax lưu luôn tên mới làm tên gợi nhớ của kênh → đọc lại danh sách tên gợi nhớ
    this.aliasCache.delete(channel.pid);
    // Danh sách gần đây đọc lại tên mới; chỉ mục nhóm (quét lâu) chỉ sửa tên tại chỗ
    this.recentCache.clear();
    void this.groupIndex
      .get(channel.pid)
      ?.groups.then((gs) => gs.forEach((g) => `${ZALOWEB_PREFIX}${g.zaloId}` === tid && (g.name = saved)))
      .catch(() => undefined);
    await this.auditLogs.create({
      actionType: 'PUT',
      actionCode: 'SMAX_THREAD_RENAME',
      entityType: 'smax_threads',
      entityId: tid,
      message: `Đổi tên hội thoại Zalo "${shown}" → "${saved}" (kênh "${channel.name}")`,
      userId: actor.id,
      userName: actor.name,
      metadata: { pagePid: channel.pid, tid, from: shown, to: saved },
    });
    return { name: saved, alias: (await this.zaloAliases(channel.pid)).get(tid) ?? null };
  }

  /** Tên gợi nhớ Zalo của 1 kênh (cache 1 phút; lỗi → rỗng, không chặn tải hội thoại). */
  private zaloAliases(pagePid: string): Promise<Map<string, string>> {
    const hit = this.aliasCache.get(pagePid);
    if (hit && Date.now() - hit.at < ALIAS_TTL_MS) return hit.map;
    const map = this.smaxApi.getZaloAliases(pagePid).catch((e) => {
      this.logger.warn(`Không tải được tên gợi nhớ Zalo kênh ${pagePid}: ${(e as Error).message}`);
      return new Map<string, string>();
    });
    this.aliasCache.set(pagePid, { at: Date.now(), map });
    return map;
  }

  /**
   * Bật Meta Business AI trả lời hội thoại Messenger (Smax "Pass control to Meta Business AI").
   * Tắt = nhân viên gửi tin kèm humanAgent (thẻ HUMAN_AGENT), Smax không có API riêng.
   */
  async passControlBizAI(actor: ChatActor, dto: { pagePid: string; tid: string; confirmed?: boolean }) {
    const tid = this.assertTid(dto.tid);
    const channel = await this.assertOwnChannel(actor.id, dto.pagePid);
    if (channel.platform !== 'facebook') throw new BadRequestException('Meta Business AI chỉ có trên fanpage Facebook');
    const thread = await this.smaxApi.getThread(channel.pid, tid);
    if (!thread || thread.isComment) throw new BadRequestException('Chỉ bật Meta Business AI cho hội thoại Messenger');
    if (this.confirmBeforeSend && !dto.confirmed) {
      throw new BadRequestException('Môi trường thử nghiệm: cần xác nhận trước khi bật Meta Business AI');
    }
    this.checkRateLimit(actor.id);
    await this.smaxApi.passControlBizAI(channel.pid, tid);
    await this.auditLogs.create({
      actionType: 'POST',
      actionCode: 'SMAX_META_AI_ON',
      entityType: 'smax_threads',
      entityId: tid,
      message: `Bật Meta Business AI trả lời hội thoại Messenger "${thread.name}" (kênh "${channel.name}")`,
      userId: actor.id,
      userName: actor.name,
      metadata: { pagePid: channel.pid, tid },
    });
    return { ok: true };
  }

  /** Thu hồi (cả 2 phía) / xoá phía mình 1 tin Zalo, với tư cách tài khoản Zalo của kênh. */
  async messageAction(
    actor: ChatActor,
    dto: { pagePid: string; tid: string; pid: string; action: 'recall' | 'delete'; confirmed?: boolean },
  ) {
    const tid = this.assertTid(dto.tid);
    if (!/^zlw\d{3,25}$/.test(dto.pid)) throw new BadRequestException('Tin nhắn không hợp lệ');
    const channel = await this.assertOwnChannel(actor.id, dto.pagePid, true);
    if (channel.connectionError) {
      throw new ConflictException(`Kênh "${channel.name}" đang mất kết nối — làm mới kết nối trên Smax trước`);
    }
    const label = dto.action === 'recall' ? 'thu hồi' : 'xoá';
    if (this.confirmBeforeSend && !dto.confirmed) {
      throw new BadRequestException(`Môi trường thử nghiệm: cần xác nhận trước khi ${label} tin`);
    }
    this.checkRateLimit(actor.id);
    await this.smaxApi.messageAction(channel.pid, tid, dto.pid, dto.action);
    await this.auditLogs.create({
      actionType: 'POST',
      actionCode: dto.action === 'recall' ? 'SMAX_CHAT_RECALL' : 'SMAX_CHAT_DELETE',
      entityType: 'smax_threads',
      entityId: tid,
      message: `${dto.action === 'recall' ? 'Thu hồi' : 'Xoá (phía mình)'} tin Zalo qua kênh "${channel.name}"`,
      userId: actor.id,
      userName: actor.name,
      metadata: { pagePid: channel.pid, tid, pid: dto.pid, action: dto.action },
    });
    return { ok: true };
  }

  /** tid hội thoại: tiền tố nền tảng + id (Zalo cá nhân = "zlw" + ID Zalo cá nhân/nhóm). */
  private assertTid(tid: string): string {
    if (!THREAD_TID.test(tid || '')) throw new BadRequestException('Hội thoại không hợp lệ');
    return tid;
  }

  /** tid của ID đã lưu cho khách, phải đúng loại kênh (Zalo cá nhân / đúng trang của kênh khác). */
  private contactThread(contact: { zaloId: string; pagePid: string | null }, channel: SmaxPage): string {
    if (isZaloContact(contact)) {
      if (channel.platform !== 'zaloweb') {
        throw new BadRequestException('ID Zalo cá nhân của khách chỉ dùng với kênh Zalo cá nhân');
      }
      this.assertZaloOnPage(contact, channel);
    } else if (contact.pagePid !== channel.pid) {
      throw new BadRequestException('Hội thoại này thuộc kênh khác — chọn đúng kênh để chat');
    }
    return contactTid(contact);
  }

  /** Số Zalo của tài khoản (kênh) khác không dùng được ở kênh này: gửi đi sẽ tới sai người. */
  private assertZaloOnPage(contact: { pagePid?: string | null }, channel: SmaxPage) {
    if (!onZaloPage(contact, channel.pid)) {
      throw new BadRequestException(
        `ID Zalo này của kênh khác, không dùng được trên kênh "${channel.name}" — chọn đúng kênh, hoặc tra lại SĐT trên kênh này`,
      );
    }
  }

  /** Lưu file đính kèm sẽ gửi qua Zalo; ảnh được nén/đổi HEIC → JPEG như upload chung. */
  async uploadAttachments(files: Express.Multer.File[]) {
    if (!files?.length) throw new BadRequestException('Chưa chọn tệp');
    if (files.length > MAX_ATTACHMENTS) {
      throw new BadRequestException(`Tối đa ${MAX_ATTACHMENTS} tệp mỗi lần gửi`);
    }
    return Promise.all(
      files.map(async (f) => {
        // multer đọc tên tệp UTF-8 theo latin1 → "HoÌÌng TraÌ…"
        const originalName = repairUploadedFilename(f.originalname);
        const mime = f.mimetype.toLowerCase();
        const kind: AttachmentKind | null = IMAGE_MIMES.has(mime)
          ? 'image'
          : VIDEO_MIMES.has(mime)
            ? 'video'
            : FILE_MIMES.has(mime)
              ? 'file'
              : null;
        if (!kind) {
          throw new BadRequestException(`Không hỗ trợ loại tệp "${originalName}"`);
        }
        if (f.size > MAX_ATTACHMENT_BYTES) {
          throw new BadRequestException(`"${originalName}" vượt quá 25MB`);
        }
        if (kind === 'image') {
          const saved = await this.uploads.saveImage(f.buffer, originalName, mime, MEDIA_SUBFOLDER);
          return {
            path: `${MEDIA_SUBFOLDER}/${saved.filename}`,
            kind,
            name: originalName,
            size: saved.size,
            url: saved.url,
          };
        }
        // Zalo đặt tên tệp theo phần cuối URL → lưu tên gốc trong thư mục ngẫu nhiên
        const name = safeFileName(originalName);
        // uploads/ phục vụ công khai → không lưu .html/.svg/.js… (chạy được như trang web)
        assertAllowedExtension(name);
        const dir = `${MEDIA_SUBFOLDER}/${randomBytes(8).toString('hex')}`;
        await mkdir(join(process.cwd(), 'uploads', dir), { recursive: true });
        await writeFile(join(process.cwd(), 'uploads', dir, name), f.buffer);
        return {
          path: `${dir}/${name}`,
          kind,
          name: originalName,
          size: f.size,
          url: this.uploads.getFileUrl(name, dir),
        };
      }),
    );
  }

  /** Album Thư viện Smax. */
  libraryAlbums() {
    return this.smaxApi.listStorageAlbums();
  }

  /** Tệp Thư viện Smax (lọc album / tên / loại), mỗi trang LIBRARY_PAGE tệp. */
  async libraryFiles(q: { albumId?: string; keyword?: string; type?: 'image' | 'video'; cursor?: number }) {
    const rows = await this.smaxApi.listStorage({
      groupId: q.albumId,
      name: q.keyword?.trim(),
      type: q.type,
      cursor: q.cursor,
      limit: LIBRARY_PAGE,
    });
    const files = rows
      .filter((r) => typeof r?.url === 'string' && isSmaxLibraryUrl(r.url))
      .map((r) => ({
        id: String(r.id),
        name: String(r.name ?? ''),
        mime: String(r.mime ?? ''),
        size: typeof r.size === 'number' ? r.size : null,
        url: r.url as string,
        createdAt: r.created_at as string,
      }));
    const last = rows.at(-1)?.created_at;
    return {
      files,
      nextCursor: rows.length >= LIBRARY_PAGE && last ? new Date(last).getTime() : null,
    };
  }

  /** Tải tệp lên Thư viện Smax (quyền smax_chat:manage_library), vào album đang xem nếu có. */
  async libraryUpload(actor: ChatActor, files: Express.Multer.File[], albumId?: string) {
    if (!files?.length) throw new BadRequestException('Chưa chọn tệp');
    if (files.length > MAX_ATTACHMENTS) {
      throw new BadRequestException(`Tối đa ${MAX_ATTACHMENTS} tệp mỗi lần tải lên`);
    }
    if (albumId && !SMAX_ID.test(albumId)) throw new BadRequestException('Album không hợp lệ');
    const items = files.map((f) => {
      const name = repairUploadedFilename(f.originalname);
      const mime = f.mimetype.toLowerCase();
      if (!IMAGE_MIMES.has(mime) && !VIDEO_MIMES.has(mime) && !FILE_MIMES.has(mime)) {
        throw new BadRequestException(`Không hỗ trợ loại tệp "${name}"`);
      }
      if (f.size > MAX_ATTACHMENT_BYTES) throw new BadRequestException(`"${name}" vượt quá 25MB`);
      return { buffer: f.buffer, name, mime };
    });
    const saved = await this.smaxApi.uploadStorage(items, albumId);
    await this.auditLogs.create({
      actionType: 'POST',
      actionCode: 'SMAX_LIBRARY_UPLOAD',
      entityType: 'smax_library',
      entityId: albumId ?? 'all',
      message: `Tải ${items.length} tệp lên Thư viện Smax: ${items.map((i) => i.name).join(', ')}`,
      userId: actor.id,
      userName: actor.name,
      metadata: { albumId: albumId ?? null, files: items.map((i) => ({ name: i.name, mime: i.mime, size: i.buffer.length })) },
    });
    return { uploaded: saved.length };
  }

  /** Xoá tệp khỏi Thư viện Smax (quyền smax_chat:manage_library) — xoá hẳn trên Smax. */
  async libraryDelete(actor: ChatActor, files: { id: string; name?: string }[]) {
    if (!files?.length) throw new BadRequestException('Chưa chọn tệp');
    if (files.some((f) => !SMAX_ID.test(f.id))) throw new BadRequestException('Tệp không hợp lệ');
    const ids = [...new Set(files.map((f) => f.id))];
    await this.smaxApi.deleteStorage(ids);
    await this.auditLogs.create({
      actionType: 'DELETE',
      actionCode: 'SMAX_LIBRARY_DELETE',
      entityType: 'smax_library',
      entityId: ids.join(',').slice(0, 190),
      message: `Xoá ${ids.length} tệp khỏi Thư viện Smax: ${files.map((f) => f.name || f.id).join(', ')}`,
      userId: actor.id,
      userName: actor.name,
      metadata: { files },
    });
    return { deleted: ids.length };
  }

  /**
   * Lấy tệp đã chọn từ Thư viện Smax làm tệp đính kèm (tải về /uploads như tệp người dùng tải lên)
   * → đi chung luồng gửi / xem trước / gửi lại. Chỉ nhận link CDN Thư viện Smax.
   */
  async importLibraryFiles(items: { url: string; name: string; mime?: string }[]) {
    if (!items?.length) throw new BadRequestException('Chưa chọn tệp');
    if (items.length > MAX_ATTACHMENTS) {
      throw new BadRequestException(`Tối đa ${MAX_ATTACHMENTS} tệp mỗi lần gửi`);
    }
    if (items.some((i) => !isSmaxLibraryUrl(i.url))) {
      throw new BadRequestException('Chỉ lấy được tệp trong Thư viện Smax');
    }
    const files = await Promise.all(
      items.map(async (i) => {
        const res = await fetch(i.url, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
        if (!res?.ok) throw new BadGatewayException(`Không tải được "${i.name}" từ Thư viện Smax`);
        const buffer = Buffer.from(await res.arrayBuffer());
        // Smax ghi mime theo lúc tải lên (có khi lệch đuôi tệp) → ưu tiên mime của CDN
        const cdnMime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        const mime = cdnMime && cdnMime !== 'application/octet-stream' ? cdnMime : (i.mime || '').toLowerCase();
        return { buffer, originalname: i.name, mimetype: mime, size: buffer.length } as Express.Multer.File;
      }),
    );
    return this.uploadAttachments(files);
  }

  /** PDF công bố của sản phẩm đang hoạt động (vài trăm file → trả hết, màn hình tự lọc). */
  async publications() {
    const rows = await this.prisma.productDocument.findMany({
      where: { product: { isActive: true } },
      select: {
        id: true,
        url: true,
        originalName: true,
        size: true,
        product: {
          select: {
            id: true,
            code: true,
            name: true,
            publicationDate: true,
            images: { select: { image: true }, orderBy: [{ isPrimary: 'desc' }, { id: 'asc' }], take: 1 },
          },
        },
      },
      orderBy: [{ product: { name: 'asc' } }, { id: 'asc' }],
    });
    return rows
      .filter((r) => publicationFile(r.url))
      .map((r) => ({
        id: r.id,
        name: publicationName(r.originalName, r.product.code),
        size: r.size,
        url: r.url,
        productId: r.product.id,
        productCode: r.product.code,
        productName: r.product.name,
        productImage: r.product.images[0]?.image ?? null,
        publicationDate: r.product.publicationDate,
      }));
  }

  /**
   * PDF công bố → tệp đính kèm. Zalo đặt tên tệp theo phần cuối URL nên cần bản sao mang tên gốc;
   * thư mục bản sao lấy theo mã file đang lưu → gửi lại nhiều lần vẫn dùng chung 1 bản.
   */
  async attachPublication(documentId: number) {
    const doc = await this.prisma.productDocument.findUnique({
      where: { id: documentId },
      select: { url: true, originalName: true, product: { select: { code: true } } },
    });
    const stored = doc && publicationFile(doc.url);
    if (!stored) throw new NotFoundException('Không tìm thấy file công bố');
    const originalName = publicationName(doc.originalName, doc.product.code);
    const uploads = join(process.cwd(), 'uploads');
    const source = join(uploads, PUBLICATION_DIR, stored);
    const size = (await stat(source).catch(() => null))?.size;
    if (!size) throw new NotFoundException(`File công bố "${originalName}" không còn trên máy chủ`);
    if (size > MAX_ATTACHMENT_BYTES) throw new BadRequestException(`"${originalName}" vượt quá 25MB`);
    const name = safeFileName(originalName);
    const dir = `${MEDIA_SUBFOLDER}/${stored.slice(-20, -4)}`;
    const target = join(uploads, dir, name);
    // So dung lượng: bản sao dở dang (máy chủ tắt giữa chừng) sẽ được chép lại
    if ((await stat(target).catch(() => null))?.size !== size) {
      await mkdir(join(uploads, dir), { recursive: true });
      await copyFile(source, target);
    }
    return {
      path: `${dir}/${name}`,
      kind: 'file' as const,
      name: originalName,
      size,
      url: this.uploads.getFileUrl(name, dir),
    };
  }

  /** Thông tin hội thoại (avatar, tên) + trạng thái kết bạn (chat trực tiếp Zalo cá nhân). */
  async getZaloProfile(customerId: number, actorId: number, pagePid: string, contactId: number) {
    const channel = await this.assertOwnChannel(actorId, pagePid);
    const contact = await this.getContact(customerId, contactId);
    return this.loadProfile(channel, contact.kind as 'user' | 'group', this.contactThread(contact, channel), contact.name);
  }

  /** Avatar / tên / trạng thái kết bạn của hội thoại chưa gắn khách POS. */
  async getThreadProfile(actorId: number, pagePid: string, tid: string, isGroup: boolean) {
    const channel = await this.assertOwnChannel(actorId, pagePid);
    return this.loadProfile(channel, isGroup ? 'group' : 'user', this.assertTid(tid), null);
  }

  private async loadProfile(
    channel: SmaxPage,
    kind: 'user' | 'group',
    tid: string,
    fallbackName: string | null,
  ) {
    const zaloweb = channel.platform === 'zaloweb';
    // Zalo cá nhân: ID Zalo (bỏ "zlw"); kênh khác: tid
    const zaloId = zaloweb ? tid.slice(ZALOWEB_PREFIX.length) : tid;
    const [thread, friend, aliases] = await Promise.all([
      this.smaxApi.getThread(channel.pid, tid).catch(() => null),
      zaloweb && kind === 'user'
        ? this.smaxApi.getFriendStatus(channel.pid, zaloId).catch(() => null)
        : Promise.resolve(null),
      zaloweb && kind === 'user' ? this.zaloAliases(channel.pid) : Promise.resolve(null),
    ]);
    const alias = aliases?.get(tid) ?? null;
    return {
      kind,
      zaloId,
      platform: channel.platform,
      // Smax báo không trả lời được qua API (Facebook ngoài 24h, Shopee…) → client cảnh báo
      canReply: thread?.canReply ?? true,
      // Bình luận bài viết: mở thẳng bài viết / bình luận trên Facebook
      isComment: thread?.isComment ?? false,
      // Messenger đang do Meta Business AI trả lời (bật/tắt trên POS)
      controlledBy: thread?.controlledBy ?? null,
      canPassControlAI: channel.platform === 'facebook' && !!thread && !thread.isComment && this.smaxApi.canReact,
      commentUrl: thread?.commentUrl ?? null,
      // Như Smax: tên gợi nhớ trên Zalo của kênh được ưu tiên hơn tên hội thoại trên Smax
      name: alias || thread?.name || fallbackName || null,
      // Tên trên Smax (sửa được từ POS) + tên gợi nhớ Zalo — để hộp đổi tên giải thích tên đang hiện
      smaxName: thread?.name || null,
      alias,
      canRename: zaloweb && !!thread && this.smaxApi.canReact,
      avatar: thread?.avatar ?? null,
      memberCount: kind === 'group' ? thread?.memberCount ?? null : null,
      memberPreview: kind === 'group' ? thread?.memberPreview ?? [] : [],
      friend,
      smaxUrl: `https://smax.ai/bizs/${this.smaxApi.bizAlias}/chats/${channel.pid}?tid=${tid}`,
      confirmBeforeSend: this.confirmBeforeSend,
    };
  }

  /** Gửi lời mời / đồng ý (= mời lại người đang mời mình) / thu hồi lời mời kết bạn. */
  async friendAction(
    customerId: number,
    actor: ChatActor,
    dto: { pagePid: string; contactId: number; action: 'request' | 'accept' | 'undo'; message?: string },
  ) {
    const channel = await this.assertOwnChannel(actor.id, dto.pagePid, true);
    if (channel.connectionError) {
      throw new ConflictException(`Kênh "${channel.name}" đang mất kết nối`);
    }
    const contact = await this.getContact(customerId, dto.contactId);
    if (contact.kind !== 'user' || !isZaloContact(contact)) throw new BadRequestException('Chỉ kết bạn với Zalo cá nhân');
    this.assertZaloOnPage(contact, channel);
    const message = (dto.message || '').trim().slice(0, 150) || 'Xin chào, mình là ' + channel.name;
    const result =
      dto.action === 'undo'
        ? await this.smaxApi.undoRequestFriend(channel.pid, contact.zaloId)
        : await this.smaxApi.requestFriend(channel.pid, contact.zaloId, message);
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { code: true },
    });
    const label = { request: 'Gửi lời mời kết bạn', accept: 'Đồng ý kết bạn', undo: 'Thu hồi lời mời kết bạn' }[dto.action];
    await this.auditLogs.create({
      actionType: 'POST',
      actionCode: 'SMAX_FRIEND_ACTION',
      entityType: 'customers',
      entityId: String(customerId),
      entityCode: customer?.code ?? undefined,
      message: `${label} Zalo qua kênh "${channel.name}" với khách ${customer?.code ?? customerId}`,
      userId: actor.id,
      userName: actor.name,
      metadata: { pagePid: channel.pid, zaloId: contact.zaloId, action: dto.action, message, result },
    });
    const friend = await this.smaxApi.getFriendStatus(channel.pid, contact.zaloId).catch(() => null);
    return { ok: true, friend };
  }

  async sendMessage(customerId: number, actor: ChatActor, dto: SendContent & { pagePid: string; contactId: number }) {
    const contact = await this.getContact(customerId, dto.contactId);
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { code: true },
    });
    return this.deliver(actor, dto, { kind: contact.kind as 'user' | 'group', tidFor: (ch) => this.contactThread(contact, ch) }, {
      entityType: 'customers',
      entityId: String(customerId),
      entityCode: customer?.code ?? undefined,
      label: `khách ${customer?.code ?? customerId}`,
    });
  }

  /** Gửi vào hội thoại chưa gắn khách POS (theo tid). */
  async sendToThread(
    actor: ChatActor,
    dto: SendContent & { pagePid: string; tid: string; isGroup?: boolean },
  ) {
    const tid = this.assertTid(dto.tid);
    return this.deliver(
      actor,
      dto,
      { kind: dto.isGroup ? 'group' : 'user', tidFor: () => tid },
      { entityType: 'smax_threads', entityId: tid, label: `hội thoại ${tid} (chưa gắn khách POS)` },
    );
  }

  private async deliver(
    actor: ChatActor,
    dto: SendContent & { pagePid: string },
    // tid theo kênh đã kiểm tra (ID đã lưu phải đúng loại kênh)
    target: { kind: 'user' | 'group'; tidFor: (channel: SmaxPage) => string },
    audit: { entityType: string; entityId: string; entityCode?: string; label: string },
  ) {
    const text = (dto.text || '').trim();
    const attachments = dto.attachments ?? [];
    const qrImageUrl = dto.qrImageUrl?.trim() || null;
    if (qrImageUrl && !VIETQR_URL.test(qrImageUrl)) {
      throw new BadRequestException('Ảnh QR không hợp lệ');
    }
    const productImageUrls = await this.productImageUrls(dto.productImageIds ?? []);
    if (dto.packingSlipImageIds?.length && !actor.canViewPackingSlips) {
      throw new ForbiddenException('Bạn không có quyền xem Báo đơn');
    }
    const slipImageUrls = await this.packingSlipImageUrls(dto.packingSlipImageIds ?? []);
    const stickerId = dto.stickerId?.trim() || null;
    if (stickerId && !/^\d{1,10}$/.test(stickerId)) {
      throw new BadRequestException('Sticker không hợp lệ');
    }
    const forwardMedia = dto.forwardMedia ?? [];
    if (forwardMedia.some((m) => !isZaloMediaUrl(m.url))) {
      throw new BadRequestException('Chỉ chuyển tiếp được ảnh/tệp trên máy chủ Zalo');
    }
    const replyToPid = dto.replyToPid?.trim() || null;
    if (replyToPid && (!/^[\w-]{3,200}$/.test(replyToPid) || !text)) {
      throw new BadRequestException('Trả lời tin cần có nội dung chữ');
    }
    if (
      !text &&
      !attachments.length &&
      !qrImageUrl &&
      !productImageUrls.length &&
      !slipImageUrls.length &&
      !stickerId &&
      !forwardMedia.length
    ) {
      throw new BadRequestException('Nội dung tin nhắn trống');
    }
    if (text.length > 2000) {
      throw new BadRequestException('Tin nhắn quá dài (tối đa 2000 ký tự)');
    }
    if (
      attachments.length + productImageUrls.length + slipImageUrls.length + forwardMedia.length >
      MAX_ATTACHMENTS
    ) {
      throw new BadRequestException(`Tối đa ${MAX_ATTACHMENTS} tệp/ảnh mỗi lần gửi`);
    }
    const urls = attachments.map((a) => this.publicMediaUrl(a.path));
    const channel = await this.assertOwnChannel(actor.id, dto.pagePid);
    if (channel.connectionError) {
      throw new ConflictException(
        `Kênh "${channel.name}" đang mất kết nối — làm mới kết nối trên Smax trước khi gửi`,
      );
    }
    const zaloweb = channel.platform === 'zaloweb';
    const tid = target.tidFor(channel);
    if (zaloweb && !/^zlw\d{3,25}$/.test(tid)) throw new BadRequestException('Hội thoại không hợp lệ');
    if (stickerId && !zaloweb) throw new BadRequestException('Sticker chỉ gửi được qua Zalo cá nhân');
    const humanAgent = !!dto.humanAgent && channel.platform === 'facebook';
    if (this.confirmBeforeSend && !dto.confirmed) {
      throw new BadRequestException(
        'Môi trường thử nghiệm: cần xác nhận trước khi gửi tin tới khách thật',
      );
    }
    this.checkRateLimit(actor.id);

    const zaloId = tid.slice(ZALOWEB_PREFIX.length);
    const to = target.kind === 'group' ? { grid: zaloId } : { uid: zaloId };
    const mentionInfo =
      zaloweb && target.kind === 'group' ? mentionInfoFor(dto.text ?? '', dto.mentions) : undefined;
    const steps = this.buildSteps(text, attachments, urls, [
      ...slipImageUrls,
      ...productImageUrls,
      ...forwardMedia.filter((m) => m.kind === 'image').map((m) => m.url),
      ...(qrImageUrl ? [qrImageUrl] : []),
    ], !!dto.imagesFirst);
    for (const m of forwardMedia) {
      if (m.kind === 'file') steps.push({ label: 'tệp chuyển tiếp', content: { file: m.url } });
    }
    if (stickerId) steps.push({ label: 'sticker', content: { stickerId } });

    // Gửi lần lượt; lỗi giữa chừng thì dừng, báo rõ phần nào đã gửi
    let sent = 0;
    let failure: string | null = null;
    for (const step of steps) {
      try {
        const isText = !!step.content.message && Object.keys(step.content).length === 1;
        if (!zaloweb) {
          // Kênh khác: gửi vào thread; trả lời (trích dẫn) áp cho phần chữ
          await this.smaxApi.sendThreadMessage(channel.pid, tid, {
            ...(replyToPid && isText ? { replyToPid } : {}),
            messages: threadParts(step.content).map((p) =>
              humanAgent ? { ...p, message_tag: 'HUMAN_AGENT' } : p,
            ),
          });
        } else if (replyToPid && isText) {
          // Trả lời: phần chữ đi qua thread để Zalo hiện trích dẫn
          await this.sendReply(channel.pid, tid, replyToPid, step.content.message!);
        } else {
          await this.smaxApi.sendZaloweb(
            channel.pid,
            to,
            isText && mentionInfo ? { ...step.content, mentionInfo } : step.content,
          );
        }
        sent++;
      } catch (e) {
        if (sent === 0) throw e;
        failure = `Đã gửi ${sent}/${steps.length} phần, lỗi khi gửi ${step.label}: ${(e as Error).message}`;
        break;
      }
    }

    await this.auditLogs.create({
      actionType: 'POST',
      actionCode: 'SMAX_CHAT_SEND',
      entityType: audit.entityType,
      entityId: audit.entityId,
      entityCode: audit.entityCode,
      message: `Gửi tin ${zaloweb ? `Zalo (${target.kind === 'group' ? 'nhóm' : 'trực tiếp'})` : channel.platform} qua kênh "${channel.name}" tới ${audit.label}`,
      userId: actor.id,
      userName: actor.name,
      metadata: {
        pagePid: channel.pid,
        platform: channel.platform,
        contactKind: target.kind,
        tid,
        text,
        attachments: attachments.map((a, i) => ({ kind: a.kind, name: a.name, url: urls[i] })),
        ...(qrImageUrl ? { qrImageUrl } : {}),
        ...(productImageUrls.length ? { productImageUrls } : {}),
        ...(slipImageUrls.length ? { packingSlipImageUrls: slipImageUrls } : {}),
        ...(stickerId ? { stickerId } : {}),
        ...(replyToPid ? { replyToPid } : {}),
        ...(forwardMedia.length ? { forwardMedia } : {}),
        ...(humanAgent ? { humanAgent } : {}),
        sentParts: sent,
        totalParts: steps.length,
        ...(failure ? { failure } : {}),
      },
    });
    if (failure) throw new HttpException(failure, HttpStatus.BAD_GATEWAY);
    return { ok: true, sentParts: sent };
  }

  /** Kênh + nhóm Zalo nhận tin đặt xe giao hàng (để hiện trong modal trước khi gửi). */
  async deliveryBookingTarget() {
    const { pagePid, tid } = this.deliveryBooking;
    const [channel, thread] = await Promise.all([
      this.deliveryBookingChannel(),
      this.smaxApi.getThread(pagePid, tid).catch(() => null),
    ]);
    return {
      channelName: channel.name,
      groupName: thread?.name ?? null,
      connectionError: !!channel.connectionError,
      confirmBeforeSend: this.confirmBeforeSend,
    };
  }

  /**
   * Nhân viên được chọn làm người gửi đặt xe cho chi nhánh (`null` = mọi nhân sự). Lark lỗi
   * hoặc không khớp ai → `null` để không chặn việc đặt xe.
   */
  /**
   * Người gửi đặt xe: Kho Hà Nội / Kho Sài Gòn chỉ nhân sự phòng ban Lark tương ứng, chi nhánh khác
   * (hoặc Lark lỗi) mọi nhân sự đang hoạt động; luôn có người đang thao tác. Trả kèm tên + SĐT để
   * người không có quyền xem danh sách người dùng vẫn chọn được người gửi.
   */
  async deliveryBookingSenders(
    branchId: number,
    currentUserId?: number,
  ): Promise<{ userIds: number[] | null; users: { id: number; name: string; phone: string | null }[] }> {
    const userIds = await this.deliverySenderIds(branchId);
    const users = await this.prisma.user.findMany({
      where: {
        isActive: true,
        ...(userIds ? { id: { in: currentUserId ? [...userIds, currentUserId] : userIds } } : {}),
      },
      select: { id: true, name: true, phone: true },
      orderBy: { name: 'asc' },
    });
    return { userIds, users };
  }

  private async deliverySenderIds(branchId: number): Promise<number[] | null> {
    const branch = await this.prisma.branch.findUnique({ where: { id: branchId }, select: { name: true } });
    const scope = branch ? DELIVERY_SENDER_SCOPES[branch.name.trim()] : undefined;
    if (!scope) return null;
    let openIds: Set<string>;
    try {
      openIds = await this.larkDirectory.openIdsInDepartments(scope.departments);
    } catch (error) {
      this.logger.warn(`Không đọc được phòng ban Lark ${scope.departments.join(', ')}: ${(error as Error).message}`);
      return null;
    }
    const users = await this.prisma.user.findMany({
      where: { isActive: true, OR: [{ larkUserId: { in: [...openIds] } }, { name: { in: scope.users ?? [] } }] },
      select: { id: true },
    });
    return users.length ? users.map((u) => u.id) : null;
  }

  /**
   * Đặt xe giao hàng cho 1 hoặc nhiều hóa đơn / đơn đặt hàng (1 tin, nhiều người nhận): gửi tin
   * vào nhóm đặt xe qua kênh cố định — không cần kênh liên kết với người bấm (quyền invoices:update
   * cho hóa đơn, orders:update cho đơn đặt hàng — controller kiểm tra), ghi nhật ký theo từng chứng từ.
   */
  async bookDelivery(actor: ChatActor, dto: DeliveryBookingInput) {
    const next = await this.prepareDeliveryBooking(dto);
    return this.sendDeliveryBooking(actor, { docs: next.docs, text: next.text, confirmed: dto.confirmed });
  }

  /** Kiểm tra nội dung + chứng từ của 1 tin đặt xe (chưa gửi gì). */
  private async prepareDeliveryBooking(dto: DeliveryBookingInput) {
    const text = dto.text.trim();
    if (!text) throw new BadRequestException('Nội dung tin nhắn trống');
    const pickIds = (many?: number[], one?: number) => [
      ...new Set(many?.length ? many : one ? [one] : []),
    ];
    const invoiceIds = pickIds(dto.invoiceIds, dto.invoiceId);
    const consignmentIds = pickIds(dto.consignmentIds);
    const orderIds = pickIds(dto.orderIds, dto.orderId);
    // Hóa đơn + phiếu ký gửi gộp được 1 tin (như Báo đơn); đơn đặt hàng thì đi riêng
    if (orderIds.length && (invoiceIds.length || consignmentIds.length)) {
      throw new BadRequestException(
        'Không gộp đơn đặt hàng với hóa đơn / phiếu ký gửi trong cùng 1 tin đặt xe',
      );
    }
    if (!invoiceIds.length && !consignmentIds.length && !orderIds.length) {
      throw new BadRequestException('Chưa chọn hóa đơn, phiếu ký gửi hoặc đơn đặt hàng');
    }
    const select = { id: true, code: true };
    const [invoices, consignments, orders] = await Promise.all([
      invoiceIds.length ? this.prisma.invoice.findMany({ where: { id: { in: invoiceIds } }, select }) : [],
      consignmentIds.length
        ? this.prisma.consignment.findMany({ where: { id: { in: consignmentIds } }, select })
        : [],
      orderIds.length ? this.prisma.order.findMany({ where: { id: { in: orderIds } }, select }) : [],
    ]);
    if (invoices.length !== invoiceIds.length) throw new NotFoundException('Không tìm thấy hóa đơn');
    if (consignments.length !== consignmentIds.length) throw new NotFoundException('Không tìm thấy phiếu ký gửi');
    if (orders.length !== orderIds.length) throw new NotFoundException('Không tìm thấy đơn đặt hàng');
    const docs: BookingDoc[] = [
      ...invoices.map((d) => ({ ...d, entityType: 'invoices' as const })),
      ...consignments.map((d) => ({ ...d, entityType: 'consignments' as const })),
      ...orders.map((d) => ({ ...d, entityType: 'orders' as const })),
    ];
    return { docs, isOrder: orders.length > 0, text };
  }

  /**
   * Sửa tin đặt xe = thu hồi tin cũ rồi gửi tin mới. Thu hồi lỗi → báo lỗi, KHÔNG gửi tin mới
   * (nhóm không có 2 tin cùng lúc). Thu hồi xong mà gửi lỗi → báo rõ tin cũ đã thu hồi.
   */
  async editDeliveryBooking(
    actor: ChatActor,
    logId: number,
    dto: DeliveryBookingInput,
    opts: { canOrders: boolean },
  ) {
    const next = await this.prepareDeliveryBooking(dto);
    const log = await this.deliveryBookingLog(logId, opts.canOrders);
    if (next.isOrder !== (log.entityType === 'orders')) {
      throw new BadRequestException('Tin mới phải cùng loại chứng từ với tin cũ (đơn đặt hàng đi riêng)');
    }
    try {
      await this.recallDeliveryBooking(actor, logId, { confirmed: dto.confirmed, canOrders: opts.canOrders });
    } catch (e) {
      if (e instanceof HttpException) {
        throw new HttpException(`${e.message} — chưa gửi tin mới, tin cũ vẫn giữ nguyên.`, e.getStatus());
      }
      throw e;
    }
    try {
      return await this.sendDeliveryBooking(actor, {
        docs: next.docs,
        text: next.text,
        confirmed: dto.confirmed,
        editOf: logId,
      });
    } catch (e) {
      throw new BadGatewayException(
        `Đã thu hồi tin cũ nhưng gửi tin mới lỗi: ${(e as Error).message}. ` +
          `Hiện chưa có tin đặt xe trong nhóm — hãy gửi lại tin đặt xe.`,
      );
    }
  }

  /**
   * Gửi 1 tin đặt xe vào nhóm cố định rồi ghi nhật ký từng chứng từ (cùng `batchId` để thu hồi /
   * gửi lại cả tin). `resendOf` = id nhật ký của tin gốc khi gửi lại.
   */
  private async sendDeliveryBooking(
    actor: ChatActor,
    input: {
      docs: BookingDoc[];
      text: string;
      confirmed?: boolean;
      resendOf?: number;
      editOf?: number;
    },
  ) {
    const { docs, text } = input;
    const channel = await this.deliveryBookingChannel();
    if (channel.connectionError) {
      throw new ConflictException(
        `Kênh "${channel.name}" đang mất kết nối — làm mới kết nối trên Smax trước khi gửi`,
      );
    }
    if (this.confirmBeforeSend && !input.confirmed) {
      throw new BadRequestException('Môi trường thử nghiệm: cần xác nhận trước khi gửi tin');
    }
    this.checkRateLimit(actor.id);

    const { tid } = this.deliveryBooking;
    const sent: unknown = await this.smaxApi.sendZaloweb(
      channel.pid,
      { grid: tid.slice(ZALOWEB_PREFIX.length) },
      { message: text },
    );
    const msgPid = sentMessagePid(sent);
    const batchId = randomBytes(8).toString('hex');
    const codes = docs.map((d) => d.code);
    const verb = input.editOf ? 'Sửa tin đặt xe' : input.resendOf ? 'Gửi lại tin đặt xe' : 'Đặt xe giao hàng';
    for (const doc of docs) {
      const others = codes.filter((c) => c !== doc.code);
      await this.auditLogs.create({
        actionType: 'POST',
        actionCode: DELIVERY_BOOKING_CODE,
        entityType: doc.entityType,
        entityId: String(doc.id),
        entityCode: doc.code,
        message: `${verb} ${DOC_LABEL[doc.entityType]} ${doc.code}${
          others.length ? ` (gộp chung chuyến với ${others.join(', ')})` : ''
        }: gửi tin Zalo qua kênh "${channel.name}" vào nhóm đặt xe`,
        userId: actor.id,
        userName: actor.name,
        metadata: {
          pagePid: channel.pid,
          tid,
          text,
          batchId,
          ...(msgPid ? { msgPid } : {}),
          ...(input.resendOf ? { resendOf: input.resendOf } : {}),
          ...(input.editOf ? { editOf: input.editOf } : {}),
          codes,
          ...(docs[0].entityType === 'orders' ? { orderCodes: codes } : { invoiceCodes: codes }),
        },
      });
    }
    return { ok: true };
  }

  /** Các tin đặt xe đã gửi của 1 hóa đơn / phiếu ký gửi / đơn đặt hàng (mới nhất trước) + trạng thái thu hồi. */
  async deliveryBookingHistory(ref: { invoiceId?: number; orderId?: number; consignmentId?: number }) {
    const entityType: BookingEntity = ref.orderId ? 'orders' : ref.consignmentId ? 'consignments' : 'invoices';
    const id = ref.orderId ?? ref.consignmentId ?? ref.invoiceId;
    if (!id) throw new BadRequestException('Chưa chọn chứng từ');
    const logs = await this.prisma.auditLog.findMany({
      where: {
        actionCode: { in: [DELIVERY_BOOKING_CODE, DELIVERY_RECALL_CODE] },
        entityType,
        entityId: String(id),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: { id: true, actionCode: true, createdAt: true, userName: true, metadata: true },
    });
    const recalls = new Map<number, { at: Date; by: string }>();
    for (const l of logs) {
      const bookingLogId = Number(bookingMeta(l.metadata).bookingLogId);
      if (l.actionCode === DELIVERY_RECALL_CODE && bookingLogId) {
        recalls.set(bookingLogId, { at: l.createdAt, by: l.userName });
      }
    }
    // Mã chứng từ của từng tin → loại + id (để sửa tin gộp nhiều chứng từ)
    const allCodes = [...new Set(logs.flatMap((l) => bookingCodes(l.metadata)))];
    const docOf = await this.bookingDocsByCode(allCodes, entityType === 'orders');
    const now = Date.now();
    return logs
      .filter((l) => l.actionCode === DELIVERY_BOOKING_CODE)
      .map((l) => {
        const meta = bookingMeta(l.metadata);
        const recalled = recalls.get(l.id) ?? null;
        const codes = bookingCodes(l.metadata);
        return {
          id: l.id,
          sentAt: l.createdAt,
          userName: l.userName,
          text: typeof meta.text === 'string' ? meta.text : '',
          codes,
          docs: codes.map((c) => docOf.get(c)).filter((d): d is BookingDoc => !!d),
          resendOf: typeof meta.resendOf === 'number' ? meta.resendOf : null,
          editOf: typeof meta.editOf === 'number' ? meta.editOf : null,
          recalledAt: recalled?.at ?? null,
          recalledBy: recalled?.by ?? null,
          canRecall: !recalled && now - l.createdAt.getTime() < DELIVERY_RECALL_WINDOW_MS,
        };
      });
  }

  /**
   * Thu hồi tin đặt xe trong nhóm (cả 2 phía, trong 24 giờ). Tin gộp nhiều chứng từ: thu hồi 1 lần,
   * ghi nhật ký cho mọi chứng từ của tin. Nhật ký cũ chưa lưu pid → tìm tin theo nội dung + giờ gửi.
   */
  async recallDeliveryBooking(
    actor: ChatActor,
    logId: number,
    opts: { confirmed?: boolean; canOrders: boolean },
  ) {
    const log = await this.deliveryBookingLog(logId, opts.canOrders);
    if (Date.now() - log.createdAt.getTime() >= DELIVERY_RECALL_WINDOW_MS) {
      throw new BadRequestException('Chỉ thu hồi được tin đặt xe gửi trong vòng 24 giờ');
    }
    const already = await this.prisma.auditLog.findFirst({
      where: {
        actionCode: DELIVERY_RECALL_CODE,
        entityType: log.entityType,
        entityId: log.entityId,
        metadata: { path: ['bookingLogId'], equals: log.id },
      },
      select: { id: true },
    });
    if (already) throw new ConflictException('Tin đặt xe này đã được thu hồi');

    const channel = await this.deliveryBookingChannel();
    if (channel.connectionError) {
      throw new ConflictException(`Kênh "${channel.name}" đang mất kết nối — làm mới kết nối trên Smax trước`);
    }
    if (this.confirmBeforeSend && !opts.confirmed) {
      throw new BadRequestException('Môi trường thử nghiệm: cần xác nhận trước khi thu hồi tin');
    }
    this.checkRateLimit(actor.id);

    const meta = bookingMeta(log.metadata);
    const { tid } = this.deliveryBooking;
    const msgPid =
      (typeof meta.msgPid === 'string' && meta.msgPid) ||
      (await this.findDeliveryMessage(channel.pid, String(meta.text ?? ''), log.createdAt));
    if (!msgPid) {
      throw new NotFoundException(
        'Không tìm thấy tin này trong nhóm đặt xe (có thể đã bị thu hồi hoặc xoá trên Zalo)',
      );
    }
    try {
      await this.smaxApi.messageAction(channel.pid, tid, msgPid, 'recall');
    } catch (e) {
      throw new BadGatewayException(`Không thu hồi được tin trong nhóm Zalo: ${(e as Error).message}`);
    }

    for (const sibling of await this.deliveryBookingBatch(log)) {
      await this.auditLogs.create({
        actionType: 'POST',
        actionCode: DELIVERY_RECALL_CODE,
        entityType: sibling.entityType,
        entityId: sibling.entityId ?? undefined,
        entityCode: sibling.entityCode ?? undefined,
        message: `Thu hồi tin đặt xe ${sibling.entityCode ?? ''} trong nhóm đặt xe (kênh "${channel.name}")`,
        userId: actor.id,
        userName: actor.name,
        metadata: { pagePid: channel.pid, tid, msgPid, bookingLogId: sibling.id },
      });
    }
    return { ok: true };
  }

  /** Gửi lại đúng nội dung 1 tin đặt xe (cho mọi chứng từ của tin) thành tin mới. */
  async resendDeliveryBooking(
    actor: ChatActor,
    logId: number,
    opts: { confirmed?: boolean; canOrders: boolean },
  ) {
    const log = await this.deliveryBookingLog(logId, opts.canOrders);
    const text = String(bookingMeta(log.metadata).text ?? '').trim();
    if (!text) throw new BadRequestException('Tin đặt xe này không còn nội dung để gửi lại');
    // Chứng từ của tin theo thứ tự trong tin, bỏ chứng từ đã bị xoá
    const batch = await this.deliveryBookingBatch(log);
    const docOf = await this.bookingDocsByCode(
      batch.map((l) => l.entityCode ?? '').filter(Boolean),
      log.entityType === 'orders',
    );
    const docs = batch
      .map((l) => docOf.get(l.entityCode ?? ''))
      .filter((d): d is BookingDoc => !!d && batch.some((l) => l.entityType === d.entityType && Number(l.entityId) === d.id));
    if (!docs.length) throw new NotFoundException('Không còn chứng từ nào của tin này');
    return this.sendDeliveryBooking(actor, { docs, text, confirmed: opts.confirmed, resendOf: log.id });
  }

  /** Mã chứng từ → loại + id (hóa đơn & phiếu ký gửi, hoặc đơn đặt hàng). */
  private async bookingDocsByCode(codes: string[], orders: boolean): Promise<Map<string, BookingDoc>> {
    const out = new Map<string, BookingDoc>();
    if (!codes.length) return out;
    const where = { code: { in: codes } };
    const select = { id: true, code: true };
    if (orders) {
      for (const d of await this.prisma.order.findMany({ where, select })) out.set(d.code, { ...d, entityType: 'orders' });
      return out;
    }
    const [invoices, consignments] = await Promise.all([
      this.prisma.invoice.findMany({ where, select }),
      this.prisma.consignment.findMany({ where, select }),
    ]);
    for (const d of invoices) out.set(d.code, { ...d, entityType: 'invoices' });
    for (const d of consignments) out.set(d.code, { ...d, entityType: 'consignments' });
    return out;
  }

  private async deliveryBookingLog(logId: number, canOrders: boolean) {
    const log = await this.prisma.auditLog.findUnique({
      where: { id: logId },
      select: {
        id: true,
        actionCode: true,
        createdAt: true,
        userId: true,
        entityType: true,
        entityId: true,
        entityCode: true,
        metadata: true,
      },
    });
    if (!log || log.actionCode !== DELIVERY_BOOKING_CODE) {
      throw new NotFoundException('Không tìm thấy tin đặt xe');
    }
    if (log.entityType === 'orders' && !canOrders) {
      throw new ForbiddenException('Bạn không có quyền thực hiện thao tác này. Cần quyền: orders:update');
    }
    return log;
  }

  /**
   * Nhật ký các chứng từ cùng 1 tin đặt xe (theo `batchId`; nhật ký cũ: cùng người gửi, cùng nội
   * dung, ghi trong vòng vài giây). Luôn gồm chính nhật ký `log`.
   */
  private async deliveryBookingBatch(log: {
    id: number;
    createdAt: Date;
    userId: number;
    entityType: string;
    metadata: Prisma.JsonValue;
  }) {
    const meta = bookingMeta(log.metadata);
    const t = log.createdAt.getTime();
    const rows = await this.prisma.auditLog.findMany({
      where: {
        actionCode: DELIVERY_BOOKING_CODE,
        // Tin mới có batchId: gộp được hóa đơn + phiếu ký gửi; nhật ký cũ chỉ 1 loại chứng từ
        ...(meta.batchId ? {} : { entityType: log.entityType }),
        userId: log.userId,
        createdAt: { gte: new Date(t - 15_000), lte: new Date(t + 15_000) },
      },
      orderBy: { id: 'asc' },
      select: { id: true, entityType: true, entityId: true, entityCode: true, metadata: true },
    });
    const same = rows.filter((r) => {
      const m = bookingMeta(r.metadata);
      return meta.batchId ? m.batchId === meta.batchId : !m.batchId && m.text === meta.text;
    });
    return same.some((r) => r.id === log.id)
      ? same
      : [{ id: log.id, entityType: log.entityType, entityId: null, entityCode: null, metadata: log.metadata }, ...same];
  }

  /** pid tin đặt xe do kênh gửi vào nhóm: cùng nội dung, gần giờ gửi nhất (trong 5 phút). */
  private async findDeliveryMessage(pagePid: string, text: string, sentAt: Date): Promise<string | null> {
    const want = normalizeMessageText(text);
    if (!want) return null;
    const messages = await this.smaxApi.getMessages(
      pagePid,
      this.deliveryBooking.tid,
      new Date(sentAt.getTime() + 2 * 60_000).toISOString(),
    );
    let best: { pid: string; diff: number } | null = null;
    for (const m of messages) {
      if (m.sender_pid !== pagePid || normalizeMessageText(m.message ?? '') !== want) continue;
      const diff = Math.abs(new Date(m.created_at).getTime() - sentAt.getTime());
      if (diff <= 5 * 60_000 && (!best || diff < best.diff)) best = { pid: m.pid, diff };
    }
    return best?.pid ?? null;
  }

  private async deliveryBookingChannel(): Promise<SmaxPage> {
    const page = (await this.smaxApi.listPages()).find((p) => p.pid === this.deliveryBooking.pagePid);
    if (!page) throw new NotFoundException('Kênh Zalo đặt xe không còn trên Smax');
    return page;
  }

  /**
   * 1 lượt gửi → các lần gọi Smax: tin chữ, mọi ảnh trong 1 tin (album), rồi
   * mỗi video/tệp 1 tin riêng. Chữ KHÔNG gộp vào tin ảnh: Smax bỏ mất phần chữ
   * khi gửi kèm `images` (đã thử 26/10). Video đi qua `file` (zaloweb không có
   * trường video) → Zalo hiện dạng tệp tải về.
   */
  private buildSteps(
    text: string,
    attachments: ChatAttachmentInput[],
    urls: string[],
    // Ảnh có sẵn URL công khai (ảnh sản phẩm, QR) — gộp chung album
    extraImages: string[] = [],
    imagesFirst = false,
  ) {
    const images = [...urls.filter((_, i) => attachments[i].kind === 'image'), ...extraImages];
    const steps: { label: string; content: ZalowebContent }[] = [];
    if (text) steps.push({ label: 'tin chữ', content: { message: text } });
    if (images.length) {
      const step = { label: 'ảnh', content: { images } };
      if (imagesFirst) steps.unshift(step);
      else steps.push(step);
    }
    attachments.forEach((a, i) => {
      if (a.kind !== 'image') steps.push({ label: `"${a.name}"`, content: { file: urls[i] } });
    });
    return steps;
  }

  /** URL ảnh sản phẩm theo id (giữ thứ tự chọn); chỉ nhận ảnh https Smax tải được. */
  private async productImageUrls(ids: number[]): Promise<string[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.productImage.findMany({
      where: { id: { in: ids } },
      select: { id: true, image: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r.image]));
    return ids.map((id) => {
      const url = byId.get(id);
      if (!url || !/^https:\/\//.test(url)) {
        throw new BadRequestException('Ảnh sản phẩm không hợp lệ hoặc không có link công khai');
      }
      return url;
    });
  }

  /** URL ảnh Báo đơn theo id (giữ thứ tự chọn); chỉ nhận ảnh https Smax tải được. */
  private async packingSlipImageUrls(ids: number[]): Promise<string[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.packingSlipImage.findMany({
      where: { id: { in: ids } },
      select: { id: true, imageUrl: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r.imageUrl]));
    return ids.map((id) => {
      const url = byId.get(id);
      if (!url || !/^https:\/\//.test(url)) {
        throw new BadRequestException('Ảnh báo đơn không hợp lệ hoặc không có link công khai');
      }
      return url;
    });
  }

  /** Chỉ nhận file do uploadAttachments lưu → không gửi được URL tùy ý ra Zalo. */
  private publicMediaUrl(path: string): string {
    if (!/^smax-chat\/(?:[0-9a-f]{16}\/)?[\w.-]+$/.test(path) || path.includes('..')) {
      throw new BadRequestException('Tệp đính kèm không hợp lệ');
    }
    if (!existsSync(join(process.cwd(), 'uploads', path))) {
      throw new BadRequestException('Tệp đính kèm không còn trên máy chủ, hãy tải lên lại');
    }
    if (!this.mediaPublicUrl) {
      throw new BadRequestException(
        'Chưa cấu hình SMAX_MEDIA_PUBLIC_URL (domain https công khai của backend) — chưa gửi được tệp qua Zalo',
      );
    }
    return `${this.mediaPublicUrl}/uploads/${path}`;
  }

  /**
   * Lưu ID hội thoại cho khách: số Zalo (Zalo cá nhân), hoặc tid kênh khác (fb…, zl…, sp…) kèm
   * pagePid. Mỗi khách 1 ID Zalo cá nhân và 1 hội thoại trực tiếp mỗi kênh khác (gắn lại = thay).
   */
  async createContact(
    customerId: number,
    actor: { id: number; name: string },
    dto: { kind: 'user' | 'group'; zaloId: string; name?: string; pagePid?: string; keepExisting?: boolean; globalId?: string },
  ) {
    const contact = await this.saveContact(customerId, actor.id, dto);
    // Lead chưa gắn có cùng ID Zalo (tra khi chuyển giao) / cùng hội thoại → tự gắn vào khách
    const linkedLead = await this.leadLink
      ?.linkByContact(customerId, contact, actor)
      .catch((e) => {
        this.logger.warn(`Gắn lead theo ID Zalo khách ${customerId} lỗi: ${(e as Error).message}`);
        return null;
      });
    return { ...contact, linkedLead: linkedLead ?? null };
  }

  private async saveContact(
    customerId: number,
    actorId: number,
    dto: { kind: 'user' | 'group'; zaloId: string; name?: string; pagePid?: string; keepExisting?: boolean; globalId?: string },
  ) {
    // tid Zalo cá nhân ("zlw" + số) → lưu số như ID nhập tay
    const zaloId = (dto.zaloId || '').trim().replace(/^zlw(?=\d+$)/, '');
    const isTid = !/^\d+$/.test(zaloId);
    if (isTid ? !THREAD_TID.test(zaloId) : !/^\d{5,25}$/.test(zaloId)) {
      throw new BadRequestException('ID Zalo chỉ gồm chữ số');
    }
    let pagePid: string | null = null;
    if (isTid) {
      pagePid = dto.pagePid?.trim() || null;
      const page = pagePid ? (await this.smaxApi.listPages()).find((p) => p.pid === pagePid) : null;
      if (!page || page.platform === 'zaloweb') {
        throw new BadRequestException('Hội thoại cần kèm đúng kênh (không phải Zalo cá nhân) trên Smax');
      }
    } else {
      // Cùng 1 người / 1 nhóm, mỗi tài khoản Zalo thấy 1 số khác → ghi tài khoản (kênh) thấy số này
      pagePid = await this.zaloPagePid(zaloId, dto.pagePid);
    }
    // Mã chung Zalo (chỉ số Zalo cá nhân / nhóm): tài khoản Zalo khác cũng thấy liên kết này
    const globalId = isTid ? null : cleanGlobalId(dto.globalId);
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true },
    });
    if (!customer) throw new NotFoundException('Khách hàng không tồn tại');
    if (dto.kind === 'user') {
      // 1 ID cá nhân mỗi kênh: thay ID cùng kênh (hoặc chính số này), giữ ID của kênh khác
      const existing = (
        await this.prisma.customerZaloContact.findMany({ where: { customerId, kind: 'user' } })
      ).find((c) =>
        isTid
          ? !isZaloContact(c) && c.pagePid === pagePid
          : isZaloContact(c) && (c.zaloId === zaloId || c.pagePid === pagePid),
      );
      if (existing && dto.keepExisting && existing.zaloId !== zaloId) {
        // "Gắn thêm khách" từ hội thoại: không âm thầm thay số Zalo khách đang dùng trên kênh này
        throw new ConflictException('Khách đã gắn số Zalo khác trên tài khoản Zalo này — đổi ở "ID Zalo của khách"');
      }
      if (existing) {
        return this.prisma.customerZaloContact.update({
          where: { id: existing.id },
          data: { zaloId, pagePid, name: dto.name?.trim() || null, ...(globalId ? { globalId } : {}) },
        });
      }
    }
    try {
      return await this.prisma.customerZaloContact.create({
        data: {
          customerId,
          kind: dto.kind,
          zaloId,
          pagePid,
          globalId,
          name: dto.name?.trim() || null,
          createdById: actorId,
        },
      });
    } catch (e: any) {
      if (e?.code === 'P2002') {
        throw new ConflictException('ID Zalo này đã được thêm cho khách');
      }
      throw e;
    }
  }

  /** Kênh Zalo cá nhân thấy số Zalo (người / nhóm): kênh gửi kèm nếu hợp lệ, không thì dò trên Smax; lỗi → null (như cũ). */
  private async zaloPagePid(zaloId: string, hint?: string): Promise<string | null> {
    try {
      const pids = (await this.smaxApi.listPages()).filter((p) => p.platform === 'zaloweb').map((p) => p.pid);
      const h = hint?.trim();
      if (h && pids.includes(h)) return h;
      const tid = `${ZALOWEB_PREFIX}${zaloId}`;
      return (await this.smaxApi.findThreadPages(pids, [tid])).get(tid) ?? null;
    } catch (e) {
      this.logger.warn(`Không dò được kênh của số Zalo ${zaloId}: ${(e as Error).message}`);
      return null;
    }
  }

  async updateContact(
    customerId: number,
    contactId: number,
    dto: { name?: string },
  ) {
    await this.getContact(customerId, contactId);
    return this.prisma.customerZaloContact.update({
      where: { id: contactId },
      data: { name: dto.name?.trim() || null },
    });
  }

  async deleteContact(customerId: number, contactId: number) {
    await this.getContact(customerId, contactId);
    await this.prisma.customerZaloContact.delete({ where: { id: contactId } });
    return { ok: true };
  }

  /** Nhóm Zalo có cả kênh của người gọi và khách (theo ID Zalo cá nhân đã lưu). */
  async scanSharedGroups(
    customerId: number,
    actorId: number,
    pagePid: string,
    refresh = false,
  ) {
    const channel = await this.assertOwnChannel(actorId, pagePid, true);
    const contacts = (
      await this.prisma.customerZaloContact.findMany({
        where: { customerId },
      })
    ).filter(isZaloContact);
    // Số Zalo của khách trên đúng tài khoản này (ID cũ chưa rõ kênh: dùng như trước)
    const users = contacts.filter((c) => c.kind === 'user');
    const user = users.find((c) => c.pagePid === channel.pid) ?? users.find((c) => !c.pagePid);
    if (!user) {
      throw new BadRequestException(
        users.length
          ? `ID Zalo cá nhân của khách thuộc kênh khác — tra SĐT trên kênh "${channel.name}" để quét nhóm chung`
          : 'Cần ID Zalo cá nhân của khách để quét nhóm chung',
      );
    }

    let cached = this.groupIndex.get(channel.pid);
    if (!cached || refresh || Date.now() - cached.at > GROUP_INDEX_TTL_MS) {
      cached = { at: Date.now(), groups: this.smaxApi.listGroupThreads(channel.pid) };
      this.groupIndex.set(channel.pid, cached);
      // Lỗi thì bỏ cache để lần sau quét lại
      cached.groups.catch(() => this.groupIndex.delete(channel.pid));
    }
    const groups = await cached.groups;

    const memberPid = `${ZALOWEB_PREFIX}${user.zaloId}`;
    const saved = new Set(
      contacts.filter((c) => c.kind === 'group').map((c) => c.zaloId),
    );
    return {
      groups: groups
        .filter((g) => g.memberPids.includes(memberPid))
        .map((g) => ({
          zaloId: g.zaloId,
          name: g.name,
          memberCount: g.memberPids.length,
          lastMessageAt: g.lastMessageAt,
          avatar: g.avatar,
          memberPreview: g.memberPreview,
          saved: saved.has(g.zaloId),
        })),
      scannedAt: new Date(cached.at).toISOString(),
      // Smax chỉ trả tối đa 500 nhóm hoạt động gần nhất
      truncated: groups.length >= GROUP_SCAN_LIMIT,
    };
  }

  /**
   * Thông tin chuyển khoản để gửi kèm tin công nợ: tài khoản ngân hàng gắn với
   * chính người dùng đang chat (như QR trên mẫu in hóa đơn) + ảnh VietQR đúng
   * số nợ (chỉ khi được xem công nợ), nội dung = mã khách.
   */
  async getPaymentInfo(customerId: number, actor: ChatActor) {
    const [customer, mapping] = await Promise.all([
      this.prisma.customer.findUnique({
        where: { id: customerId },
        select: { code: true, totalDebt: true },
      }),
      this.prisma.userBankAccount.findUnique({
        where: { userId: actor.id },
        include: { bankAccount: true },
      }),
    ]);
    if (!customer) throw new NotFoundException('Khách hàng không tồn tại');
    const bank = mapping?.bankAccount;
    if (!bank?.bankCode || !bank.accountNumber) return { bank: null, qrUrl: null, amount: null };
    const amount = actor.canViewDebt ? Math.max(0, Number(customer.totalDebt)) : null;
    return {
      bank: {
        bankName: bank.bankName,
        accountNumber: bank.accountNumber,
        accountHolder: bank.accountHolder,
      },
      amount,
      qrUrl: vietQrUrl(bank, amount ?? 0, customer.code ?? ''),
    };
  }

  /**
   * Hội thoại mới nhất trên kênh của người gọi, khớp khách POS: theo ID đã lưu (mở được ngay),
   * hoặc gợi ý theo mã khách trong tên nhóm / SĐT khách Smax thu được (Facebook…).
   * Không truyền pagePid = mọi kênh Zalo cá nhân; truyền pagePid = đúng kênh đó (mọi nền tảng).
   */
  async recentChats(
    actorId: number,
    pagePid?: string,
    limit = 30,
    q?: string,
    fresh = false,
    // Hội thoại lấy sẵn từ DB lưu tin (Trợ lý AI) → bỏ bước gọi Smax, giữ phần gắn khách / nhãn
    preloaded?: SmaxRecentThread[],
  ) {
    // Thanh thu gọn xin thêm khi bấm "…" (Smax: 100 hội thoại ~2s, nên chỉ lấy khi cần)
    const take = Math.min(200, Math.max(10, Math.round(limit)));
    const keyword = q?.trim().slice(0, 100) || undefined;
    const channels = (await this.myChannels(actorId)).filter(
      (c) => !c.missing && (pagePid ? c.pagePid === pagePid : c.platform === 'zaloweb'),
    );
    if (!channels.length) return { items: [] };
    const pagePids = channels.map((c) => c.pagePid).sort();
    const key = `${pagePids.join(',')}:${take}:${keyword ?? ''}`;
    let cached = this.recentCache.get(key);
    // fresh (nút ⟳): lấy mới, nhưng dùng chung kết quả vừa lấy < 2s (bấm liên tục / nhiều người cùng kênh)
    if (!preloaded && (!cached || Date.now() - cached.at > (fresh ? 2_000 : RECENT_TTL_MS))) {
      // Mỗi từ khoá tìm là 1 mục cache → dọn mục hết hạn để map không phình
      for (const [k, v] of this.recentCache) if (Date.now() - v.at > RECENT_TTL_MS) this.recentCache.delete(k);
      cached = { at: Date.now(), threads: this.smaxApi.listRecentThreads(pagePids, take, keyword) };
      this.recentCache.set(key, cached);
      cached.threads.catch(() => this.recentCache.delete(key));
    }
    // preloaded: không gọi Smax (khối trên bỏ qua) → cached chỉ dùng khi không có preloaded
    let threads = preloaded ?? (await cached!.threads);
    // Tên gợi nhớ Zalo của kênh ưu tiên hơn tên Smax (như app Smax); không sửa mảng trong cache
    const zalowebPages = [...new Set(threads.filter((t) => !t.isGroup && /^zlw\d+$/.test(t.tid)).map((t) => t.pagePid))];
    const aliasByPage = new Map(
      await Promise.all(zalowebPages.map(async (pid) => [pid, await this.zaloAliases(pid)] as const)),
    );
    threads = threads.map((t) => {
      const alias = t.isGroup ? undefined : aliasByPage.get(t.pagePid)?.get(t.tid);
      return alias ? { ...t, name: alias } : t;
    });
    // Smax khớp cả thành viên nhóm & nội dung tin → chỉ giữ hội thoại khớp tên Zalo / tên nhóm
    if (keyword) threads = threads.filter((t) => foldVi(t.name).includes(foldVi(keyword)));

    const waiting = this.waitingAlerts(threads);
    // Nhân viên đã bấm "Bỏ qua" cho đúng tin khách đang chờ → không báo nữa
    if (waiting.size) {
      const skips = await this.prisma.auditLog
        .findMany({
          where: {
            actionCode: AUDIT_WAIT_SKIP,
            entityId: { in: [...waiting.keys()] },
            createdAt: { gte: new Date(Date.now() - WAIT_LOOKBACK_DAYS * 86_400_000) },
          },
          select: { entityId: true, metadata: true },
        })
        .catch(() => []);
      for (const s of skips) {
        const since = (s.metadata as { since?: string } | null)?.since;
        if (s.entityId && since && sameWaitSince(waiting.get(s.entityId)?.since, since)) waiting.delete(s.entityId);
      }
    }
    // Nhãn phân loại (AI khi nhân viên bấm "Phân loại", hoặc gắn tay) — lỗi đọc nhãn không chặn danh sách
    const labels: {
      pagePid: string;
      tid: string;
      label: string;
      reason: string | null;
      pending: boolean;
      lastMessageAt: Date | null;
      manual: boolean;
    }[] = await this.prisma.aiThreadLabel
      .findMany({
        where: { tid: { in: threads.map((t) => t.tid) } },
        select: { pagePid: true, tid: true, label: true, reason: true, pending: true, lastMessageAt: true, manual: true },
      })
      .catch(() => []);
    // Kênh đã bật phân loại từng tin (Message Intelligence): nhãn hội thoại suy tự động, thay nút "Phân loại"
    const intelPagePids =
      preloaded || !this.intelQuery ? [] : await this.intelQuery.coveredPagePids(pagePids).catch(() => []);
    const intelLabels = intelPagePids.length
      ? await this.intelQuery!.threadLabels(threads.filter((t) => intelPagePids.includes(t.pagePid))).catch(
          () => new Map<string, never>(),
        )
      : new Map<string, never>();
    // Hội thoại loại trừ khỏi phân loại tin (không gửi AI): menu chuột phải của quản trị đổi qua lại
    const intelExcluded =
      preloaded || !this.intelQuery
        ? new Set<string>()
        : await this.intelQuery.excludedKeys(threads).catch(() => new Set<string>());
    const labelOf = (t: SmaxRecentThread) => {
      const l = labels.find((x) => x.tid === t.tid && x.pagePid === t.pagePid);
      // Gắn tay vẫn ưu tiên; kênh đã bật phân loại tin → nhãn tự động (bỏ nhãn AI cũ của nút "Phân loại")
      if (intelPagePids.includes(t.pagePid) && !l?.manual) {
        const auto = intelLabels.get(`${t.pagePid}:${t.tid}`);
        return auto
          ? { label: auto.label, reason: auto.reason, pending: auto.pending, manual: false, stale: auto.stale, auto: true }
          : null;
      }
      if (!l) return null;
      return {
        label: l.label,
        reason: l.reason,
        pending: l.pending,
        manual: l.manual,
        // Có tin mới sau lúc gắn nhãn → nhãn cũ
        stale: !!t.lastMessageAt && !!l.lastMessageAt && new Date(t.lastMessageAt).getTime() > l.lastMessageAt.getTime() + 1_000,
      };
    };

    // ID đã lưu: số Zalo (Zalo cá nhân) hoặc tid (kênh khác)
    const zalowebTid = (t: SmaxRecentThread) => /^zlw\d+$/.test(t.tid);
    const idOf = (t: SmaxRecentThread) => (zalowebTid(t) ? t.tid.slice(ZALOWEB_PREFIX.length) : t.tid);
    const zaloIds = threads.map(idOf);
    // Zalo cá nhân: mã chung của người / nhóm → khớp cả liên kết gắn từ tài khoản Zalo khác
    const globalIds = [
      ...new Set(threads.filter(zalowebTid).flatMap((t) => cleanGlobalId(t.globalId) ?? [])),
    ];
    const threadKey = (t: SmaxRecentThread) => ({
      zaloId: idOf(t),
      pagePid: t.pagePid,
      zaloweb: zalowebTid(t),
      isGroup: t.isGroup,
      globalId: t.globalId,
    });
    const codes = [
      ...new Set(threads.flatMap((t) => t.name.match(CUSTOMER_CODE_IN_NAME) ?? []).map((c) => c.toUpperCase())),
    ];
    // Hội thoại đã gắn lead (trang Lead) → hiện "Lead · tên", tránh tạo trùng; SĐT lead dùng để gợi ý khách
    const leadConvs = await this.prisma.leadConversation.findMany({
      where: { tid: { in: threads.map((t) => t.tid) } },
      select: {
        tid: true,
        pagePid: true,
        lead: { select: { id: true, name: true, status: true, phoneNormalized: true } },
      },
    });
    const leadOf = (t: SmaxRecentThread) => leadConvs.find((l) => l.tid === t.tid && l.pagePid === t.pagePid)?.lead;
    // SĐT để gợi ý gắn khách POS (kênh khác Zalo cá nhân): Smax thu được, có trong tin, SĐT lead
    const phonesOf = (t: SmaxRecentThread): string[] =>
      zalowebTid(t)
        ? []
        : [
            ...new Set(
              [...t.phones, ...(t.lastMessage.match(PHONE_IN_TEXT) ?? []), leadOf(t)?.phoneNormalized ?? '']
                .map((p) => normalizeVnPhone(p))
                .filter((p): p is string => !!p),
            ),
          ];
    const phones = [...new Set(threads.flatMap(phonesOf))];
    const [contacts, byCode, byPhone] = await Promise.all([
      this.prisma.customerZaloContact.findMany({
        where: globalIds.length
          ? { OR: [{ zaloId: { in: zaloIds } }, { globalId: { in: globalIds } }] }
          : { zaloId: { in: zaloIds } },
        select: {
          id: true,
          kind: true,
          zaloId: true,
          pagePid: true,
          globalId: true,
          customer: { select: { id: true, code: true, name: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.customer.findMany({
        where: { code: { in: codes } },
        select: { id: true, code: true, name: true },
      }),
      // SĐT khách có thể kèm hậu tố trùng (".1") → so đầu chuỗi
      phones.length
        ? this.prisma.customer.findMany({
            where: {
              OR: phones.flatMap((p) => [{ contactNumber: { startsWith: p } }, { phone: { startsWith: p } }]),
            },
            select: { id: true, code: true, name: true, contactNumber: true, phone: true },
            take: 100,
          })
        : Promise.resolve(
            [] as { id: number; code: string | null; name: string; contactNumber: string | null; phone: string | null }[],
          ),
    ]);
    // Danh sách chat POS (không phải Trợ lý AI đọc DB): tự gắn hội thoại chưa gắn khi chắc chắn
    if (!preloaded) {
      const open = threads.filter(
        (t) =>
          !t.isComment &&
          !leadOf(t) &&
          !contactsForThread(contacts, threadKey(t)).length,
      );
      contacts.push(...(await this.autoLink(actorId, open, byCode)));
    }
    // 1 nhóm có thể gắn nhiều khách (vd nhóm chung các chi nhánh) → giữ tất cả, khách gắn trước đứng đầu
    this.backfillGlobalIds(
      threads.map((t) => ({ contacts: contactsForThread(contacts, threadKey(t)), zaloId: idOf(t), globalId: zalowebTid(t) ? t.globalId : null })),
    );
    const customerByCode = new Map(byCode.map((c) => [c.code!.toUpperCase(), c]));
    const channelName = new Map(channels.map((c) => [c.pagePid, c.name]));

    return {
      items: threads.map((t) => {
        const zaloId = idOf(t);
        // ID chỉ khớp hội thoại trên đúng kênh của nó (số Zalo cũ chưa rõ kênh: mọi kênh Zalo cá nhân); tài khoản
        // Zalo khác đã gắn cùng người / nhóm → khớp theo mã chung
        const linked = contactsForThread(contacts, threadKey(t));
        const contact = linked[0];
        const codeMatch = contact
          ? undefined
          : (t.name.match(CUSTOMER_CODE_IN_NAME) ?? [])
              .map((c) => customerByCode.get(c.toUpperCase()))
              .find(Boolean);
        const tPhones = phonesOf(t);
        const lead = leadOf(t);
        const phoneMatch =
          contact || codeMatch
            ? undefined
            : byPhone.find((c) => tPhones.some((p) => (c.contactNumber ?? '').startsWith(p) || (c.phone ?? '').startsWith(p)));
        return {
          tid: t.tid,
          zaloId,
          pagePid: t.pagePid,
          platform: t.platform,
          isComment: t.isComment,
          phones: t.phones,
          lead: lead ? { id: lead.id, name: lead.name, status: lead.status } : null,
          // Messenger: bật/tắt Meta Business AI ngay trên danh sách (bật cần SMAX_USER_TOKEN)
          controlledBy: t.controlledBy,
          canPassControlAI: t.platform === 'facebook' && !t.isComment && this.smaxApi.canReact,
          canReply: t.canReply,
          channelName: channelName.get(t.pagePid) ?? '',
          name: t.name,
          isGroup: t.isGroup,
          lastMessage: t.lastMessage === 'attach' ? '[Tệp/ảnh]' : t.lastMessage,
          lastMessageAt: t.lastMessageAt,
          unread: t.unread,
          // Khách chờ quá 30 phút giờ làm (không tắt được; hết khi bên mình trả lời)
          waiting: waiting.get(`${t.pagePid}:${t.tid}`) ?? null,
          aiLabel: labelOf(t),
          intelExcluded: intelExcluded.has(`${t.pagePid}:${t.tid}`),
          messageCount: t.messageCount,
          avatar: t.avatar,
          memberPreview: t.memberPreview,
          smaxUrl: `https://smax.ai/bizs/${this.smaxApi.bizAlias}/chats/${t.pagePid}?tid=${t.tid}`,
          // linked: đã lưu ID → mở ngay; byCode / byPhone: gợi ý theo mã khách trong tên nhóm / SĐT
          match: contact
            ? {
                type: 'linked' as const,
                customer: contact.customer,
                contactId: contact.id,
                kind: contact.kind,
                customers: linked.map((c) => ({ ...c.customer, contactId: c.id })),
              }
            : codeMatch
              ? { type: 'byCode' as const, customer: codeMatch }
              : phoneMatch
                ? { type: 'byPhone' as const, customer: { id: phoneMatch.id, code: phoneMatch.code, name: phoneMatch.name } }
                : null,
        };
      }),
      intelPagePids,
    };
  }

  /**
   * Khách POS của 1 hội thoại, cho client chat ngoài POS (app Olaz đăng nhập
   * chính tài khoản Zalo của kênh). Cùng luật với `recentChats`: khớp ID đã lưu,
   * chưa gắn (và chưa có lead) thì tự gắn khi chắc chắn (`autoLink`), không thì
   * gợi ý theo mã KH… trong tên. Không gọi Smax.
   */
  async threadMatch(actorId: number, pagePid: string, tid: string, name?: string, isGroup = false, globalId?: string) {
    // Zalo cá nhân (Salo / Salo2): tài khoản Zalo đăng nhập Salo ("zlw" + uid) đã liên kết tài khoản POS này (Salo báo
    // qua `salo/links`) được coi là 1 kênh của người dùng, mang quyền của tài khoản POS đó — không cần là kênh Smax.
    // Còn lại (chưa liên kết Salo, kênh Facebook, OA…) vẫn phải là kênh Smax của bạn.
    const personalZalo = /^zlw\d+$/.test(pagePid) && /^zlw\d+$/.test(tid);
    if (!personalZalo || !(await this.isSaloZaloAccount(actorId, pagePid))) {
      await this.assertOwnChannel(actorId, pagePid);
    }
    if (!THREAD_TID.test(tid)) throw new BadRequestException('Hội thoại không hợp lệ');
    const zaloweb = /^zlw\d+$/.test(tid);
    const zaloId = zaloweb ? tid.slice(ZALOWEB_PREFIX.length) : tid;
    const gid = zaloweb ? cleanGlobalId(globalId) : null;
    const [contacts, leadConv] = await Promise.all([
      this.prisma.customerZaloContact.findMany({
        where: gid ? { OR: [{ zaloId }, { globalId: gid }] } : { zaloId },
        select: {
          id: true,
          kind: true,
          zaloId: true,
          pagePid: true,
          globalId: true,
          customer: { select: { id: true, code: true, name: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.leadConversation.findFirst({
        where: { tid, pagePid },
        select: { lead: { select: { id: true, name: true, status: true } } },
      }),
    ]);
    // ID chỉ khớp hội thoại trên đúng kênh của nó (số Zalo cũ chưa rõ kênh: mọi kênh Zalo cá nhân); tài khoản Zalo
    // khác đã gắn cùng người / nhóm → khớp theo mã chung
    let linked = contactsForThread(contacts, { zaloId, pagePid, zaloweb, isGroup, globalId: gid });
    this.backfillGlobalIds([{ contacts: linked, zaloId, globalId: gid }]);
    const codes = linked.length
      ? []
      : [...new Set((name ?? '').match(CUSTOMER_CODE_IN_NAME) ?? [])].map((c) => c.toUpperCase());
    const byCode = codes.length
      ? await this.prisma.customer.findMany({
          where: { code: { in: codes } },
          select: { id: true, code: true, name: true },
        })
      : [];
    // Như danh sách chat POS: hội thoại chưa gắn, chưa có lead → tự gắn khi chắc chắn
    let autoLinked = false;
    if (!linked.length && !leadConv && name?.trim()) {
      const thread = { tid, pagePid, name: name.trim(), isGroup, isComment: false, globalId: gid } as SmaxRecentThread;
      const done = await this.autoLink(actorId, [thread], byCode);
      if (done.length) {
        linked = done;
        autoLinked = true;
      }
    }
    const contact = linked[0];
    const codeMatch = contact
      ? undefined
      : codes.map((c) => byCode.find((b) => b.code?.toUpperCase() === c)).find(Boolean);
    return {
      pagePid,
      tid,
      zaloId,
      autoLinked,
      lead: leadConv?.lead ?? null,
      match: contact
        ? {
            type: 'linked' as const,
            customer: contact.customer,
            contactId: contact.id,
            kind: contact.kind,
            customers: linked.map((c) => ({ ...c.customer, contactId: c.id })),
          }
        : codeMatch
          ? { type: 'byCode' as const, customer: codeMatch }
          : null,
    };
  }

  private salelessNames() {
    if (!this.salelessCache || Date.now() - this.salelessCache.at > 10 * 60_000) {
      const map = this.prisma.customer
        .findMany({
          where: { name: { contains: '(sale', mode: 'insensitive' }, isActive: true },
          select: { id: true, code: true, name: true },
        })
        .then((rows) => {
          const m = new Map<string, (typeof rows)[number][]>();
          for (const c of rows) {
            const name = normName(c.name);
            if (!SALE_TAG.test(name)) continue;
            const k = name.replace(SALE_TAG, '').toLowerCase();
            m.set(k, [...(m.get(k) ?? []), c]);
          }
          return m;
        });
      this.salelessCache = { at: Date.now(), map };
      map.catch(() => (this.salelessCache = undefined));
    }
    return this.salelessCache.map;
  }

  /**
   * Khách theo tin "Báo đơn BD… / Hoá đơn: HD… / Khách hàng: …" trong hội thoại (kho tin DB): khách của hoá
   * đơn, tên khách trong tin phải trùng tên khách POS. Mọi tin báo đơn của hội thoại phải cùng 1 khách, hoặc
   * cặp mã A1/A2 của cùng khách (KH… và KH….1) → trả cả cặp; khác khách (vd nhóm nội bộ nhận báo đơn nhiều
   * khách) → null (không gắn). Không có tin báo đơn → không có mục.
   */
  private async reportedCustomers(threads: SmaxRecentThread[]) {
    type Reported = { customer: { id: number; code: string | null; name: string }; invoice: string };
    const out = new Map<string, Reported[] | null>();
    if (!threads.length) return out;
    const rows = await this.prisma.smaxMessage.findMany({
      where: {
        pagePid: { in: [...new Set(threads.map((t) => t.pagePid))] },
        tid: { in: threads.map((t) => t.tid) },
        text: { contains: 'Báo đơn BD' },
      },
      select: { pagePid: true, tid: true, text: true },
    });
    const reports = rows.flatMap((r) => {
      const text = r.text.normalize('NFC');
      const invoice = text.match(/H(?:oá|óa) đơn:\s*(HD[\w.]+)/)?.[1];
      const name = text.match(/Khách hàng:\s*([^\n]+)/)?.[1];
      return invoice && name ? [{ key: `${r.pagePid}:${r.tid}`, invoice, name: normName(name).toLowerCase() }] : [];
    });
    if (!reports.length) return out;
    const invoices = await this.prisma.invoice.findMany({
      where: { code: { in: [...new Set(reports.map((r) => r.invoice))] } },
      select: { code: true, customer: { select: { id: true, code: true, name: true } } },
    });
    const byCode = new Map(invoices.map((i) => [i.code, i.customer]));
    // Mã khách bỏ hậu tố ".1" / ".01": KH003326 và KH003326.1 là cặp A1/A2 của cùng khách
    const base = (c: { id: number; code: string | null }) => c.code?.replace(/\.\d+$/, '') ?? `#${c.id}`;
    for (const r of reports) {
      const prev = out.get(r.key);
      if (prev === null) continue;
      const customer = byCode.get(r.invoice);
      const ok =
        !!customer &&
        normName(customer.name).toLowerCase() === r.name &&
        (!prev || base(prev[0].customer) === base(customer));
      if (!ok) out.set(r.key, null);
      else if (!prev) out.set(r.key, [{ customer, invoice: r.invoice }]);
      else if (!prev.some((p) => p.customer.id === customer.id)) prev.push({ customer, invoice: r.invoice });
    }
    return out;
  }

  /**
   * Ghi mã chung Zalo cho liên kết của chính kênh chưa có (liên kết cũ / gắn trên POS web): từ đó tài khoản Zalo khác
   * cùng thấy người / nhóm này cũng khớp. Chạy nền, lỗi bỏ qua.
   */
  private backfillGlobalIds(
    items: { contacts: { id: number; zaloId: string; globalId?: string | null }[]; zaloId: string; globalId?: string | null }[],
  ) {
    const byGid = new Map<string, number[]>();
    for (const it of items) {
      const gid = cleanGlobalId(it.globalId);
      if (!gid) continue;
      for (const c of it.contacts) {
        if (c.zaloId === it.zaloId && !c.globalId && isZaloContact(c)) byGid.set(gid, [...(byGid.get(gid) ?? []), c.id]);
      }
    }
    if (!byGid.size) return;
    void (async () => {
      for (const [globalId, ids] of byGid) {
        await this.prisma.customerZaloContact.updateMany({ where: { id: { in: ids }, globalId: null }, data: { globalId } });
      }
    })().catch((e) => this.logger.warn(`Ghi mã chung Zalo lỗi: ${(e as Error).message}`));
  }

  /**
   * Tự gắn hội thoại chưa gắn với khách POS khi chắc chắn: tên chứa đúng 1 mã khách có thật, hoặc tên
   * (nhóm / cá nhân, bỏ "Diệp Trà - " đầu / " - Diệp Trà" cuối) trùng khít tên đúng 1 khách (hoặc 1 cặp mã A1/A2 cùng gốc) đang hoạt
   * động (tên khách được bỏ nhãn "(Sale N)" cuối), hoặc tin báo đơn (cả cặp mã A1/A2). Nhóm "nội bộ" không
   * tự gắn theo luật nào. Chat cá nhân chỉ gắn khi khách chưa có ID cùng loại
   * (không thay ID đã gắn) và không có hội thoại cá nhân khác cùng khớp khách đó. Mỗi hội thoại chỉ tự
   * gắn 1 lần (audit SMAX_AUTO_LINK) → nhân viên gỡ thì không gắn lại. Lỗi bỏ qua, không chặn danh sách.
   */
  private async autoLink(
    actorId: number,
    open: SmaxRecentThread[],
    byCode: { id: number; code: string | null; name: string }[],
  ) {
    // Nhóm nội bộ (vd "… (NỘI BỘ)") có tên / mã / báo đơn của khách nhưng không phải hội thoại với khách
    const threads = open.filter((t) => !/\bnoi bo\b/.test(foldVi(t.name)));
    const done: {
      id: number;
      kind: string;
      zaloId: string;
      pagePid: string | null;
      globalId: string | null;
      customer: { id: number; code: string | null; name: string };
    }[] = [];
    if (!threads.length) return done;
    try {
      const customerByCode = new Map(byCode.map((c) => [c.code!.toUpperCase(), c]));
      const codeOf = (t: SmaxRecentThread) => {
        const codes = [...new Set((t.name.match(CUSTOMER_CODE_IN_NAME) ?? []).map((c: string) => c.toUpperCase()))];
        return codes.length === 1 ? customerByCode.get(codes[0]) : undefined;
      };
      const norm = normName;
      // Tên hội thoại = tên khách kèm thương hiệu đầu / cuối ("Diệp Trà - Mr Long - Năm Căn…")
      const unbrand = (s: string) => norm(s).replace(BRAND_IN_NAME, '').trim();
      const names = [
        ...new Set(threads.filter((t) => !codeOf(t)).flatMap((t) => [norm(t.name), unbrand(t.name)])),
      ].filter((n) => n.length >= 2);
      const sameName = names.length
        ? await this.prisma.customer.findMany({
            // Khách ngừng hoạt động (bản trùng cũ) không tính
            where: { name: { in: names, mode: 'insensitive' }, isActive: true },
            select: { id: true, code: true, name: true },
          })
        : [];
      const byName = new Map<string, (typeof sameName)[number][]>();
      for (const c of sameName) {
        const k = norm(c.name).toLowerCase();
        byName.set(k, [...(byName.get(k) ?? []), c]);
      }
      const saleless = await this.salelessNames();
      // Thứ tự: tên nguyên → bỏ "Diệp Trà" → tên khách bỏ nhãn Sale; bước nào có khách mà không duy nhất thì dừng
      let picks = threads.flatMap((t) => {
        const code = codeOf(t);
        if (code) return [{ t, customer: code, reason: 'mã khách trong tên' }];
        const keys = [norm(t.name), unbrand(t.name)].map((k) => k.toLowerCase());
        const steps = [
          { found: byName.get(keys[0]) ?? [], reason: 'tên trùng khít' },
          { found: byName.get(keys[1]) ?? [], reason: 'tên trùng khít (bỏ "Diệp Trà")' },
          { found: saleless.get(keys[0]) ?? [], reason: 'tên trùng khít (bỏ nhãn Sale)' },
          { found: saleless.get(keys[1]) ?? [], reason: 'tên trùng khít (bỏ "Diệp Trà", nhãn Sale)' },
        ];
        const hit = steps.find((s) => s.found.length);
        if (!hit) return [];
        if (hit.found.length === 1) return [{ t, customer: hit.found[0], reason: hit.reason }];
        // Nhiều khách nhưng cùng 1 gốc mã (cặp A1/A2: KH002453 / KH002453.1) → cùng 1 khách, gắn cả cặp
        const bases = new Set(hit.found.map((c) => baseCustomerCode(c.code)));
        return bases.size === 1 && !bases.has(null)
          ? hit.found.map((customer) => ({ t, customer, reason: `${hit.reason}, cặp mã A1/A2` }))
          : [];
      });
      // Tin "Báo đơn" trong hội thoại → khách của hoá đơn; lệch với khách khớp theo tên / mã thì không gắn
      const reported = await this.reportedCustomers(threads);
      picks = picks.filter((p) => {
        const r = reported.get(`${p.t.pagePid}:${p.t.tid}`);
        return r === undefined || !!r?.some((x) => x.customer.id === p.customer.id);
      });
      for (const t of threads) {
        const r = reported.get(`${t.pagePid}:${t.tid}`);
        if (!r) continue;
        const mine = picks.filter((p) => p.t === t);
        // Chưa khớp tên / mã: nhóm nhà cung cấp cũng có tin báo đơn → tên nhóm phải có từ riêng chung với tên khách
        const words = nameWords(r[0].customer.name);
        if (!mine.length && ![...nameWords(t.name)].some((w) => words.has(w))) continue;
        // Cặp mã A1/A2 cùng khách → gắn cả hai
        for (const { customer, invoice } of r)
          if (!mine.some((p) => p.customer.id === customer.id))
            picks.push({ t, customer, reason: `báo đơn hoá đơn ${invoice}` });
      }
      if (!picks.length) return done;
      // Đã tự gắn trước đây (có thể nhân viên đã gỡ) → không gắn lại
      const keyOf = (t: SmaxRecentThread) => `${t.pagePid}:${t.tid}`;
      const before = await this.prisma.auditLog.findMany({
        where: { actionCode: AUTO_LINK_AUDIT, entityId: { in: picks.map((p) => keyOf(p.t)) } },
        select: { entityId: true },
      });
      const seen = new Set(before.map((b) => b.entityId));
      picks = picks.filter((p) => !seen.has(keyOf(p.t)));
      // Chat cá nhân: khách chưa có ID cùng loại trên kênh này, và chỉ 1 hội thoại khớp khách đó
      const personal = picks.filter((p) => !p.t.isGroup);
      const userContacts = personal.length
        ? await this.prisma.customerZaloContact.findMany({
            where: { kind: 'user', customerId: { in: personal.map((p) => p.customer.id) } },
            select: { customerId: true, zaloId: true, pagePid: true },
          })
        : [];
      picks = picks.filter(
        (p) =>
          p.t.isGroup ||
          (personal.filter((o) => o.customer.id === p.customer.id).length === 1 &&
            !userContacts.some(
              (c) =>
                c.customerId === p.customer.id &&
                (/^zlw\d+$/.test(p.t.tid)
                  ? isZaloContact(c) && onZaloPage(c, p.t.pagePid)
                  : !isZaloContact(c) && c.pagePid === p.t.pagePid),
            )),
      );
      if (!picks.length) return done;
      const user = await this.prisma.user.findUnique({ where: { id: actorId }, select: { name: true } });
      const actor = { id: actorId, name: user?.name ?? '' };
      for (const { t, customer, reason } of picks) {
        try {
          const kind = t.isGroup ? 'group' : 'user';
          const contact = await this.createContact(customer.id, actor, {
            kind,
            zaloId: t.tid,
            name: t.name,
            pagePid: t.pagePid,
            ...(cleanGlobalId(t.globalId) ? { globalId: t.globalId! } : {}),
          });
          done.push({
            id: contact.id,
            kind,
            zaloId: contact.zaloId,
            pagePid: contact.pagePid,
            globalId: contact.globalId ?? null,
            customer,
          });
          await this.auditLogs.create({
            actionType: 'POST',
            actionCode: AUTO_LINK_AUDIT,
            entityType: 'smax_threads',
            entityId: keyOf(t),
            message: `Tự gắn ${t.isGroup ? 'nhóm' : 'hội thoại'} "${t.name}" với khách ${customer.code ?? customer.name} (${reason})`,
            userId: actor.id,
            userName: actor.name,
            metadata: { pagePid: t.pagePid, tid: t.tid, customerId: customer.id, contactId: contact.id, reason },
          });
        } catch (e) {
          this.logger.warn(`Tự gắn hội thoại ${keyOf(t)} lỗi: ${(e as Error).message}`);
        }
      }
    } catch (e) {
      this.logger.warn(`Tự gắn hội thoại lỗi: ${(e as Error).message}`);
    }
    return done;
  }

  /**
   * Hội thoại có khách chờ lâu: tin cuối là của khách (Smax last_message_by_customer_at trùng tin cuối),
   * trong 3 ngày, quá 30 phút giờ làm, không phải tin chỉ để xác nhận (wait-alerts.ts). Nhóm Zalo: kiểm thêm
   * người gửi tin cuối không phải nhân viên (kênh Smax của công ty / Zalo cá nhân tên thương hiệu) — kiểm nền
   * (tối đa 5 nhóm/lượt), có kết quả mới báo ở lượt tải sau.
   */
  private waitingAlerts(threads: SmaxRecentThread[], now = new Date()) {
    const out = new Map<string, { minutes: number; since: string; upset: boolean }>();
    const oldest = now.getTime() - WAIT_LOOKBACK_DAYS * 86_400_000;
    const toCheck: SmaxRecentThread[] = [];
    for (const t of threads) {
      if (!t.lastMessageAt || !t.lastCustomerAt || t.isComment) continue;
      const last = new Date(t.lastMessageAt).getTime();
      if (Math.abs(last - new Date(t.lastCustomerAt).getTime()) > 2_000 || last < oldest) continue;
      if (isAckOnly(t.lastMessage) || (t.isGroup && isCommunityGroup(t.name))) continue;
      const minutes = workingMinutes(new Date(t.lastCustomerAt), now);
      if (minutes < WAIT_ALERT_MINUTES) continue;
      if (t.isGroup) {
        const hit = this.groupLastSender.get(`${t.pagePid}:${t.tid}`);
        if (!hit || hit.at !== t.lastMessageAt) {
          toCheck.push(t);
          continue;
        }
        if (!hit.fromCustomer) continue;
      }
      out.set(`${t.pagePid}:${t.tid}`, { minutes, since: t.lastCustomerAt, upset: looksUpset(t.lastMessage) });
    }
    if (toCheck.length) void this.checkGroupSenders(toCheck.slice(0, 5));
    return out;
  }

  private async checkGroupSenders(threads: SmaxRecentThread[]) {
    if (this.groupLastSender.size > 2_000) this.groupLastSender.clear();
    const pending = threads.filter((t) => {
      const key = `${t.pagePid}:${t.tid}`;
      if (this.groupLastSender.get(key)?.at === t.lastMessageAt) return false;
      this.groupLastSender.set(key, { at: t.lastMessageAt!, fromCustomer: null });
      return true;
    });
    if (!pending.length) return;
    const ours = new Set((await this.smaxApi.listPages().catch(() => [])).map((p) => p.pid));
    await Promise.all(
      pending.map(async (t) => {
        const key = `${t.pagePid}:${t.tid}`;
        const [messages, thread] = await Promise.all([
          this.smaxApi.getMessages(t.pagePid, t.tid).catch(() => null),
          this.smaxApi.getThread(t.pagePid, t.tid).catch(() => null),
        ]);
        if (!messages) return this.groupLastSender.delete(key);
        const last = messages
          .filter((m) => m.type !== 'system')
          .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
          .at(-1);
        const sender = last?.sender_pid;
        // Nhân viên: kênh Smax của công ty, hoặc Zalo cá nhân mang tên thương hiệu
        this.groupLastSender.set(key, {
          at: t.lastMessageAt!,
          fromCustomer: !!sender && !ours.has(sender) && !isStaffName(thread?.members?.[sender]),
        });
      }),
    );
  }

  async lookupByPhone(actorId: number, pagePid: string, phone: string) {
    // Lấy SĐT VN đầu tiên trong chuỗi rồi đổi sang 84xxxxxxxxx (Zalo báo "Số
    // điện thoại không hợp lệ" với số 0 đầu). Dữ liệu có dạng "0901391300.1",
    // "090 139 1300", "090.139.1300".
    const compact = (phone || '').replace(/[\s\-()]/g, '');
    const pattern = /(?:\+?84|0)(\d{9})(?!\d)/;
    const m = compact.match(pattern) ?? compact.replace(/\./g, '').match(pattern);
    if (!m) throw new BadRequestException('Số điện thoại không hợp lệ');
    const digits = `84${m[1]}`;
    const channel = await this.assertOwnChannel(actorId, pagePid, true);
    // Bọc trong object: body rỗng (null) làm client parse JSON lỗi
    return { friend: await this.smaxApi.findFriendByPhone(channel.pid, digits) };
  }

  // ───────────────────────────── helpers ─────────────────────────────

  /**
   * Tài khoản Zalo cá nhân `pagePid` ("zlw" + uid) đã đăng nhập Salo / Salo2 và liên kết với người dùng POS `userId`
   * (dòng `salo_links` do Salo báo lúc kết nối POS).
   */
  async isSaloZaloAccount(userId: number, pagePid: string): Promise<boolean> {
    const uid = /^zlw(\d+)$/.exec(pagePid)?.[1];
    if (!uid) return false;
    const link = await this.prisma.saloLink.findFirst({
      where: { userId, zaloUserId: uid },
      select: { id: true },
    });
    return !!link;
  }
  /**
   * Kênh của người dùng cho thao tác trên 1 hội thoại: kênh Smax đã liên kết (như `assertOwnChannel`), hoặc tài khoản
   * Zalo cá nhân ("zlw" + uid) đăng nhập Salo / Salo2 đã liên kết tài khoản POS này (`salo/links`) — không cần là kênh
   * Smax. Trả `{ pid, name }` (tên kênh / tên Zalo).
   */
  async assertOwnChannelOrSalo(userId: number, pagePid: string): Promise<{ pid: string; name: string }> {
    const uid = /^zlw(\d+)$/.exec(pagePid ?? '')?.[1];
    if (uid) {
      const link = await this.prisma.saloLink.findFirst({
        where: { userId, zaloUserId: uid },
        select: { zaloName: true },
        orderBy: { lastSeenAt: 'desc' },
      });
      if (link) return { pid: pagePid, name: link.zaloName?.trim() || `Zalo ${uid}` };
    }
    const page = await this.assertOwnChannel(userId, pagePid);
    return { pid: page.pid, name: page.name };
  }


  /**
   * Kênh phải liên kết với chính người gọi và còn trên Smax. zalowebOnly: thao tác chỉ Zalo cá
   * nhân có (thả cảm xúc, thu hồi, kết bạn, quét nhóm chung, tra SĐT Zalo).
   */
  async assertOwnChannel(
    userId: number,
    pagePid: string,
    zalowebOnly = false,
  ): Promise<SmaxPage> {
    if (!pagePid) throw new BadRequestException('Chưa chọn kênh');
    const link = await this.prisma.smaxChannelUser.findUnique({
      where: { pagePid_userId: { pagePid, userId } },
    });
    if (!link) {
      throw new ForbiddenException('Kênh này không liên kết với tài khoản của bạn');
    }
    const page = (await this.smaxApi.listPages()).find((p) => p.pid === pagePid);
    if (!page) {
      throw new NotFoundException('Kênh không còn trên Smax');
    }
    if (zalowebOnly && page.platform !== 'zaloweb') {
      throw new BadRequestException('Thao tác này chỉ có trên kênh Zalo cá nhân');
    }
    return page;
  }

  private async getContact(customerId: number, contactId: number) {
    const contact = await this.prisma.customerZaloContact.findUnique({
      where: { id: contactId },
    });
    if (!contact || contact.customerId !== customerId) {
      throw new NotFoundException('Không tìm thấy ID Zalo của khách');
    }
    return contact;
  }

  /**
   * Kênh Zalo cá nhân đã liên kết với 1 người dùng (vd Sale PIC khi CSKH chuyển giao lead thay
   * mặt Sale): còn trên Smax, đúng loại Zalo cá nhân.
   */
  userZaloChannel(userId: number, pagePid: string): Promise<SmaxPage> {
    return this.assertOwnChannel(userId, pagePid, true);
  }

  /** Giới hạn tần suất gửi tin chung cho mọi luồng gửi Zalo của 1 người dùng. */
  assertSendRate(userId: number) {
    this.checkRateLimit(userId);
  }

  private checkRateLimit(userId: number) {
    const now = Date.now();
    const recent = (this.sendLog.get(userId) ?? []).filter(
      (t) => now - t < 60_000,
    );
    if (recent.length >= SEND_LIMIT_PER_MINUTE) {
      throw new HttpException(
        'Gửi quá nhanh — thử lại sau ít phút',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    recent.push(now);
    this.sendLog.set(userId, recent);
  }

  /** Chuẩn hoá tin Smax: cũ → mới, khử trùng theo pid, đánh dấu tin của mình. */
  normalize(
    raw: SmaxRawMessage[],
    pagePid: string,
    members: Record<string, string>,
    avatars: Record<string, string> = {},
  ): ChatMessage[] {
    const seen = new Set<string>();
    return raw
      .filter((m) => {
        // Đã xoá phía mình → ẩn như trên Zalo
        if (m.deleted?.at) return false;
        const key = m.pid || m.id;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((m) => {
        const fromMe = m.sender_pid === pagePid;
        // Ảnh/tệp nằm ở phần riêng của nền tảng: m.zaloweb, m.zalo, m.facebook, m.shopee…
        const part = (m.zaloweb ??
          (m as unknown as Record<string, { attachments?: NonNullable<SmaxRawMessage['zaloweb']>['attachments'] }>)[
            m.platform ?? ''
          ]) as { attachments?: NonNullable<SmaxRawMessage['zaloweb']>['attachments'] } | undefined;
        // Sticker Zalo OA: Smax lưu thành attachment type "sticker" (link ảnh oasticker)
        const oaSticker =
          part?.attachments?.find((a) => a?.type === 'sticker' && a.url)?.url ?? null;
        const fbSticker = m.facebook?.sticker || oaSticker || null;
        return {
          id: m.pid || m.id,
          text: m.message ?? '',
          type: m.type === 'system' ? 'system' : 'message',
          fromMe,
          senderPid: m.sender_pid ?? null,
          senderName: fromMe
            ? null
            : (m.sender_pid && members[m.sender_pid]) || null,
          // Sticker Facebook / Zalo OA đã hiện qua stickerImage → bỏ attachment trùng
          attachments: (fbSticker ? [] : (part?.attachments ?? []))
            .filter((a) => a?.url)
            .map((a) => ({
              url: a.url as string,
              thumbnail: a.thumbnail ?? a.url_preview ?? null,
              title: a.title ?? a.name ?? '',
              type: a.type ?? mimeKind(a.mime_type),
            })),
          albumId: m.zaloweb?.group_layout_id ?? null,
          stickerId: m.zaloweb?.sticker_id ? String(m.zaloweb.sticker_id) : null,
          stickerImage: fbSticker,
          quote: m.zaloweb?.quote
            ? {
                pid: m.zaloweb.quote.global_msg_id ? `${ZALOWEB_PREFIX}${m.zaloweb.quote.global_msg_id}` : null,
                text: m.zaloweb.quote.msg ?? '',
                senderName: m.zaloweb.quote.reply_to_name ?? null,
              }
            : null,
          reactions: groupReactions(m.zaloweb?.customer_reactions, pagePid, avatars),
          recalled: m.status === 'deleted',
          createdAt: m.created_at,
        };
      })
      .sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
      );
  }
}

/** Loại tệp theo mime_type Facebook ("image", "image/png", "video/mp4"…) → image | video | audio | file. */
function mimeKind(mime?: string): string {
  const kind = mime?.split('/')[0];
  return kind === 'image' || kind === 'video' || kind === 'audio' ? kind : 'file';
}

/** Tên tệp an toàn cho URL: bỏ dấu tiếng Việt, ký tự lạ → "-", giữ đuôi. */
export function safeFileName(original: string): string {
  const base = original
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, (c) => (c === 'đ' ? 'd' : 'D'))
    .replace(/[^\w.-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/-\./g, '.')
    .replace(/^[-.]+|-+$/g, '');
  return (base || 'tep').slice(-120);
}

/** Tên hiển thị của PDF công bố (luôn có đuôi .pdf); thiếu tên gốc → theo mã hàng. */
function publicationName(originalName: string | null, productCode: string): string {
  const name = repairUploadedFilename(originalName || '').trim() || `Cong bo ${productCode}`;
  return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
}

/** Link ảnh VietQR — cùng cách dựng với generateVietQRUrl của mẫu in hóa đơn. */
export function vietQrUrl(
  bank: { bankCode: string; accountNumber: string; accountHolder?: string | null },
  amount: number,
  addInfo: string,
): string {
  const params = new URLSearchParams();
  if (amount > 0) params.append('amount', String(Math.round(amount)));
  if (addInfo) params.append('addInfo', addInfo);
  if (bank.accountHolder) params.append('accountName', bank.accountHolder);
  return `https://img.vietqr.io/image/${encodeURIComponent(bank.bankCode)}-${encodeURIComponent(
    bank.accountNumber,
  )}-compact1.png?${params.toString()}`;
}
