/**
 * Promotion rule engine — pure function, không truy cập DB.
 * Service load promotion candidates + stock map rồi gọi engine để tính kết quả.
 * Tách riêng để dễ unit test (xem test cases trong tài liệu thiết kế).
 */

export interface EngineItem {
  productId: number;
  quantity: number;
  price: number;
  discount?: number;
  // category resolve sẵn ở service (Product lưu category dạng string)
  parentName?: string | null;
  middleName?: string | null;
  childName?: string | null;
  // Thương hiệu + đơn vị cơ bản ("dạng đóng gói") — service nạp sẵn, dùng cho ref bộ lọc.
  tradeMarkId?: number | null;
  unit?: string | null;
  // Số gói/thùng (Product.conversionValue) — dùng khi unitMode=carton để quy
  // đổi quantity (gói) trong giỏ sang thùng. Service nạp sẵn, mặc định 1.
  conversionValue?: number;
  // Opt-in per-line: danh sách promotionId mà thu ngân bật KM cho dòng này.
  // undefined => không lọc (giữ hành vi cũ cho auto-apply / luồng ngoài POS).
  // [] hoặc mảng => chỉ tính dòng này cho promotion nằm trong mảng.
  enabledPromotionIds?: number[];
}

export interface EngineProductRef {
  productId?: number | null;
  // Ref bộ lọc (khi không có productId): AND mọi tiêu chí khác null.
  // categoryName khớp 1 trong 3 cấp (parent/middle/child).
  categoryName?: string | null;
  tradeMarkId?: number | null;
  // Đơn vị cơ bản (Product.unit) — "dạng đóng gói" (Túi, Chai…). So khớp
  // không phân biệt hoa thường, bỏ khoảng trắng đầu/cuối.
  unitName?: string | null;
  // Chỉ dùng cho rewardItems (Y): trần lifetime riêng cho dòng quà này.
  // Với category: trần dùng chung cho cả nhóm (tổng SL tặng mọi SP trong nhóm).
  rewardLimit?: number | null;
}

export interface EngineReward {
  buyProductId?: number | null;
  buyCategoryName?: string | null;
  buyQuantity: number;
  rewardType: string; // discount_percent | discount_amount | gift | discounted_buy
  rewardProductId?: number | null;
  rewardQuantity: number;
  rewardValue: number;
  // multi X/Y: danh sách SP/nhóm hàng làm điều kiện mua (buy) và phần thưởng (reward)
  buyItems?: EngineProductRef[];
  rewardItems?: EngineProductRef[];
  // SP loại trừ khỏi mọi ref (cả X lẫn Y) của CT.
  excludeProductIds?: number[];
  // Bộ lọc loại trừ (nhóm/TH/đơn vị, AND) — ví dụ loại cả nhóm "Mẫu thử".
  excludeRefs?: EngineProductRef[];
}

export interface EnginePromotion {
  id: number;
  code: string;
  name: string;
  type: string;
  priority: number;
  stackable: boolean;
  // Chỉ có ý nghĩa với BUY_X_GET_Y / BUY_N_GET_M_SAME. Khi true: cả hàng điều
  // kiện (X) lẫn hàng tặng (Y) đều trừ vào tồn kho khuyến mãi (PROMO bucket)
  // thay vì trừ hàng tốt. Mặc định true.
  deductPromoStock?: boolean;
  // Nguồn trừ tồn: 'all' | 'gift_only' | 'none'. 'none' → quà lấy tồn thường,
  // nên availableStock/stockEnough tính theo normalStockMap. Mặc định 'all'.
  promoStockMode?: string;
  // "unit" (gói) | "carton" (thùng). carton: buyQuantity/rewardQuantity tính
  // theo thùng; engine quy đổi số gói trong giỏ → thùng theo conversionValue.
  unitMode?: string;
  autoApply: boolean;
  startDate?: Date | null;
  endDate?: Date | null;
  applyTimeFrom?: string | null;
  applyTimeTo?: string | null;
  applyWeekdays: number[];
  minOrderValue: number;
  minQuantity: number;
  maxDiscountAmount?: number | null;
  maxRewardQuantity?: number | null;
  usageLimit?: number | null;
  usageCount: number;
  rewards: EngineReward[];
}

export interface GiftLine {
  productId: number;
  productName?: string;
  productCode?: string;
  quantity: number;
  price: number;
  lineType: 'gift';
  isGift: true;
  promotionId: number;
  availableStock: number;
  stockEnough: boolean;
}

export interface DiscountedBuyLine {
  productId: number;
  productName?: string;
  productCode?: string;
  maxQuantity: number;
  promoPrice: number;
  lineType: 'discounted_buy';
  promotionId: number;
  availableStock: number;
}

export interface DiscountLine {
  productId: number;
  perUnitDiscount: number;
  quantity: number;
  promotionId: number;
}

/** Một lựa chọn SP để tặng / mua kèm (khi nhóm Y có nhiều SP). */
export interface RewardOption {
  productId: number;
  productName?: string;
  productCode?: string;
  availableStock: number;
  // Số quà còn được tặng (lifetime) cho SP này = min(trần riêng SP, trần tổng CT) - đã tặng.
  // null = không giới hạn (không có trần riêng lẫn trần tổng).
  // Đơn vị = đơn vị của CT (gói với unit, thùng với carton).
  remaining?: number | null;
  // Số gói/thùng (Product.conversionValue) — FE dùng để quy đổi số quà (thùng)
  // sang gói khi phân bổ ở carton mode.
  conversionValue?: number;
}

/**
 * BUY_N_GET_M_SAME cộng dồn: quà của suất GHÉP (gom từ phần lẻ nhiều SP) được
 * đổi sang SP đã mua có giá/thùng BẰNG HOẶC THẤP HƠN suất đó (không đổi lên SP
 * đắt hơn). Suất đủ N của riêng 1 SP bị khóa.
 */
export interface GiftSwap {
  totalTimes: number;
  perTime: number; // SL quà mỗi suất, đơn vị CT (gói/thùng)
  defaultTimes: Record<number, number>; // productId → số suất engine tự chọn
  lockedTimes: Record<number, number>; // productId → số suất không được đổi đi
  // Mỗi nhóm = 1 mức giá, xếp ĐẮT → RẺ. `times` = số suất ghép mặc định ở mức
  // đó; suất được chuyển xuống nhóm rẻ hơn, không chuyển lên nhóm đắt hơn.
  groups: { times: number; productIds: number[] }[];
}

