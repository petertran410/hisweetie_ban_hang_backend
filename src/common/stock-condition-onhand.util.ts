// ====================================================================
// NGUỒN CHÂN LÝ cho 3 LOẠI TỒN (bucket): DAMAGED / NEAR_EXPIRY / PROMO.
//
// Tương tự inventory-onhand.util (onHand dẫn xuất từ InventoryLog), các cột
// damagedQuantity / nearExpiryQuantity / promoQuantity trên Inventory là
// CACHE dẫn xuất từ sổ cái StockConditionLog:
//
//   tồn bucket = Σ quantity (có dấu) của log CÒN HIỆU LỰC thuộc bucket đó
//
// "Còn hiệu lực" dùng chung bộ lọc active với thẻ kho: log tham chiếu chứng từ
// đã hủy (CLT chưa duyệt/đã hủy, hóa đơn đã hủy) sẽ bị loại. Nhờ đó "Tồn cuối"
// của giao dịch mới nhất trên thẻ kho loại tồn LUÔN bằng cache.
//
// LƯU Ý QUAN TRỌNG: bucket NẰM TRONG onHand (chỉ là phân loại), KHÔNG cộng
// thêm vào onHand. Hàng tốt (available) = onHand − damaged − nearExpiry − promo.
// ====================================================================

import { Prisma } from '@prisma/client';
import { getActiveLogKeys, isLogActive } from './inventory-onhand.util';

export const BUCKET_DAMAGED = 'DAMAGED';
export const BUCKET_NEAR_EXPIRY = 'NEAR_EXPIRY';
export const BUCKET_PROMO = 'PROMO';
export const ALL_BUCKETS = [
  BUCKET_DAMAGED,
  BUCKET_NEAR_EXPIRY,
  BUCKET_PROMO,
] as const;
export type Bucket = (typeof ALL_BUCKETS)[number];

export interface BucketTotals {
  damaged: number;
  nearExpiry: number;
  promo: number;
}

// Tính tổng 3 bucket từ sổ cái (CHỈ ĐỌC). = Σ quantity log active theo bucket.
export async function computeBucketTotals(
  tx: any,
  productId: number,
  branchId: number,
): Promise<BucketTotals> {
  const logs = await tx.stockConditionLog.findMany({
    where: { productId, branchId },
    select: { quantity: true, bucket: true, refType: true, refId: true },
  });
  const activeKeys = await getActiveLogKeys(tx, logs);

  const totals: BucketTotals = { damaged: 0, nearExpiry: 0, promo: 0 };
  for (const l of logs) {
    if (!isLogActive(l, activeKeys)) continue;
    const q = Number(l.quantity);
    if (l.bucket === BUCKET_DAMAGED) totals.damaged += q;
    else if (l.bucket === BUCKET_NEAR_EXPIRY) totals.nearExpiry += q;
    else if (l.bucket === BUCKET_PROMO) totals.promo += q;
  }
  return totals;
}

// Tính tổng 3 bucket cho NHIỀU sản phẩm trong 1 chi nhánh (CHỈ ĐỌC).
// Dùng cho màn bán hàng: dropdown hiển thị nhiều sản phẩm cùng lúc, cần đọc
// tồn bucket TỪ SỔ CÁI (không đọc cache Inventory vốn có thể trôi khỏi sổ cái
// do các module cũ còn ghi trực tiếp vào cột cache).
// Gom 1 query log cho toàn bộ productIds → tránh N+1.
export async function computeBucketTotalsBatch(
  tx: any,
  productIds: number[],
  branchId: number,
): Promise<Record<number, BucketTotals>> {
  const result: Record<number, BucketTotals> = {};
  const ids = [...new Set(productIds.filter((id) => !!id))];
  for (const id of ids) {
    result[id] = { damaged: 0, nearExpiry: 0, promo: 0 };
  }
  if (ids.length === 0) return result;

  const logs = await tx.stockConditionLog.findMany({
    where: { productId: { in: ids }, branchId },
    select: {
      productId: true,
      quantity: true,
      bucket: true,
      refType: true,
      refId: true,
    },
  });
  const activeKeys = await getActiveLogKeys(tx, logs);

  for (const l of logs) {
    if (!isLogActive(l, activeKeys)) continue;
    const totals = result[l.productId];
    if (!totals) continue;
    const q = Number(l.quantity);
    if (l.bucket === BUCKET_DAMAGED) totals.damaged += q;
    else if (l.bucket === BUCKET_NEAR_EXPIRY) totals.nearExpiry += q;
    else if (l.bucket === BUCKET_PROMO) totals.promo += q;
  }
  return result;
}

