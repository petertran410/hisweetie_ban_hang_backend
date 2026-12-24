import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import {
  isMisaPackagingProduct,
  MISA_PACKAGING_PRODUCT_CODES,
} from './misa-vat.util';

// ═════════════════════════════════════════════════════════════════════════════
// 2 công ty Misa (2 mã số thuế). Sản phẩm chọn thuộc Misa nào (products.misa_company),
// hóa đơn / phiếu chuyển đẩy vào Misa của sản phẩm trong đó.
//   • ClientID là mã của ứng dụng đăng ký với Misa. Mỗi công ty một ứng dụng riêng vì Misa
//     khóa theo ClientID: dùng chung thì một bên bị khóa là cả 2 ngừng đẩy.
//   • Mỗi công ty có mã kết nối, mã công ty (tự đặt), chi nhánh, kho và danh mục riêng.
// ═════════════════════════════════════════════════════════════════════════════

export type MisaCompanyId = 1 | 2;

/** Công ty đang dùng từ trước. Sổ quỹ, tồn kho Misa, công nợ chỉ làm việc với công ty này. */
export const MISA_1: MisaCompanyId = 1;
export const MISA_2: MisaCompanyId = 2;

/** Chi nhánh POS → mã kho Misa 1. Chi nhánh không có trong bảng thì không có kho Misa. */
export const MISA_STOCK_CODE_BY_POS_BRANCH_ID: Record<number, string> = {
  1: 'KHOHCM',
  6: 'KHO1',
};

/**
 * Chi nhánh POS → mã kho Misa 2. Kho HCM kế toán tạo trong AMIS đúng mã KHCM rồi đồng bộ
 * danh mục là dùng được; chưa tạo thì báo lỗi lúc đẩy.
 */
const MISA_2_STOCK_CODE_BY_POS_BRANCH_ID: Record<number, string> = {
  1: 'KHCM',
  6: 'KHN',
};

/** Đơn vị nhận trên chứng từ Chuyển kho của Misa 1 (cả HCM → HN và HN → HCM). */
export const MISA_TRANSFER_ACCOUNT_OBJECT_CODE = 'KM263';

/**
 * Như trên, của Misa 2. Kế toán tạo trong AMIS đúng mã này. Không dùng lại KM263: bên Misa 2
 * mã đó sau này có thể là một khách hàng thật.
 */
const MISA_2_TRANSFER_ACCOUNT_OBJECT_CODE = 'CHUYENKHO';

export interface MisaCompanyConfig {
  id: MisaCompanyId;
  name: string;
  /** Tên pháp nhân in trên lệnh điều động của chứng từ Chuyển kho. */
  legalName: string;
  /** Mã ứng dụng, cũng là khóa Misa dùng để ký callback. */
  clientId: string;
  accessCode: string;
  orgCompanyCode: string;
  branchId: string;
  stockCodeByPosBranchId: Record<number, string>;
  transferAccountObjectCode: string;
}

export function getMisaCompany(
  config: Pick<ConfigService, 'get'>,
  id: MisaCompanyId,
): MisaCompanyConfig {
  const env = (key: string) => config.get<string>(key)?.trim() || '';
  const orgCompanyCode1 = env('MISA_ORG_COMPANY_CODE');
  if (id === MISA_1) {
    return {
      id,
      name: env('MISA_NAME') || 'Misa Hisweetie',
      legalName: 'CÔNG TY TNHH XUẤT NHẬP KHẨU HI SWEETIE VIỆT NAM',
      clientId: env('MISA_CLIENT_ID'),
      accessCode: env('MISA_ACCESS_CODE'),
      orgCompanyCode: orgCompanyCode1,
      branchId: env('MISA_BRANCH_ID'),
      stockCodeByPosBranchId: MISA_STOCK_CODE_BY_POS_BRANCH_ID,
      transferAccountObjectCode: MISA_TRANSFER_ACCOUNT_OBJECT_CODE,
    };
  }
  return {
    id,
    name: env('MISA2_NAME') || 'Misa Hương Vị',
    legalName: 'CÔNG TY TNHH THÀNH PHỐ HƯƠNG VỊ',
    // Chưa có ứng dụng riêng thì dùng chung ứng dụng của Misa 1.
    clientId: env('MISA2_CLIENT_ID') || env('MISA_CLIENT_ID'),
    accessCode: env('MISA2_ACCESS_CODE'),
    // Mã tự đặt, phải khác Misa 1 để 2 kết nối không ghi đè nhau.
    orgCompanyCode:
      env('MISA2_ORG_COMPANY_CODE') ||
      (orgCompanyCode1 ? `${orgCompanyCode1}-2` : ''),
    branchId: env('MISA2_BRANCH_ID'),
    stockCodeByPosBranchId: MISA_2_STOCK_CODE_BY_POS_BRANCH_ID,
    transferAccountObjectCode: MISA_2_TRANSFER_ACCOUNT_OBJECT_CODE,
  };
}

/** Misa 2 chỉ bật khi đủ mã kết nối + chi nhánh; thiếu thì POS chạy như khi có 1 Misa. */
export function isMisaCompanyConfigured(
  config: Pick<ConfigService, 'get'>,
  id: MisaCompanyId,
): boolean {
  if (id === MISA_1) return true;
  const company = getMisaCompany(config, id);
  return !!(company.accessCode && company.branchId);
}

