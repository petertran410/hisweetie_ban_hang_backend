export type ApprovalRequestKind =
  | 'EXPENSE_HN'
  | 'EXPENSE_SG'
  | 'EXPENSE_VP'
  | 'RECEIPT';

export type ApprovalInstanceStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELED'
  | 'DELETED'
  | 'REVERTED';

export interface ApprovalFormItem {
  id: string;
  type: string;
  value?: unknown;
  [key: string]: unknown;
}

export interface ApprovalDefinition {
  kind: ApprovalRequestKind;
  approvalCode: string;
  formVersion: string;
  requiredFieldIds: string[];
}

export const APPROVAL_FORM_VERSION = '2026-09-26.v1';

export const EXPENSE_FIELD_IDS = {
  common: {
    amount: 'widget17368415755750001',
    detail: 'widget17368416610880001',
    view: 'widget17371739587940001',
  },
  HN: {
    week: 'widget17399397879320001',
    from: 'widget17399508033270001',
    to: 'widget17399508090490001',
  },
  SG: {
    week: 'widget17399388386300001',
    from: 'widget17399508904720001',
    to: 'widget17399508961760001',
  },
  VP: {
    week: 'widget17399388386300001',
    from: 'widget17399508904720001',
    to: 'widget17399508961760001',
    method: 'widget17700954766870001',
    cashSource: 'widget17700955853050001',
  },
} as const;

export const APPROVAL_DEFINITIONS: Record<
  ApprovalRequestKind,
  ApprovalDefinition
> = {
  EXPENSE_HN: {
    kind: 'EXPENSE_HN',
    approvalCode: 'E759B9DB-B8EA-4DC6-B309-2E162D94EEF3',
    formVersion: APPROVAL_FORM_VERSION,
    requiredFieldIds: [
      EXPENSE_FIELD_IDS.HN.week,
      EXPENSE_FIELD_IDS.HN.from,
      EXPENSE_FIELD_IDS.HN.to,
      EXPENSE_FIELD_IDS.common.amount,
      EXPENSE_FIELD_IDS.common.detail,
      EXPENSE_FIELD_IDS.common.view,
    ],
  },
  EXPENSE_SG: {
    kind: 'EXPENSE_SG',
    approvalCode: 'AE8660B8-4467-45FE-9878-F3B649372E8C',
    formVersion: APPROVAL_FORM_VERSION,
    requiredFieldIds: [
      EXPENSE_FIELD_IDS.SG.week,
      EXPENSE_FIELD_IDS.SG.from,
      EXPENSE_FIELD_IDS.SG.to,
      EXPENSE_FIELD_IDS.common.amount,
      EXPENSE_FIELD_IDS.common.detail,
      EXPENSE_FIELD_IDS.common.view,
    ],
  },
  EXPENSE_VP: {
    kind: 'EXPENSE_VP',
    approvalCode: 'B06392C2-EE34-486B-AA9C-DB7C53C19142',
    formVersion: APPROVAL_FORM_VERSION,
    requiredFieldIds: [
      EXPENSE_FIELD_IDS.VP.week,
      EXPENSE_FIELD_IDS.VP.from,
      EXPENSE_FIELD_IDS.VP.to,
      EXPENSE_FIELD_IDS.VP.method,
      EXPENSE_FIELD_IDS.common.amount,
      EXPENSE_FIELD_IDS.common.detail,
      EXPENSE_FIELD_IDS.common.view,
    ],
  },
  RECEIPT: {
    kind: 'RECEIPT',
    approvalCode: '09CFDCE2-D026-44C7-A94C-8C6B02660BA1',
    formVersion: APPROVAL_FORM_VERSION,
    requiredFieldIds: [
      'widget17321740179360001',
      'widget17321810360090001',
      'widget17321631178550001',
      'widget17321728506550001',
      'widget17321628654580001',
      'widget17321629138780001',
    ],
  },
};

export const APPROVAL_STATUS_ORDER: Record<ApprovalInstanceStatus, number> = {
  PENDING: 1,
  APPROVED: 2,
  REJECTED: 2,
  CANCELED: 2,
  DELETED: 2,
  REVERTED: 3,
};

export const RECEIPT_FIELD_IDS = {
  classification: 'widget17321740179360001',
  payer: 'widget17321810360090001',
  from: 'widget17863314165550001',
  to: 'widget17863314190270001',
  date: 'widget17321631178550001',
  tempAdvance: 'widget17780590040100001',
  method: 'widget17321728506550001',
  cashSource: 'widget17730449889490001',
  description: 'widget17321628654580001',
  amount: 'widget17321629138780001',
  invoiceFiles: 'widget17321767077360001',
  attachments: 'widget17325176953770001',
} as const;

