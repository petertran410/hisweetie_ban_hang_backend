import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { RequireAnyPermission } from '../auth/decorators/permissions.decorator';
import { MisaCallbackDataDto, MisaCallbackRequestDto } from './dto';
import { MisaBulkVoucherRequestDto, MisaCreateVoucherRequestDto } from './dto';
import { MisaDictionaryService } from './misa-dictionary.service';
import { MisaVoucherService } from './misa-voucher.service';
import { MisaTransferVoucherService } from './misa-transfer-voucher.service';
import { MisaSyncCron } from './misa-sync.cron';
import { IsBoolean, IsOptional } from 'class-validator';

class MisaCreateTransferVoucherRequestDto {
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

class ToggleCronDto {
  @IsBoolean()
  enabled!: boolean;
}

@ApiTags('Misa Sync')
@ApiBearerAuth()
@Controller('misa')
export class MisaSyncController {
  private readonly logger = new Logger(MisaSyncController.name);

  constructor(
    private readonly misaVoucherService: MisaVoucherService,
    private readonly misaDictionaryService: MisaDictionaryService,
    private readonly cron: MisaSyncCron,
    private readonly misaTransferVoucherService: MisaTransferVoucherService,
  ) {}

  @Get('employees')
  @RequireAnyPermission('vat_invoices:view', 'customers:link_misa')
  @ApiOperation({
    summary: 'Danh sách nhân viên phụ trách (Misa, isEmployee = true)',
  })
  async getEmployees(): Promise<{ id: string; code: string; name: string }[]> {
    return this.misaDictionaryService.findEmployees();
  }

  @Get('inventory-items')
  @RequirePermissions('products:link_misa')
  @ApiOperation({
    summary: 'Tìm kiếm vật tư hàng hóa Misa để liên kết với sản phẩm',
  })
  async getInventoryItems(
    @Query('search') search?: string,
    @Query('limit') limit?: string,
  ): Promise<
    { id: string; code: string; name: string; unitName: string | null }[]
  > {
    return this.misaDictionaryService.findInventoryItems(
      search,
      limit ? Number(limit) : undefined,
    );
  }

  @Post('dictionary/sync')
  @RequirePermissions('vat_invoices:push')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sync danh mục Misa về database' })
  async syncAllDictionaries(): Promise<{
    success: boolean;
    message: string;
    data?: {
      inventoryItems: number;
      stocks: number;
      accountObjects: number;
      organizationUnits: number;
    };
  }> {
    this.logger.log('📦 Manual Misa dictionary sync triggered');

    try {
      const result = await this.misaDictionaryService.syncAllDictionaries();
      return {
        success: true,
        message: 'Dictionary sync completed',
        data: result,
      };
    } catch (error) {
      this.logger.error(`❌ Dictionary sync failed: ${error.message}`);
      return {
        success: false,
        message: error.message,
      };
    }
  }

  @Post('stocks/sync')
  @RequirePermissions('vat_invoices:push')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sync danh sách kho Misa về database' })
  async syncStocks(): Promise<{
    success: boolean;
    message: string;
    data?: {
      stocks: number;
    };
  }> {
    this.logger.log('🏪 Manual Misa stock sync triggered');

    try {
      const stocks = await this.misaDictionaryService.syncStocks();
      return {
        success: true,
        message: 'Stock sync completed',
        data: { stocks },
      };
    } catch (error) {
      this.logger.error(`❌ Stock sync failed: ${error.message}`);
      return {
        success: false,
        message: error.message,
      };
    }
  }

  @Post('voucher/create/:invoiceCode')
  @RequirePermissions('vat_invoices:push')
  @HttpCode(200)
  @ApiOperation({ summary: 'Tạo chứng từ bán hàng Misa từ mã hóa đơn' })
  async createVoucherFromInvoice(
    @Param('invoiceCode') invoiceCode: string,
    @Body() body?: MisaCreateVoucherRequestDto,
  ): Promise<{
    success: boolean;
    orgRefId: string | null;
    message: string;
  }> {
    this.logger.log(
      `🧾 Manual create Misa voucher for invoice code: ${invoiceCode}`,
    );

    try {
      const result = await this.misaVoucherService.createSaleVoucherFromInvoice(
        invoiceCode,
        body?.buyerOverride,
        body?.force,
      );
      return {
        success: result.success,
        orgRefId: result.orgRefId,
        message: result.message,
      };
    } catch (error) {
      this.logger.error(
        `❌ Create voucher failed for invoice ${invoiceCode}: ${error.message}`,
      );
      return {
        success: false,
        orgRefId: null,
        message: error.message,
      };
    }
  }