export interface PromotionResult {
  promotionId: number;
  code: string;
  name: string;
  type: string;
  autoApply: boolean;
  selected: boolean; // auto => true, suggest => false
  scope: string; // INVOICE | product:<id> | category:<name>
  priority: number;
  stackable: boolean;
  // Xem EnginePromotion.deductPromoStock. FE dùng để cảnh báo tồn PROMO.
  deductPromoStock?: boolean;
  // Xem EnginePromotion.promoStockMode. FE chọn tồn để cảnh báo (KM hay thường).
  promoStockMode?: string;
  // true: hệ thống tự chọn SP quà (BUY_N_GET_M_SAME: SP đơn giá thấp nhất mỗi
  // suất) — FE không cho thu ngân đổi quà.
  autoGift?: boolean;
  // Chỉ có khi có suất ghép đổi được. Không đổi gì thì dùng giftLines như cũ.
  giftSwap?: GiftSwap;
  discountAmount: number;
  giftLines: GiftLine[];
  discountedBuyLines: DiscountedBuyLine[];
  discountLines: DiscountLine[];
  // multi Y: số lượng được tặng / được mua kèm và danh sách SP để thu ngân chọn
  rewardQuantity?: number;
  rewardOptions?: RewardOption[];
  promoPrice?: number; // dùng cho discounted_buy
  requiresChoice?: boolean; // true khi rewardOptions > 1 → cần thu ngân chọn
  matchedProductIds?: number[]; // các productId trong giỏ khớp điều kiện mua X
  // Với KM có nhiều mã X: mỗi kết quả thuộc về đúng 1 mã X đạt ngưỡng.
  triggerProductId?: number;
  // Cộng dồn (stackable=true): kết quả gộp tổng SL mọi mã X, không neo 1 triggerProductId.
  cumulative?: boolean;
  // Số suất (số lần đạt ngưỡng buyQuantity) — dùng để FE phân bổ quà theo suất.
  rewardTimes?: number;
  // Chế độ tính: "unit" | "carton". FE dùng để gắn nhãn "thùng" cho tiến độ/quà.
  unitMode?: string;
}

/**
 * Tiến độ tích lũy của 1 KM sinh quà — dùng để FE hiển thị thanh tiến độ
 * ngay cả khi chưa đạt ngưỡng (chưa đủ điều kiện tặng). Chỉ phát sinh khi
 * giỏ có ít nhất 1 SP thuộc nhóm X của CT (và đã opt-in nếu có lọc).
 */
export interface PromotionProgress {
  promotionId: number;
  code: string;
  name: string;
  type: string;
  stackable: boolean;
  matchedProductIds: number[]; // SP X trong giỏ đang được tính
  currentQuantity: number; // tổng SL X hợp lệ hiện tại (gói hoặc thùng theo unitMode)
  requiredQuantity: number; // ngưỡng buyQuantity cho 1 suất (gói hoặc thùng)
  completedTimes: number; // số suất đã đạt
  remainingToNextReward: number; // còn thiếu bao nhiêu để đạt suất kế tiếp
  rewardQuantityPerTime: number; // SL quà mỗi suất (gói hoặc thùng)
  earnedRewardQuantity: number; // tổng SL quà được nhận hiện tại (gói hoặc thùng)
  // Chế độ tính: "unit" | "carton" — FE gắn nhãn đơn vị hiển thị.
  unitMode?: string;
}

export interface EngineContext {
  branchId: number;
  customerId?: number | null;
  userId?: number | null;
  now: Date;
  items: EngineItem[];
  // map productId -> tồn được phép khuyến mãi (promoQuantity) tại branch
  stockMap: Record<number, number>;
  // map productId -> hàng tốt (onHand − bục rách − cận date − KM) tại branch.
  // Dùng cho CT promoStockMode='none'. Thiếu → fallback stockMap.
  normalStockMap?: Record<number, number>;
  // tên SP để hiển thị
  productNameMap: Record<number, string>;
  // mã SP (productCode)
  productCodeMap: Record<number, string>;
  // resolve danh sách SP thuộc 1 category (parent/middle/child name) -> [productId]
  categoryProductMap: Record<string, number[]>;
  // resolve danh sách SP thuộc 1 ref bộ lọc, key = refKey(ref). Ưu tiên hơn
  // categoryProductMap. Optional để giữ tương thích test/luồng cũ.
  refProductMap?: Record<string, number[]>;
  // map productId -> conversionValue (số gói/thùng). Dùng cho unitMode=carton.
  // Optional để giữ tương thích test/luồng cũ — thiếu thì mặc định 1.
  conversionValueMap?: Record<number, number>;
  // Số quà ĐÃ TẶNG (lifetime) theo từng promotion:
  //   { [promotionId]: { byProduct: { [productId]: qty }, total } }
  // Dùng để tính "còn lại" per-SP và trần tổng chương trình. Thiếu => coi như 0.
  rewardIssuedMap?: Record<
    number,
    { byProduct: Record<number, number>; total: number }
  >;
}

export interface EvaluateOutput {
  subtotal: number;
  totalQuantity: number;
  eligiblePromotions: PromotionResult[];
  conflicts: { promotionIds: number[]; reason: string }[];
  estimatedDiscount: number;
  estimatedTotalAfter: number;
  // Tiến độ tích lũy cho KM sinh quà (kể cả chưa đạt ngưỡng) — FE hiển thị thanh tiến độ.
  progress: PromotionProgress[];
}

const round = (n: number) => Math.round(n);

/** CT tính theo thùng (carton) hay gói (unit). Mặc định unit. */
function isCartonMode(p: EnginePromotion): boolean {
  return p.unitMode === 'carton';
}

/** conversionValue của 1 SP (số gói/thùng), mặc định 1. */
function convOf(ctx: EngineContext, pid: number): number {
  return ctx.conversionValueMap?.[pid] ?? 1;
}

/**
 * Số quà ĐÃ TẶNG (lifetime) cho 1 CT, quy về đơn vị của CT.
 * - unit: giữ nguyên gói.
 * - carton: đổi từng SP quà từ gói → thùng (chia conversionValue của SP đó).
 */
