import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { MisaVoucherService } from './misa-voucher.service';
import type {
  MisaSaveTransferVoucherRequestDto,
  MisaTransferVoucherDetailDto,
} from './dto';

/** Trạng thái phiếu chuyển hàng trên POS. */
const TRANSFER_STATUS_RECEIVED = 3;

/** Chứng từ Chuyển kho MISA: Xuất kho kiêm vận chuyển nội bộ. */
const TRANSFER_VOUCHER_TYPE = 9;
const TRANSFER_REFTYPE = 2030;
const TRANSFER_REFTYPE_NAME = 'Xuất kho kiêm vận chuyển nội bộ';
/** inv_type_in = 3: PXK kiêm vận chuyển nội bộ. */
const TRANSFER_INV_TYPE_IN = 3;
const MAX_DETAIL_LINES = 500;

/** Đơn vị nhận dùng cho mọi phiếu chuyển nội bộ (cả HCM → HN và HN → HCM). */
export const MISA_TRANSFER_ACCOUNT_OBJECT_CODE = 'KM263';
const CONTRACT_OWNER = 'CÔNG TY TNHH XUẤT NHẬP KHẨU HI SWEETIE VIỆT NAM';
const TRANSPORT = 'Ô tô';
/** TK Nợ luôn 1561 (kho nhận); TK Có theo TK kho của vật tư (1551 / 1561). */
const DEBIT_ACCOUNT = '1561';
const DEFAULT_INVENTORY_ACCOUNT = '1561';
/** Giá vốn POS đã gồm VAT 8% — MISA ghi giá vốn trước VAT. */
const VAT_DIVISOR = 1.08;

/** Giá vốn trước VAT, làm tròn 2 số lẻ như cột "Đơn giá vốn" trên MISA. */
export function costExVat(costInclVat: number): number {
  return Math.round((costInclVat / VAT_DIVISOR) * 100) / 100;
}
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
  receivedDate: Date | null;
  updatedAt: Date;
  misaOrgRefId: string | null;
  misaSyncStatus: string;
  details: Array<{
    productCode: string;
    receivedQuantity: unknown;
    receivePrice: unknown;
    totalReceive: unknown;
    product: {
      code: string;
      misa_code: string;
      misa_name: string;
      misa_unit: string;
    } | null;
  }>;
};

class TransferVoucherError extends Error {}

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
   * Đẩy phiếu chuyển hàng (đã nhận) lên MISA thành chứng từ Chuyển kho 2030.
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
        receivedDate: true,
        updatedAt: true,
        misaOrgRefId: true,
        misaSyncStatus: true,
        details: {
          orderBy: { id: 'asc' },
          select: {
            productCode: true,
            receivedQuantity: true,
            receivePrice: true,
            totalReceive: true,
            product: {
              select: {
                code: true,
                misa_code: true,
                misa_name: true,
                misa_unit: true,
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

    if (transfer.status !== TRANSFER_STATUS_RECEIVED) {
      return {
        success: false,
        orgRefId: transfer.misaOrgRefId,
        message: `Phiếu ${transfer.code} chưa ở trạng thái Đã nhận nên chưa đẩy MISA`,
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

    const orgRefId = transfer.misaOrgRefId || randomUUID();

    try {
      const payload = await this.buildPayload(transfer, orgRefId);
      const result = await this.misaVoucherService.sendVoucherToMisa(payload);

      await this.prismaService.transfer.update({
        where: { id: transfer.id },
        data: result.success
          ? {
              misaOrgRefId: orgRefId,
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
   * Tự đẩy sau khi phiếu chuyển sang Đã nhận (chỉ khi bật trong Cài đặt).
   * Không chờ, không ném lỗi: lỗi MISA không được làm hỏng thao tác nhận hàng.
   */
  autoPushAfterReceive(transferCode: string): void {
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
   * Phiếu đã đẩy MISA rồi bị hủy / bỏ nhận trên POS: MISA không tự biết, nên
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
  ): Promise<MisaSaveTransferVoucherRequestDto> {
    const orgCompanyCode = this.configService.get<string>(
      'MISA_ORG_COMPANY_CODE',
    );
    if (!orgCompanyCode) {
      throw new TransferVoucherError('Thiếu cấu hình MISA_ORG_COMPANY_CODE');
    }
    const branchId = this.configService.get<string>('MISA_BRANCH_ID') || '';

    const lines = transfer.details.filter(
      (d) => Number(d.receivedQuantity) > 0,
    );
    if (lines.length === 0) {
      throw new TransferVoucherError(
        `Phiếu ${transfer.code} không có dòng nào có SL nhận > 0`,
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

    const [fromStock, toStock] = await Promise.all([
      this.misaVoucherService.resolveMisaStock(transfer.fromBranchId),
      this.misaVoucherService.resolveMisaStock(transfer.toBranchId),
    ]);

    const misaCodes = [
      ...new Set(lines.map((d) => d.product!.misa_code.trim())),
    ];
    const [items, accountObject] = await Promise.all([
      this.prismaService.misaInventoryItem.findMany({
        where: { inventoryItemCode: { in: misaCodes }, inactive: false },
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
          accountObjectCode: MISA_TRANSFER_ACCOUNT_OBJECT_CODE,
          inactive: false,
        },
        select: {
          accountObjectId: true,
          accountObjectName: true,
          companyTaxCode: true,
        },
      }),
    ]);
    const itemByCode = new Map(items.map((i) => [i.inventoryItemCode, i]));

    const missingItems = misaCodes.filter((code) => !itemByCode.has(code));
    if (missingItems.length > 0) {
      throw new TransferVoucherError(
        `Không tìm thấy vật tư MISA (đồng bộ danh mục trước): ${missingItems.join(', ')}`,
      );
    }

    let totalAmount = 0;
    const detail: MisaTransferVoucherDetailDto[] = lines.map((line, index) => {
      const item = itemByCode.get(line.product!.misa_code.trim())!;
      const quantity = Number(line.receivedQuantity);
      // Đơn giá phiếu chuyển = giá vốn POS kho xuất (gồm VAT) → bỏ VAT 8%.
      const unitPrice = costExVat(Number(line.receivePrice) || 0);
      // Tiền vốn làm tròn đồng như cột "Tiền vốn" trên MISA.
      const amount = Math.round(quantity * unitPrice);
      totalAmount += amount;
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
        unit_price_finance: unitPrice,
        main_unit_price_finance: unitPrice,
        amount_finance: amount,
        unit_price_management: unitPrice,
        amount_management: amount,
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
      };
    });

    const voucherDate = transfer.receivedDate ?? transfer.updatedAt;
    const date = this.misaVoucherService.formatDateForMisa(voucherDate);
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

          refdate: date,
          posted_date: date,
          in_reforder: date,

          contract_code: transfer.code,
          contract_date: date,
          contract_owner: CONTRACT_OWNER,
          journal_memo: `Xuất hàng chuyển kho nội bộ từ ${transfer.fromBranchName} - ${transfer.toBranchName} (${transfer.code})`,

          account_object_id: accountObject?.accountObjectId,
          account_object_code: MISA_TRANSFER_ACCOUNT_OBJECT_CODE,
          account_object_name:
            accountObject?.accountObjectName ||
            MISA_TRANSFER_ACCOUNT_OBJECT_CODE,
          company_tax_code: accountObject?.companyTaxCode || undefined,
          transport: TRANSPORT,
          inv_type_in: TRANSFER_INV_TYPE_IN,

          total_amount_finance: totalAmount,
          total_amount_management: totalAmount,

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