// NGUỒN CHÂN LÝ — tính lại 3 bucket từ sổ cái và GHI cache vào Inventory.
// Trả về tổng bucket mới. KHÔNG đụng onHand.
export async function recalcConditionBuckets(
  tx: any,
  productId: number,
  branchId: number,
): Promise<BucketTotals> {
  const totals = await computeBucketTotals(tx, productId, branchId);
  const inv = await tx.inventory.findUnique({
    where: { productId_branchId: { productId, branchId } },
    select: { id: true },
  });
  if (inv) {
    await tx.inventory.update({
      where: { productId_branchId: { productId, branchId } },
      data: {
        damagedQuantity: totals.damaged,
        nearExpiryQuantity: totals.nearExpiry,
        promoQuantity: totals.promo,
      },
    });
  }
  return totals;
}

// Recalc bucket cho NHIỀU cặp (productId, branchId) — dùng sau khi 1 phiếu/đơn
// ghi/void log ở nhiều dòng. Tự khử trùng lặp cặp.
export async function recalcConditionBucketsForPairs(
  tx: any,
  pairs: Array<{
    productId: number | null | undefined;
    branchId: number | null | undefined;
  }>,
): Promise<void> {
  const byBranch = new Map<number, Set<number>>();
  for (const p of pairs) {
    if (p.productId == null || p.branchId == null) continue;
    let ids = byBranch.get(p.branchId);
    if (!ids) byBranch.set(p.branchId, (ids = new Set()));
    ids.add(p.productId);
  }

  // Theo lô từng chi nhánh: 1 query sổ cái + 1 query tồn kho cho mọi sản phẩm.
  for (const [branchId, idSet] of byBranch) {
    const ids = Array.from(idSet).sort((a, b) => a - b);
    const totalsByProduct = await computeBucketTotalsBatch(tx, ids, branchId);
    const inventories = await tx.inventory.findMany({
      where: { productId: { in: ids }, branchId },
      select: {
        productId: true,
        damagedQuantity: true,
        nearExpiryQuantity: true,
        promoQuantity: true,
      },
    });
    const invByProduct = new Map<number, any>(
      inventories.map((inv: any) => [inv.productId, inv]),
    );

    for (const productId of ids) {
      const inv = invByProduct.get(productId);
      const totals = totalsByProduct[productId];
      if (!inv || !totals) continue;
      if (
        Number(inv.damagedQuantity) === totals.damaged &&
        Number(inv.nearExpiryQuantity) === totals.nearExpiry &&
        Number(inv.promoQuantity) === totals.promo
      ) {
        continue;
      }
      await tx.inventory.update({
        where: { productId_branchId: { productId, branchId } },
        data: {
          damagedQuantity: totals.damaged,
          nearExpiryQuantity: totals.nearExpiry,
          promoQuantity: totals.promo,
        },
      });
    }
  }
}