function getIssuedForMode(
  ctx: EngineContext,
  p: EnginePromotion,
): { byProduct: Record<number, number>; total: number } {
  const raw = ctx.rewardIssuedMap?.[p.id];
  if (!raw) return { byProduct: {}, total: 0 };
  if (!isCartonMode(p)) return raw;
  const byProduct: Record<number, number> = {};
  let total = 0;
  for (const [pidStr, goi] of Object.entries(raw.byProduct)) {
    const pid = Number(pidStr);
    const thung = goi / convOf(ctx, pid);
    byProduct[pid] = thung;
    total += thung;
  }
  return { byProduct, total };
}

function calcSubtotal(items: EngineItem[]): number {
  return items.reduce(
    (sum, it) => sum + (it.price - (it.discount || 0)) * it.quantity,
    0,
  );
}

function inTimeWindow(now: Date, from?: string | null, to?: string | null) {
  if (!from || !to) return true;
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const cur = `${hh}:${mm}`;
  return cur >= from && cur <= to;
}

function matchItemToReward(it: EngineItem, rw: EngineReward): boolean {
  if (isExcluded(it.productId, rw, { item: it })) return false;
  if (rw.buyProductId) return it.productId === rw.buyProductId;
  if (rw.buyCategoryName) {
    return (
      it.parentName === rw.buyCategoryName ||
      it.middleName === rw.buyCategoryName ||
      it.childName === rw.buyCategoryName
    );
  }
  return false;
}

const normUnit = (u?: string | null) => (u ?? '').trim().toLowerCase();

/** Ref là bộ lọc (không chọn SP cụ thể) và có ít nhất 1 tiêu chí. */
export function isFilterRef(ref: EngineProductRef): boolean {
  return (
    !ref.productId &&
    !!(ref.categoryName || ref.tradeMarkId || normUnit(ref.unitName))
  );
}

/** Khóa ổn định cho 1 ref bộ lọc (dùng cho refProductMap). */
export function refKey(ref: EngineProductRef): string {
  return `c:${ref.categoryName ?? ''}|t:${ref.tradeMarkId ?? ''}|u:${normUnit(ref.unitName)}`;
}

/**
 * SP có bị CT loại trừ không: theo productId, hoặc khớp 1 bộ lọc loại trừ.
 * Dòng trong giỏ (item) so khớp trực tiếp thuộc tính; SP ứng viên quà (chỉ có
 * productId) tra trong refProductMap đã resolve sẵn.
 */
function isExcluded(
  productId: number,
  rw?: EngineReward,
  src: { item?: EngineItem; ctx?: EngineContext } = {},
): boolean {
  if (!rw) return false;
  if (rw.excludeProductIds?.includes(productId)) return true;
  return (rw.excludeRefs ?? []).some((ref) =>
    src.item
      ? itemMatchesRef(src.item, ref)
      : !!src.ctx?.refProductMap?.[refKey(ref)]?.includes(productId),
  );
}

/** Item có khớp 1 product-ref (SP cụ thể hoặc bộ lọc nhóm/TH/đơn vị) không.
 *  Bộ lọc: AND mọi tiêu chí khác null. */
function itemMatchesRef(it: EngineItem, ref: EngineProductRef): boolean {
  if (ref.productId) return it.productId === ref.productId;
  if (!isFilterRef(ref)) return false;
  if (
    ref.categoryName &&
    it.parentName !== ref.categoryName &&
    it.middleName !== ref.categoryName &&
    it.childName !== ref.categoryName
  )
    return false;
  if (ref.tradeMarkId && it.tradeMarkId !== ref.tradeMarkId) return false;
  if (normUnit(ref.unitName) && normUnit(it.unit) !== normUnit(ref.unitName))
    return false;
  return true;
}

/** Item khớp BẤT KỲ buyItem và không bị loại trừ. */
function itemMatchesBuy(
  it: EngineItem,
  buyItems: EngineProductRef[],
  rw?: EngineReward,
): boolean {
  if (isExcluded(it.productId, rw, { item: it })) return false;
  return buyItems.some((ref) => itemMatchesRef(it, ref));
}

/** Danh sách buyItems hiệu dụng: ưu tiên buyItems[], fallback field đơn cũ. */
function getBuyItems(rw: EngineReward): EngineProductRef[] {
  if (rw.buyItems && rw.buyItems.length > 0) return rw.buyItems;
  if (rw.buyProductId) return [{ productId: rw.buyProductId }];
  if (rw.buyCategoryName) return [{ categoryName: rw.buyCategoryName }];
  return [];
}

function getRewardItems(rw: EngineReward): EngineProductRef[] {
  if (rw.rewardItems && rw.rewardItems.length > 0) return rw.rewardItems;
  if (rw.rewardProductId) return [{ productId: rw.rewardProductId }];
  return [];
}

/** Dòng này có được thu ngân bật KM cho promotion đang xét không.
 * undefined => không lọc (giữ hành vi cũ). */
function itemEnabledForPromo(it: EngineItem, promotionId: number): boolean {
  if (it.enabledPromotionIds === undefined) return true;
  return it.enabledPromotionIds.includes(promotionId);
}

/** Tổng SL trong giỏ khớp BẤT KỲ buyItem (gộp nhóm X), chỉ tính dòng opt-in.
 *  carton mode: tổng tính theo thùng = Σ (quantity / conversionValue). */
function sumBoughtQty(
  ctx: EngineContext,
  buyItems: EngineProductRef[],
  promotionId: number,
  unitMode?: string,
  rw?: EngineReward,
): number {
  const carton = unitMode === 'carton';
  return ctx.items
    .filter(
      (it) =>
        itemEnabledForPromo(it, promotionId) &&
        itemMatchesBuy(it, buyItems, rw),
    )
    .reduce((s, it) => {
      if (carton) {
        const conv = it.conversionValue ?? convOf(ctx, it.productId) ?? 1;
        return s + it.quantity / (conv || 1);
      }
      return s + it.quantity;
    }, 0);
}