  @Post('transfer-voucher/create/:transferCode')
  @RequirePermissions('transfers:push_misa')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Đẩy phiếu chuyển hàng (Đã nhận) lên Misa — Chuyển kho 2030',
  })
  async createTransferVoucher(
    @Param('transferCode') transferCode: string,
    @Body() body?: MisaCreateTransferVoucherRequestDto,
  ): Promise<{ success: boolean; orgRefId: string | null; message: string }> {
    this.logger.log(`🚚 Manual create Misa transfer voucher: ${transferCode}`);
    return this.misaTransferVoucherService.createTransferVoucher(
      transferCode,
      body?.force === true,
    );
  }

  @Post('voucher/bulk-create')
  @RequirePermissions('vat_invoices:push')
  @HttpCode(200)
  @ApiOperation({ summary: 'Đẩy hàng loạt hóa đơn lên Misa theo danh sách mã' })
  async createVouchersBulk(@Body() body: MisaBulkVoucherRequestDto): Promise<{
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
      `📦 Manual bulk create Misa vouchers for ${body.invoiceCodes.length} invoices`,
    );

    return this.misaVoucherService.createVouchersBulk(
      body.invoiceCodes,
      body.buyerOverrides,
      body.force,
    );
  }

  @Post('voucher/retry')
  @RequirePermissions('vat_invoices:push')
  @HttpCode(200)
  @ApiOperation({ summary: 'Retry các hóa đơn đẩy Misa bị FAILED' })
  async retryFailedVouchers(): Promise<{
    success: boolean;
    message: string;
    retriedCount?: number;
  }> {
    this.logger.log('🔄 Retry failed Misa vouchers triggered');

    try {
      const successCount =
        await this.misaVoucherService.retryFailedInvoices(10);
      return {
        success: true,
        message: 'Retried failed invoices',
        retriedCount: successCount,
      };
    } catch (error) {
      this.logger.error(`❌ Retry failed: ${error.message}`);
      return {
        success: false,
        message: error.message,
      };
    }
  }

  @Post('voucher/delete/:invoiceCode')
  @RequirePermissions('vat_invoices:delete')
  @HttpCode(200)
  @ApiOperation({ summary: 'Xóa đề nghị sinh chứng từ Misa theo mã hóa đơn' })
  async deleteVoucherByInvoiceCode(
    @Param('invoiceCode') invoiceCode: string,
  ): Promise<{
    success: boolean;
    message: string;
  }> {
    this.logger.log(`🗑️ Delete Misa voucher for invoice code: ${invoiceCode}`);

    try {
      return await this.misaVoucherService.deleteVoucherByInvoiceCode(
        invoiceCode,
      );
    } catch (error) {
      this.logger.error(
        `❌ Delete voucher failed for invoice ${invoiceCode}: ${error.message}`,
      );
      return {
        success: false,
        message: error.message,
      };
    }
  }

  @Public()
  @Post('callback')
  @HttpCode(200)
  @ApiOperation({ summary: 'Callback Misa sau khi xử lý chứng từ' })
  async handleCallback(
    @Body() body: MisaCallbackRequestDto,
  ): Promise<{ success: boolean; message: string }> {
    try {
      const callbackItems = this.parseMisaCallbackData(body.data);
      if (!callbackItems) {
        this.logger.warn('⚠️ Invalid callback data format');
        return {
          success: false,
          message: 'Invalid data format',
        };
      }

      this.logger.log(
        `📩 Received Misa callback dataType=${body.data_type ?? '(unknown)'} ` +
          `orgCompanyCode=${body.org_company_code ?? '(unknown)'} ` +
          `items=${callbackItems.length}`,
      );

      for (const item of callbackItems) {
        if (!item.org_refid) {
          this.logger.warn('⚠️ Ignoring Misa callback item without org_refid');
          continue;
        }

        const status =
          item.status || (item.success === true ? 'success' : 'failed');
        const errorMessage = item.error_message || body.error_message;

        // orgRefId của phiếu chuyển hàng → xử lý xong; còn lại là hóa đơn.
        const handledAsTransfer =
          await this.misaTransferVoucherService.handleMisaCallback(
            item.org_refid,
            status,
            item.voucher_no,
            item.error_code,
            errorMessage,
          );
        if (handledAsTransfer) continue;

        await this.misaVoucherService.handleMisaCallback(
          item.org_refid,
          status,
          item.voucher_id,
          item.voucher_no,
          item.error_code,
          errorMessage,
        );
      }

      return {
        success: true,
        message: `Processed ${callbackItems.length} callback(s)`,
      };
    } catch (error) {
      this.logger.error(`❌ Error processing Misa callback: ${error.message}`);
      return {
        success: false,
        message: error.message,
      };
    }
  }

  private parseMisaCallbackData(
    data: string | MisaCallbackDataDto[],
  ): MisaCallbackDataDto[] | null {
    if (Array.isArray(data)) return data;
    if (typeof data !== 'string' || data.trim() === '') return null;

    try {
      const parsed = JSON.parse(data);
      return Array.isArray(parsed) ? (parsed as MisaCallbackDataDto[]) : null;
    } catch (error) {
      this.logger.warn('⚠️ Failed to parse Misa callback data JSON string');
      return null;
    }
  }

  @Public()
  @Get('health')
  @HttpCode(200)
  @ApiOperation({ summary: 'Misa callback health check' })
  healthCheck(): { status: string; timestamp: string } {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
  }

  @Get('cron/dictionary/status')
  @ApiOperation({
    summary: 'Trạng thái cron đồng bộ danh mục Misa (mỗi 6 giờ)',
  })
  async getDictionaryCronStatus() {
    return this.cron.getStatus();
  }

  @Post('cron/dictionary/toggle')
  @ApiOperation({
    summary:
      'Bật/tắt cron đồng bộ danh mục Misa — bật sẽ chạy mỗi 6 giờ, tắt sẽ dừng',
  })
  async toggleDictionaryCron(@Body() body: ToggleCronDto) {
    return this.cron.setEnabled(body.enabled);
  }
}
