import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { PrismaService } from '../prisma/prisma.service';
import { firstValueFrom } from 'rxjs';
import { randomUUID } from 'crypto';
import { MisaAuthService } from './misa-auth.service';
import { MisaDictionaryService } from './misa-dictionary.service';
import {
  isMisaPackagingProduct,
  planMisaInvoiceLines,
  resolveLineVatRate,
  type ResolvedLineVat,
} from './misa-vat.util';
import {
  getMisaCompany,
  MISA_1,
  mixedMisaMessage,
  movedMisaMessage,
  requireMisaCompany,
  resolveMisaCompany,
  toMisaCompanyId,
  type MisaCompanyConfig,
  type MisaCompanyId,
} from './misa-company';
import {
  MisaSaveVoucherRequestDto,
  MisaSaVoucherDto,
  MisaSaveVoucherResponseDto,
  MisaDeleteVoucherRequestDto,
  MisaDeleteVoucherResponseDto,
  MisaSaInvoiceDetailDto,
  MisaBuyerOverrideDto,
  MisaSaveTransferVoucherRequestDto,
} from './dto';

/** Body API save: chứng từ bán hàng (13) hoặc chuyển kho (9). */
type MisaSavePayload =
  | MisaSaveVoucherRequestDto
  | MisaSaveTransferVoucherRequestDto;

// Lỗi mạng không có HTTP response (timeout, rớt kết nối) → coi là lỗi tạm thời.
const TRANSIENT_NETWORK_ERROR_CODES = new Set([
  'ECONNABORTED',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'EPIPE',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ERR_NETWORK',
]);

// Mã lỗi token MISA trả về (HTTP 200, Success=false). Tài liệu MISA: gặp các mã
// này thì gọi lại API token lấy access_token mới.
const MISA_TOKEN_ERROR_CODES = new Set([
  'InvalidToken',
  'ExpiredToken',
  'InvalidAccessToken',
]);

export type MisaFailureStage =
  | 'invoice_not_found'
  | 'cancelled'
  | 'already_synced'
  | 'missing_misa_code'
  | 'mixed_misa_company'
  | 'misa_company_changed'
  | 'missing_inventory_item'
  | 'missing_stock'
  | 'build_payload'
  | 'misa_request'
  | 'misa_rejected';

type MisaVoucherResult = {
  success: boolean;
  orgRefId: string | null;
  message: string;
  stage?: MisaFailureStage;
};

class MisaVoucherStageError extends Error {
  constructor(
    public readonly stage: MisaFailureStage,
    message: string,
  ) {
    super(message);
    this.name = 'MisaVoucherStageError';
  }
}

type MisaInvoiceBuildDetail = MisaSaInvoiceDetailDto & {
  unit_price_after_tax?: number;
  cost_account?: string;
  is_promotion?: boolean;
};

@Injectable()
export class MisaVoucherService {
  private readonly logger = new Logger(MisaVoucherService.name);

  private readonly VOUCHER_TYPE = 13;
  private readonly REFTYPE = 3530;
  private readonly OUTWARD_REFTYPE = 2020;
  private readonly VAT_RATE = 8;
  private readonly DEFAULT_CREATED_BY = 'Trần Ngọc Nhân';

  private readonly DEBIT_ACCOUNT = '131';
  private readonly CREDIT_ACCOUNT = '5111';
  private readonly COST_ACCOUNT = '632';