// ====================================================================
// GHI SỔ CÁI cho các chứng từ làm THAY ĐỔI tồn bucket ngoài phiếu CLT và hóa
// đơn (trả hàng khách, trả hàng NCC, hoàn hàng ký gửi...).
//
// Trước đây các module này ghi TRỰC TIẾP vào cột cache
// (Inventory.damagedQuantity/...) mà không ghi sổ → cache trôi khỏi sổ cái và
// không có cách nào kéo về. Dùng helper này để mọi thay đổi bucket đều đi qua
// sổ cái, giữ đúng bất biến: tồn bucket = Σ log active.
//
// quantity mang DẤU: + là cộng vào bucket, − là trừ khỏi bucket.
// refType BẮT BUỘC phải có finder trong ACTIVE_FINDERS, nếu không log của
// chứng từ đã hủy sẽ không bị loại khỏi tổng.
// ====================================================================
export async function writeConditionLogs(
  tx: any,
  params: {
    productId: number;
    productCode: string;
    productName: string;
    branchId: number;
    branchName: string;
    refCode: string;
    refType: string;
    refId: number;
    transactionType: string;
    transactionDate?: Date;
    costPrice?: number;
    createdByName?: string | null;
    note?: string | null;
    // Số lượng theo từng bucket (mang dấu). Bỏ qua giá trị 0.
    damaged?: number;
    nearExpiry?: number;
    promo?: number;
    // Lô (NSX) cho bucket cận date. Không có → null = lô chưa xác định.
    nearExpiryDate?: Date | null;
  },
): Promise<void> {
  const base = {
    productId: params.productId,
    productCode: params.productCode || '',
    productName: params.productName || '',
    branchId: params.branchId,
    branchName: params.branchName || '',
    transactionType: params.transactionType,
    refCode: params.refCode,
    refType: params.refType,
    refId: params.refId,
    costPrice: params.costPrice ?? 0,
    transactionDate: params.transactionDate ?? new Date(),
    createdByName: params.createdByName ?? null,
    note: params.note ?? null,
  };

  const rows: any[] = [];
  if (params.damaged && params.damaged !== 0) {
    rows.push({ ...base, bucket: BUCKET_DAMAGED, quantity: params.damaged });
  }
  if (params.nearExpiry && params.nearExpiry !== 0) {
    rows.push({
      ...base,
      bucket: BUCKET_NEAR_EXPIRY,
      quantity: params.nearExpiry,
      expiryDate: params.nearExpiryDate ?? null,
    });
  }
  if (params.promo && params.promo !== 0) {
    rows.push({ ...base, bucket: BUCKET_PROMO, quantity: params.promo });
  }

  for (const row of rows) {
    await tx.stockConditionLog.create({ data: row });
  }
}

export interface NearExpiryLot {
  expiryDate: string | null; // ISO date (yyyy-mm-dd) hoặc null = lô chưa xác định
  quantity: number;
}

// Tồn cận date theo từng lô (expiryDate). Chỉ trả lô có tồn > 0, sắp xếp theo
// hạn dùng tăng dần (lô gần hết hạn nhất lên đầu). Lô null xếp cuối.
export async function computeNearExpiryLots(
  tx: any,
  productId: number,
  branchId: number,
): Promise<NearExpiryLot[]> {
  const logs = await tx.stockConditionLog.findMany({
    where: { productId, branchId, bucket: BUCKET_NEAR_EXPIRY },
    select: {
      quantity: true,
      expiryDate: true,
      refType: true,
      refId: true,
    },
  });
  const activeKeys = await getActiveLogKeys(tx, logs);

  const byLot = new Map<string, number>();
  for (const l of logs) {
    if (!isLogActive(l, activeKeys)) continue;
    const key = l.expiryDate
      ? new Date(l.expiryDate).toISOString().slice(0, 10)
      : '';
    byLot.set(key, (byLot.get(key) ?? 0) + Number(l.quantity));
  }

  const lots: NearExpiryLot[] = [];
  for (const [key, qty] of byLot.entries()) {
    if (qty <= 0) continue;
    lots.push({ expiryDate: key === '' ? null : key, quantity: qty });
  }
  lots.sort((a, b) => {
    if (a.expiryDate == null) return 1;
    if (b.expiryDate == null) return -1;
    return a.expiryDate.localeCompare(b.expiryDate);
  });
  return lots;
}

// ====================================================================
// LOẠI HÀNG TRÊN DÒNG CHỨNG TỪ (chuyển kho, xuất hủy...)
// conditionType của dòng → bucket sổ cái. 'normal' (hoặc rỗng) → null.
// ====================================================================
export type LineConditionType = 'normal' | 'damaged' | 'near_expiry' | 'promo';

export function conditionToBucket(
  conditionType?: string | null,
): Bucket | null {
  if (conditionType === 'damaged') return BUCKET_DAMAGED;
  if (conditionType === 'near_expiry') return BUCKET_NEAR_EXPIRY;
  if (conditionType === 'promo') return BUCKET_PROMO;
  return null;
}

// Lô cận date luôn quy về ngày 1 của tháng (UTC) — cùng quy ước với CLT,
// trả hàng, xuất dùng nội bộ. Giá trị rác → null (lô chưa xác định).
export function normalizeLotMonth(value?: string | Date | null): Date | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

const lotKeyOf = (value?: string | Date | null): string => {
  const d = normalizeLotMonth(value);
  return d ? d.toISOString().slice(0, 10) : '';
};

