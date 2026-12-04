import { BadRequestException } from '@nestjs/common';
import type { LoadingDocPackagesDto } from '../packing-loadings/dto/create-packing-loading.dto';

/**
 * Số kiện từng chứng từ gửi lên theo id dòng sẽ ghi: hoá đơn đã huỷ → cộng vào bản còn hiệu lực (targetOf).
 * Không gửi `packages` → null (giữ cách cũ: chỉ có tổng số kiện).
 */
export function docPackages(
  packages: LoadingDocPackagesDto[] | undefined,
  targetOf: Map<number, number>,
): { invoice: Map<number, number>; consignment: Map<number, number> } | null {
  if (!packages) return null;
  const invoice = new Map<number, number>();
  const consignment = new Map<number, number>();
  for (const p of packages) {
    if (p.invoiceId != null) {
      const target = targetOf.get(p.invoiceId) ?? p.invoiceId;
      invoice.set(target, (invoice.get(target) ?? 0) + p.numberOfPackages);
    } else if (p.consignmentId != null)
      consignment.set(p.consignmentId, p.numberOfPackages);
  }
  return { invoice, consignment };
}

/** Tổng số kiện phiếu = cộng số kiện từng chứng từ; chứng từ nào thiếu → lỗi */
export function packagesTotal(
  rows: { numberOfPackages: number | null }[],
): number {
  if (rows.some((r) => r.numberOfPackages == null || r.numberOfPackages < 1))
    throw new BadRequestException(
      'Nhập số kiện cho từng hoá đơn / phiếu ký gửi',
    );
  return rows.reduce((sum, r) => sum + r.numberOfPackages!, 0);
}