  // save chỉ ghi yêu cầu vào hàng đợi MISA nên phản hồi nhanh; timeout ngắn hơn
  // mặc định 60s của HttpModule để kịp thử lại trong một lô đẩy hàng loạt.
  private readonly SAVE_TIMEOUT_MS = 20000;
  // Mốc chờ trước mỗi lần thử lại khi gọi save lỗi tạm thời (timeout, 429, 5xx).
  private readonly SAVE_RETRY_DELAYS_MS = [1000, 3000];
  // Nghỉ giữa các hóa đơn khi đẩy hàng loạt (ghi đè bằng env MISA_BULK_DELAY_MS).
  private readonly DEFAULT_BULK_DELAY_MS = 500;

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
    private readonly prismaService: PrismaService,
    private readonly misaAuthService: MisaAuthService,
    private readonly misaDictionaryService: MisaDictionaryService,
  ) {}

  async createSaleVoucherFromInvoice(
    invoiceCode: string,
    buyerOverride?: MisaBuyerOverrideDto,
    force = false,
  ): Promise<MisaVoucherResult> {
    let invoiceId: number | null = null;
    let branchId: number | null | undefined;
    let orgRefId: string | null = null;

    this.logger.log(
      `🧾 Creating Misa voucher for invoice code: ${invoiceCode}${
        force ? ' (force re-push)' : ''
      }`,
    );

    try {
      const invoice = await this.prismaService.invoice.findUnique({
        where: { code: invoiceCode },
        include: {
          details: {
            // Thứ tự cố định: phân bổ ship/thùng xốp/giảm giá theo id dòng.
            orderBy: { id: 'asc' },
            include: {
              product: {
                select: {
                  id: true,
                  code: true,
                  name: true,
                  misa_code: true,
                  misa_name: true,
                  misa_unit: true,
                  misa_company: true,
                },
              },
            },
          },
          branch: { select: { id: true, name: true } },
          customer: {
            select: {
              id: true,
              name: true,
              invoiceAddress: true,
              taxCode: true,
              identificationNumber: true,
              misaEmployeeId: true,
              misaEmployeeCode: true,
              misaEmployeeName: true,
            },
          },
        },
      });

      if (!invoice) {
        this.logFailure(
          'invoice_not_found',
          invoiceCode,
          null,
          undefined,
          `Invoice not found: ${invoiceCode}`,
        );
        return {
          success: false,
          orgRefId: null,
          message: `Invoice not found: ${invoiceCode}`,
          stage: 'invoice_not_found',
        };
      }

      invoiceId = invoice.id;
      branchId = invoice.branchId;

      if (invoice.status === 2) {
        const message = `Invoice ${invoice.code} is cancelled`;
        this.logFailure('cancelled', invoice.code, null, branchId, message);
        return {
          success: false,
          orgRefId: null,
          message,
          stage: 'cancelled',
        };
      }

      if (
        !force &&
        (invoice.misaSyncStatus === 'SYNCED' || invoice.misaOrgRefId)
      ) {
        const message = `Invoice already sent to Misa: ${invoice.code}`;
        this.logFailure(
          'already_synced',
          invoice.code,
          invoice.misaOrgRefId,
          branchId,
          message,
        );
        return {
          success: false,
          orgRefId: invoice.misaOrgRefId,
          message,
          stage: 'already_synced',
        };
      }

      // Thùng xốp không đẩy thành dòng riêng (phân bổ vào giá) → không cần mã Misa.
      const productsWithoutMisaCode = invoice.details.filter(
        (detail) =>
          !isMisaPackagingProduct(detail.product?.code ?? detail.productCode) &&
          (!detail.product?.misa_code ||
            detail.product.misa_code.trim() === ''),
      );

      if (productsWithoutMisaCode.length > 0) {
        const productCodes = productsWithoutMisaCode
          .map((detail) => detail.product?.code || detail.productCode)
          .join(', ');

        this.logger.warn(
          `⚠️ [stage=missing_misa_code] Invoice ${invoice.code} has ${productsWithoutMisaCode.length} product(s) without misa_code. Skipping...`,
        );

        await this.prismaService.invoice.update({
          where: { id: invoice.id },
          data: {
            misaSyncStatus: 'SKIP',
            misaErrorMessage: `Products without misa_code: ${productCodes}`,
          },
        });

        return {
          success: false,
          orgRefId: null,
          message: `Invoice ${invoice.code} skipped: products without misa_code`,
          stage: 'missing_misa_code',
        };
      }

      // Đẩy vào Misa của sản phẩm trong hóa đơn; lẫn hàng 2 Misa thì không đẩy.
      const target = resolveMisaCompany(
        invoice.details.map((detail) => ({
          productCode: detail.product?.code ?? detail.productCode,
          misaCompany: detail.product?.misa_company,
        })),
      );
      const pushedTo = invoice.misaOrgRefId
        ? toMisaCompanyId(invoice.misaCompany)
        : null;
      if (target.mixed || (pushedTo && pushedTo !== target.company)) {
        const stage: MisaFailureStage = target.mixed
          ? 'mixed_misa_company'
          : 'misa_company_changed';
        const message = target.mixed
          ? mixedMisaMessage(this.configService, target.codes)
          : movedMisaMessage(this.configService, invoice.code, pushedTo!);
        this.logFailure(
          stage,
          invoice.code,
          invoice.misaOrgRefId,
          branchId,
          message,
        );
        // Đã có chứng từ trên Misa thì giữ nguyên trạng thái: chứng từ đó vẫn còn.
        if (!pushedTo) {
          await this.prismaService.invoice.update({
            where: { id: invoice.id },
            data: {
              misaSyncStatus: 'FAILED',
              misaSyncRetries: { increment: 1 },
              misaErrorMessage: message,
            },
          });
        }
        return {
          success: false,
          orgRefId: invoice.misaOrgRefId,
          message,
          stage,
        };
      }
      const company = requireMisaCompany(this.configService, target.company);

      orgRefId = invoice.misaOrgRefId || randomUUID();
      const voucherPayload = await this.buildVoucherPayload(
        invoice,
        orgRefId,
        company,
        buyerOverride,
      );

      if (!voucherPayload) {
        const message = `Failed to build voucher payload for invoice: ${invoice.code}`;
        this.logFailure(
          'build_payload',
          invoice.code,
          orgRefId,
          branchId,
          message,
        );
        return {
          success: false,
          orgRefId,
          message,
          stage: 'build_payload',
        };
      }

      const result = await this.sendVoucherToMisa(
        voucherPayload,
        company.id,
      );

      if (result.success) {
        await this.prismaService.invoice.update({
          where: { id: invoice.id },
          data: {
            misaSyncStatus: 'PENDING',
            misaOrgRefId: orgRefId,
            misaCompany: company.id,
            misaSyncedAt: new Date(),
            misaSyncRetries: { increment: 1 },
            misaConfirmed: false,
            misaCallbackReceivedAt: null,
            misaErrorMessage: null,
          },
        });
      } else {
        await this.prismaService.invoice.update({
          where: { id: invoice.id },
          data: {
            misaSyncStatus: 'FAILED',
            misaSyncRetries: { increment: 1 },
            misaErrorMessage: result.message,
          },
        });
      }

      return {
        success: result.success,
        orgRefId,
        message: result.message,
        ...(result.stage ? { stage: result.stage } : {}),
      };
    } catch (error) {
      const stage: MisaFailureStage =
        error instanceof MisaVoucherStageError ? error.stage : 'build_payload';
      const message = error.message;
      this.logFailure(stage, invoiceCode, orgRefId, branchId, message);

      this.logger.error(
        `❌ Error creating Misa voucher for invoice ${invoiceCode}: ${this.truncateLogValue(message)}`,
      );

      const persistedInvoice =
        invoiceId != null
          ? { id: invoiceId }
          : await this.prismaService.invoice.findUnique({
              where: { code: invoiceCode },
              select: { id: true },
            });

      if (persistedInvoice) {
        await this.prismaService.invoice.update({
          where: { id: persistedInvoice.id },
          data: {
            misaSyncStatus: 'FAILED',
            misaSyncRetries: { increment: 1 },
            misaErrorMessage: message,
          },
        });
      }

      return {
        success: false,
        orgRefId,
        message,
        stage,
      };
    }
  }

  private async buildVoucherPayload(
    invoice: any,
    orgRefId: string,
    company: MisaCompanyConfig,
    buyerOverride?: MisaBuyerOverrideDto,
  ): Promise<MisaSaveVoucherRequestDto | null> {
    const { orgCompanyCode, branchId } = company;

    const misaStock = await this.resolveMisaStock(invoice.branchId, company.id);

    const {
      id: employeeId,
      code: employeeCode,
      name: employeeName,
    } = await this.resolveEmployee(invoice.customer, company.id);

    if (employeeCode) {
      this.logger.log(`✅ Employee mapping found for invoice ${invoice.code}`);
    } else {
      this.logger.warn(
        `⚠️ No employee mapped for customer of invoice ${invoice.code}`,
      );
    }

    const customerName =
      invoice.customerName || invoice.customer?.name || 'Khách lẻ';

    const accountObject =
      await this.misaDictionaryService.findAccountObjectByNameFuzzy(
        customerName,
        company.id,
      );

    const customerTaxIdentifier =
      invoice.customer?.taxCode || invoice.customer?.identificationNumber || '';

    let matchedAccountObject = accountObject;
    if (customerTaxIdentifier) {
      const matchedByTax = await this.prismaService.misaAccountObject.findFirst(
        {
          where: {
            misaCompany: company.id,
            companyTaxCode: customerTaxIdentifier,
          },
        },
      );

      if (matchedByTax) {
        matchedAccountObject = matchedByTax;
        this.logger.log(
          `✅ Matched MisaAccountObject by companyTaxCode for invoice ${invoice.code}`,
        );
      } else {
        this.logger.log(
          `ℹ️ No MisaAccountObject found by companyTaxCode for invoice ${invoice.code}, using customer info`,
        );
      }
    }

    // ── Giá trị người mua "cuối cùng" gửi lên Misa (tên, MST, địa chỉ) ──
    // Thứ tự ưu tiên (user chốt 15/12):
    //  1. Đối tượng trong danh mục Misa (theo MST khách, không có thì tên gần giống).
    //  2. Thông tin nhập tay ở "Thông tin xuất hóa đơn" — chỉ khi đủ CẢ 3 ô
    //     (mã số thuế, tên, địa chỉ) và khách chưa khớp danh mục Misa.
    //  3. Thông tin khách hàng trên POS.
    const overrideTaxCode = buyerOverride?.taxCode?.trim();
    const overrideBuyerName = buyerOverride?.buyerName?.trim();
    const overrideBuyerAddress = buyerOverride?.buyerAddress?.trim();
    const hasFullBuyerOverride =
      !!overrideTaxCode && !!overrideBuyerName && !!overrideBuyerAddress;

    let resolvedBuyerName = customerName;
    let resolvedBuyerTaxCode = customerTaxIdentifier;
    let resolvedBuyerAddress = invoice.customer?.invoiceAddress || '';

    if (matchedAccountObject) {
      resolvedBuyerName =
        matchedAccountObject.accountObjectName || resolvedBuyerName;
      resolvedBuyerTaxCode =
        matchedAccountObject.companyTaxCode || resolvedBuyerTaxCode;
      resolvedBuyerAddress =
        matchedAccountObject.address || resolvedBuyerAddress;
      if (hasFullBuyerOverride) {
        this.logger.log(
          `ℹ️ Invoice ${invoice.code}: khách đã khớp danh mục Misa — bỏ qua thông tin nhập tay`,
        );
      }
    } else if (hasFullBuyerOverride) {
      resolvedBuyerName = overrideBuyerName!;
      resolvedBuyerTaxCode = overrideTaxCode!;
      resolvedBuyerAddress = overrideBuyerAddress!;
      this.logger.log(`📝 Applied buyer override for invoice ${invoice.code}`);
    }

    const details: MisaInvoiceBuildDetail[] = [];
    // Loại thuế của từng dòng trong `details` (cùng index) — dùng để bù làm tròn
    // VAT theo từng nhóm thuế suất.
    const detailVats: ResolvedLineVat[] = [];
    let missingInventoryItemCount = 0;
    let totalSaleAmount = 0;
    const totalDiscountAmount = 0;
    let totalVatAmount = 0;

    // Bước 1: gom các dòng sẽ tính (có mã Misa + có trong danh mục vật tư; thùng
    // xốp luôn được gom vì tiền của nó phân bổ vào giá các dòng khác).
    const candidates: {
      detail: any;
      product: any;
      productCode: string;
      inventoryItem: Awaited<
        ReturnType<MisaDictionaryService['findInventoryItemByCode']>
      >;
      lineVat: ResolvedLineVat;
    }[] = [];

    for (const detail of invoice.details) {
      const product = detail.product;
      const productCode = product?.code ?? detail.productCode;
      const isPackaging = isMisaPackagingProduct(productCode);

      if (!product?.misa_code && !isPackaging) {
        continue;
      }

      const inventoryItem = product?.misa_code
        ? await this.misaDictionaryService.findInventoryItemByCode(
            product.misa_code,
            company.id,
          )
        : null;

      if (!inventoryItem && !isPackaging) {
        missingInventoryItemCount++;
        this.logger.warn(
          `⚠️ [stage=missing_inventory_item] Inventory item not found for invoice ${invoice.code}`,
        );
        continue;
      }

      // SP007601 theo lựa chọn GTGT dòng trên POS: 5 → 5%, 0 → KKKNT (-2,
      // không kê khai nộp thuế, KHÔNG phải thuế suất 0%). Còn lại 8% như cũ.
      const lineVat = resolveLineVatRate(
        { productCode, lineVatRate: detail.lineVatRate },
        this.VAT_RATE,
      );
      candidates.push({ detail, product, productCode, inventoryItem, lineVat });
    }

    // Bước 2: phân bổ phí ship + thùng xốp − giảm giá tổng hóa đơn vào giá các
    // dòng (theo số lượng), đổi đơn vị BSA1 (SL × 25, giá ÷ 25). Tổng sau thuế
    // = Tổng cộng của hóa đơn POS.
    const plan = planMisaInvoiceLines(
      candidates.map((c) => ({
        id: c.detail.id,
        productCode: c.productCode,
        quantity: c.detail.quantity,
        price: c.detail.price,
        discount: c.detail.discount,
        resolvedVat: c.lineVat,
      })),
      { shippingFee: invoice.shippingFee, discount: invoice.discount },
    );
    // Giảm giá ≥ tiền hàng (vd HD115399 giảm 1.120.000 / tiền hàng 1.035.000):
    // về bản chất là hóa đơn 0đ → mọi dòng 0đ, phần giảm thừa bỏ qua (đúng ý
    // nghiệp vụ, không phải lỗi). Nhận biết: còn thừa (âm) dù đã có dòng để chia
    // (khi không có dòng nào để chia thì unallocated === pool).
    const isZeroInvoice =
      plan.unallocated < 0 && plan.unallocated !== plan.pool;
    if (isZeroInvoice) {
      this.logger.log(
        `ℹ️ Invoice ${invoice.code}: giảm giá ≥ tiền hàng → hóa đơn 0đ (bỏ ${-plan.unallocated} VND giảm thừa)`,
      );
    } else if (plan.unallocated !== 0) {
      this.logger.warn(
        `⚠️ Invoice ${invoice.code}: không có sản phẩm > 0đ để phân bổ ${plan.unallocated} VND (ship/thùng xốp/giảm giá) — giữ cách tính cũ`,
      );
    }
    if (plan.pool !== 0 && plan.unallocated === 0) {
      this.logger.log(
        `🔀 Invoice ${invoice.code}: phân bổ ${plan.pool} VND (ship/thùng xốp/giảm giá) vào giá sản phẩm`,
      );
    }

    // Bước 3: dựng dòng chi tiết Misa.
    for (let c = 0; c < candidates.length; c++) {
      const { product, inventoryItem, lineVat } = candidates[c];
      const planned = plan.lines[c];

      // Thùng xốp đã phân bổ, hoặc (không phân bổ được) thùng xốp chưa map Misa.
      if (planned.excluded || !inventoryItem) {
        continue;
      }

      const {
        unitPriceAfterTax,
        unitPrice,
        amountBeforeTax,
        vatAmount,
        misaQuantity: quantity,
      } = planned;
      if (amountBeforeTax + vatAmount < 0) {
        this.logger.warn(
          `⚠️ Invoice ${invoice.code}: dòng ${product.code} âm sau khi phân bổ giảm giá (${amountBeforeTax + vatAmount})`,
        );
      }

      totalSaleAmount += amountBeforeTax;
      totalVatAmount += vatAmount;

      // Đơn vị bắt buộc (BSA1 → Kg): dùng unit_id danh mục nếu cùng tên, nếu
      // không chỉ gửi tên đơn vị.
      const catalogUnitName = inventoryItem.unitName || product.misa_unit || '';
      const forcedUnitName = planned.unitName;
      const useCatalogUnit =
        !forcedUnitName ||
        catalogUnitName.trim().toLowerCase() === forcedUnitName.toLowerCase();
      const unitName = useCatalogUnit
        ? catalogUnitName || forcedUnitName || ''
        : forcedUnitName;
      const unitId = useCatalogUnit
        ? inventoryItem.unitId || undefined
        : undefined;
      if (!unitName) {
        this.logger.warn(
          `⚠️ Missing unit name for product ${product.code} (misa_code ${product.misa_code}) on invoice ${invoice.code}`,
        );
      }

      details.push({
        inventory_item_id: inventoryItem.inventoryItemId,
        inventory_item_code: inventoryItem.inventoryItemCode,
        inventory_item_name: inventoryItem.inventoryItemName,
        inventory_item_type: 0,
        description: inventoryItem.inventoryItemName,

        unit_id: unitId,
        unit_name: unitName,
        main_unit_id: unitId,
        main_unit_name: unitName,

        quantity,
        main_quantity: quantity,
        main_convert_rate: 1,

        unit_price: unitPrice,
        unit_price_after_tax: unitPriceAfterTax,
        main_unit_price: unitPrice,
        amount_oc: amountBeforeTax,
        amount: amountBeforeTax,

        discount_rate: 0,
        discount_amount_oc: 0,
        discount_amount: 0,

        vat_rate: lineVat.misaVatRate,
        vat_amount_oc: vatAmount,
        vat_amount: vatAmount,

        debit_account:
          matchedAccountObject?.receiveAccount || this.DEBIT_ACCOUNT,
        credit_account: this.CREDIT_ACCOUNT,
        cost_account: this.COST_ACCOUNT,

        account_object_id: matchedAccountObject?.accountObjectId || undefined,
        account_object_code:
          matchedAccountObject?.accountObjectCode || undefined,
        account_object_name: resolvedBuyerName || undefined,

        stock_id: misaStock.stockId,
        stock_code: misaStock.stockCode,
        stock_name: misaStock.stockName,

        sort_order: details.length + 1,
        exchange_rate_operator: '*',
        is_promotion: false,
        is_description: false,
      });
      detailVats.push(lineVat);
    }

    if (details.length === 0) {
      const stage: MisaFailureStage =
        missingInventoryItemCount > 0
          ? 'missing_inventory_item'
          : 'build_payload';
      throw new MisaVoucherStageError(
        stage,
        `No valid details for voucher: ${invoice.code}`,
      );
    }

    // Bù chênh lệch làm tròn VAT theo TỪNG NHÓM thuế suất (8%, 5%, …): mỗi nhóm
    // kỳ vọng trunc(tổng trước thuế của nhóm × rate%). Dòng KKKNT không có thuế
    // nên không bù. Hóa đơn toàn 8% cho kết quả y hệt cách cũ (bù vào dòng đầu).
    const vatGroups = new Map<number, number[]>();
    detailVats.forEach((lineVat, index) => {
      if (lineVat.kind !== 'VAT') return;
      const group = vatGroups.get(lineVat.misaVatRate) ?? [];
      group.push(index);
      vatGroups.set(lineVat.misaVatRate, group);
    });

    for (const [rate, indexes] of vatGroups) {
      const groupSale = indexes.reduce(
        (sum, index) => sum + (details[index].amount ?? 0),
        0,
      );
      const groupVat = indexes.reduce(
        (sum, index) => sum + (details[index].vat_amount ?? 0),
        0,
      );
      const vatDiff = Math.trunc((groupSale * rate) / 100) - groupVat;
      if (vatDiff === 0) continue;

      // Bù vào TIỀN TRƯỚC THUẾ của dòng đầu nhóm (giảm amount) và cộng vào VAT,
      // giữ nguyên thành tiền sau thuế của dòng — nhờ vậy total_amount (sau
      // thuế) luôn bằng tổng tiền hàng đã gồm thuế.
      const first = details[indexes[0]];
      first.vat_amount_oc = (first.vat_amount_oc ?? 0) + vatDiff;
      first.vat_amount = (first.vat_amount ?? 0) + vatDiff;
      first.amount_oc = (first.amount_oc ?? 0) - vatDiff;
      first.amount = (first.amount ?? 0) - vatDiff;
      totalVatAmount += vatDiff;
      totalSaleAmount -= vatDiff;
      this.logger.log(
        `🔧 Adjusted VAT ${rate}% difference: ${vatDiff} VND on detail line ${indexes[0] + 1}`,
      );
    }

    const invoiceDetails: MisaSaInvoiceDetailDto[] = details.map((detail) => ({
      inventory_item_id: detail.inventory_item_id,
      inventory_item_code: detail.inventory_item_code,
      inventory_item_name: detail.inventory_item_name,
      inventory_item_type: detail.inventory_item_type,
      description: detail.description,

      unit_id: detail.unit_id,
      unit_name: detail.unit_name,
      main_unit_id: detail.main_unit_id,
      main_unit_name: detail.main_unit_name,

      quantity: detail.quantity,
      main_quantity: detail.main_quantity,
      main_convert_rate: detail.main_convert_rate,

      unit_price: detail.unit_price ?? 0,
      main_unit_price: detail.main_unit_price,
      amount_oc: detail.amount_oc,
      amount: detail.amount,
      amount_after_tax: detail.amount_oc + (detail.vat_amount_oc ?? 0),

      discount_rate: detail.discount_rate,
      discount_amount_oc: detail.discount_amount_oc,
      discount_amount: detail.discount_amount,

      vat_rate: detail.vat_rate,
      vat_amount_oc: detail.vat_amount_oc,
      vat_amount: detail.vat_amount,

      debit_account: detail.debit_account,
      credit_account: detail.credit_account,
      sale_account: detail.credit_account,

      account_object_id: detail.account_object_id,
      account_object_code: detail.account_object_code,
      account_object_name: detail.account_object_name,

      stock_id: detail.stock_id,
      stock_code: detail.stock_code,
      stock_name: detail.stock_name,

      sort_order: detail.sort_order,
      exchange_rate_operator: detail.exchange_rate_operator,
      is_description: false,
    }));

    const now = new Date();
    const invoiceDate = this.formatDateForMisa(now);
    const createdDate = this.formatDateForMisa(now);
    const customerAddress = resolvedBuyerAddress;

    const voucher: MisaSaVoucherDto = {
      voucher_type: this.VOUCHER_TYPE,
      org_refid: orgRefId,
      org_refcode: orgRefId,
      org_refno: invoice.code,
      inv_refid: orgRefId,
      in_outward_refid: orgRefId,
      org_reftype: null,
      org_reftype_name: 'Chứng từ bán hàng hóa, dịch vụ trong nước',
      branch_id: branchId || '',
      reftype: this.REFTYPE,
      reftype_name: 'Hóa đơn bán hàng hóa, dịch vụ trong nước',
      posted_date: invoiceDate,
      refdate: invoiceDate,
      is_sale_with_outward: true,

      account_object_id: matchedAccountObject?.accountObjectId,
      account_object_code:
        matchedAccountObject?.accountObjectCode || customerTaxIdentifier,
      account_object_name: resolvedBuyerName,
      account_object_address: customerAddress,
      account_object_tax_code: resolvedBuyerTaxCode,

      employee_id: employeeId,
      employee_code: employeeCode,
      employee_name: employeeName,

      discount_type: 0,
      discount_rate_voucher: 0,
      exchange_rate: 1,
      currency_id: 'VND',
      include_invoice: 1,
      // Diễn giải = tên người mua trên Misa (tên công ty / khách hàng / hộ kinh
      // doanh — cùng giá trị account_object_name), không ghi mã hóa đơn POS
      // (mã đã nằm ở org_refno).
      journal_memo: `Bán hàng - ${resolvedBuyerName}`,

      total_sale_amount_oc: totalSaleAmount,
      total_sale_amount: totalSaleAmount,
      total_amount_oc: totalSaleAmount + totalVatAmount,
      total_amount: totalSaleAmount + totalVatAmount,
      total_discount_amount_oc: totalDiscountAmount,
      total_discount_amount: totalDiscountAmount,
      total_vat_amount_oc: totalVatAmount,
      total_vat_amount: totalVatAmount,

      sa_invoice: {
        reftype: 3560,
        inv_date: invoiceDate,
        inv_type_id: 1,
        branch_id: branchId || '',
        account_object_id: matchedAccountObject?.accountObjectId,
        account_object_code:
          matchedAccountObject?.accountObjectCode || customerTaxIdentifier,
        account_object_name: resolvedBuyerName,
        account_object_address: customerAddress,
        account_object_tax_code: resolvedBuyerTaxCode,
        employee_id: employeeId,
        employee_code: employeeCode,
        employee_name: employeeName,
        exchange_rate: 1,
        currency_id: 'VND',
        discount_type: 0,
        discount_rate_voucher: 0,
        payment_method: 'TM/CK',
        buyer: '',
        total_sale_amount_oc: totalSaleAmount,
        total_sale_amount: totalSaleAmount,
        total_amount_oc: totalSaleAmount + totalVatAmount,
        total_amount: totalSaleAmount + totalVatAmount,
        total_discount_amount_oc: totalDiscountAmount,
        total_discount_amount: totalDiscountAmount,
        total_vat_amount_oc: totalVatAmount,
        total_vat_amount: totalVatAmount,
        detail: invoiceDetails,
      },

      in_outward: {
        refid: orgRefId,
        branch_id: branchId || '',
        reftype: this.OUTWARD_REFTYPE,
        reftype_name: 'Xuất kho bán hàng',
        posted_date: invoiceDate,
        refdate: invoiceDate,
        in_reforder: this.formatDateForMisa(invoice.purchaseDate),
        refno_finance: invoice.code,
        account_object_id: matchedAccountObject?.accountObjectId,
        account_object_code:
          matchedAccountObject?.accountObjectCode || customerTaxIdentifier,
        account_object_name: resolvedBuyerName,
        account_object_address: customerAddress,
        employee_id: employeeId,
        employee_code: employeeCode,
        employee_name: employeeName,
        journal_memo: `Xuất kho bán hàng - ${invoice.code}`,
      },

      detail: details,

      created_date: createdDate,
      created_by: this.DEFAULT_CREATED_BY,
      modified_date: createdDate,
      modified_by: this.DEFAULT_CREATED_BY,
    };

    return {
      org_company_code: orgCompanyCode || '',
      voucher: [voucher],
    };
  }

  /**
   * Nhân viên phụ trách trên chứng từ. Khách hàng lưu sẵn nhân viên của Misa 1; đẩy vào Misa
   * khác thì tra lại theo mã, không có thì để trống (như khách chưa gán nhân viên).
   */
  private async resolveEmployee(
    customer:
      | {
          misaEmployeeId?: string | null;
          misaEmployeeCode?: string | null;
          misaEmployeeName?: string | null;
        }
      | null
      | undefined,
    company: MisaCompanyId,
  ): Promise<{ id: string; code: string; name: string }> {
    const code = customer?.misaEmployeeCode?.trim() || '';
    if (company === MISA_1) {
      return {
        id: customer?.misaEmployeeId?.trim() || '',
        code,
        name: customer?.misaEmployeeName?.trim() || '',
      };
    }
    const employee = code
      ? await this.misaDictionaryService.findEmployeeByCode(code, company)
      : null;
    return employee ?? { id: '', code: '', name: '' };
  }

  /** Kho MISA theo chi nhánh POS (dùng chung với chứng từ Chuyển kho). */
  async resolveMisaStock(
    branchId: number | null | undefined,
    company: MisaCompanyId,
  ): Promise<{
    stockId: string;
    stockCode: string;
    stockName: string;
  }> {
    const { name, stockCodeByPosBranchId } = getMisaCompany(
      this.configService,
      company,
    );
    const stockCode = branchId ? stockCodeByPosBranchId[branchId] : undefined;

    if (!stockCode) {
      if (company === MISA_1 || !branchId) {
        throw new MisaVoucherStageError(
          'missing_stock',
          `Chưa cấu hình kho Misa cho chi nhánh POS ${branchId ?? '(trống)'}`,
        );
      }
      const branch = await this.prismaService.branch.findUnique({
        where: { id: branchId },
        select: { name: true },
      });
      throw new MisaVoucherStageError(
        'missing_stock',
        `${name} không có kho cho chi nhánh ${branch?.name ?? branchId}`,
      );
    }

    const stock = await this.prismaService.misaStock.findFirst({
      where: {
        misaCompany: company,
        stockCode,
        inactive: false,
      },
      select: {
        stockId: true,
        stockCode: true,
        stockName: true,
      },
    });

    if (!stock) {
      throw new MisaVoucherStageError(
        'missing_stock',
        company === MISA_1
          ? `Không tìm thấy kho Misa đang hoạt động với mã ${stockCode} cho chi nhánh POS ${branchId}`
          : `${name} chưa có kho mã ${stockCode}. Tạo kho đúng mã này trong AMIS rồi bấm Đồng bộ danh mục Misa`,
      );
    }

    return stock;
  }

  formatDateForMisa(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');

    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
  }

  /**
   * Gửi chứng từ lên MISA, tự thử lại khi lỗi tạm thời (timeout, 429, 5xx).
   * Token bị MISA từ chối (hết hạn / không hợp lệ) → lấy token mới rồi gửi lại
   * 1 lần; nếu không, mọi hóa đơn sau đó trong đợt đẩy hàng loạt đều lỗi theo.
   * An toàn khi gửi lại: cùng org_refid thì MISA cập nhật đề nghị cũ, không tạo trùng.
   */
  async sendVoucherToMisa(
    payload: MisaSavePayload,
    company: MisaCompanyId,
  ): Promise<{
    success: boolean;
    message: string;
    stage?: MisaFailureStage;
  }> {
    const orgRefId = payload.voucher?.[0]?.org_refid;
    const orgRefNo = payload.voucher?.[0]?.org_refno;
    const maxAttempts = this.SAVE_RETRY_DELAYS_MS.length + 1;
    let tokenRefreshed = false;

    for (let attempt = 1; ; attempt++) {
      const { retryable, tokenError, ...result } =
        await this.postVoucherOnce(payload, company);

      if (tokenError && !tokenRefreshed) {
        tokenRefreshed = true;
        this.logger.warn(
          `🔐 Misa rejected access token invoice=${orgRefNo} orgRefId=${orgRefId} ` +
            `→ refreshing token and resending`,
        );
        try {
          await this.misaAuthService.forceRefreshToken(company);
        } catch (refreshError: any) {
          return {
            ...result,
            message: `${result.message} (lấy token mới thất bại: ${refreshError?.message})`,
          };
        }
        // Gửi lại ngay, không tính vào số lần thử lại lỗi tạm thời.
        attempt--;
        continue;
      }

      if (result.success || !retryable || attempt >= maxAttempts) {
        return result;
      }

      const delayMs = this.SAVE_RETRY_DELAYS_MS[attempt - 1];
      this.logger.warn(
        `🔁 Retrying Misa save invoice=${orgRefNo} orgRefId=${orgRefId} ` +
          `after ${delayMs}ms (attempt ${attempt + 1}/${maxAttempts})`,
      );
      await this.sleep(delayMs);
    }
  }

  private async postVoucherOnce(
    payload: MisaSavePayload,
    company: MisaCompanyId,
  ): Promise<{
    success: boolean;
    message: string;
    stage?: MisaFailureStage;
    retryable: boolean;
    /** MISA từ chối access token → cần lấy token mới rồi gửi lại. */
    tokenError: boolean;
  }> {
    const baseUrl =
      this.configService.get<string>('MISA_BASE_URL')?.replace(/\/+$/, '') ||
      'https://developer.misa.vn/apis';
    const { clientId } = getMisaCompany(this.configService, company);
    const url = `${baseUrl}/amiskt/v1/save`;

    const orgRefId = payload.voucher?.[0]?.org_refid;
    const orgRefNo = payload.voucher?.[0]?.org_refno;

    try {
      if (!clientId) {
        throw new Error('Missing Misa configuration: MISA_CLIENT_ID');
      }

      const accessToken = await this.misaAuthService.getAccessToken(company);
      const response = await firstValueFrom(
        this.httpService.post<MisaSaveVoucherResponseDto>(url, payload, {
          headers: {
            'Content-Type': 'application/json',
            ClientID: clientId,
            'X-MISA-AccessToken': accessToken,
          },
          timeout: this.SAVE_TIMEOUT_MS,
        }),
      );

      const data = response.data;

      this.logger.log(
        `📥 Misa save response invoice=${orgRefNo} orgRefId=${orgRefId} ` +
          `httpStatus=${response.status} success=${data.Success} ` +
          `errorCode=${this.truncateLogValue(data.ErrorCode)} ` +
          `errorMessage="${this.truncateLogValue(data.ErrorMessage)}" ` +
          `data="${this.truncateLogValue(data.Data)}"`,
      );

      if (data.Success) {
        return {
          success: true,
          message: data.Data || 'Voucher queued successfully',
          retryable: false,
          tokenError: false,
        };
      }

      this.logger.error(
        `❌ [stage=misa_rejected] Misa rejected voucher invoice=${orgRefNo} ` +
          `orgRefId=${orgRefId} errorCode=${this.truncateLogValue(data.ErrorCode)} ` +
          `errorMessage="${this.truncateLogValue(data.ErrorMessage)}"`,
      );
      return {
        success: false,
        message:
          [data.ErrorCode, data.ErrorMessage].filter(Boolean).join(': ') ||
          'Misa rejected voucher',
        stage: 'misa_rejected',
        retryable: false,
        tokenError: MISA_TOKEN_ERROR_CODES.has(String(data.ErrorCode ?? '')),
      };
    } catch (error: any) {
      const respData = error.response?.data;
      const status = error.response?.status ?? 'unknown';
      const message = respData
        ? `${error.message}: ${this.truncateLogValue(respData)}`
        : error.message;

      this.logger.error(
        `❌ [stage=misa_request] Misa save request failed invoice=${orgRefNo} ` +
          `orgRefId=${orgRefId} httpStatus=${status} ` +
          `error="${this.truncateLogValue(error.message)}" ` +
          `responseBody="${this.truncateLogValue(respData)}"`,
      );
      return {
        success: false,
        message,
        stage: 'misa_request',
        retryable: this.isTransientMisaError(error),
        tokenError: error.response?.status === 401,
      };
    }
  }

  /** Lỗi tạm thời đáng thử lại: HTTP 429/5xx, hoặc lỗi mạng không có response. */
  private isTransientMisaError(error: unknown): boolean {
    const err = (error ?? {}) as {
      response?: { status?: unknown };
      code?: unknown;
      request?: unknown;
    };
    const status = err.response?.status;
    if (typeof status === 'number') {
      return status === 429 || status >= 500;
    }
    const code = typeof err.code === 'string' ? err.code : '';
    return TRANSIENT_NETWORK_ERROR_CODES.has(code) || Boolean(err.request);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private getBulkDelayMs(): number {
    const raw = this.configService.get<string | number>('MISA_BULK_DELAY_MS');
    const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
    return Number.isFinite(parsed) && parsed >= 0
      ? parsed
      : this.DEFAULT_BULK_DELAY_MS;
  }

  private logFailure(
    stage: MisaFailureStage,
    invoiceCode: string,
    orgRefId: string | null,
    branchId: number | null | undefined,
    message: string,
  ): void {
    this.logger.warn(
      `⚠️ [stage=${stage}] Misa invoice failed invoice=${invoiceCode} ` +
        `orgRefId=${orgRefId ?? '(none)'} branchId=${branchId ?? '(none)'} ` +
        `message="${this.truncateLogValue(message)}"`,
    );
  }

  private truncateLogValue(value: unknown, maxLength = 500): string {
    if (value === undefined || value === null) return '';

    const text =
      typeof value === 'string'
        ? value
        : JSON.stringify(value) || String(value);
    return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
  }

  async handleMisaCallback(
    orgRefId: string,
    status: 'success' | 'failed',
    voucherId?: string,
    voucherNo?: string,
    errorCode?: string,
    errorMessage?: string,
  ): Promise<void> {
    this.logger.log(
      `📩 Received Misa callback for orgRefId: ${orgRefId}, status: ${status}`,
    );

    const invoice = await this.prismaService.invoice.findUnique({
      where: { misaOrgRefId: orgRefId },
    });

    if (!invoice) {
      this.logger.warn(`⚠️ Invoice not found for orgRefId: ${orgRefId}`);
      return;
    }

    if (status === 'success') {
      if (
        invoice.misaSyncStatus === 'SYNCED' &&
        invoice.misaConfirmed === true
      ) {
        this.logger.log(
          `⏭️ Ignoring duplicate successful Misa callback for invoice ${invoice.code}`,
        );
        return;
      }

      await this.prismaService.invoice.update({
        where: { id: invoice.id },
        data: {
          misaSyncStatus: 'SYNCED',
          misaCallbackReceivedAt: new Date(),
          misaConfirmed: true,
          misaErrorMessage: null,
        },
      });

      this.logger.log(
        `✅ Invoice ${invoice.code} confirmed synced to Misa (voucherId: ${voucherId}, voucherNo: ${voucherNo})`,
      );
      return;
    }

    const callbackError = `${errorCode || 'MisaError'}: ${
      errorMessage || 'Misa processing failed'
    }`;
    if (
      invoice.misaSyncStatus === 'FAILED' &&
      invoice.misaConfirmed === false &&
      invoice.misaErrorMessage === callbackError
    ) {
      this.logger.log(
        `⏭️ Ignoring duplicate failed Misa callback for invoice ${invoice.code}`,
      );
      return;
    }

    await this.prismaService.invoice.update({
      where: { id: invoice.id },
      data: {
        misaSyncStatus: 'FAILED',
        misaCallbackReceivedAt: new Date(),
        misaConfirmed: false,
        misaErrorMessage: callbackError,
      },
    });

    this.logger.error(
      `❌ Invoice ${invoice.code} failed to sync to Misa: ${callbackError}`,
    );
  }

  /**
   * Đẩy hàng loạt hóa đơn lên Misa theo danh sách mã.
   * Xử lý tuần tự để tránh vượt rate limit Misa + tránh refresh token trùng.
   */
  async createVouchersBulk(
    invoiceCodes: string[],
    buyerOverrides?: Record<string, MisaBuyerOverrideDto>,
    force = false,
  ): Promise<{
    success: boolean;
    message: string;
    total: number;
    successCount: number;
    failedCount: number;
    results: Array<{
      invoiceCode: string;
      success: boolean;
      orgRefId: string | null;
      message: string;
    }>;
  }> {
    this.logger.log(
      `📦 Bulk creating Misa vouchers for ${invoiceCodes.length} invoices`,
    );

    const results: Array<{
      invoiceCode: string;
      success: boolean;
      orgRefId: string | null;
      message: string;
    }> = [];
    let successCount = 0;
    let failedCount = 0;
    const failureSummary = new Map<MisaFailureStage, number>();
    const bulkDelayMs = this.getBulkDelayMs();

    for (let index = 0; index < invoiceCodes.length; index++) {
      const invoiceCode = invoiceCodes[index];
      const startedAt = Date.now();
      this.logger.log(
        `📦 Misa bulk invoice start ${index + 1}/${invoiceCodes.length} invoice=${invoiceCode}`,
      );

      try {
        const result = await this.createSaleVoucherFromInvoice(
          invoiceCode,
          buyerOverrides?.[invoiceCode],
          force,
        );
        results.push({
          invoiceCode,
          success: result.success,
          orgRefId: result.orgRefId,
          message: result.message,
        });
        if (result.success) {
          successCount++;
          this.logger.log(
            `✅ Misa bulk invoice done ${index + 1}/${invoiceCodes.length} ` +
              `invoice=${invoiceCode} durationMs=${Date.now() - startedAt}`,
          );
        } else {
          failedCount++;
          const stage = result.stage || 'build_payload';
          failureSummary.set(stage, (failureSummary.get(stage) || 0) + 1);
          this.logger.warn(
            `⚠️ Misa bulk invoice failed ${index + 1}/${invoiceCodes.length} ` +
              `invoice=${invoiceCode} stage=${stage} ` +
              `durationMs=${Date.now() - startedAt} ` +
              `message="${this.truncateLogValue(result.message)}"`,
          );
        }

        // Giãn nhịp giữa các lần thật sự gọi MISA: gọi dồn dập dễ bị gateway
        // trả timeout/429. Hóa đơn bị bỏ qua trước khi gọi MISA thì không cần chờ.
        const calledMisa =
          result.success ||
          result.stage === 'misa_request' ||
          result.stage === 'misa_rejected';
        if (calledMisa && bulkDelayMs > 0 && index < invoiceCodes.length - 1) {
          await this.sleep(bulkDelayMs);
        }
      } catch (error: any) {
        failedCount++;
        const stage: MisaFailureStage = 'build_payload';
        failureSummary.set(stage, (failureSummary.get(stage) || 0) + 1);
        this.logger.error(
          `❌ Misa bulk invoice exception ${index + 1}/${invoiceCodes.length} ` +
            `invoice=${invoiceCode} stage=${stage} ` +
            `durationMs=${Date.now() - startedAt} ` +
            `message="${this.truncateLogValue(error.message)}"`,
        );
        results.push({
          invoiceCode,
          success: false,
          orgRefId: null,
          message: error.message,
        });
      }
    }

    this.logger.log(
      `📦 Bulk push done: ${successCount} success, ${failedCount} failed / ${invoiceCodes.length} total`,
    );

    if (failureSummary.size > 0) {
      const summary = [...failureSummary.entries()]
        .map(([stage, count]) => `${stage}=${count}`)
        .join(', ');
      this.logger.warn(`📊 Misa bulk failure summary: ${summary}`);
    }

    return {
      success: failedCount === 0,
      message: `Đã gửi ${successCount}/${invoiceCodes.length} hóa đơn vào hàng đợi Misa`,
      total: invoiceCodes.length,
      successCount,
      failedCount,
      results,
    };
  }

  async retryFailedInvoices(limit: number = 10): Promise<number> {
    const failedInvoices = await this.prismaService.invoice.findMany({
      where: {
        misaSyncStatus: 'FAILED',
        misaSyncRetries: { lt: 3 },
      },
      take: limit,
      orderBy: { misaSyncedAt: 'asc' },
    });

    let successCount = 0;

    for (const invoice of failedInvoices) {
      const result = await this.createSaleVoucherFromInvoice(invoice.code);
      if (result.success) {
        successCount++;
      }
    }

    this.logger.log(
      `🔄 Retried ${failedInvoices.length} failed invoices, ${successCount} succeeded`,
    );

    return successCount;
  }

  async deleteVoucherByInvoiceCode(invoiceCode: string): Promise<{
    success: boolean;
    message: string;
  }> {
    this.logger.log(
      `🗑️ Deleting Misa voucher for invoice code: ${invoiceCode}`,
    );

    try {
      const invoice = await this.prismaService.invoice.findUnique({
        where: { code: invoiceCode },
        select: {
          id: true,
          code: true,
          misaOrgRefId: true,
          misaCompany: true,
          misaSyncStatus: true,
        },
      });

      if (!invoice) {
        return {
          success: false,
          message: `Invoice not found: ${invoiceCode}`,
        };
      }

      if (!invoice.misaOrgRefId) {
        return {
          success: false,
          message: `Invoice ${invoiceCode} has no misaOrgRefId. Never synced to Misa.`,
        };
      }

      const result = await this.sendDeleteVoucherToMisa(
        invoice.misaOrgRefId,
        toMisaCompanyId(invoice.misaCompany),
      );

      if (result.success) {
        await this.prismaService.invoice.update({
          where: { id: invoice.id },
          data: {
            misaSyncStatus: 'SKIP',
            misaOrgRefId: null,
            misaConfirmed: false,
            misaCallbackReceivedAt: null,
            misaSyncRetries: 0,
            misaErrorMessage: null,
          },
        });

        this.logger.log(`✅ Voucher deleted for invoice ${invoiceCode}`);
      } else {
        this.logger.error(
          `❌ Failed to delete voucher for invoice ${invoiceCode}: ${result.message}`,
        );
      }

      return result;
    } catch (error) {
      this.logger.error(
        `❌ Error deleting Misa voucher for invoice ${invoiceCode}: ${error.message}`,
      );

      return {
        success: false,
        message: error.message,
      };
    }
  }

  /** Xóa đề nghị sinh chứng từ MISA (mặc định chứng từ bán hàng 13; chuyển kho = 9). */
  async sendDeleteVoucherToMisa(
    orgRefId: string,
    company: MisaCompanyId,
    voucherType: number = this.VOUCHER_TYPE,
  ): Promise<{ success: boolean; message: string }> {
    const baseUrl =
      this.configService.get<string>('MISA_BASE_URL')?.replace(/\/+$/, '') ||
      'https://developer.misa.vn/apis';
    const { clientId, orgCompanyCode } = requireMisaCompany(
      this.configService,
      company,
    );
    const accessToken = await this.misaAuthService.getAccessToken(company);
    const url = `${baseUrl}/amiskt/v1/delete`;

    if (!clientId) {
      throw new Error('Missing Misa configuration: MISA_CLIENT_ID');
    }

    const payload: MisaDeleteVoucherRequestDto = {
      org_company_code: orgCompanyCode || '',
      voucher: [
        {
          voucher_type: voucherType,
          org_refid: orgRefId,
        },
      ],
    };

    try {
      const response = await firstValueFrom(
        this.httpService.delete<MisaDeleteVoucherResponseDto>(url, {
          headers: {
            'Content-Type': 'application/json',
            ClientID: clientId,
            'X-MISA-AccessToken': accessToken,
          },
          data: payload,
        }),
      );

      const data = response.data;

      if (data.Success) {
        return {
          success: true,
          message: 'Voucher deleted successfully',
        };
      }

      return {
        success: false,
        message: `${data.ErrorCode}: ${data.ErrorMessage}`,
      };
    } catch (error) {
      return {
        success: false,
        message: error.message,
      };
    }
  }
}
