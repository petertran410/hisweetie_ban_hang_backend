import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  RequireAnyPermission,
  RequirePermissions,
} from '../auth/decorators/permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { MisaReceiptService } from './misa-receipt.service';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const toArray = ({ value }: { value: unknown }) =>
  value === undefined || value === ''
    ? undefined
    : Array.isArray(value)
      ? value
      : String(value).split(',');

export class ReceiptListQueryDto {
  @IsOptional() @Matches(DATE) from?: string;
  @IsOptional() @Matches(DATE) to?: string;
  @IsOptional() @IsIn(['SEPAY', 'CASH_FLOW']) source?: 'SEPAY' | 'CASH_FLOW';
  @IsOptional()
  @Transform(toArray)
  @IsArray()
  @IsString({ each: true })
  accountNumber?: string[];
  @IsOptional()
  @Transform(toArray)
  @IsArray()
  @IsIn(['NOT_PUSHED', 'PENDING', 'SYNCED', 'FAILED', 'SKIP'], { each: true })
  status?: ('NOT_PUSHED' | 'PENDING' | 'SYNCED' | 'FAILED' | 'SKIP')[];
  @IsOptional()
  @IsIn([
    'unmatched',
    'duplicate',
    'unconfigured',
    'changed',
    'invalid',
    'blocked',
  ])
  issue?:
    | 'unmatched'
    | 'duplicate'
    | 'unconfigured'
    | 'changed'
    | 'invalid'
    | 'blocked';
  @IsOptional() @IsString() search?: string;
  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  page?: number;
  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class ReceiptPushDto {
  @IsOptional() @IsBoolean() force?: boolean;
}

export class ReceiptBulkPushDto {
  @IsArray() @ArrayNotEmpty() @IsString({ each: true }) keys!: string[];
  @IsOptional() @IsBoolean() force?: boolean;
}

export class ReceiptMarkManualDto {
  @IsOptional() @IsString() note?: string;
}

export class CustomerMisaObjectDto {
  @IsOptional() @IsString() accountObjectId?: string | null;
}

export class BankMapUpdateDto {
  @IsOptional() @IsString() misaBankAccountId?: string | null;
  @IsOptional() @IsString() debitAccount?: string | null;
}

export class PosBankLinkDto {
  @IsOptional() @IsInt() mapId?: number | null;
}

@ApiTags('Misa Sổ quỹ')
@ApiBearerAuth()
@Controller('misa')
export class MisaReceiptController {
  constructor(private readonly receipts: MisaReceiptService) {}

  // ── Danh sách / đẩy ──

  @Get('receipt/list')
  @RequirePermissions('cashflows_misa:view')
  @ApiOperation({
    summary:
      'Sổ quỹ Misa: giao dịch SePay hoàn thành + phiếu thu chuyển khoản nhập tay',
  })
  list(@Query() query: ReceiptListQueryDto) {
    return this.receipts.list(query);
  }

  @Get('receipt/push-candidates')
  @RequirePermissions('cashflows_misa:push')
  pushCandidates(@Query() query: ReceiptListQueryDto) {
    return this.receipts.pushCandidates(query);
  }

  @Post('receipt/preview/:key')
  @HttpCode(200)
  @RequirePermissions('cashflows_misa:view')
  preview(@Param('key') key: string) {
    return this.receipts.preview(key);
  }

  @Post('receipt/create/:key')
  @HttpCode(200)
  @RequirePermissions('cashflows_misa:push')
  create(
    @Param('key') key: string,
    @Body() body: ReceiptPushDto,
    @CurrentUser() user: { id?: number },
  ) {
    return this.receipts.create(key, { force: body?.force, userId: user?.id });
  }

  @Post('receipt/bulk-create')
  @HttpCode(200)
  @RequirePermissions('cashflows_misa:push')
  bulkCreate(
    @Body() body: ReceiptBulkPushDto,
    @CurrentUser() user: { id?: number },
  ) {
    return this.receipts.bulkCreate(body.keys, {
      force: body.force,
      userId: user?.id,
    });
  }