export const RECEIPT_OPTIONS = {
  classifications: {
    refundAdvance: 'm5yyxva1-0qljlzdgfq2k-1',
    internalTransfer: 'miior6p8-s0rjayqbcv-1',
    other: 'm3qzoq6o-9zz1b70wu0s-0',
  },
  methods: {
    companyTransfer: '$i18n-m3sj1xiv-4ru39bef6i-1',
    personalTransfer: 'm3sj5uh2-zttr08nfqcm-1',
    cash: 'md9r0rqr-tlntv5zjg8-1',
  },
  cashSources: new Set([
    'mmix7h92-hukohb4on6-0',
    'mmix7h92-vnvw9s8fgxd-0',
    'mmix7h92-ouja9bee0j9-0',
    'mmix6zt5-jloc41vsx8k-1',
    'mmix6zt5-9oxlpayncdg-3',
  ]),
} as const;

export const RECEIPT_LOCATION_BRANCHES = {
  from: {
    'msmnlqej-t6tk3qikgcm-0': 6,
    'msmnlqej-osblnddobgd-0': 1,
    'msmnlqej-ayuo9uxg81-0': 4,
    'msmnlqf7-6253w1gahex-1': 7,
  },
  to: {
    'msmnlsb8-4p1ddn0lzf4-0': 6,
    'msmnlsb8-8wr2wdb09lx-0': 1,
    'msmnlsb8-5t1nguy4lg2-0': 4,
    'msmnlqf7-dfecjahtjww-7': 7,
  },
} as const;

/**
 * Nơi đi / nơi nhận trên PHIẾU THU không phải quỹ POS. Đơn có một bên là quỹ
 * POS, bên kia là một trong các nơi này: chỉ cộng / trừ bên quỹ POS.
 */
export const RECEIPT_OUTSIDE_LOCATIONS = {
  from: {
    'mwyx7cp4-6zwzgxhro7u-1': 'Công Ty',
    'msmnlqf7-9jrnpgcf0j-3': 'Cá Nhân',
    'msmnlqf7-idczcpibkvp-5': 'Cửa Hàng Diệp Trà',
  },
  to: {
    'mwyy86um-qw7ivzlas0c-1': 'Công Ty',
    'msmnlqf7-dkuca05446o-11': 'Cá Nhân',
    'msmnlqf7-9xggy4amxp-9': 'Cửa Hàng Diệp Trà',
  },
} as const;

export const EXPENSE_VP_OPTIONS = {
  methods: new Set(['ml65570v-ih3r0g47mu-0', 'ml65570v-qr4uobqvu9-0']),
  cashMethod: 'ml65570v-ih3r0g47mu-0',
  cashSources: new Set([
    'ml657iu1-7mvb2xfgje6-0',
    'ml657iu1-n0lwb0zjbi-0',
    'ml657iu1-cu8e9ueqx7n-0',
    'ml657gkh-6nafl75gzil-1',
    'ml657gkh-efnh2mcsfca-3',
    'ml657gkh-dmwqcejrc1s-5',
  ]),
  branchCashSources: {
    4: 'ml657iu1-7mvb2xfgje6-0',
    7: 'ml657iu1-n0lwb0zjbi-0',
  } as Record<number, string>,
} as const;

export const APPROVAL_BRANCHES = {
  EXPENSE_HN: 6,
  EXPENSE_SG: 1,
  EXPENSE_VP: new Set([4, 7]),
} as const;

