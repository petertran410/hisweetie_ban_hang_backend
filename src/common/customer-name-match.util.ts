// ====================================================================
// LUẬT KHỚP TÊN KHÁCH HÀNG (thuần, không đụng DB) — bước 2 của tìm khách:
// SQL lấy ứng viên (customer-search.util), file này giữ lại khách khớp thật.
//
// Tên khách có dạng "Ms Tên - Khu vực, Tỉnh (Sale n)". Cắt theo - ( ) , / thì
// được các PHẦN: tên người, ghi chú, khu vực... Người dùng gõ tên, thấy nhiều
// quá thì gõ thêm khu vực, nên luật là:
// 1. Chữ nào gõ dấu thì phải đúng dấu đó ("hằng" ≠ "hàng"); chữ nào không gõ
//    dấu thì dấu gì cũng được ("thanh" khớp cả "Thành").
// 2. Câu gõ cắt thành các CỤM từ liền nhau, mỗi cụm nằm trọn trong một phần,
//    thứ tự nào cũng được, được chen từ khác ("trần hằng" → Trần Thanh Hằng).
// 3. Cụm chỉ có 1 từ phải ở đầu / cuối phần, và nếu nó đứng sau một cụm khác
//    (tức là khu vực) thì phải ở ĐẦU phần: "tuấn yên" → Tuấn - Yên Bái, nhưng
//    "hang thanh" không nhận Hằng - Kim Thành.
// 4. Thử từ chặt tới nới (xem `accentLevels`), dừng ở mức đầu tiên có kết quả.
// ====================================================================

export interface CustomerCandidate {
  id: number;
  name: string;
  code: string | null;
  contactNumber: string | null;
  phone: string | null;
}

interface Word {
  /** Bỏ hết dấu: "hằng" → "hang" */
  bare: string;
  /** Chữ thường, dấu tách rời (NFD) — chỉ phân tích tiếp khi cần so dấu */
  decomposed: string;
}

interface NameWord extends Word {
  /** Số thứ tự phần của tên chứa từ này (0, 1, 2...) */
  part: number;
}

/** Từ gõ thứ i có khớp từ thứ j trong tên không */
type Fits = (queryIndex: number, wordIndex: number) => boolean;
type SameWord = (typed: Word, word: Word) => boolean;
type Structure = (size: number, words: NameWord[], fits: Fits) => boolean;

const MARKS = /[̀-ͯ]/g;
// Huyền, sắc, ngã, hỏi, nặng — không gồm mũ (â ê ô), trăng (ă), móc (ơ ư).
const TONES = /[̣̀́̃̉]/g;
const NON_WORD = /[^\p{L}\p{N}]+/u;
// Như NON_WORD nhưng chạy trên chữ đã tách dấu (NFD), dấu rời thuộc về từ.
const NON_WORD_DECOMPOSED = /[^\p{L}\p{N}\p{M}]+/u;
const PART_SEPARATOR = /[()\-–,/]+/;
const HONORIFICS = new Set(['ms', 'mr', 'mrs']);

// Quá các ngưỡng này thì chỉ xét "đúng thứ tự" — không có tên thật nào tới mức đó (dài nhất 17 từ / 7 phần), chặn để câu gõ bất thường không treo server.
const MAX_QUERY_WORDS = 24;
const MAX_NAME_PARTS = 12;

const stripMarks = (decomposed: string) =>
  decomposed.replace(MARKS, '').replace(/đ/g, 'd');

/** Bỏ thanh điệu, giữ mũ / móc / đ: "hằng" → "hăng" */
const lettersOf = (word: Word) =>
  word.decomposed.replace(TONES, '').normalize('NFC');
/** Riêng thanh điệu, tách khỏi vị trí đặt dấu: "hoà" = "hòa" */
const toneOf = (word: Word) => (word.decomposed.match(TONES) ?? []).join('');

/** Tách câu thành các từ chữ/số; dấu câu bị bỏ. Giữ nguyên dấu tiếng Việt. */
export function tokenizeCustomerSearch(text: string): string[] {
  return (text || '').normalize('NFC').split(NON_WORD).filter(Boolean);
}

function toWord(token: string): Word {
  const decomposed = token.toLowerCase().normalize('NFD');
  return { bare: stripMarks(decomposed), decomposed };
}

/** Chuẩn hóa một lần cho cả tên: hàm này chạy trên từng ứng viên. */
function parseName(name: string): NameWord[] {
  const words: NameWord[] = [];
  let part = 0;
  for (const segment of name
    .toLowerCase()
    .normalize('NFD')
    .split(PART_SEPARATOR)) {
    const before = words.length;
    for (const decomposed of segment.split(NON_WORD_DECOMPOSED)) {
      if (decomposed) {
        words.push({ bare: stripMarks(decomposed), decomposed, part });
      }
    }
    if (words.length > before) part++;
  }
  return words;
}

// ---------- Khớp một từ ----------

