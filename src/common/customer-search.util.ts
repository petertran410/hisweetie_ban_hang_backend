// ====================================================================
// NGUỒN CHÂN LÝ DUY NHẤT cho TÌM KIẾM KHÁCH HÀNG theo tên / mã / SĐT.
// Dùng chung cho mọi endpoint (list, search, export, hóa đơn, đơn hàng...).
//
// Lọc hai bước:
// 1. SQL lấy ỨNG VIÊN, chấp nhận dư: khách có đủ mọi từ, so không dấu. Trên
//    `name` khớp từ trọn vẹn nhờ ranh giới từ `\m...\M` của Postgres (riêng từ
//    cuối khớp phần đầu vì có thể đang gõ dở); trên mã / SĐT khớp chuỗi con.
// 2. Code giữ lại khách khớp thật: đúng dấu đã gõ, các từ cùng một phần của
//    tên — xem customer-name-match.util.
//
// Chỉ có bước 1 thì "thanh hằng" ra cả "Cửa hàng ... - Thanh Xuân": bỏ dấu làm
// hằng = hàng, và các từ không cần đứng cùng chỗ.
// ====================================================================

import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CustomerCandidate,
  CustomerMatch,
  NO_MATCH,
  rankCustomers,
  tokenizeCustomerSearch,
} from './customer-name-match.util';

type CandidateRow = CustomerCandidate & { isActive: boolean };

// Escape ký tự đặc biệt của POSIX regex / LIKE để từ khóa người dùng không phá
// cú pháp (vd khi gõ có dấu ngoặc, dấu %).
const escapeRegex = (t: string) => t.replace(/[.^$*+?()[\]{}|\\]/g, '\\$&');
const escapeLike = (t: string) => t.replace(/[\\%_]/g, '\\$&');

// Token ngắn hơn ngưỡng này sẽ KHÔNG chạy nhánh LIKE chuỗi-con trên
// code/contactNumber/phone — vì token 1 ký tự (vd "4", "3") khớp gần như toàn
// bộ bảng. Nhánh `name` theo ranh giới từ vẫn được giữ.
const MIN_LIKE_LEN = 2;

// Câu chỉ có một từ 1–2 ký tự ("t", "kh") khớp hàng chục nghìn khách, lọc từng
// khách không loại thêm được ai đáng kể mà chậm → chỉ dùng bước 1.
const MAX_SHORT_LEN = 2;

// Chốt chặn cuối: giới hạn số id TRẢ VỀ, phòng trường hợp DB phình to vẫn không
// bao giờ vượt giới hạn bind variable của Postgres (32767) khi caller dùng
// `{ in: matchedIds }`. Khách đang hoạt động luôn được xếp trước để không bị
// khách ngừng hoạt động (chiếm đa số) đẩy ra ngoài giới hạn.
const RESULT_LIMIT = 5000;

/** Khớp thẳng mã / SĐT: chặt hơn mọi mức khớp theo tên (bắt đầu từ 0). */
const EXACT_LEVEL = -1;

/**
 * Tìm id khách hàng khớp từ khóa `search` theo tên, mã hoặc số điện thoại.
 * Trả về mảng id (rỗng nếu chuỗi rỗng hoặc không khớp gì).
 */
export async function searchCustomerIds(
  prisma: PrismaService,
  search: string,
): Promise<number[]> {
  return (await rankCustomerIds(prisma, search)).ids;
}

/** Nơi lưu tên khách CHÉP SẴN lúc lập phiếu (hằng số trong code, không phải input) */
export interface SavedNameSource {
  /** Tên bảng trong DB, vd `cash_flows` */
  table: string;
  /** Tên cột trong DB, vd `partnerName` */
  column: string;
  /** Điều kiện thêm, vd chỉ phiếu của khách hàng */
  where?: Prisma.Sql;
}

/**
 * Cho phiếu vừa gắn mã khách vừa chép sẵn tên khách (Báo giá, Sổ quỹ, Chất
 * lượng hàng hóa). Tên chép có thể khác tên hiện tại của khách, hoặc phiếu
 * không gắn khách, nên phải tìm cả hai: phiếu có khách trong `customerIds` HOẶC
 * có tên chép trong `names`.
 *
 * Tên chép chỉ được nhận khi khớp không lỏng hơn khách tìm được: đã có khách
 * khớp đúng dấu thì không lấy thêm tên chỉ giống khi bỏ dấu.
 */
export async function searchCustomersAndSavedNames(
  prisma: PrismaService,
  search: string,
  source: SavedNameSource,
): Promise<{ customerIds: number[]; names: string[] }> {
  const [customers, saved] = await Promise.all([
    rankCustomerIds(prisma, search),
    findSavedNames(prisma, search, source),
  ]);
  const match = rankCustomers(
    saved.map((name, id) => ({
      id,
      name,
      code: null,
      contactNumber: null,
      phone: null,
    })),
    search,
  );
  return {
    customerIds: customers.ids,
    names:
      match.level <= customers.level
        ? match.ids.slice(0, RESULT_LIMIT).map((id) => saved[id])
        : [],
  };
}

