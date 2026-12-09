import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  UseGuards,
  Req,
} from '@nestjs/common';
import { BankAccountsService } from './bank-accounts.service';
import { CreateBankAccountDto, UpdateBankAccountDto } from './dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';

@ApiTags('Bank Accounts')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('bank-accounts')
export class BankAccountsController {
  constructor(private bankAccountsService: BankAccountsService) {}

  @Get()
  @RequirePermissions('bank_accounts:view')
  findAll() {
    return this.bankAccountsService.findAll();
  }

  @Get('for-payment')
  findAllForPayment() {
    return this.bankAccountsService.findAll();
  }

  /**
   * TK ngân hàng gắn với chính người gọi (Cài đặt › Sổ quỹ) + ảnh VietQR — "Gửi nhanh số tài khoản" của Salo.
   * Không cần quyền như mã QR trên phiếu in bán hàng: chỉ trả TK của chính mình. Khai báo trước ':id'.
   */
  @Get('mine')
  findMine(@Req() req: any) {
    return this.bankAccountsService.findMine(req.user.id);
  }

  @Get(':id')
  @RequirePermissions('bank_accounts:view')
  findOne(@Param('id') id: string) {
    return this.bankAccountsService.findOne(+id);
  }

  @Post()
  @RequirePermissions('bank_accounts:create')
  create(@Body() dto: CreateBankAccountDto, @Req() req: any) {
    const userId = req.user?.id;
    return this.bankAccountsService.create(dto, userId);
  }

  @Put(':id')
  @RequirePermissions('bank_accounts:update')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateBankAccountDto,
    @Req() req: any,
  ) {
    const userId = req.user?.id;
    return this.bankAccountsService.update(+id, dto, userId);
  }

  @Delete(':id')
  @RequirePermissions('bank_accounts:delete')
  remove(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.id;
    return this.bankAccountsService.remove(+id, userId);
  }
}