  @Post('receipt/delete/:key')
  @HttpCode(200)
  @RequirePermissions('cashflows_misa:delete')
  delete(@Param('key') key: string, @CurrentUser() user: { id?: number }) {
    return this.receipts.delete(key, user?.id);
  }

  @Post('receipt/retry')
  @HttpCode(200)
  @RequirePermissions('cashflows_misa:push')
  retry(@CurrentUser() user: { id?: number }) {
    return this.receipts.retryFailed(10, user?.id);
  }

  @Post('receipt/reconcile')
  @HttpCode(200)
  @RequirePermissions('cashflows_misa:push')
  @ApiOperation({
    summary:
      'Hỏi lại Misa kết quả xử lý khi lỡ callback (get_call_back_detail_error)',
  })
  reconcile() {
    return this.receipts.reconcilePending();
  }

  @Post('receipt/unblock/:key')
  @HttpCode(200)
  @RequirePermissions('cashflows_misa:push')
  unblock(@Param('key') key: string, @CurrentUser() user: { id?: number }) {
    return this.receipts.unblock(key, user?.id);
  }

  @Post('receipt/mark-manual/:key')
  @HttpCode(200)
  @RequirePermissions('cashflows_misa:push')
  @ApiOperation({
    summary: 'Đánh dấu đã nhập tay trên AMIS → loại khỏi đồng bộ',
  })
  markManual(
    @Param('key') key: string,
    @Body() body: ReceiptMarkManualDto,
    @CurrentUser() user: { id?: number },
  ) {
    return this.receipts.markManual(key, body?.note, user?.id);
  }

  @Post('receipt/unmark-manual/:key')
  @HttpCode(200)
  @RequirePermissions('cashflows_misa:push')
  unmarkManual(
    @Param('key') key: string,
    @CurrentUser() user: { id?: number },
  ) {
    return this.receipts.unmarkManual(key, user?.id);
  }

  // ── Khách MISA ──

  @Get('account-objects')
  @RequireAnyPermission('cashflows_misa:view', 'customers:link_misa')
  searchAccountObjects(
    @Query('search') search?: string,
    @Query('limit') limit?: string,
  ) {
    return this.receipts.searchAccountObjects(
      search,
      limit ? Number(limit) : undefined,
    );
  }

  @Patch('customers/:id/account-object')
  @RequireAnyPermission('cashflows_misa:push', 'customers:link_misa')
  setCustomerAccountObject(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: CustomerMisaObjectDto,
  ) {
    return this.receipts.setCustomerAccountObject(
      id,
      body.accountObjectId ?? null,
    );
  }

  @Post('customers/:id/create-account-object')
  @HttpCode(200)
  @RequirePermissions('cashflows_misa:push')
  @ApiOperation({
    summary: 'Tạo thử đối tượng MISA cho khách có MST (save_dictionary)',
  })
  createAccountObject(@Param('id', ParseIntPipe) id: number) {
    return this.receipts.createAccountObjectFromCustomer(id);
  }

  // ── Tài khoản ngân hàng ──

  @Get('bank-account-maps')
  @RequireAnyPermission('misa_settings:edit', 'cashflows_misa:view')
  listBankMaps() {
    return this.receipts.listBankMaps();
  }

  @Patch('bank-account-maps/:id')
  @RequirePermissions('misa_settings:edit')
  updateBankMap(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: BankMapUpdateDto,
    @CurrentUser() user: { id?: number },
  ) {
    return this.receipts.updateBankMap(id, body, user?.id);
  }

  @Patch('pos-bank-accounts/:id/map')
  @RequirePermissions('misa_settings:edit')
  linkPosBankAccount(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: PosBankLinkDto,
  ) {
    return this.receipts.linkPosBankAccount(id, body.mapId ?? null);
  }

  @Post('bank-accounts/sync')
  @HttpCode(200)
  @RequirePermissions('misa_settings:edit')
  syncBankAccounts() {
    return this.receipts.syncMisaBankAccounts();
  }
}