// Đơn "PHIẾU CHI" tạo trực tiếp trên Lark. POS không tạo loại này, chỉ nhận về
// để trừ quỹ nội bộ khi đơn chi tiền mặt được duyệt.
export const PAYMENT_VOUCHER = {
  kind: 'PAYMENT_VOUCHER',
  sourceType: 'LARK_PAYMENT_VOUCHER',
  approvalCode: '2A4BC15D-09F4-44FB-8B51-FD3174D5963B',
  fieldIds: {
    method: 'widget17321753417610001',
    cashSource: 'widget17643292059530001',
    amount: 'widget17321752802850001',
    cashAmount: 'widget17643300136400001',
    description: 'widget17321750170610001',
    paymentDate: 'widget17321750020230001',
    vehicleHn: 'widget17984377804670001',
    vehicleSg: 'widget17984380944790001',
    vehicleOdo: 'widget17984381514270001',
  },
  // Theo chữ của lựa chọn "Nguồn Tiền Mặt"; nguồn khác (CHDT, không chi tiền mặt) bỏ qua.
  cashSourceBranches: {
    'Tiền Mặt Kho HN': 6,
    'Tiền Mặt Kho SG': 1,
    'Tiền Mặt Văn Phòng HN': 4,
    'Tiền Mặt Văn Phòng HCM': 7,
  } as Record<string, number>,
  // Ô thông tin thêm của đơn, tìm theo tên ô (không có id cố định trong code).
  detailFieldNames: {
    expenseType: 'loai chi phi',
    expenseItem: 'khoan muc chi phi',
    department: 'chi phi thuoc phong ban',
    supplier: 'ncu',
    transferAmount: 'so tien chuyen khoan',
    paymentDate: 'ngay chi tien',
    vehicleHn: 'xe ha noi',
    vehicleSg: 'xe sai gon',
    vehicleOdo: 'odo hien tai',
  },
} as const;

export interface PaymentVoucherCash {
  branchId: number;
  amount: number;
  cashSource: string;
  method: string;
  description: string;
}

/** Thông tin thêm của đơn PHIẾU CHI để hiện trên phiếu (không có mã Lark). */
export interface PaymentVoucherDetails {
  method: string | null;
  expenseType: string | null;
  expenseItem: string | null;
  department: string | null;
  supplier: string | null;
  totalAmount: number | null;
  cashAmount: number | null;
  transferAmount: number | null;
}

export const normalizeLabel = (value: unknown) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Chữ hiển thị của một ô form: lựa chọn trả về chữ, ô nhập trả về giá trị. */
function formItemText(item: ApprovalFormItem | undefined): string | null {
  const raw = item?.value;
  if (raw === undefined || raw === null) return null;
  const text = Array.isArray(raw)
    ? raw.map((part) => String(part ?? '')).join(', ')
    : String(raw);
  return text.trim() || null;
}

