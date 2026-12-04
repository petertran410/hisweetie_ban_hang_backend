/**
 * So số kiện giao từng hoá đơn / phiếu ký gửi trên báo đơn giao hàng với số kiện đã loading của chính chứng từ đó.
 *
 * Số kiện giao của chứng từ = số kiện nhập riêng trên báo đơn; báo đơn cũ chỉ 1 chứng từ → lấy tổng báo đơn.
 * Bỏ qua chứng từ (không so được):
 *  - báo đơn cũ nhiều chứng từ (chưa có số kiện riêng);
 *  - phiếu loading gần nhất còn hiệu lực chưa có số kiện riêng / chưa loading;
 *  - chứng từ nằm ở báo đơn giao hàng khác còn hiệu lực (tách giao nhiều lần).
 * Chỉ trả các chứng từ lệch; không chứng từ nào lệch → null.
 */
export interface LoadingPackageDoc {
  kind: 'invoice' | 'consignment';
  code: string;
  /** Số kiện trên phiếu loading */
  loadingPackages: number;
  /** Số kiện trên báo đơn giao hàng */
  deliveryPackages: number;
  loadingCode: string;
}

export interface LoadingPackageMismatch {
  slipCode: string;
  branchId: number;
  docs: LoadingPackageDoc[];
}

type Row = {
  invoiceId: number | null;
  consignmentId: number | null;
  numberOfPackages: number | null;
  packingLoading: { code: string };
};

type SlipDoc = {
  invoiceId: number | null;
  consignmentId: number | null;
  code: string;
  numberOfPackages: number | null;
};

const keyOf = (r: {
  invoiceId: number | null;
  consignmentId: number | null;
}) =>
  r.invoiceId != null
    ? `invoice:${r.invoiceId}`
    : `consignment:${r.consignmentId}`;

/** Chọn dòng loading gần nhất của từng chứng từ (rows đã xếp mới → cũ) rồi so với số kiện giao */
export function compareLoadingPackages(
  slip: {
    code: string;
    branchId: number;
    numberOfPackages: number;
    docs: SlipDoc[];
  },
  loadingRows: Row[],
  splitKeys: Set<string> = new Set(),
): LoadingPackageMismatch | null {
  const single = slip.docs.length === 1;
  const docs: LoadingPackageDoc[] = [];
  for (const d of slip.docs) {
    if (splitKeys.has(keyOf(d))) continue;
    const delivery =
      d.numberOfPackages ?? (single ? slip.numberOfPackages : null);
    const row = loadingRows.find((r) => keyOf(r) === keyOf(d));
    if (delivery == null || row?.numberOfPackages == null) continue;
    if (row.numberOfPackages === delivery) continue;
    docs.push({
      kind: d.invoiceId != null ? 'invoice' : 'consignment',
      code: d.code,
      loadingPackages: row.numberOfPackages,
      deliveryPackages: delivery,
      loadingCode: row.packingLoading.code,
    });
  }
  if (!docs.length) return null;
  return { slipCode: slip.code, branchId: slip.branchId, docs };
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
          numberOfPackages: true,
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

  const [otherSlipRows, loadingRows] = await Promise.all([
    prisma.packingSlipInvoice.findMany({
      where: {
        packingSlipId: { not: packingSlipId },
        packingSlip: { cancelledAt: null },
        OR: docFilter,
      },
      select: { invoiceId: true, consignmentId: true },
    }) as Promise<{ invoiceId: number | null; consignmentId: number | null }[]>,
    prisma.packingLoadingInvoice.findMany({
      where: { packingLoading: { cancelledAt: null }, OR: docFilter },
      select: {
        invoiceId: true,
        consignmentId: true,
        numberOfPackages: true,
        packingLoading: { select: { code: true } },
      },
      orderBy: [{ packingLoading: { createdAt: 'desc' } }, { id: 'desc' }],
    }) as Promise<Row[]>,
  ]);

  return compareLoadingPackages(
    {
      code: slip.code,
      branchId: slip.branchId,
      numberOfPackages: slip.numberOfPackages,
      docs: slip.invoices.map(
        (r: {
          invoiceId: number | null;
          consignmentId: number | null;
          numberOfPackages: number | null;
          invoice: { code: string } | null;
          consignment: { code: string } | null;
        }) => ({
          invoiceId: r.invoiceId,
          consignmentId: r.consignmentId,
          numberOfPackages: r.numberOfPackages,
          code: r.invoice?.code ?? r.consignment?.code ?? '',
        }),
      ),
    },
    loadingRows,
    new Set(otherSlipRows.map(keyOf)),
  );
}

/** Dấu vân tay — sửa báo đơn mà lệch y như cũ thì không báo lại */
export function loadingPackageSignature(
  m: LoadingPackageMismatch | null | undefined,
): string {
  if (!m) return '';
  return JSON.stringify(
    m.docs.map((d) => [
      d.code,
      d.loadingPackages,
      d.deliveryPackages,
      d.loadingCode,
    ]),
  );
}
