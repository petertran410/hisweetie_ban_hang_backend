import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Khách gắn nhiều chành (1 chành mặc định ★) và lựa chọn giao hàng trên đơn hàng / hoá đơn:
 * direct = giao tận nơi (địa chỉ nhận hàng của khách), carrier = giao tới chành `deliveryCarrierId`.
 * null = chứng từ lập trước khi có tính năng (không suy ra).
 */
export const DELIVERY_MODES = ['direct', 'carrier'] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];

export interface DeliveryChoice {
  deliveryMode: DeliveryMode | null;
  deliveryCarrierId: number | null;
}

export interface CarrierLinkInput {
  carrierId: number;
  isDefault?: boolean;
}

/**
 * Danh sách chành của khách: bỏ trùng (giữ lần đầu), đúng 1 chành mặc định nếu có chành — không đánh dấu thì
 * chành đầu tiên, đánh dấu nhiều thì giữ chành đánh dấu đầu tiên.
 */
export function normalizeCarrierLinks(
  links: CarrierLinkInput[],
): { carrierId: number; isDefault: boolean }[] {
  const seen = new Set<number>();
  const out: { carrierId: number; isDefault: boolean }[] = [];
  for (const l of links) {
    if (seen.has(l.carrierId)) continue;
    seen.add(l.carrierId);
    out.push({ carrierId: l.carrierId, isDefault: !!l.isDefault });
  }
  const first = out.findIndex((l) => l.isDefault);
  return out.map((l, i) => ({
    ...l,
    isDefault: i === (first === -1 ? 0 : first),
  }));
}

/** Dữ kiện đã tra DB để kiểm tra 1 lựa chọn giao chành */
export interface CarrierFacts {
  /** null = chành không tồn tại */
  carrier: { branchId: number } | null;
  /** Chành đang gắn với khách của chứng từ */
  linked: boolean;
  /** Giữ nguyên chành chứng từ đang dùng (sửa chứng từ, chành đã bị gỡ khỏi khách vẫn giữ được) */
  unchanged: boolean;
}

/**
 * Kiểm tra lựa chọn giao (hàm thuần): giao chành cần khách, chành cùng chi nhánh với chứng từ và đang gắn với
 * khách (trừ khi giữ nguyên chành cũ của chứng từ). Sai → BadRequestException tiếng Việt.
 */
export function checkDeliveryChoice(
  input: { deliveryMode: string | null; deliveryCarrierId?: number | null },
  doc: { customerId: number | null; branchId: number | null },
  facts: CarrierFacts | null,
): DeliveryChoice {
  if (input.deliveryMode == null)
    return { deliveryMode: null, deliveryCarrierId: null };
  if (input.deliveryMode === 'direct')
    return { deliveryMode: 'direct', deliveryCarrierId: null };
  if (input.deliveryMode !== 'carrier')
    throw new BadRequestException('Kiểu giao hàng không hợp lệ');
  if (!input.deliveryCarrierId)
    throw new BadRequestException('Chọn chành xe để giao chành');
  if (!doc.customerId)
    throw new BadRequestException('Khách lẻ không giao chành được');
  if (!facts?.carrier) throw new BadRequestException('Chành xe không tồn tại');
  if (doc.branchId != null && facts.carrier.branchId !== doc.branchId)
    throw new BadRequestException('Chành xe phải cùng chi nhánh với chứng từ');
  if (!facts.linked && !facts.unchanged)
    throw new BadRequestException('Chành xe không gắn với khách hàng này');
  return {
    deliveryMode: 'carrier',
    deliveryCarrierId: input.deliveryCarrierId,
  };
}

/**
 * Lựa chọn giao để ghi vào chứng từ. `deliveryMode` không gửi → undefined (không đổi khi sửa).
 * `current` = lựa chọn đang lưu (khi sửa).
 */
export async function resolveDeliveryChoice(
  prisma: Pick<PrismaService, 'carrier' | 'customerCarrier'>,
  input: { deliveryMode?: string | null; deliveryCarrierId?: number | null },
  doc: { customerId: number | null; branchId: number | null },
  current?: { deliveryCarrierId: number | null } | null,
): Promise<DeliveryChoice | undefined> {
  if (input.deliveryMode === undefined) return undefined;
  let facts: CarrierFacts | null = null;
  const carrierId = input.deliveryCarrierId;
  if (input.deliveryMode === 'carrier' && carrierId && doc.customerId) {
    const [carrier, link] = await Promise.all([
      prisma.carrier.findUnique({
        where: { id: carrierId },
        select: { branchId: true },
      }),
      prisma.customerCarrier.findUnique({
        where: {
          customerId_carrierId: { customerId: doc.customerId, carrierId },
        },
        select: { id: true },
      }),
    ]);
    facts = {
      carrier,
      linked: !!link,
      unchanged: current?.deliveryCarrierId === carrierId,
    };
  }
  return checkDeliveryChoice(
    { deliveryMode: input.deliveryMode, deliveryCarrierId: carrierId },
    doc,
    facts,
  );
}

/**
 * Lựa chọn giao mặc định theo khách (khớp POS defaultDeliveryChoice): 0 chành cùng chi nhánh chứng từ → giao trực
 * tiếp; có → chành ★ (★ khác chi nhánh → chành cùng chi nhánh gắn sớm nhất). Khách lẻ → null.
 */
export async function defaultDeliveryChoice(
  prisma: Pick<PrismaService, 'customerCarrier'>,
  doc: { customerId: number | null; branchId: number | null },
): Promise<DeliveryChoice> {
  if (!doc.customerId) return { deliveryMode: null, deliveryCarrierId: null };
  const links = await prisma.customerCarrier.findMany({
    where: {
      customerId: doc.customerId,
      ...(doc.branchId != null ? { carrier: { branchId: doc.branchId } } : {}),
    },
    orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
    select: { carrierId: true },
    take: 1,
  });
  return links.length
    ? { deliveryMode: 'carrier', deliveryCarrierId: links[0].carrierId }
    : { deliveryMode: 'direct', deliveryCarrierId: null };
}

/** Chành trả kèm khách / chứng từ (POS hiển thị: tên · bến · địa chỉ nhận hàng) */
export const CARRIER_BRIEF_SELECT = {
  id: true,
  code: true,
  name: true,
  destinationArea: true,
  yard: true,
  pickupAddress: true,
  phone: true,
  branchId: true,
} as const;