/** Mọi dấu ĐÃ GÕ đều có trong từ; dấu chưa gõ thì bỏ qua. */
function keepsTypedMarks(typed: Word, word: Word): boolean {
  if (typed.bare === typed.decomposed) return true; // gõ không dấu
  const tone = toneOf(typed);
  if (tone && tone !== toneOf(word)) return false;
  const letters = lettersOf(typed);
  const wordLetters = lettersOf(word);
  for (let i = 0; i < letters.length; i++) {
    const a = letters[i];
    const b = wordLetters[i] ?? '';
    if (a !== b && a !== stripMarks(b.normalize('NFD'))) return false;
  }
  return true;
}

const sameBare: SameWord = (typed, word) => typed.bare === word.bare;
const startsBare: SameWord = (typed, word) => word.bare.startsWith(typed.bare);
const sameMarked: SameWord = (typed, word) =>
  sameBare(typed, word) && keepsTypedMarks(typed, word);
const startsMarked: SameWord = (typed, word) =>
  startsBare(typed, word) && keepsTypedMarks(typed, word);

/**
 * Các mức từ chặt tới nới: [cách khớp mọi từ trước, cách khớp từ cuối].
 * Từ cuối được khớp phần đầu vì người dùng có thể đang gõ dở; mức bỏ dấu chỉ
 * để cứu trường hợp gõ sai dấu.
 */
const accentLevels: [SameWord, SameWord][] = [
  [sameMarked, sameMarked],
  [sameMarked, startsMarked],
  [sameBare, startsBare],
];

// ---------- Khớp cả câu ----------

/** Đúng thứ tự, được chen từ khác (kể cả sang phần khác). */
const inOrder: Structure = (size, words, fits) => {
  let next = 0;
  for (let i = 0; i < size; i++) {
    while (next < words.length && !fits(i, next)) next++;
    if (next++ >= words.length) return false;
  }
  return true;
};

interface NamePart {
  words: number[];
  firsts: number[];
  lasts: number[];
  /** Từ cuối của phần bắt đầu bằng Ms/Mr — chắc chắn là tên người */
  personLast: number | null;
}

function toParts(words: NameWord[]): NamePart[] {
  const groups: number[][] = [];
  words.forEach((word, i) => (groups[word.part] ??= []).push(i));
  return groups.map((group) => {
    const named = group.filter((i) => !HONORIFICS.has(words[i].bare));
    const last = group[group.length - 1];
    return {
      words: group,
      firsts: [group[0], named[0] ?? group[0]],
      lasts: [last, named[named.length - 1] ?? group[0]],
      personLast:
        named.length < group.length && HONORIFICS.has(words[group[0]].bare)
          ? last
          : null,
    };
  });
}

/**
 * Cắt câu gõ thành các cụm, mỗi cụm nằm trong một phần khác nhau (luật 2 + 3).
 * Trong một phần dùng ghép cặp hai phía (Kuhn) thay vì thử mọi hoán vị, và nhớ
 * trạng thái đã thử: liệt kê hoán vị thì một câu lặp từ có thể chạy hàng chục
 * giây, treo cả backend vì Node chỉ có một luồng.
 */
const byParts: Structure = (size, words, fits) => {
  if (size === 1) return words.some((_, j) => fits(0, j));

  const parts = toParts(words);
  if (size > MAX_QUERY_WORDS || parts.length > MAX_NAME_PARTS) {
    return inOrder(size, words, fits);
  }
  const anyFits = (i: number, indexes: number[]) =>
    indexes.some((j) => fits(i, j));

  const runCache = new Map<number, boolean>();
  /** Các từ [from, from + length) có xếp vừa vào phần p không, thứ tự tùy ý */
  const runFits = (from: number, length: number, p: number): boolean => {
    const available = parts[p].words;
    if (available.length < length) return false;
    const key = (from * 32 + length) * 16 + p;
    const cached = runCache.get(key);
    if (cached !== undefined) return cached;

    const owner = new Map<number, number>();
    const assign = (i: number, seen: Set<number>): boolean => {
      for (const j of available) {
        if (seen.has(j) || !fits(i, j)) continue;
        seen.add(j);
        const current = owner.get(j);
        if (current === undefined || assign(current, seen)) {
          owner.set(j, i);
          return true;
        }
      }
      return false;
    };
    let ok = true;
    for (let i = from; ok && i < from + length; i++) ok = assign(i, new Set());
    runCache.set(key, ok);
    return ok;
  };

  if (size === 2) {
    // Một từ tên + một từ khu vực: cuối phần trước, đầu phần sau.
    for (let a = 0; a < parts.length; a++) {
      if (!anyFits(0, parts[a].lasts)) continue;
      for (let b = a + 1; b < parts.length; b++) {
        if (anyFits(1, parts[b].firsts)) return true;
      }
    }
    return parts.some((_, p) => runFits(0, 2, p));
  }

  const failed = new Set<number>();
  /**
   * @param used     bitmask các phần đã dùng
   * @param earliest phần của cụm 1 từ chỉ hợp lệ khi KHÔNG có cụm nào ở phần
   *                 đứng trước nó (-1 = chưa có)
   * @param lastSingle phần của cụm 1 từ gần nhất; các cụm 1 từ phải theo thứ tự
   */
  const place = (
    from: number,
    used: number,
    earliest: number,
    lastSingle: number,
  ): boolean => {
    if (earliest >= 0 && used & ((1 << earliest) - 1)) return false;
    if (from === size) return true;
    const key =
      ((from * 4096 + used) * 16 + earliest + 1) * 16 + lastSingle + 1;
    if (failed.has(key)) return false;

    for (let length = size - from; length >= 1; length--) {
      for (let p = 0; p < parts.length; p++) {
        if (used & (1 << p)) continue;
        const next = used | (1 << p);
        if (length > 1) {
          if (
            runFits(from, length, p) &&
            place(from + length, next, earliest, lastSingle)
          ) {
            return true;
          }
          continue;
        }
        if (p <= lastSingle) continue;
        const { firsts, lasts, personLast } = parts[p];
        const anywhere =
          anyFits(from, firsts) ||
          (personLast !== null && fits(from, personLast));
        if (anywhere) {
          if (place(from + 1, next, earliest, p)) return true;
        } else if (
          anyFits(from, lasts) &&
          place(from + 1, next, Math.max(earliest, p), p)
        ) {
          return true;
        }
      }
    }
    failed.add(key);
    return false;
  };
  return place(0, 0, -1, -1);
};