/** Các productId trong giỏ khớp điều kiện mua X, chỉ tính dòng opt-in. */
function matchedProductIds(
  ctx: EngineContext,
  buyItems: EngineProductRef[],
  promotionId: number,
  rw?: EngineReward,
): number[] {
  return [
    ...new Set(
      ctx.items
        .filter(
          (it) =>
            itemEnabledForPromo(it, promotionId) &&
            itemMatchesBuy(it, buyItems, rw),
        )
        .map((it) => it.productId),
    ),
  ];
}

/** Số quà còn được tặng ở cấp TỔNG chương trình (lifetime). null = không giới hạn.
 *  Đơn vị = đơn vị CT (gói hoặc thùng). */
function overallRemainingOf(
  p: EnginePromotion,
  ctx: EngineContext,
): number | null {
  if (p.maxRewardQuantity == null) return null;
  const issuedTotal = getIssuedForMode(ctx, p).total;
  return Math.max(0, Number(p.maxRewardQuantity) - issuedTotal);
}

/** Gộp trần riêng-SP và trần tổng CT thành số còn lại hiệu dụng. */
function combineRemaining(
  groupRemaining: number | null,
  overallRemaining: number | null,
): number | null {
  const parts: number[] = [];
  if (groupRemaining != null) parts.push(groupRemaining);
  if (overallRemaining != null) parts.push(overallRemaining);
  return parts.length ? Math.min(...parts) : null;
}

/** Tồn hiển thị cho quà: tồn thường khi CT trừ tồn thường, ngược lại tồn KM. */
function stockFor(
  ctx: EngineContext,
  p: EnginePromotion,
  productId: number,
): number {
  if (p.promoStockMode === 'none' && ctx.normalStockMap) {
    return ctx.normalStockMap[productId] ?? 0;
  }
  return ctx.stockMap[productId] ?? 0;
}

/**
 * BUY_N_GET_M_SAME: chọn SP quà theo suất, mỗi suất tặng SP có ĐƠN GIÁ BÁN TRÊN
 * ĐƠN thấp nhất trong suất đó.
 * - lines: từ promoLines (đã xếp đắt → rẻ). carton: SL = gói/conv, giá/thùng =
 *   (price − discount) × conv — vì SP có thể khác số gói/thùng.
 * - Suất k gồm các đơn vị ở vị trí ((k−1)N, kN]; quà của suất k là SP chứa vị
 *   trí kN (đơn vị cuối = rẻ nhất trong suất).
 * - times: số suất sau khi cắt theo trần tổng.
 * Trả về map productId → số suất được tặng.
 */
function allocateCheapestPerSet(
  lines: PromoLine[],
  N: number,
  times: number,
): Map<number, number> {
  const result = new Map<number, number>();
  const EPS = 1e-9;
  let cursor = 0; // index dòng
  let cumBefore = 0; // tổng SL các dòng trước cursor
  for (let k = 1; k <= times; k++) {
    const pos = k * N;
    while (cursor < lines.length && cumBefore + lines[cursor].qty < pos - EPS) {
      cumBefore += lines[cursor].qty;
      cursor++;
    }
    const line = lines[Math.min(cursor, lines.length - 1)];
    if (!line) break;
    result.set(line.productId, (result.get(line.productId) ?? 0) + 1);
  }
  return result;
}

interface PromoLine {
  productId: number;
  qty: number; // đơn vị CT (gói/thùng)
  price: number; // giá bán trên đơn của 1 đơn vị CT
}

/** Dòng X hợp lệ quy về đơn vị CT, xếp đắt → rẻ (đồng giá theo productId). */
function promoLines(
  ctx: EngineContext,
  buyItems: EngineProductRef[],
  p: EnginePromotion,
): PromoLine[] {
  const rw = p.rewards[0];
  const carton = isCartonMode(p);
  return ctx.items
    .filter(
      (it) => itemEnabledForPromo(it, p.id) && itemMatchesBuy(it, buyItems, rw),
    )
    .map((it) => {
      const conv = carton
        ? (it.conversionValue ?? convOf(ctx, it.productId) ?? 1)
        : 1;
      const unitPrice = Number(it.price || 0) - Number(it.discount || 0);
      return {
        productId: it.productId,
        qty: it.quantity / (conv || 1),
        price: unitPrice * (conv || 1),
      };
    })
    .filter((l) => l.qty > 0)
    .sort((a, b) =>
      b.price !== a.price ? b.price - a.price : a.productId - b.productId,
    );
}

/**
 * Phần quà đổi được. Mỗi SP luôn được engine chia ≥ floor(SL / N) suất (các
 * dòng cùng SP cùng giá nằm liền nhau), phần đó bị khóa; phần dư là suất ghép.
 * SP có 2 mức giá trong giỏ giữ nguyên mặc định.
 */
function buildGiftSwap(
  lines: PromoLine[],
  alloc: Map<number, number>,
  N: number,
  perTime: number,
): GiftSwap | undefined {
  const byProduct = new Map<number, { qty: number; prices: Set<number> }>();
  for (const l of lines) {
    const cur = byProduct.get(l.productId) ?? {
      qty: 0,
      prices: new Set<number>(),
    };
    cur.qty += l.qty;
    cur.prices.add(Math.round(l.price * 100) / 100);
    byProduct.set(l.productId, cur);
  }

  const defaultTimes: Record<number, number> = {};
  const lockedTimes: Record<number, number> = {};
  const groups = new Map<number, { times: number; productIds: number[] }>();
  let totalTimes = 0;
  for (const [productId, info] of byProduct) {
    const def = alloc.get(productId) ?? 0;
    totalTimes += def;
    if (def > 0) defaultTimes[productId] = def;
    if (info.prices.size !== 1) {
      lockedTimes[productId] = def;
      continue;
    }
    const locked = Math.min(Math.floor(info.qty / N + 1e-9), def);
    lockedTimes[productId] = locked;
    const [price] = [...info.prices];
    const group = groups.get(price) ?? { times: 0, productIds: [] };
    group.times += def - locked;
    group.productIds.push(productId);
    groups.set(price, group);
  }

  const tiers = [...groups.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, g]) => g);
  // Mức giá đắt hơn mọi suất ghép thì không nhận được gì → bỏ.
  const first = tiers.findIndex((g) => g.times > 0);
  if (first < 0) return undefined;
  const swappable = tiers.slice(first);
  if (swappable.reduce((n, g) => n + g.productIds.length, 0) < 2)
    return undefined;
  return {
    totalTimes,
    perTime,
    defaultTimes,
    lockedTimes,
    groups: swappable,
  };
}

