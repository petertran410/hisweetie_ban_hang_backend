import { PrismaService } from '../prisma/prisma.service';

type InventoryCost = { branchId: number; cost: unknown };

/**
 * Giá vốn 1 đơn vị gốc LÚC BÁN của từng dòng HĐ, key `${invoiceId}:${productId}`.
 * Cách tính giống báo cáo Lợi nhuận (lg_cost): bình quân costPrice của thẻ
 * kho SALE của HĐ (quantity < 0, costPrice > 0). Dòng không có trong map
 * (HĐ cũ, giá vốn 0đ lúc bán) → dùng fallbackUnitCost.
 */
export async function loadSaleUnitCosts(
  prisma: Pick<PrismaService, 'inventoryLog'>,
  invoiceIds: number[],
  productIds: number[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!invoiceIds.length || !productIds.length) return out;
  const logs = await prisma.inventoryLog.findMany({
    where: {
      refType: 'invoice',
      refId: { in: invoiceIds },
      productId: { in: productIds },
      quantity: { lt: 0 },
      costPrice: { gt: 0 },
    },
    select: { refId: true, productId: true, quantity: true, costPrice: true },
  });
  const acc = new Map<string, { qty: number; value: number }>();
  for (const l of logs) {
    const key = `${l.refId}:${l.productId}`;
    const qty = -Number(l.quantity);
    const a = acc.get(key) ?? { qty: 0, value: 0 };
    a.qty += qty;
    a.value += qty * Number(l.costPrice);
    acc.set(key, a);
  }
  for (const [key, a] of acc) {
    if (a.qty > 0) out.set(key, a.value / a.qty);
  }
  return out;
}

/** Không có giá vốn lúc bán → giá vốn hiện tại ở chi nhánh HĐ, rồi tới giá vốn cao nhất các chi nhánh. */
export function fallbackUnitCost(
  inventories: InventoryCost[] | undefined,
  branchId: number | null,
): number {
  const invs = inventories ?? [];
  const branchCost = Number(
    invs.find((i) => i.branchId === branchId)?.cost ?? 0,
  );
  if (branchCost > 0) return branchCost;
  return Math.max(0, ...invs.map((i) => Number(i.cost) || 0));
}

export interface SaleCostLine {
  invoiceId: number | null;
  productId: number | null;
  /** Chi nhánh của HĐ gốc, dùng khi phải lấy giá vốn hiện tại. */
  branchId: number | null;
}

/** Hàm tra giá vốn/đơn vị (làm tròn đồng) cho nhiều dòng; dòng không gắn sản phẩm → null. */
export async function buildSaleCostLookup(
  prisma: Pick<PrismaService, 'inventoryLog' | 'inventory'>,
  lines: SaleCostLine[],
): Promise<(line: SaleCostLine) => number | null> {
  const keyOf = (l: SaleCostLine) => `${l.invoiceId}:${l.productId}`;
  const uniq = (ids: (number | null)[]) => [
    ...new Set(ids.filter((v): v is number => v != null)),
  ];
  const saleCost = await loadSaleUnitCosts(
    prisma,
    uniq(lines.map((l) => l.invoiceId)),
    uniq(lines.map((l) => l.productId)),
  );
  const missing = uniq(
    lines.filter((l) => !saleCost.has(keyOf(l))).map((l) => l.productId),
  );
  const current = new Map<number, InventoryCost[]>();
  if (missing.length) {
    const rows = await prisma.inventory.findMany({
      where: { productId: { in: missing } },
      select: { productId: true, branchId: true, cost: true },
    });
    for (const r of rows) {
      const list = current.get(r.productId) ?? [];
      list.push(r);
      current.set(r.productId, list);
    }
  }
  return (l) =>
    l.productId == null
      ? null
      : Math.round(
          saleCost.get(keyOf(l)) ??
            fallbackUnitCost(current.get(l.productId), l.branchId),
        );
}
