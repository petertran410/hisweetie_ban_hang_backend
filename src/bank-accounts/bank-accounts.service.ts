import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateBankAccountDto, UpdateBankAccountDto } from './dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { vietQrUrl } from '../smax/smax-chat.service';
import {
  renderAuditMessage,
  getCategoryFromActionCode,
  getSeverityFromActionCode,
} from '../audit-logs/audit-templates';

@Injectable()
export class BankAccountsService {
  constructor(
    private prisma: PrismaService,
    private auditLogsService: AuditLogsService,
  ) {}

  async findAll() {
    return this.prisma.bankAccount.findMany({
      orderBy: { createdAt: 'desc' },
    });
  }

  /** TK của người dùng (chưa gắn / thiếu mã ngân hàng → bank null); QR không số tiền, không nội dung. */
  async findMine(userId: number) {
    const mapping = await this.prisma.userBankAccount.findUnique({
      where: { userId },
      select: {
        bankAccount: {
          select: { bankName: true, accountNumber: true, accountHolder: true, bankCode: true },
        },
      },
    });
    const bank = mapping?.bankAccount;
    if (!bank?.bankCode || !bank.accountNumber) return { bank: null, qrUrl: null };
    return {
      bank: {
        bankName: bank.bankName,
        accountNumber: bank.accountNumber,
        accountHolder: bank.accountHolder,
      },
      qrUrl: vietQrUrl(bank, 0, ''),
    };
  }

  async findOne(id: number) {
    const bankAccount = await this.prisma.bankAccount.findUnique({
      where: { id },
    });
    if (!bankAccount) throw new NotFoundException('Bank account not found');
    return bankAccount;
  }

  async create(dto: CreateBankAccountDto, userId?: number) {
    const bankAccount = await this.prisma.bankAccount.create({
      data: dto,
    });

    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      await this.auditLogsService.create({
        actionType: 'POST',
        actionCode: 'BANK_ACCOUNT_CREATE',
        entityType: 'bank_accounts',
        entityId: bankAccount.id.toString(),
        category: getCategoryFromActionCode('BANK_ACCOUNT_CREATE'),
        severity: getSeverityFromActionCode('BANK_ACCOUNT_CREATE'),
        snapshot: {
          accountNumber: bankAccount.accountNumber,
          bankName: bankAccount.bankName,
          accountHolder: bankAccount.accountHolder,
          scope: bankAccount.scope,
          vpsgCashFund: bankAccount.vpsgCashFund,
        },
        message: renderAuditMessage('BANK_ACCOUNT_CREATE', {
          accountName: bankAccount.accountHolder,
          bankName: bankAccount.bankName,
        }),
        messageTemplate: 'BANK_ACCOUNT_CREATE',
        userId,
        userName: user?.name || user?.email || 'System',
      });
    }

    return bankAccount;
  }

  async update(id: number, dto: UpdateBankAccountDto, userId?: number) {
    const existing = await this.findOne(id);
    const bankAccount = await this.prisma.bankAccount.update({
      where: { id },
      data: dto,
    });

    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      await this.auditLogsService.create({
        actionType: 'PUT',
        actionCode: 'BANK_ACCOUNT_UPDATE',
        entityType: 'bank_accounts',
        entityId: id.toString(),
        category: getCategoryFromActionCode('BANK_ACCOUNT_UPDATE'),
        severity: getSeverityFromActionCode('BANK_ACCOUNT_UPDATE'),
        snapshot: {
          accountNumber: bankAccount.accountNumber,
          bankName: bankAccount.bankName,
          accountHolder: bankAccount.accountHolder,
          scope: bankAccount.scope,
          vpsgCashFund: bankAccount.vpsgCashFund,
        },
        message: renderAuditMessage('BANK_ACCOUNT_UPDATE', {
          accountName: bankAccount.accountHolder,
        }),
        messageTemplate: 'BANK_ACCOUNT_UPDATE',
        userId,
        userName: user?.name || user?.email || 'System',
      });
    }

    return bankAccount;
  }

  async remove(id: number, userId?: number) {
    const bankAccount = await this.findOne(id);

    await this.prisma.bankAccount.delete({ where: { id } });

    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      await this.auditLogsService.create({
        actionType: 'DELETE',
        actionCode: 'BANK_ACCOUNT_DELETE',
        entityType: 'bank_accounts',
        entityId: id.toString(),
        category: getCategoryFromActionCode('BANK_ACCOUNT_DELETE'),
        severity: getSeverityFromActionCode('BANK_ACCOUNT_DELETE'),
        snapshot: {
          accountNumber: bankAccount.accountNumber,
          bankName: bankAccount.bankName,
          accountHolder: bankAccount.accountHolder,
        },
        message: renderAuditMessage('BANK_ACCOUNT_DELETE', {
          accountName: bankAccount.accountHolder,
        }),
        messageTemplate: 'BANK_ACCOUNT_DELETE',
        userId,
        userName: user?.name || user?.email || 'System',
      });
    }

    return { message: 'Xóa tài khoản ngân hàng thành công' };
  }
}