/** Số suất mỗi SP có hợp lệ với phần khóa + nhóm đổi không. */
function isValidSwap(swap: GiftSwap, times: Map<number, number>): boolean {
  const swappable = new Set(swap.groups.flatMap((g) => g.productIds));
  const ids = new Set([
    ...Object.keys(swap.defaultTimes).map(Number),
    ...times.keys(),
  ]);
  for (const id of ids) {
    if (swappable.has(id)) continue;
    if ((times.get(id) ?? 0) !== (swap.defaultTimes[id] ?? 0)) return false;
  }
  // Cộng dồn từ mức đắt nhất: số suất đặt ở các mức ≥ X không được vượt số
  // suất ghép mặc định của các mức ≥ X; tổng phải dùng đủ.
  let used = 0;
  let allowed = 0;
  for (const g of swap.groups) {
    for (const id of g.productIds) {
      const n = (times.get(id) ?? 0) - (swap.lockedTimes[id] ?? 0);
      if (n < 0) return false;
      used += n;
    }
    allowed += g.times;
    if (used > allowed) return false;
  }
  return used === allowed;
}

/**
 * Dòng quà hiệu dụng của KM có giftSwap, dùng khi lưu đơn / hóa đơn.
 * - Thu ngân gửi rewardSelections: phải hợp lệ, sai → null (báo PROMOTION_CHANGED).
 * - Không gửi: suy lại từ dòng quà client gửi (SL gói) để giữ quà đã đổi;
 *   không khớp giỏ hiện tại → quà mặc định.
 */
export function resolveGiftSwapLines(
  r: PromotionResult,
  selections?: { productId: number; rewardTimes: number }[],
  clientGiftQty?: Map<number, number>,
): GiftLine[] | null {
  const swap = r.giftSwap;
  if (!swap) return r.giftLines;
  const options = r.rewardOptions ?? [];
  const carton = r.unitMode === 'carton';
  const convFor = (o: RewardOption) =>
    carton ? Number(o.conversionValue || 1) : 1;

  const build = (times: Map<number, number>): GiftLine[] | null => {
    if (!isValidSwap(swap, times)) return null;
    const lines: GiftLine[] = [];
    for (const o of options) {
      const n = times.get(o.productId) ?? 0;
      if (n <= 0) continue;
      const quantity = round(n * swap.perTime * convFor(o));
      lines.push({
        productId: o.productId,
        productName: o.productName,
        productCode: o.productCode,
        quantity,
        price: 0,
        lineType: 'gift',
        isGift: true,
        promotionId: r.promotionId,
        availableStock: o.availableStock,
        stockEnough: o.availableStock >= quantity,
      });
    }
    return lines;
  };

  const explicit = new Map<number, number>();
  for (const s of selections ?? []) {
    const n = Number(s.rewardTimes || 0);
    if (n <= 0) continue;
    explicit.set(s.productId, (explicit.get(s.productId) ?? 0) + n);
  }
  if (explicit.size > 0) {
    const known = [...explicit.keys()].every((id) =>
      options.some((o) => o.productId === id),
    );
    return known ? build(explicit) : null;
  }

  const fromLines = new Map<number, number>();
  for (const o of options) {
    const qty = clientGiftQty?.get(o.productId) ?? 0;
    const n = Math.round(qty / swap.perTime / convFor(o));
    if (n > 0) fromLines.set(o.productId, n);
  }
  return (fromLines.size ? build(fromLines) : null) ?? r.giftLines;
}

/** Cap số muốn tặng theo suất còn lại (null = không giới hạn). */
function capByRemaining(want: number, remaining?: number | null): number {
  if (remaining == null) return want;
  return Math.max(0, Math.min(want, remaining));
}

/**
 * Resolve danh sách SP cụ thể từ rewardItems (expand category) kèm tồn kho + số còn lại.
 * remaining mỗi option = min(trần riêng dòng quà − đã tặng, trần tổng CT − đã tặng tổng).
 * Với category: trần riêng dùng chung cả nhóm (issued = tổng SL tặng mọi SP trong nhóm).
 */
function resolveRewardOptions(
  ctx: EngineContext,
  rewardItems: EngineProductRef[],
  p: EnginePromotion,
): RewardOption[] {
  const issued = getIssuedForMode(ctx, p).byProduct;
  const overallRemaining = overallRemainingOf(p, ctx);
  const rw = p.rewards[0];

  const options: RewardOption[] = [];
  const seen = new Set<number>();
  for (const ref of rewardItems) {
    let pids: number[] = [];
    if (ref.productId) pids = [ref.productId];
    else if (isFilterRef(ref))
      pids =
        ctx.refProductMap?.[refKey(ref)] ??
        (ref.categoryName ? ctx.categoryProductMap[ref.categoryName] : null) ??
        [];
    // SP loại trừ không bao giờ là quà (trừ khi chọn đích danh productId).
    if (!ref.productId)
      pids = pids.filter((id) => !isExcluded(id, rw, { ctx }));
    if (pids.length === 0) continue;

    let groupRemaining: number | null = null;
    if (ref.rewardLimit != null) {
      const groupIssued = pids.reduce((s, id) => s + (issued[id] ?? 0), 0);
      groupRemaining = Math.max(0, Number(ref.rewardLimit) - groupIssued);
    }

    for (const productId of pids) {
      if (seen.has(productId)) continue;
      seen.add(productId);
      options.push({
        productId,
        productName: ctx.productNameMap[productId] ?? '',
        productCode: ctx.productCodeMap[productId] ?? '',
        availableStock: stockFor(ctx, p, productId),
        remaining: combineRemaining(groupRemaining, overallRemaining),
        conversionValue: convOf(ctx, productId),
      });
    }
  }
  return options;
}