const structures: Structure[] = [byParts, inOrder];

// ---------- Mã / SĐT ----------

/** Token trông như mã / SĐT / số nhà: 3 chữ số liền, hoặc chữ lẫn số từ 3 ký tự */
const isCodeToken = (token: string) =>
  /\d{3}/.test(token) ||
  (token.length >= 3 && /\d/.test(token) && /\D/.test(token));

function inCodeOrPhone(row: CustomerCandidate, token: string): boolean {
  return (
    (row.code ?? '').toLowerCase().includes(token.toLowerCase()) ||
    (row.contactNumber ?? '').includes(token) ||
    (row.phone ?? '').includes(token)
  );
}

// ---------- Lọc ứng viên ----------

export interface CustomerMatch {
  ids: number[];
  /** Mức khớp: càng nhỏ càng chặt; `NO_MATCH` = không có ai. */
  level: number;
}

export const NO_MATCH = Number.POSITIVE_INFINITY;

/**
 * Giữ lại các ứng viên khớp thật với câu gõ, ở mức chặt nhất có kết quả.
 * `rows` phải cùng một nhóm (đang hoạt động / ngừng): nếu trộn, khách ngừng
 * khớp ở mức chặt sẽ che khách đang hoạt động khớp ở mức nới hơn.
 */
export function rankCustomers(
  rows: CustomerCandidate[],
  search: string,
): CustomerMatch {
  const none: CustomerMatch = { ids: [], level: NO_MATCH };
  const found = (ids: number[], level: number): CustomerMatch =>
    ids.length > 0 ? { ids, level } : none;

  const tokens = tokenizeCustomerSearch(search);
  if (tokens.length === 0 || rows.length === 0) return none;

  const codeTokens = tokens.filter(isCodeToken);
  const typed = tokens.filter((t) => !isCodeToken(t)).map(toWord);
  const size = typed.length;
  // Token cuối là mã/số thì từ cuối của phần tên đã gõ xong.
  const lastIsTyping = !isCodeToken(tokens[tokens.length - 1]);

  let candidates = rows.map((row) => ({ row, words: parseName(row.name) }));
  for (const token of codeTokens) {
    const { bare } = toWord(token);
    const isLast = token === tokens[tokens.length - 1];
    candidates = candidates.filter(
      ({ row, words }) =>
        inCodeOrPhone(row, token) ||
        words.some((w) => (isLast ? w.bare.startsWith(bare) : w.bare === bare)),
    );
  }
  if (size === 0) {
    return found(
      candidates.map(({ row }) => row.id),
      0,
    );
  }

  // Bỏ sớm khách chỉ khớp nhờ mã / SĐT, đỡ chạy qua từng mức cho vô ích.
  candidates = candidates.filter(({ words }) =>
    typed.every((t, i) =>
      words.some((w) =>
        i === size - 1 && lastIsTyping
          ? w.bare.startsWith(t.bare)
          : w.bare === t.bare,
      ),
    ),
  );

  let level = 0;
  for (const [sameWord, sameLastWord] of accentLevels) {
    const same = (i: number) =>
      i === size - 1 && lastIsTyping ? sameLastWord : sameWord;
    for (const structure of structures) {
      const matched = candidates.filter(({ words }) =>
        structure(size, words, (i, j) => same(i)(typed[i], words[j])),
      );
      if (matched.length > 0) {
        return { ids: matched.map(({ row }) => row.id), level };
      }
      level++;
    }
  }

  // Không có trong tên: một token thì có thể là phần chữ của mã ("khspe").
  if (tokens.length > 1) return none;
  return found(
    rows.filter((row) => inCodeOrPhone(row, tokens[0])).map((row) => row.id),
    level,
  );
}

export function matchCustomers(
  rows: CustomerCandidate[],
  search: string,
): number[] {
  return rankCustomers(rows, search).ids;
}
