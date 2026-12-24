import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { MisaVoucherService } from './misa-voucher.service';
import {
  MISA_1,
  mixedMisaMessage,
  movedMisaMessage,
  requireMisaCompany,
  resolveMisaCompany,
  toMisaCompanyId,
  type MisaCompanyConfig,
} from './misa-company';
import type {
  MisaSaveTransferVoucherRequestDto,
  MisaTransferVoucherDetailDto,
} from './dto';

/**
 * Trạng thái phiếu chuyển POS được đẩy MISA: Đang chuyển (2) — hàng rời kho xuất;
 * Đã nhận (3) vẫn cho đẩy (phiếu tạo thẳng Đã nhận / đẩy lại).
 */
const PUSHABLE_TRANSFER_STATUSES = new Set([2, 3]);

/** Chứng từ Chuyển kho MISA: Xuất kho kiêm vận chuyển nội bộ. */
const TRANSFER_VOUCHER_TYPE = 9;
const TRANSFER_REFTYPE = 2030;
const TRANSFER_REFTYPE_NAME = 'Xuất kho kiêm vận chuyển nội bộ';
/** inv_type_in = 3: PXK kiêm vận chuyển nội bộ. */
const TRANSFER_INV_TYPE_IN = 3;
const MAX_DETAIL_LINES = 500;

/** Tên ngắn chi nhánh trên ô "Về việc" (giống phiếu kế toán lập tay). */
const BRANCH_SHORT_NAME: Record<number, string> = { 6: 'HN', 1: 'HCM' };
const TRANSPORT = 'Ô tô';
/** TK Nợ luôn 1561 (kho nhận); TK Có theo TK kho của vật tư (1551 / 1561). */
const DEBIT_ACCOUNT = '1561';
const DEFAULT_INVENTORY_ACCOUNT = '1561';
// Giống chứng từ bán hàng (MisaVoucherService.DEFAULT_CREATED_BY).
const CREATED_BY = 'Trần Ngọc Nhân';

export type MisaTransferVoucherResult = {
  success: boolean;
  orgRefId: string | null;
  message: string;
};

type TransferForMisa = {
  id: number;
  code: string;
  status: number;
  fromBranchId: number;
  toBranchId: number;
  fromBranchName: string;
  toBranchName: string;
  misaOrgRefId: string | null;
  misaCompany: number;
  misaSyncStatus: string;
  fromBranch: BranchAddressSource;
  toBranch: BranchAddressSource;
  details: Array<{
    productCode: string;
    sendQuantity: unknown;
    product: {
      code: string;
      misa_code: string;
      misa_name: string;
      misa_unit: string;
      misa_company: number;
    } | null;
  }>;
};

class TransferVoucherError extends Error {}

type BranchAddressSource = {
  name: string;
  address: string | null;
  wardName: string | null;
  location: { name: string } | null;
};

/**
 * Địa chỉ kho cho dòng chứng từ (MISA bắt buộc theo chuẩn XML hóa đơn điện tử;
 * danh mục Kho MISA không có địa chỉ nên lấy từ Cài đặt › Chi nhánh trên POS).
 * Ghép địa chỉ + phường + tỉnh, bỏ phần đã có sẵn trong địa chỉ.
 */
export function branchAddress(branch: BranchAddressSource): string {
  const parts: string[] = [];
  for (const raw of [branch.address, branch.wardName, branch.location?.name]) {
    const part = raw?.trim();
    if (!part) continue;
    const joined = parts.join(', ').toLowerCase();
    if (joined.includes(part.toLowerCase())) continue;
    parts.push(part);
  }
  return parts.join(', ');
}

/** "Xuất hàng chuyển kho nội bộ từ HN - HCM" (HCM → HN thì đảo lại). */
export function transferJournalMemo(transfer: {
  fromBranchId: number;
  toBranchId: number;
  fromBranchName: string;
  toBranchName: string;
}): string {
  const from =
    BRANCH_SHORT_NAME[transfer.fromBranchId] ?? transfer.fromBranchName;
  const to = BRANCH_SHORT_NAME[transfer.toBranchId] ?? transfer.toBranchName;
  return `Xuất hàng chuyển kho nội bộ từ ${from} - ${to}`;
}

const BRANCH_ADDRESS_SELECT = {
  name: true,
  address: true,
  wardName: true,
  location: { select: { name: true } },
} as const;