/** Lọc điều kiện áp dụng theo thời điểm + ngưỡng (B2). DB đã lọc B1. */
export function isTimeAndThresholdEligible(
  p: EnginePromotion,
  ctx: EngineContext,
  subtotal: number,
  totalQty: number,
): boolean {
  const now = ctx.now;
  if (p.startDate && now < new Date(p.startDate)) return false;
  if (p.endDate && now > new Date(p.endDate)) return false;
  if (p.applyWeekdays && p.applyWeekdays.length > 0) {
    // JS getDay: 0=CN..6=T7 -> chuyển sang 1=T2..7=CN
    const wd = now.getDay() === 0 ? 7 : now.getDay();
    if (!p.applyWeekdays.includes(wd)) return false;
  }
  if (!inTimeWindow(now, p.applyTimeFrom, p.applyTimeTo)) return false;
  if (subtotal < Number(p.minOrderValue || 0)) return false;
  if (totalQty < Number(p.minQuantity || 0)) return false;
  if (p.usageLimit != null && p.usageCount >= p.usageLimit) return false;
  return true;
}

/** Tính phần thưởng cho 1 promotion (B3). Trả null nếu không áp dụng được. */
export function computeReward(
  p: EnginePromotion,
  ctx: EngineContext,
  subtotal: number,
): PromotionResult | null {
  const rw = p.rewards[0];
  const base: Omit<
    PromotionResult,
    | 'discountAmount'
    | 'giftLines'
    | 'discountedBuyLines'
    | 'discountLines'
    | 'scope'
  > = {
    promotionId: p.id,
    code: p.code,
    name: p.name,
    type: p.type,
    autoApply: p.autoApply,
    selected: p.autoApply,
    priority: p.priority,
    stackable: p.stackable,
    deductPromoStock: p.deductPromoStock,
    promoStockMode: p.promoStockMode ?? 'all',
  };

  const stockOf = (pid: number) => stockFor(ctx, p, pid);
  const nameOf = (pid: number) => ctx.productNameMap[pid] ?? '';
  const codeOf = (pid: number) => ctx.productCodeMap[pid] ?? '';

  switch (p.type) {
    case 'INVOICE_DISCOUNT':
    case 'GIFT_BY_INVOICE': {
      if (p.type === 'INVOICE_DISCOUNT') {
        let disc =
          rw.rewardType === 'discount_percent'
            ? (subtotal * Number(rw.rewardValue)) / 100
            : Number(rw.rewardValue);
        if (p.maxDiscountAmount != null)
          disc = Math.min(disc, Number(p.maxDiscountAmount));
        disc = Math.min(disc, subtotal);
        if (disc <= 0) return null;
        return {
          ...base,
          scope: 'INVOICE',
          discountAmount: round(disc),
          giftLines: [],
          discountedBuyLines: [],
          discountLines: [],
        };
      }
      // GIFT_BY_INVOICE: HĐ >= ngưỡng tặng quà
      if (!rw.rewardProductId) return null;
      const giftQty = Number(rw.rewardQuantity);
      const stock = stockOf(rw.rewardProductId);
      return {
        ...base,
        scope: 'INVOICE',
        discountAmount: 0,
        giftLines: [
          {
            productId: rw.rewardProductId,
            productName: nameOf(rw.rewardProductId),
            productCode: codeOf(rw.rewardProductId),
            quantity: giftQty,
            price: 0,
            lineType: 'gift',
            isGift: true,
            promotionId: p.id,
            availableStock: stock,
            stockEnough: stock >= giftQty,
          },
        ],
        discountedBuyLines: [],
        discountLines: [],
      };
    }

    case 'PRODUCT_DISCOUNT':
    case 'CATEGORY_DISCOUNT': {
      const lines: DiscountLine[] = [];
      let total = 0;
      for (const it of ctx.items) {
        if (!matchItemToReward(it, rw)) continue;
        const d =
          rw.rewardType === 'discount_percent'
            ? (it.price * Number(rw.rewardValue)) / 100
            : Number(rw.rewardValue);
        const perUnit = Math.min(round(d), it.price);
        if (perUnit <= 0) continue;
        lines.push({
          productId: it.productId,
          perUnitDiscount: perUnit,
          quantity: it.quantity,
          promotionId: p.id,
        });
        total += perUnit * it.quantity;
      }
      if (lines.length === 0) return null;
      if (p.maxDiscountAmount != null)
        total = Math.min(total, Number(p.maxDiscountAmount));
      const scope =
        p.type === 'CATEGORY_DISCOUNT'
          ? `category:${rw.buyCategoryName}`
          : `product:${rw.buyProductId}`;
      return {
        ...base,
        scope,
        discountAmount: round(total),
        giftLines: [],
        discountedBuyLines: [],
        discountLines: lines,
      };
    }

    case 'BUY_X_GET_Y':
    case 'BUY_N_GET_M_SAME': {
      const buyItems = getBuyItems(rw);
      if (buyItems.length === 0 || rw.buyQuantity <= 0) return null;
      const carton = isCartonMode(p);
      const boughtQty = sumBoughtQty(ctx, buyItems, p.id, p.unitMode, rw);
      const times = Math.floor(boughtQty / Number(rw.buyQuantity));
      if (times === 0) return null;
      // Số quà "muốn tặng" theo số lần đạt điều kiện (chưa cap theo trần).
      // Đơn vị = đơn vị CT (gói hoặc thùng).
      const wantQty = times * Number(rw.rewardQuantity);
      if (wantQty <= 0) return null;

      // BUY_N_GET_M_SAME: hệ thống tự chọn quà — mỗi suất tặng SP có đơn giá
      // bán trên đơn thấp nhất trong suất (xem allocateCheapestPerSet). Thu ngân
      // chỉ đổi được suất ghép giữa các SP đồng giá (giftSwap). Chỉ chịu trần
      // tổng chương trình (maxRewardQuantity).
      if (p.type === 'BUY_N_GET_M_SAME') {
        const perTime = Number(rw.rewardQuantity);
        const overallRemaining = overallRemainingOf(p, ctx);
        const allowedTimes =
          overallRemaining == null
            ? times
            : Math.min(times, Math.floor(overallRemaining / perTime + 1e-9));
        if (allowedTimes <= 0) return null;
        const lines = promoLines(ctx, buyItems, p);
        const N = Number(rw.buyQuantity);
        const alloc = allocateCheapestPerSet(lines, N, allowedTimes);
        const boughtIds = matchedProductIds(ctx, buyItems, p.id, rw);
        const options: RewardOption[] = boughtIds.map((productId) => ({
          productId,
          productName: nameOf(productId),
          productCode: codeOf(productId),
          availableStock: stockOf(productId),
          remaining: overallRemaining,
          conversionValue: convOf(ctx, productId),
        }));
        const giftLines: GiftLine[] = [];
        let totalGoi = 0;
        for (const [productId, setCount] of alloc) {
          const qtyCT = setCount * perTime;
          const qtyGoi = carton ? round(qtyCT * convOf(ctx, productId)) : qtyCT;
          if (qtyGoi <= 0) continue;
          totalGoi += qtyGoi;
          const stock = stockOf(productId);
          giftLines.push({
            productId,
            productName: nameOf(productId),
            productCode: codeOf(productId),
            quantity: qtyGoi,
            price: 0,
            lineType: 'gift',
            isGift: true,
            promotionId: p.id,
            availableStock: stock,
            stockEnough: stock >= qtyGoi,
          });
        }
        if (giftLines.length === 0) return null;
        return {
          ...base,
          scope: `buy:${p.id}`,
          discountAmount: 0,
          giftLines,
          discountedBuyLines: [],
          discountLines: [],
          rewardQuantity: totalGoi,
          rewardOptions: options,
          requiresChoice: false,
          autoGift: true,
          giftSwap: p.stackable
            ? buildGiftSwap(lines, alloc, N, perTime)
            : undefined,
          rewardTimes: allowedTimes,
          matchedProductIds: boughtIds,
          unitMode: p.unitMode,
        };
      }

      // BUY_X_GET_Y: tặng SP thuộc nhóm Y (rewardItems) → có thể có trần riêng.
      let options = resolveRewardOptions(ctx, getRewardItems(rw), p);
      // Loại option đã hết suất tặng (còn lại = 0).
      options = options.filter((o) => o.remaining == null || o.remaining > 0);
      if (options.length === 0) return null;

      const scope = `buy:${p.id}`;
      const requiresChoice = options.length > 1;
      // Nếu chỉ 1 option → tự sinh giftLine, cap theo suất còn lại của SP đó.
      // Nếu nhiều → chờ thu ngân chọn; qty sẽ được cap theo option ở BE/FE.
      const only = options[0];
      const giftQty = capByRemaining(wantQty, only.remaining); // đơn vị CT
      // carton: quy số quà (thùng) → gói theo conversionValue của SP được tặng.
      const giftQtyGoi = carton
        ? round(giftQty * convOf(ctx, only.productId))
        : giftQty;
      const giftLines: GiftLine[] =
        requiresChoice || giftQtyGoi <= 0
          ? []
          : [
              {
                productId: only.productId,
                productName: only.productName,
                productCode: only.productCode,
                quantity: giftQtyGoi,
                price: 0,
                lineType: 'gift',
                isGift: true,
                promotionId: p.id,
                availableStock: only.availableStock,
                stockEnough: only.availableStock >= giftQtyGoi,
              },
            ];
      return {
        ...base,
        scope,
        discountAmount: 0,
        giftLines,
        discountedBuyLines: [],
        discountLines: [],
        // requiresChoice: giữ wantQty theo đơn vị CT (FE quy đổi khi phân bổ).
        // không choice: trả về số gói thực tế sinh ra (giftQtyGoi).
        rewardQuantity: requiresChoice ? wantQty : giftQtyGoi,
        rewardOptions: options,
        requiresChoice,
        rewardTimes: times,
        matchedProductIds: matchedProductIds(ctx, buyItems, p.id, rw),
        unitMode: p.unitMode,
      };
    }

    case 'BUY_X_BUY_Y_PRICE': {
      const buyItems = getBuyItems(rw);
      const rewardItems = getRewardItems(rw);
      if (
        buyItems.length === 0 ||
        rw.buyQuantity <= 0 ||
        rewardItems.length === 0
      )
        return null;
      const carton = isCartonMode(p);
      const boughtQty = sumBoughtQty(ctx, buyItems, p.id, p.unitMode, rw);
      const times = Math.floor(boughtQty / Number(rw.buyQuantity));
      if (times === 0) return null;
      const wantQty = times * Number(rw.rewardQuantity); // đơn vị CT
      if (wantQty <= 0) return null;
      const promoPrice = round(Number(rw.rewardValue));
      let options = resolveRewardOptions(ctx, rewardItems, p);
      options = options.filter((o) => o.remaining == null || o.remaining > 0);
      if (options.length === 0) return null;

      const scope = `buy:${p.id}`;
      const requiresChoice = options.length > 1;
      const only = options[0];
      const buyableQty = capByRemaining(wantQty, only.remaining); // đơn vị CT
      // carton: quy số mua kèm (thùng) → gói theo conversionValue của SP mua kèm.
      const buyableQtyGoi = carton
        ? round(buyableQty * convOf(ctx, only.productId))
        : buyableQty;
      const discountedBuyLines: DiscountedBuyLine[] =
        requiresChoice || buyableQtyGoi <= 0
          ? []
          : [
              {
                productId: only.productId,
                productName: only.productName,
                productCode: only.productCode,
                maxQuantity: buyableQtyGoi,
                promoPrice,
                lineType: 'discounted_buy',
                promotionId: p.id,
                availableStock: only.availableStock,
              },
            ];
      return {
        ...base,
        scope,
        discountAmount: 0,
        giftLines: [],
        discountedBuyLines,
        discountLines: [],
        rewardQuantity: requiresChoice ? wantQty : buyableQtyGoi,
        rewardOptions: options,
        promoPrice,
        requiresChoice,
        rewardTimes: times,
        matchedProductIds: matchedProductIds(ctx, buyItems, p.id, rw),
        unitMode: p.unitMode,
      };
    }

    default:
      return null;
  }
}

