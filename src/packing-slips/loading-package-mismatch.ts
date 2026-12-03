/**
 * So số kiện báo đơn giao hàng với số kiện đã loading của cùng các hoá đơn / phiếu ký gửi.
 *
 * Chỉ so khi đủ dữ kiện:
 *  - mọi chứng từ của báo đơn có số kiện trên phiếu loading gần nhất còn hiệu lực
 *    (phiếu loading trước khi nhập số kiện từng chứng từ → bỏ qua);
 *  - không chứng từ nào nằm ở báo đơn giao hàng khác còn hiệu lực (tách giao nhiều lần → không so được).
 */
export interface LoadingPackageDoc {
  kind: 'invoice' | 'consignment';
  code: string;
  /** Số kiện trên phiếu loading */
  packages: number;
  loadingCode: string;
}

export interface LoadingPackageMismatch {
  slipCode: string;
  branchId: number;
  slipPackages: number;
  loadingTotal: number;
  docs: LoadingPackageDoc[];
}

type Row = {
  invoiceId: number | null;
  consignmentId: number | null;
  numberOfPackages: number | null;
  packingLoading: { code: string };
};

/** Chọn dòng loading gần nhất của từng chứng từ (rows đã xếp mới → cũ) rồi so với số kiện báo đơn */
export function compareLoadingPackages(
  slip: {
    code: string;
    branchId: number;
    numberOfPackages: number;
    docs: { invoiceId: number | null; consignmentId: number | null; code: string }[];
  },
  loadingRows: Row[],
): LoadingPackageMismatch | null {
  if (!slip.docs.length) return null;
  const docs: LoadingPackageDoc[] = [];
  for (const d of slip.docs) {
    const row = loadingRows.find((r) =>
      d.invoiceId != null
        ? r.invoiceId === d.invoiceId
        : r.consignmentId === d.consignmentId,
    );
    if (row?.numberOfPackages == null) return null;
    docs.push({
      kind: d.invoiceId != null ? 'invoice' : 'consignment',
      code: d.code,
      packages: row.numberOfPackages,
      loadingCode: row.packingLoading.code,
    });
  }
  const loadingTotal = docs.reduce((s, d) => s + d.packages, 0);
  if (loadingTotal === slip.numberOfPackages) return null;
  return {
    slipCode: slip.code,
    branchId: slip.branchId,
    slipPackages: slip.numberOfPackages,
    loadingTotal,
    docs,
  };
}

export async function findLoadingPackageMismatch(
  prisma: any,
  packingSlipId: number,
): Promise<LoadingPackageMismatch | null> {
  const slip = await prisma.packingSlip.findUnique({
    where: { id: packingSlipId },
    select: {
      code: true,
      branchId: true,
      numberOfPackages: true,
      cancelledAt: true,
      invoices: {
        select: {
          invoiceId: true,
          consignmentId: true,
          invoice: { select: { code: true } },
          consignment: { select: { code: true } },
        },
      },
    },
  });
  if (!slip || slip.cancelledAt || !slip.invoices.length) return null;

  const invoiceIds: number[] = slip.invoices
    .map((r: Row) => r.invoiceId)
    .filter((x: number | null): x is number => x != null);
  const consignmentIds: number[] = slip.invoices
    .map((r: Row) => r.consignmentId)
    .filter((x: number | null): x is number => x != null);
  const docFilter = [
    { invoiceId: { in: invoiceIds } },
    { consignmentId: { in: consignmentIds } },
  ];

  const splitDelivery = await prisma.packingSlipInvoice.count({
    where: {
      packingSlipId: { not: packingSlipId },
      packingSlip: { cancelledAt: null },
      OR: docFilter,
    },
  });
  if (splitDelivery) return null;

  const loadingRows: Row[] = await prisma.packingLoadingInvoice.findMany({
    where: { packingLoading: { cancelledAt: null }, OR: docFilter },
    select: {
      invoiceId: true,
      consignmentId: true,
      numberOfPackages: true,
      packingLoading: { select: { code: true } },
    },
    orderBy: [{ packingLoading: { createdAt: 'desc' } }, { id: 'desc' }],
  });

  return compareLoadingPackages(
    {
      code: slip.code,
      branchId: slip.branchId,
      numberOfPackages: slip.numberOfPackages,
      docs: slip.invoices.map(
        (r: {
          invoiceId: number | null;
          consignmentId: number | null;
          invoice: { code: string } | null;
          consignment: { code: string } | null;
        }) => ({
          invoiceId: r.invoiceId,
          consignmentId: r.consignmentId,
          code: r.invoice?.code ?? r.consignment?.code ?? '',
        }),
      ),
    },
    loadingRows,
  );
}

/** Dấu vân tay — sửa báo đơn mà lệch y như cũ thì không báo lại */
export function loadingPackageSignature(
  m: LoadingPackageMismatch | null | undefined,
): string {
  if (!m) return '';
  return JSON.stringify([
    m.slipPackages,
    m.docs.map((d) => [d.code, d.packages, d.loadingCode]),
  ]);
}