const monthYearLabel = (lotKey: string): string =>
  lotKey ? `${lotKey.slice(5, 7)}/${lotKey.slice(0, 4)}` : '';

const BUCKET_LABEL: Record<Bucket, string> = {
  [BUCKET_DAMAGED]: 'hàng bục rách',
  [BUCKET_NEAR_EXPIRY]: 'hàng cận date',
  [BUCKET_PROMO]: 'hàng KM',
};

export interface ConditionDemandRow {
  productId: number;
  productName?: string | null;
  conditionType?: string | null;
  soldExpiryDate?: string | Date | null;
  quantity: number;
}

// Kiểm kho `branchId` còn đủ hàng ĐÚNG LOẠI (và đúng lô cận date) cho các dòng
// sắp xuất. Dòng hàng thường bỏ qua (tồn âm là hợp lệ — bán trước chờ hàng).
// `excludeRef`: chứng từ đang sửa — phần log còn hiệu lực của chính nó được
// cộng trả lại trước khi so, để sửa phiếu không tự chặn mình.
// Ném BadRequest (message tiếng Việt) khi thiếu. CHỈ ĐỌC.
export async function assertConditionAvailable(
  tx: Prisma.TransactionClient,
  branchId: number,
  rows: ConditionDemandRow[],
  opts: {
    excludeRef?: { refType: string; refId: number };
    errorFactory?: (message: string) => Error;
  } = {},
): Promise<void> {
  const makeError =
    opts.errorFactory ?? ((message: string) => new Error(message));
  const demand = new Map<
    string,
    {
      productId: number;
      name: string;
      bucket: Bucket;
      lot: string;
      qty: number;
    }
  >();
  for (const r of rows) {
    const bucket = conditionToBucket(r.conditionType);
    if (!bucket || !(Number(r.quantity) > 0)) continue;
    const lot = bucket === BUCKET_NEAR_EXPIRY ? lotKeyOf(r.soldExpiryDate) : '';
    const key = `${r.productId}|${bucket}|${lot}`;
    const cur = demand.get(key);
    if (cur) cur.qty += Number(r.quantity);
    else
      demand.set(key, {
        productId: r.productId,
        name: r.productName || `ID ${r.productId}`,
        bucket,
        lot,
        qty: Number(r.quantity),
      });
  }
  if (demand.size === 0) return;

  // Phần log còn hiệu lực của chính chứng từ đang sửa (thường là số âm).
  const own = new Map<string, number>();
  if (opts.excludeRef) {
    const ownLogs = await tx.stockConditionLog.findMany({
      where: {
        branchId,
        refType: opts.excludeRef.refType,
        refId: opts.excludeRef.refId,
      },
      select: {
        productId: true,
        bucket: true,
        expiryDate: true,
        quantity: true,
        refType: true,
        refId: true,
      },
    });
    const activeKeys = await getActiveLogKeys(tx, ownLogs);
    for (const l of ownLogs) {
      if (!isLogActive(l, activeKeys)) continue;
      const lot = l.bucket === BUCKET_NEAR_EXPIRY ? lotKeyOf(l.expiryDate) : '';
      const key = `${l.productId}|${l.bucket}|${lot}`;
      own.set(key, (own.get(key) ?? 0) + Number(l.quantity));
    }
  }

  for (const [key, d] of demand) {
    let available: number;
    if (d.bucket === BUCKET_NEAR_EXPIRY) {
      const lots = await computeNearExpiryLots(tx, d.productId, branchId);
      available =
        lots.find((l) => (l.expiryDate ?? '') === d.lot)?.quantity ?? 0;
    } else {
      const totals = await computeBucketTotals(tx, d.productId, branchId);
      available = d.bucket === BUCKET_DAMAGED ? totals.damaged : totals.promo;
    }
    available -= own.get(key) ?? 0;
    if (d.qty > available + 1e-9) {
      const what =
        d.bucket === BUCKET_NEAR_EXPIRY
          ? d.lot
            ? `lô cận date ${monthYearLabel(d.lot)}`
            : 'lô cận date chưa xác định NSX'
          : BUCKET_LABEL[d.bucket];
      throw makeError(
        `${d.name} chỉ còn ${Math.max(0, available)} ${what}, không đủ ${d.qty}`,
      );
    }
  }
}