/**
 * Giải xung đột + ưu tiên (B4).
 * MVP: KHÔNG cộng dồn. Mỗi scope giữ 1 KM tốt nhất.
 * KM giảm hóa đơn (scope=INVOICE) được phép kèm thêm 1 KM scope khác.
 */
export function resolveConflicts(results: PromotionResult[]): {
  eligible: PromotionResult[];
  conflicts: { promotionIds: number[]; reason: string }[];
} {
  const conflicts: { promotionIds: number[]; reason: string }[] = [];
  const byScope = new Map<string, PromotionResult[]>();
  for (const r of results) {
    const arr = byScope.get(r.scope) || [];
    arr.push(r);
    byScope.set(r.scope, arr);
  }

  const winners: PromotionResult[] = [];
  for (const [scope, arr] of byScope.entries()) {
    if (arr.length === 1) {
      winners.push(arr[0]);
      continue;
    }
    // Ưu tiên: priority desc -> giá trị (discount + giftValueProxy) desc -> id nhỏ hơn
    const sorted = [...arr].sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      const va =
        a.discountAmount + a.giftLines.reduce((s, g) => s + g.quantity, 0);
      const vb =
        b.discountAmount + b.giftLines.reduce((s, g) => s + g.quantity, 0);
      if (vb !== va) return vb - va;
      return a.promotionId - b.promotionId;
    });
    winners.push(sorted[0]);
    conflicts.push({
      promotionIds: sorted.map((r) => r.promotionId),
      reason: `Trùng phạm vi "${scope}", không cộng dồn — chọn CT ưu tiên cao nhất (${sorted[0].code})`,
    });
  }

  return { eligible: winners, conflicts };
}