@Injectable()
export class MisaTransferVoucherService {
  private readonly logger = new Logger(MisaTransferVoucherService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly prismaService: PrismaService,
    private readonly misaVoucherService: MisaVoucherService,
  ) {}

  /**
   * Cài đặt › Đồng bộ "Tự đẩy phiếu chuyển hàng lên Misa"
   * (Settings.misaTransferAutoPushEnabled, mặc định tắt).
   */
  async isAutoPushEnabled(): Promise<boolean> {
    const settings = await this.prismaService.settings.findFirst({
      select: { misaTransferAutoPushEnabled: true },
    });
    return settings?.misaTransferAutoPushEnabled ?? false;
  }

  /**
   * Đẩy phiếu chuyển hàng (Đang chuyển / Đã nhận) lên MISA thành chứng từ
   * Chuyển kho 2030, số lượng = SL chuyển. Giá vốn để MISA tự tính.
   * `force` = đẩy lại phiếu đã gửi (cùng org_refid → MISA cập nhật đề nghị cũ).
   */
  async createTransferVoucher(
    transferCode: string,
    force = false,
  ): Promise<MisaTransferVoucherResult> {
    const transfer = await this.prismaService.transfer.findUnique({
      where: { code: transferCode },
      select: {
        id: true,
        code: true,
        status: true,
        fromBranchId: true,
        toBranchId: true,
        fromBranchName: true,
        toBranchName: true,
        misaOrgRefId: true,
        misaCompany: true,
        misaSyncStatus: true,
        fromBranch: { select: BRANCH_ADDRESS_SELECT },
        toBranch: { select: BRANCH_ADDRESS_SELECT },
        details: {
          orderBy: { id: 'asc' },
          select: {
            productCode: true,
            sendQuantity: true,
            product: {
              select: {
                code: true,
                misa_code: true,
                misa_name: true,
                misa_unit: true,
                misa_company: true,
              },
            },
          },
        },
      },
    });

    if (!transfer) {
      return {
        success: false,
        orgRefId: null,
        message: `Không tìm thấy phiếu chuyển hàng ${transferCode}`,
      };
    }

    if (!PUSHABLE_TRANSFER_STATUSES.has(transfer.status)) {
      return {
        success: false,
        orgRefId: transfer.misaOrgRefId,
        message: `Phiếu ${transfer.code} chưa chuyển hàng (hoặc đã hủy) nên không đẩy MISA`,
      };
    }

    if (
      !force &&
      transfer.misaOrgRefId &&
      (transfer.misaSyncStatus === 'PENDING' ||
        transfer.misaSyncStatus === 'SYNCED')
    ) {
      return {
        success: false,
        orgRefId: transfer.misaOrgRefId,
        message: `Phiếu ${transfer.code} đã được đẩy lên MISA`,
      };
    }

    // Đẩy vào Misa của sản phẩm trong phiếu (chỉ xét dòng có chuyển hàng).
    const target = resolveMisaCompany(
      transfer.details
        .filter((d) => Number(d.sendQuantity) > 0)
        .map((d) => ({
          productCode: d.product?.code ?? d.productCode,
          misaCompany: d.product?.misa_company,
        })),
    );
    if (transfer.misaOrgRefId) {
      // Đã có chứng từ trên Misa: sai Misa thì không đẩy lại, giữ nguyên trạng thái cũ.
      const pushedTo = toMisaCompanyId(transfer.misaCompany);
      if (target.mixed || target.company !== pushedTo) {
        const message = target.mixed
          ? mixedMisaMessage(this.configService, target.codes)
          : movedMisaMessage(this.configService, transfer.code, pushedTo);
        this.logger.warn(
          `⚠️ Misa transfer voucher ${transfer.code} not sent: ${message}`,
        );
        return { success: false, orgRefId: transfer.misaOrgRefId, message };
      }
    }

    const orgRefId = transfer.misaOrgRefId || randomUUID();

    try {
      if (target.mixed) {
        throw new TransferVoucherError(
          mixedMisaMessage(this.configService, target.codes),
        );
      }
      const company = requireMisaCompany(this.configService, target.company);
      const payload = await this.buildPayload(transfer, orgRefId, company);
      const result = await this.misaVoucherService.sendVoucherToMisa(
        payload,
        company.id,
      );

      await this.prismaService.transfer.update({
        where: { id: transfer.id },
        data: result.success
          ? {
              misaOrgRefId: orgRefId,
              misaCompany: company.id,
              misaSyncStatus: 'PENDING',
              misaSyncedAt: new Date(),
              misaConfirmed: false,
              misaCallbackReceivedAt: null,
              misaErrorMessage: null,
            }
          : {
              misaSyncStatus: 'FAILED',
              misaErrorMessage: result.message,
            },
      });

      this.logger.log(
        `${result.success ? '📤' : '❌'} Misa transfer voucher ${transfer.code} ` +
          `orgRefId=${orgRefId} success=${result.success} message="${result.message}"`,
      );

      return { success: result.success, orgRefId, message: result.message };
    } catch (error: unknown) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'Lỗi tạo chứng từ chuyển kho MISA';
      this.logger.warn(
        `⚠️ Misa transfer voucher ${transfer.code} not sent: ${message}`,
      );
      await this.prismaService.transfer.update({
        where: { id: transfer.id },
        data: { misaSyncStatus: 'FAILED', misaErrorMessage: message },
      });
      return { success: false, orgRefId: transfer.misaOrgRefId, message };
    }
  }

  /**
   * Tự đẩy khi phiếu bắt đầu chuyển hàng (Phiếu tạm → Đang chuyển / Đã nhận),
   * chỉ khi bật trong Cài đặt. Không chờ, không ném lỗi: lỗi MISA không được
   * làm hỏng thao tác chuyển hàng.
   */
  autoPushAfterSend(transferCode: string): void {
    const run = async () => {
      if (!(await this.isAutoPushEnabled())) return;
      await this.createTransferVoucher(transferCode);
    };
    void run().catch((error: unknown) => {
      this.logger.error(
        `❌ Auto push Misa transfer ${transferCode} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
  }

  /**
   * Phiếu đã đẩy MISA rồi bị hủy / về phiếu tạm / sửa SL chuyển trên POS: MISA
   * không tự biết, nên
   * đánh dấu lỗi để kế toán xóa hoặc sửa chứng từ trên MISA.
   */
  async markChangedAfterPush(transferId: number, reason: string) {
    const transfer = await this.prismaService.transfer.findUnique({
      where: { id: transferId },
      select: { code: true, misaOrgRefId: true, misaSyncStatus: true },
    });
    if (
      !transfer?.misaOrgRefId ||
      (transfer.misaSyncStatus !== 'PENDING' &&
        transfer.misaSyncStatus !== 'SYNCED')
    ) {
      return;
    }
    await this.prismaService.transfer.update({
      where: { id: transferId },
      data: {
        misaSyncStatus: 'FAILED',
        misaErrorMessage: `${reason} sau khi đã đẩy MISA — cần xóa/sửa chứng từ chuyển kho trên MISA`,
      },
    });
    this.logger.warn(
      `⚠️ Transfer ${transfer.code} changed after Misa push: ${reason}`,
    );
  }

  /**
   * Xóa đề nghị sinh chứng từ Chuyển kho trên MISA (vd. phiếu đã hủy trên POS).
   * Thành công → phiếu về "Chưa đẩy", bỏ org_refid (đẩy lại sẽ tạo đề nghị mới).
   */
  async deleteTransferVoucher(
    transferCode: string,
  ): Promise<{ success: boolean; message: string }> {
    const transfer = await this.prismaService.transfer.findUnique({
      where: { code: transferCode },
      select: { id: true, code: true, misaOrgRefId: true, misaCompany: true },
    });
    if (!transfer) {
      return {
        success: false,
        message: `Không tìm thấy phiếu chuyển hàng ${transferCode}`,
      };
    }
    if (!transfer.misaOrgRefId) {
      return {
        success: false,
        message: `Phiếu ${transfer.code} chưa đẩy lên MISA nên không có chứng từ để xóa`,
      };
    }

    try {
      const result = await this.misaVoucherService.sendDeleteVoucherToMisa(
        transfer.misaOrgRefId,
        toMisaCompanyId(transfer.misaCompany),
        TRANSFER_VOUCHER_TYPE,
      );
      if (result.success) {
        await this.prismaService.transfer.update({
          where: { id: transfer.id },
          data: {
            misaSyncStatus: 'SKIP',
            misaOrgRefId: null,
            misaConfirmed: false,
            misaSyncedAt: null,
            misaCallbackReceivedAt: null,
            misaErrorMessage: null,
          },
        });
        this.logger.log(`🗑️ Misa transfer voucher ${transfer.code} deleted`);
        return {
          success: true,
          message: 'Đã xóa chứng từ chuyển kho trên MISA',
        };
      }
      this.logger.error(
        `❌ Delete Misa transfer voucher ${transfer.code} failed: ${result.message}`,
      );
      return result;
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Lỗi xóa chứng từ MISA';
      this.logger.error(
        `❌ Delete Misa transfer voucher ${transfer.code} failed: ${message}`,
      );
      return { success: false, message };
    }
  }

  /**
   * Callback MISA: trả `true` nếu orgRefId thuộc một phiếu chuyển hàng
   * (đã xử lý), `false` để controller chuyển sang xử lý hóa đơn.
   */
  async handleMisaCallback(
    orgRefId: string,
    status: 'success' | 'failed',
    voucherNo?: string,
    errorCode?: string,
    errorMessage?: string,
  ): Promise<boolean> {
    const transfer = await this.prismaService.transfer.findUnique({
      where: { misaOrgRefId: orgRefId },
      select: { id: true, code: true },
    });
    if (!transfer) return false;

    if (status === 'success') {
      await this.prismaService.transfer.update({
        where: { id: transfer.id },
        data: {
          misaSyncStatus: 'SYNCED',
          misaConfirmed: true,
          misaCallbackReceivedAt: new Date(),
          misaErrorMessage: null,
        },
      });
      this.logger.log(
        `✅ Transfer ${transfer.code} confirmed by Misa (voucherNo: ${voucherNo ?? '-'})`,
      );
      return true;
    }

    const callbackError = `${errorCode || 'MisaError'}: ${
      errorMessage || 'Misa processing failed'
    }`;
    await this.prismaService.transfer.update({
      where: { id: transfer.id },
      data: {
        misaSyncStatus: 'FAILED',
        misaConfirmed: false,
        misaCallbackReceivedAt: new Date(),
        misaErrorMessage: callbackError,
      },
    });
    this.logger.error(
      `❌ Transfer ${transfer.code} rejected by Misa: ${callbackError}`,
    );
    return true;
  }

  async buildPayload(
    transfer: TransferForMisa,
    orgRefId: string,
    company: MisaCompanyConfig,
  ): Promise<MisaSaveTransferVoucherRequestDto> {
    const { orgCompanyCode, branchId, transferAccountObjectCode } = company;
    if (!orgCompanyCode) {
      throw new TransferVoucherError('Thiếu cấu hình MISA_ORG_COMPANY_CODE');
    }

    const lines = transfer.details.filter((d) => Number(d.sendQuantity) > 0);
    if (lines.length === 0) {
      throw new TransferVoucherError(
        `Phiếu ${transfer.code} không có dòng nào có SL chuyển > 0`,
      );
    }
    if (lines.length > MAX_DETAIL_LINES) {
      throw new TransferVoucherError(
        `Phiếu ${transfer.code} có ${lines.length} dòng, MISA chỉ nhận tối đa ${MAX_DETAIL_LINES} dòng/chứng từ`,
      );
    }

    const missingMisaCode = lines
      .filter((d) => !d.product?.misa_code?.trim())
      .map((d) => d.product?.code || d.productCode);
    if (missingMisaCode.length > 0) {
      throw new TransferVoucherError(
        `Sản phẩm chưa liên kết mã MISA: ${missingMisaCode.join(', ')}`,
      );
    }

    const stockOutAddress = branchAddress(transfer.fromBranch);
    const stockInAddress = branchAddress(transfer.toBranch);
    const missingAddress = [
      !stockOutAddress && transfer.fromBranch.name,
      !stockInAddress && transfer.toBranch.name,
    ].filter(Boolean);
    if (missingAddress.length > 0) {
      throw new TransferVoucherError(
        `Chưa có địa chỉ chi nhánh (Cài đặt › Chi nhánh): ${missingAddress.join(', ')} — MISA bắt buộc địa chỉ kho xuất / kho nhập`,
      );
    }

    const [fromStock, toStock] = await Promise.all([
      this.misaVoucherService.resolveMisaStock(
        transfer.fromBranchId,
        company.id,
      ),
      this.misaVoucherService.resolveMisaStock(transfer.toBranchId, company.id),
    ]);

    const misaCodes = [
      ...new Set(lines.map((d) => d.product!.misa_code.trim())),
    ];
    const [items, accountObject] = await Promise.all([
      this.prismaService.misaInventoryItem.findMany({
        where: {
          misaCompany: company.id,
          inventoryItemCode: { in: misaCodes },
          inactive: false,
        },
        select: {
          inventoryItemId: true,
          inventoryItemCode: true,
          inventoryItemName: true,
          unitId: true,
          unitName: true,
          inventoryAccount: true,
        },
      }),
      this.prismaService.misaAccountObject.findFirst({
        where: {
          misaCompany: company.id,
          accountObjectCode: transferAccountObjectCode,
          inactive: false,
        },
        select: {
          accountObjectId: true,
          accountObjectName: true,
          companyTaxCode: true,
        },
      }),
    ]);
    if (!accountObject && company.id !== MISA_1) {
      throw new TransferVoucherError(
        `${company.name} chưa có đối tượng mã ${transferAccountObjectCode} để lập chứng từ chuyển kho. Tạo khách hàng đúng mã này trong AMIS rồi bấm Đồng bộ danh mục Misa`,
      );
    }
    const itemByCode = new Map(items.map((i) => [i.inventoryItemCode, i]));

    const missingItems = misaCodes.filter((code) => !itemByCode.has(code));
    if (missingItems.length > 0) {
      throw new TransferVoucherError(
        `Không tìm thấy vật tư MISA (đồng bộ danh mục trước): ${missingItems.join(', ')}`,
      );
    }

    const detail: MisaTransferVoucherDetailDto[] = lines.map((line, index) => {
      const item = itemByCode.get(line.product!.misa_code.trim())!;
      const quantity = Number(line.sendQuantity);
      const unitName = item.unitName || line.product!.misa_unit || '';
      const creditAccount = item.inventoryAccount || DEFAULT_INVENTORY_ACCOUNT;

      return {
        sort_order: index + 1,
        inventory_item_id: item.inventoryItemId,
        inventory_item_code: item.inventoryItemCode,
        inventory_item_name: item.inventoryItemName,
        inventory_item_type: 0,
        inventory_resale_type_id: 0,
        description: item.inventoryItemName,
        is_description: false,

        unit_id: item.unitId || undefined,
        unit_name: unitName,
        main_unit_id: item.unitId || undefined,
        main_unit_name: unitName,
        main_convert_rate: 1,
        exchange_rate_operator: '*',

        quantity,
        main_quantity: quantity,
        // Không gửi đơn giá vốn / tiền vốn: MISA tự tính khi tính giá xuất kho.
        // Chuyển kho nội bộ: không có giá bán.
        sale_price: 0,
        sale_amount: 0,

        debit_account: DEBIT_ACCOUNT,
        credit_account: creditAccount,

        from_stock_id: fromStock.stockId,
        from_stock_code: fromStock.stockCode,
        from_stock_name: fromStock.stockName,
        to_stock_id: toStock.stockId,
        to_stock_code: toStock.stockCode,
        to_stock_name: toStock.stockName,
        stock_out_address: stockOutAddress,
        stock_in_address: stockInAddress,
      };
    });

    // Ngày lệnh điều động, ngày hạch toán, ngày chứng từ = lúc đẩy lên MISA.
    const now = this.misaVoucherService.formatDateForMisa(new Date());

    return {
      org_company_code: orgCompanyCode,
      voucher: [
        {
          voucher_type: TRANSFER_VOUCHER_TYPE,
          reftype: TRANSFER_REFTYPE,
          reftype_name: TRANSFER_REFTYPE_NAME,
          org_refid: orgRefId,
          org_refno: transfer.code,
          org_reftype_name: 'Phiếu chuyển hàng POS',
          branch_id: branchId,
          // Số chứng từ (khối hóa đơn bên phải: Mẫu số / Ký hiệu / Số chứng từ)
          // = mã phiếu chuyển POS. refno_* là số chứng từ sổ kế toán.
          inv_no: transfer.code,
          refno_finance: transfer.code,
          refno_management: transfer.code,

          refdate: now,
          posted_date: now,
          in_reforder: now,

          contract_code: transfer.code,
          contract_date: now,
          contract_owner: company.legalName,
          journal_memo: transferJournalMemo(transfer),

          account_object_id: accountObject?.accountObjectId,
          account_object_code: transferAccountObjectCode,
          account_object_name:
            accountObject?.accountObjectName || transferAccountObjectCode,
          company_tax_code: accountObject?.companyTaxCode || undefined,
          transport: TRANSPORT,
          inv_type_in: TRANSFER_INV_TYPE_IN,

          created_date: now,
          created_by: CREATED_BY,
          modified_date: now,
          modified_by: CREATED_BY,

          detail,
        },
      ],
    };
  }
}
