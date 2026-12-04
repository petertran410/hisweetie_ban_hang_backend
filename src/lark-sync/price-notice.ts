import { TopicMention, TopicPost, buildTopicReplyPost } from './lark-topic';

/**
 * Tin "giá đã thay đổi" CHỈ ĐỂ BIẾT, dùng chung cho Thay đổi giá và Bảng giá SP mới:
 * - Tin riêng: card không nút, không link (người nhận có thể không có quyền xem phiếu).
 * - Tin trong chủ đề của phiếu ở nhóm: post tag người nhận, bỏ hàng link của khuôn chung.
 * Liệt kê nhiều sản phẩm nhất có thể, dưới giới hạn 30KB một tin của Lark.
 */

export interface PriceNoticeChange {
  /** Chi nhánh (giá vốn) hoặc tên bảng giá. */
  targetName: string;
  /** null = trước đó chưa có giá. */
  before: number | null;
  /** null chỉ dùng với `unchanged` = chưa có giá. */
  after: number | null;
  /** Giá kèm theo để tham khảo, không đổi trong lần này. */
  unchanged?: boolean;
}

export interface PriceNoticeRow {
  code: string;
  name: string;
  changes: PriceNoticeChange[];
}

const TZ = 'Asia/Ho_Chi_Minh';
/** Phần chữ của danh sách; còn lại để cho đầu tin, hàng tag và phần JSON bọc ngoài. */
const MAX_LIST_BYTES = 20_000;
/** Phần JSON bọc quanh mỗi dòng khi gửi (card: xuống dòng; post: thẻ text, tính cả ký tự thoát). */
const CARD_LINE_BYTES = 8;
const POST_LINE_BYTES = 95;

const money = (n: number) => Math.round(n).toLocaleString('en-US');

/**
 * "Kho Hà Nội: 100,000 → 110,000 (⬆️ +10%)" · "BẢNG GIÁ SHOPEE: chưa có → 50,000" ·
 * giá kèm theo: "BẢNG GIÁ SHOPEE: 150,000 (không đổi)" / "Giá Shopee: chưa có giá".
 */
export function noticeChangeText(c: PriceNoticeChange): string {
  if (c.unchanged || c.after === null)
    return c.after === null
      ? `${c.targetName}: chưa có giá`
      : `${c.targetName}: ${money(c.after)} (không đổi)`;
  if (c.before === null) return `${c.targetName}: chưa có → ${money(c.after)}`;
  const diff = c.after - c.before;
  const arrow = diff > 0 ? '⬆️' : diff < 0 ? '⬇️' : '🟡';
  const pct =
    c.before === 0
      ? ''
      : ` ${diff > 0 ? '+' : ''}${((diff / c.before) * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
  return `${c.targetName}: ${money(c.before)} → ${money(c.after)} (${arrow}${pct})`;
}

/** "09:05 01/12/2026" (giờ Việt Nam). */
export function noticeDateTime(value: Date): string {
  return value.toLocaleString('vi-VN', {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/** Các dòng của từng sản phẩm, dừng khi đầy tin rồi ghi "… và N sản phẩm khác". */
function listLines(
  rows: PriceNoticeRow[],
  lineOverhead: number,
  linesOf: (r: PriceNoticeRow) => string[],
): string[] {
  const out: string[] = [];
  let bytes = 0;
  let shown = 0;
  for (const r of rows) {
    const lines = linesOf(r);
    for (const l of lines) bytes += Buffer.byteLength(l) + lineOverhead;
    if (shown && bytes > MAX_LIST_BYTES) break;
    out.push(...lines);
    shown++;
  }
  const more = rows.length - shown;
  if (more > 0) out.push(`… và ${more} sản phẩm khác`);
  return out;
}

const productName = (name: string) => name.trim() || '—';

export interface BuiltNotice {
  title: string;
  /** Bản rút gọn cho thông báo trong app. */
  body: string;
  card: Record<string, unknown>;
}

/** Tin riêng: card xanh, không nút. `rows` phải có ít nhất 1 dòng. */
export function buildNoticeCard(opts: {
  title: string;
  /** Mã phiếu — đầu thông báo trong app. */
  code: string;
  /** Các dòng đầu tin ("**Mã phiếu:** …"). */
  head: string[];
  rows: PriceNoticeRow[];
  footer: string;
}): BuiltNotice {
  const list = listLines(opts.rows, CARD_LINE_BYTES, (r) => [
    `• **${r.code}** <font color='green'>${productName(r.name)}</font>`,
    ...r.changes.map((c) => `    ${noticeChangeText(c)}`),
  ]);
  const content = `${opts.head.join('\n')}\n\n${list.join('\n')}\n\n${opts.footer}`;
  const [first] = opts.rows;
  const rest = opts.rows.length - 1;
  return {
    title: opts.title,
    body: `${opts.code} — ${first.code} ${first.name} · ${first.changes.map(noticeChangeText).join('; ')}${rest > 0 ? ` … và ${rest} sản phẩm khác` : ''}`,
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: opts.title },
        template: 'green',
      },
      elements: [{ tag: 'div', text: { tag: 'lark_md', content } }],
    },
  };
}

/** Tin trong chủ đề của phiếu: tag người nhận, câu mở đầu, danh sách giá; không link. */
export function buildNoticeReply(opts: {
  title: string;
  mentions: TopicMention[];
  intro: string;
  rows: PriceNoticeRow[];
}): TopicPost {
  const post = buildTopicReplyPost({
    title: opts.title,
    mentions: opts.mentions,
    lines: [
      opts.intro,
      ...listLines(opts.rows, POST_LINE_BYTES, (r) => [
        `**${r.code}** ${productName(r.name)}`,
        ...r.changes.map((c) => `• ${noticeChangeText(c)}`),
      ]),
    ],
    link: { label: 'Xem phiếu', url: '' },
  });
  // Chỉ để biết → bỏ hàng link cuối của khuôn chung
  post.zh_cn.content.pop();
  return post;
}