export function readPaymentVoucherDetails(
  form: ApprovalFormItem[],
): PaymentVoucherDetails {
  const ids = PAYMENT_VOUCHER.fieldIds;
  const byId = (id: string) => form.find((item) => item.id === id);
  // Ô nhận dạng theo tên: so sánh bỏ dấu, bỏ dấu câu ("Lý do chi:" → "ly do chi").
  const byName = (name: string) =>
    form.find((item) => normalizeLabel(item.name) === name);
  const number = (item: ApprovalFormItem | undefined) => {
    const value = Number(item?.value ?? NaN);
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  const names = PAYMENT_VOUCHER.detailFieldNames;
  const cash = readPaymentVoucherCash(form);
  return {
    method: formItemText(byId(ids.method)),
    expenseType: formItemText(byName(names.expenseType)),
    expenseItem: formItemText(byName(names.expenseItem)),
    department: formItemText(byName(names.department)),
    supplier: formItemText(byName(names.supplier)),
    totalAmount: number(byId(ids.amount)),
    cashAmount: cash?.amount ?? number(byId(ids.cashAmount)),
    transferAmount: number(byName(names.transferAmount)),
  };
}

/** Đơn PHIẾU CHI sửa chữa xe kho: thành phiếu Chăm sóc xe của xe được chọn. */
export interface VehicleRepairVoucher {
  /** Kho của xe (theo phòng ban), không phải quỹ chi tiền mặt. */
  branchId: number;
  vehicleLabel: string;
  odo: number | null;
}

const VEHICLE_REPAIR = {
  expenseType: 'chi phi kho',
  expenseItem: normalizeLabel('Sửa chữa, bảo dưỡng; oto xe máy'),
  departments: {
    'kho ha noi': { branchId: 6, field: 'vehicleHn' },
    'kho sai gon': { branchId: 1, field: 'vehicleSg' },
  } as Record<
    string,
    { branchId: number; field: 'vehicleHn' | 'vehicleSg' } | undefined
  >,
};

/**
 * Đọc phần sửa chữa xe của đơn PHIẾU CHI; null nếu đơn không phải chi phí kho
 * mục sửa chữa xe của Kho HN / Kho SG, hoặc chưa chọn xe của kho đó.
 */
export function readVehicleRepairVoucher(
  form: ApprovalFormItem[],
): VehicleRepairVoucher | null {
  const details = readPaymentVoucherDetails(form);
  const warehouse =
    VEHICLE_REPAIR.departments[normalizeLabel(details.department)];
  if (
    !warehouse ||
    normalizeLabel(details.expenseType) !== VEHICLE_REPAIR.expenseType ||
    normalizeLabel(details.expenseItem) !== VEHICLE_REPAIR.expenseItem
  )
    return null;
  const field = (key: 'vehicleHn' | 'vehicleSg' | 'vehicleOdo') =>
    formItemText(
      form.find((item) => item.id === PAYMENT_VOUCHER.fieldIds[key]) ||
        form.find(
          (item) =>
            normalizeLabel(item.name) === PAYMENT_VOUCHER.detailFieldNames[key],
        ),
    );
  const vehicleLabel = field(warehouse.field);
  if (!vehicleLabel) return null;
  const odo = Number(field('vehicleOdo') ?? NaN);
  return {
    branchId: warehouse.branchId,
    vehicleLabel,
    odo: Number.isFinite(odo) && odo > 0 ? odo : null,
  };
}

/** Ô "Ngày chi tiền" của đơn PHIẾU CHI (theo mã ô, rồi tên ô); null nếu trống. */
export function readPaymentVoucherDate(form: ApprovalFormItem[]): Date | null {
  const item =
    form.find((field) => field.id === PAYMENT_VOUCHER.fieldIds.paymentDate) ||
    form.find(
      (field) =>
        normalizeLabel(field.name) ===
        PAYMENT_VOUCHER.detailFieldNames.paymentDate,
    );
  const raw = item?.value;
  if (raw === undefined || raw === null || raw === '') return null;
  const date = new Date(typeof raw === 'number' ? raw : String(raw));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Ngày trên phiếu của một đơn Lark đã lưu (`read` đọc ô ngày của form): theo bản
 * Lark mới nhất (người duyệt có thể sửa ô này), không có thì theo form lúc nhận
 * đơn.
 */
export function savedLarkFormDate(
  request: { formSnapshot?: unknown; detailSnapshot?: unknown },
  read: (form: ApprovalFormItem[]) => Date | null,
): Date | null {
  for (const snapshot of [request.detailSnapshot, request.formSnapshot]) {
    let form = (snapshot as { form?: unknown } | null | undefined)?.form;
    if (typeof form === 'string') {
      try {
        form = JSON.parse(form) as unknown;
      } catch {
        continue;
      }
    }
    const date = Array.isArray(form) ? read(form as ApprovalFormItem[]) : null;
    if (date) return date;
  }
  return null;
}

/** Phần tiền mặt chi từ quỹ nội bộ của một đơn PHIẾU CHI; null nếu đơn không dùng quỹ. */
export function readPaymentVoucherCash(
  form: ApprovalFormItem[],
): PaymentVoucherCash | null {
  const value = (id: string) => form.find((item) => item.id === id)?.value;
  const text = (id: string) => String(value(id) ?? '').trim();
  const cashSource = text(PAYMENT_VOUCHER.fieldIds.cashSource);
  const branchId = PAYMENT_VOUCHER.cashSourceBranches[cashSource];
  if (!branchId) return null;
  const method = text(PAYMENT_VOUCHER.fieldIds.method);
  const lower = method.toLowerCase();
  // Thanh toán thuần tiền mặt lấy tổng tiền; thanh toán hỗn hợp lấy riêng "Số tiền mặt".
  const cashOnly =
    lower.includes('tiền mặt') && !lower.includes('chuyển khoản');
  const amount = Number(
    value(
      cashOnly
        ? PAYMENT_VOUCHER.fieldIds.amount
        : PAYMENT_VOUCHER.fieldIds.cashAmount,
    ) ?? 0,
  );
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return {
    branchId,
    amount,
    cashSource,
    method,
    description: text(PAYMENT_VOUCHER.fieldIds.description),
  };
}

// Đơn "TẠM ỨNG LƯƠNG" tạo trên Lark. Đơn tiền mặt từ một quỹ nội bộ được duyệt
// thì trừ quỹ đó; đơn chuyển khoản công ty chỉ để theo dõi.
export const SALARY_ADVANCE = {
  kind: 'SALARY_ADVANCE',
  sourceType: 'LARK_SALARY_ADVANCE',
  approvalCode: '1B91D3C8-0684-4A06-8D7F-91435E62A1E4',
  fieldIds: {
    requestDate: 'widget17321750020230001',
    method: 'widget17321753417610001',
    cashSource: 'widget17642424767350001',
    amount: 'widget17321752802850001',
  },
} as const;

export interface SalaryAdvanceForm {
  amount: number;
  method: string | null;
  cashSource: string | null;
  /** Quỹ nội bộ chi tiền mặt; null: chuyển khoản / nguồn không thuộc POS. */
  branchId: number | null;
  requestDate: Date | null;
}

/** Đọc đơn TẠM ỨNG LƯƠNG; null nếu đơn không có số tiền. */
export function readSalaryAdvance(
  form: ApprovalFormItem[],
): SalaryAdvanceForm | null {
  const ids = SALARY_ADVANCE.fieldIds;
  const item = (id: string) => form.find((row) => row.id === id);
  const amount = Number(item(ids.amount)?.value ?? 0);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const method = formItemText(item(ids.method));
  const cashSource = formItemText(item(ids.cashSource));
  const cash =
    (method || '').toLowerCase().includes('tiền mặt') &&
    !(method || '').toLowerCase().includes('chuyển khoản');
  const rawDate = formItemText(item(ids.requestDate));
  const requestDate = rawDate ? new Date(rawDate) : null;
  return {
    amount,
    method,
    cashSource,
    branchId: cash
      ? (PAYMENT_VOUCHER.cashSourceBranches[cashSource || ''] ?? null)
      : null,
    requestDate:
      requestDate && !Number.isNaN(requestDate.getTime()) ? requestDate : null,
  };
}

/** Ô "Ngày đề xuất" của đơn TẠM ỨNG LƯƠNG (ô ngày duy nhất của form). */
export function readSalaryAdvanceDate(form: ApprovalFormItem[]): Date | null {
  return readSalaryAdvance(form)?.requestDate ?? null;
}

/** Nguồn quỹ tiền mặt trên form PHIẾU THU ứng với quỹ của từng chi nhánh. */
export const RECEIPT_CASH_SOURCE_BY_BRANCH: Record<number, string> = {
  6: 'mmix7h92-hukohb4on6-0',
  1: 'mmix7h92-vnvw9s8fgxd-0',
  4: 'mmix6zt5-jloc41vsx8k-1',
  7: 'mmix6zt5-9oxlpayncdg-3',
};

export type FundReceiptFromLark =
  | {
      kind: 'TRANSFER';
      sourceBranchId: number;
      destinationBranchId: number;
      amount: number;
      occurredAt: Date;
      description: string;
    }
  | {
      /** RECEIPT: cộng quỹ `branchId`; PAYOUT: trừ quỹ `branchId`. */
      kind: 'RECEIPT' | 'PAYOUT';
      branchId: number;
      amount: number;
      occurredAt: Date;
      description: string;
      /** Bên ngoài POS (Công Ty / Cá Nhân / Cửa Hàng) nếu đơn chọn theo nơi đi / nơi nhận. */
      counterparty?: string;
    };

/**
 * Đọc đơn PHIẾU THU tạo trực tiếp trên Lark.
 * - Có nơi đi và nơi nhận đều là quỹ của POS (khác nhau): chuyển quỹ, bất kể
 *   hình thức thu (tiền mặt hay chuyển khoản) và phân loại.
 * - Một bên là quỹ POS, bên kia là Công Ty / Cá Nhân / Cửa Hàng: chỉ ghi bên
 *   quỹ POS (nơi nhận là quỹ POS: cộng; nơi đi là quỹ POS: trừ), cũng bất kể
 *   hình thức thu và phân loại.
 * - Không có cặp nơi đi / nơi nhận hợp lệ: chỉ nhận đơn thu tiền mặt loại
 *   "khác" / hoàn tạm ứng có chọn nguồn quỹ.
 * Đơn khác trả null để bỏ qua.
 */
export function readFundReceipt(
  form: ApprovalFormItem[],
): FundReceiptFromLark | null {
  const item = (id: string) =>
    form.find((row) => row.id === id) as
      | (ApprovalFormItem & { option?: { key?: string } })
      | undefined;
  // Lark trả lựa chọn dạng chữ ở `value` và mã lựa chọn ở `option.key`.
  const choice = (id: string) =>
    String(item(id)?.option?.key ?? item(id)?.value ?? '').trim();
  const amount = Number(item(RECEIPT_FIELD_IDS.amount)?.value ?? 0);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const rawDate = item(RECEIPT_FIELD_IDS.date)?.value;
  const occurredAt = rawDate ? new Date(String(rawDate)) : new Date();
  if (Number.isNaN(occurredAt.getTime())) return null;
  const description = String(
    item(RECEIPT_FIELD_IDS.description)?.value ?? '',
  ).trim();

  const from = choice(RECEIPT_FIELD_IDS.from);
  const to = choice(RECEIPT_FIELD_IDS.to);
  const sourceBranchId = (
    RECEIPT_LOCATION_BRANCHES.from as Record<string, number>
  )[from];
  const destinationBranchId = (
    RECEIPT_LOCATION_BRANCHES.to as Record<string, number>
  )[to];
  if (
    sourceBranchId &&
    destinationBranchId &&
    sourceBranchId !== destinationBranchId
  ) {
    return {
      kind: 'TRANSFER',
      sourceBranchId,
      destinationBranchId,
      amount,
      occurredAt,
      description: description || 'Chuyển tiền nội bộ',
    };
  }
  const outsideFrom = (
    RECEIPT_OUTSIDE_LOCATIONS.from as Record<string, string>
  )[from];
  const outsideTo = (RECEIPT_OUTSIDE_LOCATIONS.to as Record<string, string>)[
    to
  ];
  if (outsideFrom && destinationBranchId) {
    return {
      kind: 'RECEIPT',
      branchId: destinationBranchId,
      amount,
      occurredAt,
      description: description || `Thu từ ${outsideFrom}`,
      counterparty: outsideFrom,
    };
  }
  if (sourceBranchId && outsideTo) {
    return {
      kind: 'PAYOUT',
      branchId: sourceBranchId,
      amount,
      occurredAt,
      description: description || `Chuyển về ${outsideTo}`,
      counterparty: outsideTo,
    };
  }

  if (choice(RECEIPT_FIELD_IDS.method) !== RECEIPT_OPTIONS.methods.cash)
    return null;
  const classification = choice(RECEIPT_FIELD_IDS.classification);
  if (
    classification !== RECEIPT_OPTIONS.classifications.other &&
    classification !== RECEIPT_OPTIONS.classifications.refundAdvance
  )
    return null;
  const cashSource = choice(RECEIPT_FIELD_IDS.cashSource);
  const branchId = Number(
    Object.entries(RECEIPT_CASH_SOURCE_BY_BRANCH).find(
      ([, source]) => source === cashSource,
    )?.[0],
  );
  if (!branchId) return null;
  return {
    kind: 'RECEIPT',
    branchId,
    amount,
    occurredAt,
    description: description || 'Thu quỹ nội bộ',
  };
}

/** Bốn form Lark Approval nhân viên tạo trực tiếp mà POS nhận về để đối chiếu. */
export type LarkFormKind =
  | 'PHIEU_THU'
  | 'PHIEU_CHI'
  | 'PHIEU_CHI_KHO_HN'
  | 'PHIEU_CHI_KHO_SG'
  | 'TAM_UNG_LUONG';

export const LARK_FORM_KINDS: LarkFormKind[] = [
  'PHIEU_THU',
  'PHIEU_CHI',
  'PHIEU_CHI_KHO_HN',
  'PHIEU_CHI_KHO_SG',
  'TAM_UNG_LUONG',
];

/**
 * Kho HN (6), Kho SG (1), Văn phòng HN (4) và Văn phòng SG (7): đơn tiền mặt
 * của các quỹ này thành phiếu POS. Văn phòng không có Approval tuần, mọi khoản
 * chi / thu vẫn làm đơn trên Lark; POS nhận về và ghi quỹ.
 */
export const LARK_ENTRY_BRANCHES = [6, 1, 4, 7];

/**
 * Ngày dùng hệ thống tài chính nội bộ (14/10/2026): tới hết 13/10 kho ghi tiền
 * ngay vào sổ quỹ Lark Base nên đơn duyệt trước mốc chỉ tạo phiếu, không ghi
 * quỹ lần nữa (trùng DEPLOY_CUTOFF của ledger-deploy-cutoff).
 */
export const LARK_LEDGER_CUTOFF = new Date('2026-10-14T00:00:00+07:00');

/**
 * Văn phòng HN chuyển sang POS muộn hơn: sổ quỹ Lark là số đúng tới hết
 * 31/10/2026 (đã chép vào Quỹ nội bộ), POS tự ghi quỹ từ 01/11/2026.
 */
export const VPHN_LEDGER_CUTOFF = new Date('2026-11-01T00:00:00+07:00');

/**
 * Văn phòng SG: sổ quỹ Lark Base ghi tới hết 03/11/2026. Trước mốc, quỹ VPSG =
 * sổ Lark + đơn Lark Approval mà sổ không ghi (`yarn import:office-ledger
 * --branch=7`, chống trùng theo số tiền + ngày); từ mốc POS tự ghi quỹ.
 */
export const VPSG_FUND_START = new Date('2026-11-04T00:00:00+07:00');

const BRANCH_LEDGER_CUTOFFS: Record<number, Date> = {
  4: VPHN_LEDGER_CUTOFF,
  7: VPSG_FUND_START,
};

/** Mốc mà từ đó đơn Lark duyệt mới trừ / cộng quỹ trên POS, theo chi nhánh. */
export function larkLedgerCutoff(branchId: number | null | undefined) {
  return (
    (branchId != null && BRANCH_LEDGER_CUTOFFS[branchId]) || LARK_LEDGER_CUTOFF
  );
}

/**
 * TẠM ỨNG LƯƠNG lên POS từ 02/11/2026: đơn cũ chỉ để xem (sổ quỹ Lark đã ghi),
 * đơn tiền mặt duyệt từ mốc này mới trừ quỹ trên POS.
 */
export const SALARY_ADVANCE_FUND_FROM = new Date('2026-11-02T00:00:00+07:00');

/** Mốc ghi quỹ của một đơn Lark theo chi nhánh quỹ và loại đơn. */
export function larkFundCutoff(
  branchId: number | null | undefined,
  sourceType?: string | null,
) {
  const branch = larkLedgerCutoff(branchId);
  return sourceType === SALARY_ADVANCE.sourceType &&
    SALARY_ADVANCE_FUND_FROM > branch
    ? SALARY_ADVANCE_FUND_FROM
    : branch;
}

export interface LarkInstanceSummary {
  amount: number | null;
  cashAmount: number | null;
  method: string | null;
  cashSource: string | null;
  description: string | null;
  occurredAt: Date | null;
  branchId: number | null;
  direction: 'EXPENSE' | 'RECEIPT' | null;
  inScope: boolean;
  skipReason: string | null;
  /** Quỹ tiền mặt đơn làm thay đổi (chuyển quỹ có hai quỹ). */
  fundBranchIds: number[];
}

const BRANCH_FUND_LABELS: Record<number, string> = {
  6: 'Tiền mặt Kho HN',
  1: 'Tiền mặt Kho SG',
  4: 'Tiền mặt Văn phòng HN',
  7: 'Tiền mặt Văn phòng HCM',
};

function formValue(form: ApprovalFormItem[], id: string) {
  return form.find((item) => item.id === id)?.value;
}

function formText(form: ApprovalFormItem[], id: string) {
  const value = formValue(form, id);
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text || null;
}

function formNumber(form: ApprovalFormItem[], id: string) {
  const value = Number(formValue(form, id));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function dateKeyOf(value: string | null) {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Date(date.getTime() + 7 * 3600000).toISOString().slice(0, 10);
}

/**
 * Đọc một đơn Lark của 4 form: số tiền, nguồn tiền, ngày và có thành phiếu
 * Phiếu chi kho / Tài chính nội bộ hay không (tiền mặt của LARK_ENTRY_BRANCHES).
 * `fallbackDate` là ngày duyệt (hoặc ngày tạo) của đơn.
 */
export function summarizeLarkInstance(
  kind: LarkFormKind,
  form: ApprovalFormItem[],
  fallbackDate: Date | null,
): LarkInstanceSummary {
  if (kind === 'PHIEU_CHI') {
    const ids = PAYMENT_VOUCHER.fieldIds;
    const cash = readPaymentVoucherCash(form);
    const base = {
      amount: formNumber(form, ids.amount),
      cashAmount: cash?.amount ?? formNumber(form, ids.cashAmount),
      method: formText(form, ids.method),
      cashSource: formText(form, ids.cashSource),
      description: formText(form, ids.description),
      occurredAt: readPaymentVoucherDate(form) ?? fallbackDate,
      direction: 'EXPENSE' as const,
    };
    if (!cash)
      return {
        ...base,
        branchId: null,
        inScope: false,
        skipReason: 'Không chi bằng tiền mặt quỹ nội bộ',
        fundBranchIds: [],
      };
    const inScope = LARK_ENTRY_BRANCHES.includes(cash.branchId);
    return {
      ...base,
      branchId: cash.branchId,
      inScope,
      skipReason: inScope ? null : 'Chi từ quỹ văn phòng',
      fundBranchIds: [cash.branchId],
    };
  }

  if (kind === 'PHIEU_THU') {
    const ids = RECEIPT_FIELD_IDS;
    const receipt = readFundReceipt(form);
    const rawDate = formText(form, ids.date);
    const base = {
      amount: formNumber(form, ids.amount),
      cashAmount: null,
      method: formText(form, ids.method),
      cashSource: formText(form, ids.cashSource),
      description: formText(form, ids.description),
      occurredAt: rawDate ? new Date(rawDate) : fallbackDate,
      direction: 'RECEIPT' as const,
    };
    if (!receipt)
      return {
        ...base,
        branchId: null,
        inScope: false,
        skipReason: 'Không thu tiền mặt vào quỹ nội bộ',
        fundBranchIds: [],
      };
    if (receipt.kind === 'TRANSFER')
      return {
        ...base,
        cashSource: `${BRANCH_FUND_LABELS[receipt.sourceBranchId] || receipt.sourceBranchId} → ${BRANCH_FUND_LABELS[receipt.destinationBranchId] || receipt.destinationBranchId}`,
        branchId: receipt.sourceBranchId,
        inScope: false,
        skipReason: 'Chuyển tiền giữa các quỹ (xem ở Quỹ nội bộ)',
        fundBranchIds: [receipt.sourceBranchId, receipt.destinationBranchId],
      };
    const inScope = LARK_ENTRY_BRANCHES.includes(receipt.branchId);
    const payout = receipt.kind === 'PAYOUT';
    const fund = BRANCH_FUND_LABELS[receipt.branchId] || receipt.branchId;
    return {
      ...base,
      cashSource: receipt.counterparty
        ? payout
          ? `${fund} → ${receipt.counterparty}`
          : `${receipt.counterparty} → ${fund}`
        : base.cashSource || BRANCH_FUND_LABELS[receipt.branchId],
      occurredAt: receipt.occurredAt,
      direction: payout ? 'EXPENSE' : 'RECEIPT',
      branchId: receipt.branchId,
      inScope,
      skipReason: inScope
        ? null
        : payout
          ? 'Chi từ quỹ văn phòng'
          : 'Thu vào quỹ văn phòng',
      fundBranchIds: [receipt.branchId],
    };
  }

  if (kind === 'TAM_UNG_LUONG') {
    const advance = readSalaryAdvance(form);
    const base = {
      amount: advance?.amount ?? null,
      cashAmount: advance?.branchId ? advance.amount : null,
      method: advance?.method ?? null,
      cashSource: advance?.cashSource ?? null,
      description: 'Tạm ứng lương',
      occurredAt: advance?.requestDate ?? fallbackDate,
      direction: 'EXPENSE' as const,
    };
    if (!advance?.branchId)
      return {
        ...base,
        branchId: null,
        inScope: false,
        skipReason: 'Chuyển khoản công ty, không chi quỹ tiền mặt',
        fundBranchIds: [],
      };
    const inScope = LARK_ENTRY_BRANCHES.includes(advance.branchId);
    return {
      ...base,
      branchId: advance.branchId,
      inScope,
      skipReason: inScope ? null : 'Chi từ quỹ văn phòng',
      fundBranchIds: [advance.branchId],
    };
  }

  // PHIẾU CHI KHO HN / SG là form Approval tuần của POS; đơn nhân viên tự tạo
  // trên Lark (đơn tổng tuần kiểu cũ, đơn gửi lại) chỉ để xem, không ghi quỹ.
  const ids =
    kind === 'PHIEU_CHI_KHO_HN' ? EXPENSE_FIELD_IDS.HN : EXPENSE_FIELD_IDS.SG;
  const branchId = kind === 'PHIEU_CHI_KHO_HN' ? 6 : 1;
  const from = dateKeyOf(formText(form, ids.from));
  const to = dateKeyOf(formText(form, ids.to)) || from;
  const amount = formNumber(form, EXPENSE_FIELD_IDS.common.amount);
  const week = formText(form, ids.week);
  // Ô "Chi tiết" của đơn POS là đường link; đơn nhân viên tạo có thể ghi chữ.
  const detail = formText(form, EXPENSE_FIELD_IDS.common.detail);
  const detailText = detail && !/^https?:\/\//i.test(detail) ? detail : null;
  const range = from && to && from !== to ? ` (${from} → ${to})` : '';
  return {
    amount,
    cashAmount: amount,
    method: null,
    cashSource: BRANCH_FUND_LABELS[branchId],
    description: `${detailText || `Phiếu chi kho${week ? ` tuần ${week}` : ''}`}${range}`,
    occurredAt: from ? new Date(`${from}T00:00:00+07:00`) : fallbackDate,
    branchId,
    direction: 'EXPENSE',
    inScope: false,
    skipReason: 'PHIẾU CHI KHO tạo trên Lark: chỉ xem, không ghi quỹ',
    fundBranchIds: [],
  };
}