async function rankCustomerIds(
  prisma: PrismaService,
  search: string,
): Promise<CustomerMatch> {
  const tokens = tokenizeCustomerSearch(search);
  if (tokens.length === 0) return { ids: [], level: NO_MATCH };
  if (tokens.length === 1 && tokens[0].length <= MAX_SHORT_LEN) {
    return toMatch(await findByShortToken(prisma, tokens[0]), 0);
  }

  const exactIds = await findByFormattedCodeOrPhone(prisma, search, tokens);
  if (exactIds.length > 0) return toMatch(exactIds, EXACT_LEVEL);

  const rows = await findCandidates(prisma, tokens);
  // Xét riêng hai nhóm: rankCustomers dừng ở mức chặt nhất có kết quả, trộn
  // chung thì khách ngừng hoạt động có thể che khách đang hoạt động.
  const active = rankCustomers(
    rows.filter((r) => r.isActive),
    search,
  );
  const inactive = rankCustomers(
    rows.filter((r) => !r.isActive),
    search,
  );
  return {
    ids: [...active.ids, ...inactive.ids].slice(0, RESULT_LIMIT),
    level: Math.min(active.level, inactive.level),
  };
}

const toMatch = (ids: number[], level: number): CustomerMatch => ({
  ids,
  level: ids.length > 0 ? level : NO_MATCH,
});

/** Tên chép sẵn có đủ mọi từ (so không dấu), mỗi tên một lần. */
async function findSavedNames(
  prisma: PrismaService,
  search: string,
  { table, column, where }: SavedNameSource,
): Promise<string[]> {
  const tokens = tokenizeCustomerSearch(search);
  if (tokens.length === 0) return [];

  const name = Prisma.raw(`"${column}"`);
  const conditions = tokens.map((token, i) =>
    wordCondition(name, token, i === tokens.length - 1),
  );
  if (where) conditions.push(where);
  const rows = await prisma.$queryRaw<{ name: string }[]>`
    SELECT DISTINCT ${name} AS name
    FROM ${Prisma.raw(`"${table}"`)}
    WHERE ${Prisma.join(conditions, ' AND ')}
  `;
  return rows.map((r) => r.name);
}

/** Bước 1: khách có đủ mọi từ. Gộp mọi từ bằng AND trong CÙNG MỘT câu SQL. */
function findCandidates(
  prisma: PrismaService,
  tokens: string[],
): Promise<CandidateRow[]> {
  const conditions = tokens.map((token, i) =>
    tokenCondition(token, i === tokens.length - 1),
  );
  return prisma.$queryRaw<CandidateRow[]>`
    SELECT id, name, code, "contactNumber", phone, "isActive"
    FROM "customers"
    WHERE ${Prisma.join(conditions, ' AND ')}
  `;
}

/** Cột tên có từ này; từ cuối khớp phần đầu vì có thể đang gõ dở. */
function wordCondition(
  column: Prisma.Sql,
  token: string,
  isPrefix: boolean,
): Prisma.Sql {
  const wordEnd = isPrefix ? '' : '\\M';
  return Prisma.sql`unaccent(lower(${column})) ~ ('\\m' || unaccent(lower(${escapeRegex(
    token,
  )})) || ${wordEnd})`;
}

function tokenCondition(token: string, isPrefix: boolean): Prisma.Sql {
  const inName = wordCondition(Prisma.raw('name'), token, isPrefix);
  if (token.length < MIN_LIKE_LEN) return Prisma.sql`(${inName})`;

  const like = `%${token}%`;
  return Prisma.sql`(${inName}
    OR lower(code) LIKE lower(${like})
    OR "contactNumber" LIKE ${like}
    OR phone LIKE ${like})`;
}

async function findByShortToken(
  prisma: PrismaService,
  token: string,
): Promise<number[]> {
  const rows = await prisma.$queryRaw<{ id: number }[]>`
    SELECT id FROM "customers"
    WHERE ${tokenCondition(token, false)}
    ORDER BY "isActive" DESC
    LIMIT ${RESULT_LIMIT}
  `;
  return rows.map((r) => r.id);
}

/**
 * Mã / SĐT có ký tự phân cách hoặc đầu +84: tách token sẽ làm hỏng (đuôi ".1"
 * của "KH000001.1" thành từ "1"; "+84912..." không nằm trong "0912...").
 */
async function findByFormattedCodeOrPhone(
  prisma: PrismaService,
  search: string,
  tokens: string[],
): Promise<number[]> {
  const raw = search.normalize('NFC').trim();
  const conditions: Prisma.Sql[] = [];

  const isOneChunk = !/\s/.test(raw) || !/\p{L}/u.test(raw);
  if (tokens.length > 1 && /\d/.test(raw) && isOneChunk) {
    // Ít chữ số quá thì phải trùng hẳn, khớp chuỗi con sẽ ra quá rộng.
    const wildcard = /\d{3}/.test(raw) ? '%' : '';
    const like = `${wildcard}${escapeLike(raw)}${wildcard}`;
    conditions.push(Prisma.sql`lower(code) LIKE lower(${like})
      OR "contactNumber" LIKE ${like}
      OR phone LIKE ${like}`);
  }

  // SĐT VN đủ số: so 9 số cuối để +84 / 84 / 0, có hay không khoảng trắng, đều ra.
  const vnPhone = raw.replace(/[\s.\-()+]/g, '').match(/^(?:84|0)(\d{9})$/);
  if (vnPhone) {
    const like = `%${vnPhone[1]}%`;
    conditions.push(
      Prisma.sql`regexp_replace("contactNumber", '[^0-9]', '', 'g') LIKE ${like}
        OR regexp_replace(phone, '[^0-9]', '', 'g') LIKE ${like}`,
    );
  }
  if (conditions.length === 0) return [];

  const rows = await prisma.$queryRaw<{ id: number }[]>`
    SELECT id FROM "customers"
    WHERE ${Prisma.join(conditions, ' OR ')}
    ORDER BY "isActive" DESC
    LIMIT ${RESULT_LIMIT}
  `;
  return rows.map((r) => r.id);
}