const GIFT_LIKE_TYPES = new Set([
  'BUY_X_GET_Y',
  'BUY_N_GET_M_SAME',
  'BUY_X_BUY_Y_PRICE',
]);

/**
 * Tính tiến độ tích lũy cho 1 KM sinh quà (chỉ dựa trên nhóm X của CHÍNH CT).
 * Trả null nếu giỏ không có SP X nào (đã lọc opt-in) → không hiển thị.
 */
function buildProgress(
  p: EnginePromotion,
  ctx: EngineContext,
): PromotionProgress | null {
  const rw = p.rewards[0];
  if (!rw) return null;
  const buyItems = getBuyItems(rw);
  if (buyItems.length === 0 || rw.buyQuantity <= 0) return null;

  const matched = matchedProductIds(ctx, buyItems, p.id, rw);
  if (matched.length === 0) return null;

  // carton: currentQuantity tính theo thùng (Σ gói/conversionValue).
  const currentQuantity = sumBoughtQty(ctx, buyItems, p.id, p.unitMode, rw);
  const requiredQuantity = Number(rw.buyQuantity);
  const completedTimes = Math.floor(currentQuantity / requiredQuantity);
  const remainingToNextReward =
    completedTimes >= 0
      ? (completedTimes + 1) * requiredQuantity - currentQuantity
      : requiredQuantity - currentQuantity;
  const rewardQuantityPerTime = Number(rw.rewardQuantity);

  return {
    promotionId: p.id,
    code: p.code,
    name: p.name,
    type: p.type,
    stackable: p.stackable,
    matchedProductIds: matched,
    currentQuantity,
    requiredQuantity,
    completedTimes,
    remainingToNextReward,
    rewardQuantityPerTime,
    earnedRewardQuantity: completedTimes * rewardQuantityPerTime,
    unitMode: p.unitMode,
  };
}

/** Entry point chính. */
export function evaluatePromotions(
  promotions: EnginePromotion[],
  ctx: EngineContext,
): EvaluateOutput {
  const subtotal = calcSubtotal(ctx.items);
  const totalQty = ctx.items.reduce((s, it) => s + it.quantity, 0);

  const results: PromotionResult[] = [];
  const progress: PromotionProgress[] = [];
  for (const p of promotions) {
    const isGiftLike = GIFT_LIKE_TYPES.has(p.type);

    // Tiến độ tích lũy: tính cả khi chưa đạt ngưỡng (miễn giỏ có SP X).
    // Không phụ thuộc isTimeAndThresholdEligible để FE luôn thấy thanh tiến độ.
    if (isGiftLike) {
      const pr = buildProgress(p, ctx);
      if (pr) progress.push(pr);
    }

    if (!isTimeAndThresholdEligible(p, ctx, subtotal, totalQty)) continue;

    if (!isGiftLike) {
      const r = computeReward(p, ctx, subtotal);
      if (r) results.push(r);
      continue;
    }

    // KM cộng dồn (stackable=true): gộp tổng SL mọi mã X trong CT → 1 kết quả.
    // sumBoughtQty đã chỉ cộng SP khớp buyItems của chính CT (không cộng chéo CT).
    if (p.stackable) {
      const rw = p.rewards[0];
      const buyItems = getBuyItems(rw);
      const matched = matchedProductIds(ctx, buyItems, p.id, rw);
      const r = computeReward(p, ctx, subtotal);
      if (!r) continue;
      results.push({
        ...r,
        scope: `buy:${p.id}:cumulative`,
        matchedProductIds: matched,
        triggerProductId: undefined,
        cumulative: true,
      });
      continue;
    }

    // KM không cộng dồn: mỗi mã X tự đạt ngưỡng, không cộng chéo SL giữa các mã.
    const rw = p.rewards[0];
    const buyItems = getBuyItems(rw);
    const triggerProductIds = [
      ...new Set(
        ctx.items
          .filter(
            (it) =>
              itemEnabledForPromo(it, p.id) && itemMatchesBuy(it, buyItems, rw),
          )
          .map((it) => it.productId),
      ),
    ];

    for (const triggerProductId of triggerProductIds) {
      const scopedCtx: EngineContext = {
        ...ctx,
        items: ctx.items.filter((it) => it.productId === triggerProductId),
      };
      const r = computeReward(p, scopedCtx, subtotal);
      if (!r) continue;
      results.push({
        ...r,
        scope: `${r.scope}:trigger:${triggerProductId}`,
        matchedProductIds: [triggerProductId],
        triggerProductId,
        cumulative: false,
      });
    }
  }

  const { eligible, conflicts } = resolveConflicts(results);

  // Sắp xếp: KM đã chọn (auto) lên trước, rồi priority
  eligible.sort((a, b) => {
    if (a.selected !== b.selected) return a.selected ? -1 : 1;
    return b.priority - a.priority;
  });

  const estimatedDiscount = eligible
    .filter((r) => r.selected)
    .reduce((s, r) => s + r.discountAmount, 0);

  return {
    subtotal,
    totalQuantity: totalQty,
    eligiblePromotions: eligible,
    conflicts,
    estimatedDiscount,
    estimatedTotalAfter: subtotal - estimatedDiscount,
    progress,
  };
}