/** Cấu hình để đẩy chứng từ. Chưa cấu hình thì báo lỗi, không bao giờ đẩy tạm sang Misa khác. */
export function requireMisaCompany(
  config: Pick<ConfigService, 'get'>,
  id: MisaCompanyId,
): MisaCompanyConfig {
  const company = getMisaCompany(config, id);
  if (!isMisaCompanyConfigured(config, id)) {
    throw new Error(
      `Sản phẩm thuộc ${company.name} nhưng máy chủ chưa cấu hình kết nối ${company.name} (MISA2_ACCESS_CODE, MISA2_BRANCH_ID)`,
    );
  }
  return company;
}

export function listMisaCompanies(
  config: Pick<ConfigService, 'get'>,
): MisaCompanyConfig[] {
  return [MISA_1, MISA_2]
    .filter((id) => isMisaCompanyConfigured(config, id))
    .map((id) => getMisaCompany(config, id));
}

export function toMisaCompanyId(value: unknown): MisaCompanyId {
  return Number(value) === MISA_2 ? MISA_2 : MISA_1;
}

export interface MisaCompanyLine {
  productCode: string | null | undefined;
  misaCompany: number | null | undefined;
}

export type MisaCompanyOfLines =
  | { mixed: false; company: MisaCompanyId }
  | { mixed: true; codes: Record<MisaCompanyId, string[]> };

/**
 * Misa của một chứng từ theo sản phẩm trong đó. Thùng xốp không thuộc Misa nào (tiền của
 * nó phân bổ vào các dòng khác). Có cả hàng Misa 1 lẫn Misa 2 → `mixed`.
 */
export function resolveMisaCompany(
  lines: MisaCompanyLine[],
): MisaCompanyOfLines {
  const codes: Record<MisaCompanyId, Set<string>> = {
    1: new Set(),
    2: new Set(),
  };
  for (const line of lines) {
    const code = line.productCode?.trim() || '';
    if (isMisaPackagingProduct(code)) continue;
    codes[toMisaCompanyId(line.misaCompany)].add(code);
  }
  if (codes[1].size > 0 && codes[2].size > 0) {
    return { mixed: true, codes: { 1: [...codes[1]], 2: [...codes[2]] } };
  }
  return { mixed: false, company: codes[2].size > 0 ? MISA_2 : MISA_1 };
}

/** Câu báo lỗi khi chứng từ lẫn hàng 2 Misa, dùng chung cho hóa đơn và phiếu chuyển. */
export function mixedMisaMessage(
  config: Pick<ConfigService, 'get'>,
  codes: Record<MisaCompanyId, string[]>,
): string {
  const part = (id: MisaCompanyId) =>
    `${getMisaCompany(config, id).name}: ${codes[id].join(', ')}`;
  return `Lẫn hàng của 2 Misa nên không đẩy được. ${part(MISA_1)}. ${part(MISA_2)}. Tách thành 2 chứng từ rồi đẩy lại`;
}

/** Câu báo lỗi khi đã đẩy vào Misa này nhưng sản phẩm giờ thuộc Misa kia. */
export function movedMisaMessage(
  config: Pick<ConfigService, 'get'>,
  code: string,
  pushedTo: MisaCompanyId,
): string {
  const { name } = getMisaCompany(config, pushedTo);
  return `${code} đã đẩy vào ${name}, nhưng sản phẩm trong phiếu đã đổi sang Misa khác. Xóa chứng từ ở ${name} trước rồi đẩy lại`;
}

/** ConfigModule nạp .env vào process.env, dùng cho nơi không có sẵn ConfigService. */
const processEnv = { get: (key: string) => process.env[key] } as Pick<
  ConfigService,
  'get'
>;

export function hasTwoMisaCompanies(): boolean {
  return listMisaCompanies(processEnv).length > 1;
}

export function misaCompanyName(id: MisaCompanyId | null): string {
  return id === null ? 'Lẫn 2 Misa' : getMisaCompany(processEnv, id).name;
}

/**
 * Misa của một hóa đơn: đã đẩy thì là nơi đã đẩy, chưa đẩy thì theo sản phẩm.
 * null = lẫn hàng 2 Misa.
 */
export function misaCompanyOfInvoice(invoice: {
  misaOrgRefId?: string | null;
  misaCompany?: number | null;
  details?:
    | {
        productCode?: string | null;
        product?: { code: string; misa_company: number } | null;
      }[]
    | null;
}): MisaCompanyId | null {
  if (invoice.misaOrgRefId) return toMisaCompanyId(invoice.misaCompany);
  const target = resolveMisaCompany(
    (invoice.details ?? []).map((d) => ({
      productCode: d.product?.code ?? d.productCode,
      misaCompany: d.product?.misa_company,
    })),
  );
  return target.mixed ? null : target.company;
}

/** Điều kiện lọc khớp `misaCompanyOfInvoice`. Hóa đơn lẫn hàng hiện ở cả 2 lựa chọn. */
export function invoiceMisaCompanyWhere(
  company: MisaCompanyId,
): Prisma.InvoiceWhereInput {
  const has = (id: MisaCompanyId): Prisma.InvoiceDetailWhereInput => ({
    product: {
      misa_company: id,
      code: { notIn: MISA_PACKAGING_PRODUCT_CODES },
    },
  });
  return {
    OR: [
      { misaOrgRefId: { not: null }, misaCompany: company },
      company === MISA_2
        ? { misaOrgRefId: null, details: { some: has(MISA_2) } }
        : {
            misaOrgRefId: null,
            OR: [
              { details: { none: has(MISA_2) } },
              { details: { some: has(MISA_1) } },
            ],
          },
    ],
  };
}
