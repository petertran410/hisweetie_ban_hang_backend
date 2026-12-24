import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { SepayMatchService } from '../sepay/sepay-match.service';
import {
  nonVpsgAccountClause,
  vpsgAccountNumbers,
} from '../vpsg-cash/vpsg-cash.accounts';
import { MisaClientService } from './misa-client.service';
import { MisaDictionaryService } from './misa-dictionary.service';
import { MISA_1 } from './misa-company';
import {
  RECEIPT_CUTOFF_DATE,
  RECEIPT_MIN_AMOUNT,
  RECEIPT_VOUCHER_TYPE,
  ReceiptLine,
  ReceiptMisaObject,
  ReceiptSourceType,
  buildDepositVoucher,
  buildReceiptMemo,
  formatNaiveVn,
  formatUtcAsVn,
  groupLinesByMisaObject,
  normalizeName,
  parseReceiptKey,
  pickHeaderLine,
  receiptKey,
  receiptPayloadHash,
  round2,
  sepayRefno,
  shortenRefno,
} from './misa-receipt.util';

export type ReceiptSyncStatus =
  | 'NOT_PUSHED'
  | 'PENDING'
  | 'SYNCED'
  | 'FAILED'
  | 'SKIP';
export type ReceiptIssue =
  | 'unmatched'
  | 'duplicate'
  | 'unconfigured'
  | 'changed'
  | 'invalid'
  | 'blocked';

export interface ReceiptListQuery {
  from?: string; // YYYY-MM-DD (giờ VN)
  to?: string;
  source?: ReceiptSourceType;
  accountNumber?: string[]; // số tài khoản thật (chọn nhiều)
  status?: ReceiptSyncStatus[];
  issue?: ReceiptIssue;
  search?: string;
  page?: number;
  limit?: number;
}

export interface ReceiptCustomerView {
  id: number;
  code: string | null;
  name: string;
  amount: number;
  cashFlowCodes: string[];
  misa:
    | (ReceiptMisaObject & { matchedBy: 'saved' | 'tax_code' | 'invoice_name' })
    | null;
  hasTaxCode: boolean;
}

export interface ReceiptRow {
  key: string;
  sourceType: ReceiptSourceType;
  sourceId: number;
  date: string;
  refno: string;
  content: string | null;
  bank: {
    accountNumber: string | null;
    bankName: string | null;
    subAccount: string | null;
  };
  cashFlows: { id: number; code: string }[];
  customers: ReceiptCustomerView[];
  lines: ReceiptLine[];
  amount: number;
  memo: string;
  debitAccount: string | null;
  misaBankAccountId: string | null;
  blockReasons: string[];
  warnings: string[];
  sync: {
    status: ReceiptSyncStatus;
    orgRefId: string | null;
    refno: string | null;
    syncedAt: Date | null;
    callbackReceivedAt: Date | null;
    errorMessage: string | null;
    note: string | null;
    unblockedAt: Date | null;
    retries: number;
  };
  changedAfterPush: boolean;
  invalid: boolean;
  payloadHash: string;
}

interface BankConfig {
  accountNumber: string;
  bankName: string | null;
  misaBankAccountId: string | null;
  debitAccount: string | null;
}

interface CustomerLite {
  id: number;
  code: string | null;
  name: string;
  taxCode: string | null;
  identificationNumber: string | null;
  invoiceBuyerName: string | null;
  misaAccountObjectId: string | null;
  misaAccountObjectCode: string | null;
}

interface DraftRow {
  sourceType: ReceiptSourceType;
  sourceId: number;
  date: string;
  refno: string;
  content: string | null;
  bank: {
    accountNumber: string | null;
    bankName: string | null;
    subAccount: string | null;
  };
  posBankAccountId: number | null;
  cashFlows: { id: number; code: string }[];
  parts: {
    customerId: number | null;
    amount: number;
    cashFlowCodes: string[];
  }[];
  amount: number;
  extraBlocks: string[];
}

const SKIP_NOTE = 'Đã nhập tay trên AMIS';
const BULK_DELAY_MS = 500;

@Injectable()
export class MisaReceiptService {
  private readonly logger = new Logger(MisaReceiptService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sepayMatch: SepayMatchService,
    private readonly client: MisaClientService,
    private readonly dictionary: MisaDictionaryService,
  ) {}

  // ───────────────────────── Danh sách ─────────────────────────

  async list(query: ReceiptListQuery) {
    const rows = await this.collectRows(query);
    const filtered = this.applyFilters(rows, query);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    return {
      data: filtered.slice((page - 1) * limit, page * limit),
      total: filtered.length,
      page,
      limit,
      summary: this.summarize(filtered),
    };
  }

  async pushCandidates(query: ReceiptListQuery) {
    const rows = this.applyFilters(await this.collectRows(query), query);
    const keys = rows
      .filter((r) => this.isPushable(r, false))
      .map((r) => r.key);
    return { total: rows.length, keys };
  }

  async preview(key: string) {
    const row = await this.getRowOrThrow(key);
    const orgRefId = row.sync.orgRefId || '(sinh khi đẩy)';
    return { row, voucher: this.toVoucher(row, orgRefId) };
  }

  // ───────────────────────── Đẩy / xoá ─────────────────────────

  async create(key: string, opts: { force?: boolean; userId?: number } = {}) {
    let row: ReceiptRow;
    try {
      row = await this.getRowOrThrow(key);
    } catch (error: any) {
      return { key, success: false, message: error.message };
    }
    if (row.sync.status === 'SKIP')
      return {
        key,
        success: false,
        message: 'Đã đánh dấu nhập tay trên AMIS, không đẩy',
      };
    if (row.blockReasons.length > 0)
      return { key, success: false, message: row.blockReasons.join('; ') };
    if (
      !opts.force &&
      (row.sync.status === 'PENDING' || row.sync.status === 'SYNCED')
    )
      return {
        key,
        success: false,
        message: 'Đã đẩy sang Misa, dùng "Đẩy lại" nếu cần',
      };

    const orgRefId = row.sync.orgRefId || randomUUID();
    const voucher = this.toVoucher(row, orgRefId);
    const result = await this.client.save(voucher);
    const where = this.syncWhere(row.sourceType, row.sourceId);
    const base = {
      sourceType: row.sourceType,
      ...(row.sourceType === 'SEPAY'
        ? { sepayTransactionId: row.sourceId }
        : { cashFlowId: row.sourceId }),
      voucherType: RECEIPT_VOUCHER_TYPE,
    };
    const data = result.success
      ? {
          misaOrgRefId: orgRefId,
          misaRefno: row.refno,
          status: 'PENDING' as const,
          syncedAt: new Date(),
          confirmed: false,
          callbackReceivedAt: null,
          errorMessage: null,
          payloadHash: row.payloadHash,
          updatedById: opts.userId ?? null,
        }
      : {
          misaOrgRefId: orgRefId,
          misaRefno: row.refno,
          status: 'FAILED' as const,
          errorMessage: result.message,
          updatedById: opts.userId ?? null,
        };
    await this.prisma.misaReceiptSync.upsert({
      where,
      create: { ...base, ...data, syncRetries: 1 },
      update: { ...data, syncRetries: { increment: 1 } },
    });
    return {
      key,
      success: result.success,
      message: result.success ? 'Đã gửi vào hàng đợi Misa' : result.message,
    };
  }

  async bulkCreate(
    keys: string[],
    opts: { force?: boolean; userId?: number } = {},
  ) {
    const results: { key: string; success: boolean; message: string }[] = [];
    for (let i = 0; i < keys.length; i++) {
      const res = await this.create(keys[i], opts);
      results.push(res);
      if (i < keys.length - 1)
        await new Promise((r) => setTimeout(r, BULK_DELAY_MS));
    }
    const successCount = results.filter((r) => r.success).length;
    return {
      success: successCount === keys.length,
      total: keys.length,
      successCount,
      failedCount: keys.length - successCount,
      message: `Đã gửi ${successCount}/${keys.length} chứng từ vào hàng đợi Misa`,
      results,
    };
  }

  async delete(key: string, userId?: number) {
    const parsed = this.parseKeyOrThrow(key);
    const sync = await this.prisma.misaReceiptSync.findUnique({
      where: this.syncWhere(parsed.sourceType, parsed.id),
    });
    if (!sync?.misaOrgRefId)
      return { success: false, message: 'Chưa đẩy sang Misa' };
    const result = await this.client.delete(
      sync.voucherType,
      sync.misaOrgRefId,
    );
    if (!result.success) {
      return {
        success: false,
        message:
          result.errorCode === 'IsCreatedVoucher'
            ? 'Kế toán đã lập chứng từ trên AMIS: cần xoá chứng từ trên AMIS trước'
            : result.message,
      };
    }
    await this.prisma.misaReceiptSync.update({
      where: { id: sync.id },
      data: {
        status: null,
        misaOrgRefId: null,
        confirmed: false,
        callbackReceivedAt: null,
        errorMessage: null,
        payloadHash: null,
        syncedAt: null,
        syncRetries: 0,
        updatedById: userId ?? null,
      },
    });
    return { success: true, message: 'Đã xoá chứng từ trên Misa' };
  }

  async retryFailed(limit = 10, userId?: number) {
    const failed = await this.prisma.misaReceiptSync.findMany({
      where: { status: 'FAILED', syncRetries: { lt: 3 } },
      orderBy: { updatedAt: 'asc' },
      take: limit,
    });
    const keys = failed.map((s) =>
      receiptKey(
        s.sourceType as ReceiptSourceType,
        (s.sepayTransactionId ?? s.cashFlowId)!,
      ),
    );
    const res = await this.bulkCreate(keys, { force: true, userId });
    return {
      success: true,
      retriedCount: res.successCount,
      total: keys.length,
      results: res.results,
    };
  }

  /** Loại riêng dòng kế toán đã nhập tay trên AMIS (không đẩy nữa). */
  async markManual(key: string, note: string | undefined, userId?: number) {
    const parsed = this.parseKeyOrThrow(key);
    const where = this.syncWhere(parsed.sourceType, parsed.id);
    const sync = await this.prisma.misaReceiptSync.findUnique({ where });
    if (sync?.status === 'PENDING' || sync?.status === 'SYNCED')
      throw new BadRequestException(
        'Dòng này đã đẩy sang Misa, không đánh dấu nhập tay được',
      );
    await this.prisma.misaReceiptSync.upsert({
      where,
      create: {
        sourceType: parsed.sourceType,
        ...(parsed.sourceType === 'SEPAY'
          ? { sepayTransactionId: parsed.id }
          : { cashFlowId: parsed.id }),
        status: 'SKIP',
        note: note?.trim() || SKIP_NOTE,
        updatedById: userId ?? null,
      },
      update: {
        status: 'SKIP',
        note: note?.trim() || SKIP_NOTE,
        updatedById: userId ?? null,
      },
    });
    return { success: true };
  }

  async unmarkManual(key: string, userId?: number) {
    const parsed = this.parseKeyOrThrow(key);
    const where = this.syncWhere(parsed.sourceType, parsed.id);
    const sync = await this.prisma.misaReceiptSync.findUnique({ where });
    if (sync?.status !== 'SKIP') return { success: true };
    await this.prisma.misaReceiptSync.update({
      where,
      data: { status: null, note: null, updatedById: userId ?? null },
    });
    return { success: true };
  }

  /** Bỏ chặn "Có thể trùng giao dịch SePay chưa xử lý" cho phiếu nhập tay. */
  async unblock(key: string, userId?: number) {
    const parsed = this.parseKeyOrThrow(key);
    if (parsed.sourceType !== 'CASH_FLOW')
      throw new BadRequestException(
        'Chỉ phiếu nhập tay mới có chặn trùng SePay',
      );
    await this.prisma.misaReceiptSync.upsert({
      where: this.syncWhere(parsed.sourceType, parsed.id),
      create: {
        sourceType: 'CASH_FLOW',
        cashFlowId: parsed.id,
        unblockedAt: new Date(),
        updatedById: userId ?? null,
      },
      update: { unblockedAt: new Date(), updatedById: userId ?? null },
    });
    return { success: true };
  }

  // ───────────────────────── Callback ─────────────────────────

  /** Trả true nếu orgRefId thuộc một chứng từ thu tiền. */
  async handleCallback(
    orgRefId: string,
    success: boolean,
    errorCode?: string | null,
    errorMessage?: string | null,
  ): Promise<boolean> {
    const sync = await this.prisma.misaReceiptSync.findUnique({
      where: { misaOrgRefId: orgRefId },
    });
    if (!sync) return false;
    if (success) {
      if (sync.status === 'SYNCED' && sync.confirmed) return true;
      await this.prisma.misaReceiptSync.update({
        where: { id: sync.id },
        data: {
          status: 'SYNCED',
          confirmed: true,
          callbackReceivedAt: new Date(),
          errorMessage: null,
        },
      });
      return true;
    }
    await this.prisma.misaReceiptSync.update({
      where: { id: sync.id },
      data: {
        status: 'FAILED',
        confirmed: false,
        callbackReceivedAt: new Date(),
        errorMessage: `${errorCode || 'MisaError'}: ${errorMessage || 'Misa xử lý thất bại'}`,
      },
    });
    return true;
  }

  /** Callback danh mục (data_type = 7): đối tượng tạo thử bị từ chối → gỡ liên kết khỏi khách. */
  async handleDictionaryCallback(
    orgRefId: string,
    success: boolean,
    errorMessage?: string | null,
  ): Promise<void> {
    if (success) {
      this.logger.log(`✅ Misa đã tạo đối tượng ${orgRefId}`);
      return;
    }
    const res = await this.prisma.customer.updateMany({
      where: { misaAccountObjectId: orgRefId },
      data: { misaAccountObjectId: null, misaAccountObjectCode: null },
    });
    this.logger.warn(
      `❌ Misa không tạo được đối tượng ${orgRefId} (${errorMessage || ''}); gỡ khỏi ${res.count} khách`,
    );
  }

  /**
   * Lấy lại kết quả xử lý khi lỡ callback (get_call_back_detail_error) và áp vào
   * các chứng từ thu tiền đang PENDING. Cấu trúc `Data` chưa có mẫu trong tài
   * liệu: chấp nhận mảng các phần tử giống callback (org_refid, success, ...).
   */
  async reconcilePending(days = 3) {
    const now = new Date();
    const fmt = (d: Date) => formatUtcAsVn(d).slice(0, 10);
    const from = fmt(new Date(now.getTime() - days * 86400000));
    const to = fmt(new Date(now.getTime() + 86400000));
    let applied = 0;
    let skip = 0;
    const take = 100;
    for (let page = 0; page < 20; page++) {
      const res = await this.client.getCallbackResults(from, to, skip, take);
      if (!res.success)
        return { success: false, applied, message: res.message };
      const items = parseCallbackItems(res.data);
      for (const item of items) {
        if (!item.org_refid) continue;
        const ok = await this.handleCallback(
          item.org_refid,
          item.success === true,
          item.error_code,
          item.error_message,
        );
        if (ok) applied++;
      }
      if (items.length < take) break;
      skip += take;
    }
    return {
      success: true,
      applied,
      message: `Đã cập nhật ${applied} chứng từ`,
    };
  }

  // ───────────────────────── Khách MISA ─────────────────────────

  async searchAccountObjects(search?: string, limit = 20) {
    const q = (search || '').trim();
    return this.prisma.misaAccountObject.findMany({
      where: {
        misaCompany: MISA_1,
        isEmployee: false,
        inactive: false,
        ...(q
          ? {
              OR: [
                { accountObjectCode: { contains: q, mode: 'insensitive' } },
                { accountObjectName: { contains: q, mode: 'insensitive' } },
                { companyTaxCode: { contains: q } },
              ],
            }
          : {}),
      },
      select: {
        accountObjectId: true,
        accountObjectCode: true,
        accountObjectName: true,
        companyTaxCode: true,
        address: true,
      },
      orderBy: { accountObjectName: 'asc' },
      take: Math.min(50, Math.max(1, limit)),
    });
  }

  async setCustomerAccountObject(
    customerId: number,
    accountObjectId: string | null,
  ) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
    });
    if (!customer) throw new NotFoundException('Không tìm thấy khách hàng');
    if (!accountObjectId) {
      await this.prisma.customer.update({
        where: { id: customerId },
        data: { misaAccountObjectId: null, misaAccountObjectCode: null },
      });
      return { success: true };
    }
    const obj = await this.prisma.misaAccountObject.findUnique({
      where: {
        misaCompany_accountObjectId: { misaCompany: MISA_1, accountObjectId },
      },
    });
    if (!obj) throw new NotFoundException('Không tìm thấy đối tượng MISA');
    await this.prisma.customer.update({
      where: { id: customerId },
      data: {
        misaAccountObjectId: obj.accountObjectId,
        misaAccountObjectCode: obj.accountObjectCode,
      },
    });
    return { success: true };
  }

  /** Tạo thử đối tượng MISA cho khách có MST (save_dictionary, kết quả về callback). */
  async createAccountObjectFromCustomer(customerId: number) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
    });
    if (!customer) throw new NotFoundException('Không tìm thấy khách hàng');
    const taxCode = (
      customer.taxCode ||
      customer.identificationNumber ||
      ''
    ).trim();
    if (!taxCode)
      throw new BadRequestException(
        'Khách chưa có mã số thuế, không tạo được trên MISA',
      );
    if (customer.misaAccountObjectId)
      throw new BadRequestException('Khách đã gắn đối tượng MISA');
    const existing = await this.prisma.misaAccountObject.findFirst({
      where: {
        misaCompany: MISA_1,
        OR: [{ companyTaxCode: taxCode }, { accountObjectCode: taxCode }],
      },
    });
    if (existing)
      throw new BadRequestException(
        `MISA đã có đối tượng ${existing.accountObjectCode} với MST/mã này, hãy chọn đối tượng đó`,
      );
    const accountObjectId = randomUUID();
    const isOrganization = /^\d{10}(-\d{3})?$/.test(taxCode);
    const result = await this.client.saveDictionary({
      dictionary_type: 1,
      State: 1,
      account_object_id: accountObjectId,
      account_object_code: taxCode,
      account_object_name: (customer.invoiceBuyerName || customer.name).trim(),
      address: customer.invoiceAddress || undefined,
      company_tax_code: taxCode,
      account_object_type: isOrganization ? 0 : 1,
      gender: 1,
      is_customer: true,
      is_vendor: false,
      is_employee: false,
      inactive: false,
      branch_id: this.client.branchId,
    });
    if (!result.success) return { success: false, message: result.message };
    await this.prisma.customer.update({
      where: { id: customerId },
      data: {
        misaAccountObjectId: accountObjectId,
        misaAccountObjectCode: taxCode,
      },
    });
    return {
      success: true,
      accountObjectId,
      message: 'Đã gửi yêu cầu tạo đối tượng sang Misa, kiểm tra trên AMIS',
    };
  }

  // ───────────────────────── Tài khoản ngân hàng ─────────────────────────

  async syncMisaBankAccounts() {
    const count = await this.dictionary.syncBankAccounts();
    await this.ensureBankMaps();
    return { success: true, count };
  }

  async listBankMaps() {
    // 1 lượt đọc dùng chung với ensureBankMaps; chỉ đọc lại khi vừa ghi.
    const [state, vpsg] = await Promise.all([
      this.ensureBankMaps(),
      vpsgAccountNumbers(this.prisma),
    ]);
    const { maps, posAccounts, misaBankAccounts, sepayCounts } = state;
    return {
      maps: maps
        .slice()
        .sort((x, y) => x.id - y.id)
        .map((m) => {
          const linked = posAccounts.filter(
            (p) => p.misaBankAccountMapId === m.id,
          );
          return {
            ...m,
            sepayCount: sepayCounts.get(m.accountNumber) ?? 0,
            isVpsg:
              vpsg.includes(m.accountNumber) ||
              linked.some((p) => p.vpsgCashFund),
            configured: Boolean(m.misaBankAccountId && m.debitAccount),
            posAccounts: linked,
          };
        }),
      posAccounts,
      misaBankAccounts,
    };
  }

  async updateBankMap(
    id: number,
    body: { misaBankAccountId?: string | null; debitAccount?: string | null },
    userId?: number,
  ) {
    const map = await this.prisma.misaBankAccountMap.findUnique({
      where: { id },
    });
    if (!map) throw new NotFoundException('Không tìm thấy cấu hình tài khoản');
    if (body.misaBankAccountId) {
      const exists = await this.prisma.misaBankAccount.findUnique({
        where: { bankAccountId: body.misaBankAccountId },
      });
      if (!exists)
        throw new BadRequestException('Không tìm thấy tài khoản MISA');
    }
    const debit = body.debitAccount?.trim();
    if (debit && !/^\d{3,20}$/.test(debit))
      throw new BadRequestException('TK Nợ chỉ gồm chữ số (vd 11217)');
    return this.prisma.misaBankAccountMap.update({
      where: { id },
      data: {
        ...(body.misaBankAccountId !== undefined
          ? { misaBankAccountId: body.misaBankAccountId || null }
          : {}),
        ...(body.debitAccount !== undefined
          ? { debitAccount: debit || null }
          : {}),
        updatedById: userId ?? null,
      },
    });
  }

  async linkPosBankAccount(bankAccountId: number, mapId: number | null) {
    if (mapId != null) {
      const map = await this.prisma.misaBankAccountMap.findUnique({
        where: { id: mapId },
      });
      if (!map)
        throw new NotFoundException('Không tìm thấy cấu hình tài khoản');
    }
    await this.prisma.bankAccount.update({
      where: { id: bankAccountId },
      data: { misaBankAccountMapId: mapId },
    });
    return { success: true };
  }

  /**
   * Bảo đảm mỗi số tài khoản thật (từ giao dịch Sepay và tài khoản POS) có 1 dòng
   * cấu hình; nối tài khoản POS (kể cả tài khoản ảo) vào số thật; gợi ý tài khoản
   * MISA trùng số. Chạy lại an toàn.
   */
  async ensureBankMaps() {
    const readAll = () =>
      Promise.all([
        this.prisma.misaBankAccountMap.findMany(),
        this.prisma.bankAccount.findMany({
          select: {
            id: true,
            accountNumber: true,
            bankName: true,
            bankCode: true,
            accountHolder: true,
            vpsgCashFund: true,
            misaBankAccountMapId: true,
          },
          orderBy: { id: 'asc' },
        }),
        this.prisma.misaBankAccount.findMany({
          where: { inactive: false },
          orderBy: { bankAccountNumber: 'asc' },
        }),
      ]);
    const [pairs, [maps, posAccounts, misaBankAccounts]] = await Promise.all([
      this.prisma.sepayTransaction.groupBy({
        by: ['accountNumber', 'subAccount', 'bankBrandName'],
        where: { amountIn: { gt: 0 }, accountNumber: { not: null } },
        _count: { _all: true },
      }),
      readAll(),
    ]);
    const sepayCounts = new Map<string, number>();
    for (const p of pairs) {
      if (!p.accountNumber) continue;
      sepayCounts.set(
        p.accountNumber,
        (sepayCounts.get(p.accountNumber) ?? 0) + p._count._all,
      );
    }
    let wrote = false;
    const mapByNumber = new Map(maps.map((m) => [m.accountNumber, m]));
    const createMap = async (
      accountNumber: string,
      bankName: string | null,
    ) => {
      const existing = mapByNumber.get(accountNumber);
      if (existing) return existing;
      const created = await this.prisma.misaBankAccountMap.upsert({
        where: { accountNumber },
        create: { accountNumber, bankName },
        update: {},
      });
      wrote = true;
      mapByNumber.set(accountNumber, created);
      return created;
    };
    const realBySub = new Map<
      string,
      { accountNumber: string; bankName: string | null }
    >();
    for (const p of pairs) {
      if (!p.accountNumber) continue;
      await createMap(p.accountNumber, p.bankBrandName ?? null);
      if (p.subAccount)
        realBySub.set(p.subAccount, {
          accountNumber: p.accountNumber,
          bankName: p.bankBrandName ?? null,
        });
    }
    for (const acc of posAccounts) {
      if (acc.misaBankAccountMapId) continue;
      const number = acc.accountNumber.trim();
      const real = realBySub.get(number);
      const map = real
        ? await createMap(real.accountNumber, real.bankName)
        : await createMap(number, acc.bankCode || acc.bankName);
      await this.prisma.bankAccount.update({
        where: { id: acc.id },
        data: { misaBankAccountMapId: map.id },
      });
      wrote = true;
    }
    for (const map of mapByNumber.values()) {
      if (map.misaBankAccountId) continue;
      const same = misaBankAccounts.filter(
        (a) => a.bankAccountNumber.trim() === map.accountNumber,
      );
      if (same.length === 1) {
        await this.prisma.misaBankAccountMap.update({
          where: { id: map.id },
          data: { misaBankAccountId: same[0].bankAccountId },
        });
        wrote = true;
      }
    }
    if (!wrote) return { maps, posAccounts, misaBankAccounts, sepayCounts };
    const [maps2, posAccounts2, misaBankAccounts2] = await readAll();
    return {
      maps: maps2,
      posAccounts: posAccounts2,
      misaBankAccounts: misaBankAccounts2,
      sepayCounts,
    };
  }

  // ───────────────────────── Dựng danh sách ─────────────────────────

  private async getRowOrThrow(key: string): Promise<ReceiptRow> {
    const parsed = this.parseKeyOrThrow(key);
    const rows = await this.collectRows({}, parsed);
    const row = rows.find((r) => r.key === key);
    if (!row) throw new NotFoundException('Dòng không còn hợp lệ để đẩy Misa');
    if (row.invalid)
      throw new BadRequestException(
        'Dòng không còn hợp lệ (phiếu huỷ / giao dịch chưa hoàn thành)',
      );
    return row;
  }

  private parseKeyOrThrow(key: string) {
    const parsed = parseReceiptKey(key);
    if (!parsed) throw new BadRequestException(`Khoá không hợp lệ: ${key}`);
    return parsed;
  }

  private syncWhere(
    sourceType: ReceiptSourceType,
    id: number,
  ): Prisma.MisaReceiptSyncWhereUniqueInput {
    return sourceType === 'SEPAY'
      ? { sepayTransactionId: id }
      : { cashFlowId: id };
  }

  /** Hợp 2 nguồn thành danh sách dòng (chưa phân trang). `only` = chỉ 1 dòng. */
  async collectRows(
    query: ReceiptListQuery,
    only?: { sourceType: ReceiptSourceType; id: number },
  ): Promise<ReceiptRow[]> {
    const wantSepay = !only
      ? query.source !== 'CASH_FLOW'
      : only.sourceType === 'SEPAY';
    const wantCash = !only
      ? query.source !== 'SEPAY'
      : only.sourceType === 'CASH_FLOW';
    const [sepayDrafts, cashDrafts] = await Promise.all([
      wantSepay ? this.collectSepayDrafts(query, only?.id) : [],
      wantCash ? this.collectCashFlowDrafts(query, only?.id) : [],
    ]);
    const drafts = [...sepayDrafts, ...cashDrafts];
    const rows = await this.finalizeRows(drafts);
    const invalidRows = await this.collectInvalidRows(
      new Set(rows.map((r) => r.key)),
      only,
    );
    return [...rows, ...invalidRows].sort((a, b) =>
      b.date.localeCompare(a.date),
    );
  }

  private dateRange(query: ReceiptListQuery) {
    const from =
      query.from && query.from > RECEIPT_CUTOFF_DATE
        ? query.from
        : RECEIPT_CUTOFF_DATE;
    const to = query.to || null;
    return { from, to };
  }

  private async collectSepayDrafts(
    query: ReceiptListQuery,
    onlyId?: number,
  ): Promise<DraftRow[]> {
    const { from, to } = this.dateRange(query);
    const vpsg = await vpsgAccountNumbers(this.prisma);
    const txs = await this.prisma.sepayTransaction.findMany({
      where: {
        ...(onlyId ? { id: onlyId } : {}),
        amountIn: { gte: RECEIPT_MIN_AMOUNT },
        hiddenAt: null,
        transactionDate: {
          gte: new Date(`${from}T00:00:00Z`),
          ...(to
            ? { lt: new Date(new Date(`${to}T00:00:00Z`).getTime() + 86400000) }
            : {}),
        },
        ...(query.accountNumber?.length && !onlyId
          ? { accountNumber: { in: query.accountNumber } }
          : {}),
        AND: [nonVpsgAccountClause(vpsg)],
      },
      orderBy: { transactionDate: 'desc' },
    });
    if (txs.length === 0) return [];
    const matchMap = await this.sepayMatch.buildMatchInfo(
      txs.map((t) => ({ id: t.id, sepayId: t.sepayId })),
    );
    const completed = txs.filter(
      (t) => matchMap.get(t.sepayId)?.status === 'completed',
    );
    if (completed.length === 0) return [];

    // Mã tham chiếu trùng giữa các giao dịch → số chứng từ dự phòng.
    const refs = [
      ...new Set(
        completed.map((t) => t.referenceNumber).filter((r): r is string => !!r),
      ),
    ];
    const refCounts = refs.length
      ? await this.prisma.sepayTransaction.groupBy({
          by: ['referenceNumber'],
          where: { referenceNumber: { in: refs }, amountIn: { gt: 0 } },
          _count: { _all: true },
        })
      : [];
    const dupRefs = new Set(
      refCounts.filter((r) => r._count._all > 1).map((r) => r.referenceNumber),
    );

    // Phiếu thu của giao dịch webhook (chỉ để hiển thị).
    const sepayIds = completed.map((t) => t.sepayId);
    const [invPays, refCashFlows] = await Promise.all([
      this.prisma.invoicePayment.findMany({
        where: {
          sepayTransactionId: { in: sepayIds },
          status: { not: 2 },
          cashFlowId: { not: null },
        },
        select: {
          sepayTransactionId: true,
          cashFlow: { select: { id: true, code: true, status: true } },
        },
      }),
      refs.length
        ? this.prisma.cashFlow.findMany({
            where: {
              sepayReferenceCode: { in: refs },
              status: { not: 2 },
              isReceipt: true,
            },
            select: { id: true, code: true, sepayReferenceCode: true },
          })
        : Promise.resolve(
            [] as {
              id: number;
              code: string;
              sepayReferenceCode: string | null;
            }[],
          ),
    ]);

    const drafts: DraftRow[] = [];
    for (const tx of completed) {
      const match = matchMap.get(tx.sepayId)!;
      const amount = round2(Number(tx.amountIn));
      const parts: DraftRow['parts'] = [];
      const cashFlows: { id: number; code: string }[] = [];
      if (match.completedSource === 'webhook') {
        const cf =
          invPays.find((p) => p.sepayTransactionId === tx.sepayId)?.cashFlow ??
          refCashFlows.find(
            (c) => c.sepayReferenceCode === tx.referenceNumber,
          ) ??
          null;
        if (cf) cashFlows.push({ id: cf.id, code: cf.code });
        parts.push({
          customerId: match.customers[0]?.id ?? null,
          amount,
          cashFlowCodes: cf ? [cf.code] : [],
        });
      } else {
        for (const c of match.customers) {
          if (!c.cashFlow) continue;
          cashFlows.push(c.cashFlow);
          parts.push({
            customerId: c.id,
            amount: round2(c.amount ?? 0),
            cashFlowCodes: [c.cashFlow.code],
          });
        }
      }
      const extraBlocks: string[] = [];
      const sum = round2(parts.reduce((s, p) => s + p.amount, 0));
      if (sum !== amount)
        extraBlocks.push(
          `Tổng phiếu thu ${sum} lệch số tiền giao dịch ${amount}`,
        );
      if (parts.length === 0)
        extraBlocks.push('Không tìm thấy phiếu thu của giao dịch');
      drafts.push({
        sourceType: 'SEPAY',
        sourceId: tx.id,
        date: tx.transactionDate ? formatNaiveVn(tx.transactionDate) : '',
        refno: sepayRefno(
          tx.referenceNumber,
          tx.sepayId,
          dupRefs.has(tx.referenceNumber),
        ),
        content: tx.transactionContent,
        bank: {
          accountNumber: tx.accountNumber,
          bankName: tx.bankBrandName,
          subAccount: tx.subAccount,
        },
        posBankAccountId: null,
        cashFlows,
        parts,
        amount,
        extraBlocks,
      });
    }
    return drafts;
  }

  private async collectCashFlowDrafts(
    query: ReceiptListQuery,
    onlyId?: number,
  ): Promise<DraftRow[]> {
    const { from, to } = this.dateRange(query);
    const vpsgBankIds = (
      await this.prisma.bankAccount.findMany({
        where: { vpsgCashFund: true },
        select: { id: true },
      })
    ).map((b) => b.id);
    const cashFlows = await this.prisma.cashFlow.findMany({
      where: {
        ...(onlyId ? { id: onlyId } : {}),
        isReceipt: true,
        method: 'transfer',
        status: { not: 2 },
        partnerType: 'C',
        partnerId: { not: null },
        OR: [{ currency: 'VND' }, { currency: null }],
        amount: { gte: RECEIPT_MIN_AMOUNT },
        transDate: {
          gte: new Date(`${from}T00:00:00+07:00`),
          ...(to
            ? {
                lt: new Date(
                  new Date(`${to}T00:00:00+07:00`).getTime() + 86400000,
                ),
              }
            : {}),
        },
        NOT: [{ code: { startsWith: 'TTTU' } }],
        AND: [
          { OR: [{ sepayReferenceCode: null }, { sepayReferenceCode: '' }] },
          ...(vpsgBankIds.length
            ? [
                {
                  OR: [
                    { accountId: null },
                    { accountId: { notIn: vpsgBankIds } },
                  ],
                },
              ]
            : []),
        ],
      },
      select: {
        id: true,
        code: true,
        amount: true,
        transDate: true,
        accountId: true,
        partnerId: true,
        description: true,
        account: {
          select: {
            accountNumber: true,
            bankCode: true,
            bankName: true,
            misaBankAccountMapId: true,
          },
        },
      },
      orderBy: { transDate: 'desc' },
    });
    if (cashFlows.length === 0) return [];
    const ids = cashFlows.map((c) => c.id);
    const [allocated, invoiceSepay] = await Promise.all([
      this.prisma.sepayAllocation.findMany({
        where: { cashFlowId: { in: ids } },
        select: { cashFlowId: true },
      }),
      this.prisma.invoicePayment.findMany({
        where: { cashFlowId: { in: ids }, sepayTransactionId: { not: null } },
        select: { cashFlowId: true },
      }),
    ]);
    const linked = new Set(
      [...allocated, ...invoiceSepay].map((r) => r.cashFlowId),
    );
    const maps = await this.prisma.misaBankAccountMap.findMany();
    const mapById = new Map(maps.map((m) => [m.id, m]));

    const drafts: DraftRow[] = [];
    for (const cf of cashFlows) {
      if (linked.has(cf.id)) continue;
      const map = cf.account?.misaBankAccountMapId
        ? mapById.get(cf.account.misaBankAccountMapId)
        : undefined;
      const realNumber =
        map?.accountNumber ?? cf.account?.accountNumber ?? null;
      if (
        query.accountNumber?.length &&
        !onlyId &&
        !query.accountNumber.includes(realNumber ?? '')
      )
        continue;
      const amount = round2(Number(cf.amount));
      drafts.push({
        sourceType: 'CASH_FLOW',
        sourceId: cf.id,
        date: formatUtcAsVn(cf.transDate),
        refno: shortenRefno(cf.code),
        content: cf.description,
        bank: {
          accountNumber: realNumber,
          bankName:
            map?.bankName ??
            cf.account?.bankCode ??
            cf.account?.bankName ??
            null,
          subAccount:
            cf.account && realNumber && cf.account.accountNumber !== realNumber
              ? cf.account.accountNumber
              : null,
        },
        posBankAccountId: cf.accountId,
        cashFlows: [{ id: cf.id, code: cf.code }],
        parts: [{ customerId: cf.partnerId, amount, cashFlowCodes: [cf.code] }],
        amount,
        extraBlocks: cf.accountId
          ? []
          : ['Phiếu chuyển khoản thiếu tài khoản ngân hàng'],
      });
    }
    await this.flagPossibleSepayDuplicates(drafts);
    return drafts;
  }

  /** Phiếu tay chuyển khoản có giao dịch SePay chưa hoàn thành cùng TK, cùng tiền, lệch ≤ 3 ngày. */
  private async flagPossibleSepayDuplicates(drafts: DraftRow[]) {
    const candidates = drafts.filter((d) => d.bank.accountNumber);
    if (candidates.length === 0) return;
    const amounts = [...new Set(candidates.map((d) => d.amount))];
    const dates = candidates.map((d) =>
      new Date(d.date.replace(' ', 'T') + 'Z').getTime(),
    );
    const minDate = new Date(Math.min(...dates) - 3 * 86400000);
    const maxDate = new Date(Math.max(...dates) + 3 * 86400000);
    const txs = await this.prisma.sepayTransaction.findMany({
      where: {
        amountIn: { in: amounts },
        transactionDate: { gte: minDate, lte: maxDate },
        hiddenAt: null,
      },
      select: {
        id: true,
        sepayId: true,
        amountIn: true,
        transactionDate: true,
        accountNumber: true,
        subAccount: true,
      },
    });
    if (txs.length === 0) return;
    const match = await this.sepayMatch.buildMatchInfo(
      txs.map((t) => ({ id: t.id, sepayId: t.sepayId })),
    );
    const open = txs.filter(
      (t) => match.get(t.sepayId)?.status !== 'completed',
    );
    for (const d of candidates) {
      const dTime = new Date(d.date.replace(' ', 'T') + 'Z').getTime();
      const hit = open.find(
        (t) =>
          round2(Number(t.amountIn)) === d.amount &&
          t.transactionDate &&
          Math.abs(t.transactionDate.getTime() - dTime) <= 3 * 86400000 &&
          (t.accountNumber === d.bank.accountNumber ||
            (d.bank.subAccount != null && t.subAccount === d.bank.subAccount)),
      );
      if (hit) d.extraBlocks.push(`DUPLICATE:${hit.id}`);
    }
  }

  private async finalizeRows(drafts: DraftRow[]): Promise<ReceiptRow[]> {
    if (drafts.length === 0) return [];
    const customerIds = [
      ...new Set(
        drafts
          .flatMap((d) => d.parts.map((p) => p.customerId))
          .filter((v): v is number => v != null),
      ),
    ];
    const [customers, maps, syncs] = await Promise.all([
      this.prisma.customer.findMany({
        where: { id: { in: customerIds } },
        select: {
          id: true,
          code: true,
          name: true,
          taxCode: true,
          identificationNumber: true,
          invoiceBuyerName: true,
          misaAccountObjectId: true,
          misaAccountObjectCode: true,
        },
      }),
      this.prisma.misaBankAccountMap.findMany(),
      this.prisma.misaReceiptSync.findMany({
        where: {
          OR: [
            {
              sepayTransactionId: {
                in: drafts
                  .filter((d) => d.sourceType === 'SEPAY')
                  .map((d) => d.sourceId),
              },
            },
            {
              cashFlowId: {
                in: drafts
                  .filter((d) => d.sourceType === 'CASH_FLOW')
                  .map((d) => d.sourceId),
              },
            },
          ],
        },
      }),
    ]);
    const customerMap = new Map(customers.map((c) => [c.id, c]));
    const resolved = await this.resolveMisaObjects(customers);
    const mapByNumber = new Map(maps.map((m) => [m.accountNumber, m]));
    const syncByKey = new Map(
      syncs.map((s) => [
        receiptKey(
          s.sourceType as ReceiptSourceType,
          (s.sepayTransactionId ?? s.cashFlowId)!,
        ),
        s,
      ]),
    );

    return drafts.map((d) => {
      const key = receiptKey(d.sourceType, d.sourceId);
      const sync = syncByKey.get(key);
      const bankConfig: BankConfig | null = d.bank.accountNumber
        ? (mapByNumber.get(d.bank.accountNumber) ?? null)
        : null;
      const customerViews = new Map<number, ReceiptCustomerView>();
      const partsWithMisa = d.parts.map((p) => {
        const misa =
          p.customerId != null ? (resolved.get(p.customerId) ?? null) : null;
        if (p.customerId != null) {
          const c = customerMap.get(p.customerId);
          const view = customerViews.get(p.customerId) ?? {
            id: p.customerId,
            code: c?.code ?? null,
            name: c?.name ?? '',
            amount: 0,
            cashFlowCodes: [],
            misa,
            hasTaxCode: Boolean(
              (c?.taxCode || c?.identificationNumber || '').trim(),
            ),
          };
          view.amount = round2(view.amount + p.amount);
          view.cashFlowCodes.push(...p.cashFlowCodes);
          customerViews.set(p.customerId, view);
        }
        const pos =
          p.customerId != null ? customerMap.get(p.customerId) : undefined;
        return {
          customerId: p.customerId,
          amount: p.amount,
          misa,
          posCode: pos?.code ?? null,
          posName: pos?.name ?? null,
        };
      });
      const lines = groupLinesByMisaObject(partsWithMisa);
      const memo = buildReceiptMemo(lines);
      const blockReasons: string[] = [];
      const warnings: string[] = [];
      let duplicateBlocked = false;
      for (const b of d.extraBlocks) {
        if (b.startsWith('DUPLICATE:')) {
          if (!sync?.unblockedAt) {
            duplicateBlocked = true;
            blockReasons.push(
              `Có thể trùng giao dịch SePay chưa xử lý (#${b.slice(10)})`,
            );
          }
        } else blockReasons.push(b);
      }
      if (
        !duplicateBlocked &&
        d.extraBlocks.some((b) => b.startsWith('DUPLICATE:'))
      )
        warnings.push('Đã bỏ chặn trùng SePay');
      if (
        d.bank.accountNumber &&
        (!bankConfig?.misaBankAccountId || !bankConfig?.debitAccount)
      )
        blockReasons.push('Tài khoản ngân hàng chưa cấu hình MISA');
      if (lines.some((l) => !l.accountObjectId))
        warnings.push('Chưa ghép khách MISA');
      const payloadHash = receiptPayloadHash({
        refno: d.refno,
        date: d.date,
        accountNumber: d.bank.accountNumber,
        debitAccount: bankConfig?.debitAccount ?? null,
        lines,
      });
      const status: ReceiptSyncStatus =
        (sync?.status as ReceiptSyncStatus | null) ?? 'NOT_PUSHED';
      const changedAfterPush =
        (status === 'PENDING' || status === 'SYNCED') &&
        !!sync?.payloadHash &&
        sync.payloadHash !== payloadHash;
      return {
        key,
        sourceType: d.sourceType,
        sourceId: d.sourceId,
        date: d.date,
        refno: d.refno,
        content: d.content,
        bank: d.bank,
        cashFlows: d.cashFlows,
        customers: [...customerViews.values()],
        lines,
        amount: d.amount,
        memo,
        debitAccount: bankConfig?.debitAccount ?? null,
        misaBankAccountId: bankConfig?.misaBankAccountId ?? null,
        blockReasons,
        warnings,
        sync: this.syncView(sync),
        changedAfterPush,
        invalid: false,
        payloadHash,
      } satisfies ReceiptRow;
    });
  }

  /** Đã đẩy (PENDING/SYNCED) nhưng nguồn không còn hợp lệ → hiện để xoá trên MISA. */
  private async collectInvalidRows(
    validKeys: Set<string>,
    only?: { sourceType: ReceiptSourceType; id: number },
  ): Promise<ReceiptRow[]> {
    const syncs = await this.prisma.misaReceiptSync.findMany({
      where: {
        status: { in: ['PENDING', 'SYNCED'] },
        misaOrgRefId: { not: null },
        ...(only ? this.syncWhere(only.sourceType, only.id) : {}),
      },
    });
    const stale = syncs.filter(
      (s) =>
        !validKeys.has(
          receiptKey(
            s.sourceType as ReceiptSourceType,
            (s.sepayTransactionId ?? s.cashFlowId)!,
          ),
        ),
    );
    if (stale.length === 0) return [];
    const [txs, cfs] = await Promise.all([
      this.prisma.sepayTransaction.findMany({
        where: {
          id: {
            in: stale
              .map((s) => s.sepayTransactionId)
              .filter((v): v is number => v != null),
          },
        },
      }),
      this.prisma.cashFlow.findMany({
        where: {
          id: {
            in: stale
              .map((s) => s.cashFlowId)
              .filter((v): v is number => v != null),
          },
        },
        select: {
          id: true,
          code: true,
          amount: true,
          transDate: true,
          description: true,
          partnerName: true,
        },
      }),
    ]);
    return stale.map((s) => {
      const sourceType = s.sourceType as ReceiptSourceType;
      const id = (s.sepayTransactionId ?? s.cashFlowId)!;
      const tx =
        sourceType === 'SEPAY' ? txs.find((t) => t.id === id) : undefined;
      const cf =
        sourceType === 'CASH_FLOW' ? cfs.find((c) => c.id === id) : undefined;
      return {
        key: receiptKey(sourceType, id),
        sourceType,
        sourceId: id,
        date: tx?.transactionDate
          ? formatNaiveVn(tx.transactionDate)
          : cf
            ? formatUtcAsVn(cf.transDate)
            : '',
        refno: s.misaRefno ?? '',
        content: tx?.transactionContent ?? cf?.description ?? null,
        bank: {
          accountNumber: tx?.accountNumber ?? null,
          bankName: tx?.bankBrandName ?? null,
          subAccount: tx?.subAccount ?? null,
        },
        cashFlows: cf ? [{ id: cf.id, code: cf.code }] : [],
        customers: [],
        lines: [],
        amount: round2(Number(tx?.amountIn ?? cf?.amount ?? 0)),
        memo: '',
        debitAccount: null,
        misaBankAccountId: null,
        blockReasons: [
          'Không còn hợp lệ (phiếu huỷ / giao dịch chưa hoàn thành / đã gắn SePay)',
        ],
        warnings: [],
        sync: this.syncView(s),
        changedAfterPush: false,
        invalid: true,
        payloadHash: '',
      };
    });
  }

  private syncView(
    sync?: {
      status: string | null;
      misaOrgRefId: string | null;
      misaRefno: string | null;
      syncedAt: Date | null;
      callbackReceivedAt: Date | null;
      errorMessage: string | null;
      note: string | null;
      unblockedAt: Date | null;
      syncRetries: number;
    } | null,
  ): ReceiptRow['sync'] {
    return {
      status: (sync?.status as ReceiptSyncStatus | null) ?? 'NOT_PUSHED',
      orgRefId: sync?.misaOrgRefId ?? null,
      refno: sync?.misaRefno ?? null,
      syncedAt: sync?.syncedAt ?? null,
      callbackReceivedAt: sync?.callbackReceivedAt ?? null,
      errorMessage: sync?.errorMessage ?? null,
      note: sync?.note ?? null,
      unblockedAt: sync?.unblockedAt ?? null,
      retries: sync?.syncRetries ?? 0,
    };
  }

  /** Ghép khách POS → đối tượng MISA: đã lưu → MST (đúng 1) → tên xuất HĐ (đúng 1). */
  async resolveMisaObjects(
    customers: CustomerLite[],
  ): Promise<Map<number, ReceiptCustomerView['misa']>> {
    const result = new Map<number, ReceiptCustomerView['misa']>();
    if (customers.length === 0) return result;
    const savedIds = customers
      .map((c) => c.misaAccountObjectId)
      .filter((v): v is string => !!v);
    const taxCodes = [
      ...new Set(
        customers
          .map((c) => (c.taxCode || c.identificationNumber || '').trim())
          .filter(Boolean),
      ),
    ];
    const names = [
      ...new Set(
        customers.map((c) => normalizeName(c.invoiceBuyerName)).filter(Boolean),
      ),
    ];
    const select = {
      accountObjectId: true,
      accountObjectCode: true,
      accountObjectName: true,
      address: true,
      companyTaxCode: true,
    } as const;
    type ObjRow = {
      accountObjectId: string;
      accountObjectCode: string;
      accountObjectName: string;
      address: string | null;
      companyTaxCode: string | null;
    };
    type NameRow = Omit<ObjRow, 'companyTaxCode'> & { norm: string };
    const [savedObjs, taxObjs, nameObjs] = await Promise.all([
      savedIds.length
        ? this.prisma.misaAccountObject.findMany({
            where: { misaCompany: MISA_1, accountObjectId: { in: savedIds } },
            select,
          })
        : Promise.resolve([] as ObjRow[]),
      taxCodes.length
        ? this.prisma.misaAccountObject.findMany({
            where: {
              misaCompany: MISA_1,
              companyTaxCode: { in: taxCodes },
              isEmployee: false,
              inactive: false,
            },
            select,
          })
        : Promise.resolve([] as ObjRow[]),
      names.length
        ? this.prisma.$queryRaw<NameRow[]>(Prisma.sql`
            SELECT "accountObjectId", "accountObjectCode", "accountObjectName", address,
                   lower(regexp_replace(btrim("accountObjectName"), '\\s+', ' ', 'g')) AS norm
            FROM misa_account_objects
            WHERE "misaCompany" = ${MISA_1}
              AND "isEmployee" = false AND inactive = false
              AND lower(regexp_replace(btrim("accountObjectName"), '\\s+', ' ', 'g')) IN (${Prisma.join(names)})`)
        : Promise.resolve([] as NameRow[]),
    ]);
    const toObj = (o: {
      accountObjectId: string;
      accountObjectCode: string;
      accountObjectName: string | null;
      address: string | null;
    }) => ({
      accountObjectId: o.accountObjectId,
      accountObjectCode: o.accountObjectCode,
      accountObjectName: o.accountObjectName,
      address: o.address,
    });
    for (const c of customers) {
      if (c.misaAccountObjectId) {
        const saved = savedObjs.find(
          (o) => o.accountObjectId === c.misaAccountObjectId,
        );
        result.set(c.id, {
          ...(saved
            ? toObj(saved)
            : {
                accountObjectId: c.misaAccountObjectId,
                accountObjectCode: c.misaAccountObjectCode || '',
                accountObjectName: null,
                address: null,
              }),
          matchedBy: 'saved',
        });
        continue;
      }
      const tax = (c.taxCode || c.identificationNumber || '').trim();
      const byTax = tax ? taxObjs.filter((o) => o.companyTaxCode === tax) : [];
      if (byTax.length === 1) {
        result.set(c.id, { ...toObj(byTax[0]), matchedBy: 'tax_code' });
        continue;
      }
      const norm = normalizeName(c.invoiceBuyerName);
      const byName = norm ? nameObjs.filter((o) => o.norm === norm) : [];
      if (byName.length === 1) {
        result.set(c.id, { ...toObj(byName[0]), matchedBy: 'invoice_name' });
        continue;
      }
      result.set(c.id, null);
    }
    return result;
  }

  private toVoucher(row: ReceiptRow, orgRefId: string) {
    const header = pickHeaderLine(row.lines);
    const headerCustomer = header
      ? row.customers.find(
          (c) => c.misa?.accountObjectId === header.accountObjectId,
        )
      : undefined;
    return buildDepositVoucher({
      orgRefId,
      refno: row.refno,
      date: row.date,
      branchId: this.client.branchId,
      amount: row.amount,
      lines: row.lines,
      headerAddress: headerCustomer?.misa?.address ?? null,
      bankAccount: {
        misaBankAccountId: row.misaBankAccountId || '',
        accountNumber: row.bank.accountNumber || '',
        bankName: row.bank.bankName,
      },
      debitAccount: row.debitAccount || '',
    });
  }

  // ───────────────────────── Lọc / tổng ─────────────────────────

  private isPushable(row: ReceiptRow, force: boolean) {
    if (row.invalid || row.blockReasons.length > 0) return false;
    if (row.sync.status === 'SKIP') return false;
    if (
      !force &&
      (row.sync.status === 'PENDING' || row.sync.status === 'SYNCED')
    )
      return false;
    return true;
  }

  applyFilters(rows: ReceiptRow[], query: ReceiptListQuery): ReceiptRow[] {
    const statuses = query.status?.length ? new Set(query.status) : null;
    const search = normalizeName(query.search);
    return rows.filter((r) => {
      if (query.source && r.sourceType !== query.source) return false;
      if (
        query.accountNumber?.length &&
        !query.accountNumber.includes(r.bank.accountNumber ?? '')
      )
        return false;
      if (statuses && !statuses.has(r.sync.status)) return false;
      if (query.from && r.date.slice(0, 10) < query.from) return false;
      if (query.to && r.date.slice(0, 10) > query.to) return false;
      switch (query.issue) {
        case 'unmatched':
          if (!r.warnings.includes('Chưa ghép khách MISA')) return false;
          break;
        case 'duplicate':
          if (!r.blockReasons.some((b) => b.startsWith('Có thể trùng')))
            return false;
          break;
        case 'unconfigured':
          if (
            !r.blockReasons.includes('Tài khoản ngân hàng chưa cấu hình MISA')
          )
            return false;
          break;
        case 'changed':
          if (!r.changedAfterPush) return false;
          break;
        case 'invalid':
          if (!r.invalid) return false;
          break;
        case 'blocked':
          if (r.blockReasons.length === 0) return false;
          break;
      }
      if (search) {
        const hay = normalizeName(
          [
            r.refno,
            r.content,
            ...r.cashFlows.map((c) => c.code),
            ...r.customers.flatMap((c) => [
              c.name,
              c.code,
              c.misa?.accountObjectCode,
              c.misa?.accountObjectName,
            ]),
          ]
            .filter(Boolean)
            .join(' '),
        );
        if (!hay.includes(search)) return false;
      }
      return true;
    });
  }

  private summarize(rows: ReceiptRow[]) {
    const byStatus: Record<ReceiptSyncStatus, number> = {
      NOT_PUSHED: 0,
      PENDING: 0,
      SYNCED: 0,
      FAILED: 0,
      SKIP: 0,
    };
    let sepay = 0;
    let cashFlow = 0;
    let blocked = 0;
    let unmatched = 0;
    let changed = 0;
    let invalid = 0;
    let totalAmount = 0;
    for (const r of rows) {
      byStatus[r.sync.status]++;
      if (r.sourceType === 'SEPAY') sepay++;
      else cashFlow++;
      if (r.blockReasons.length) blocked++;
      if (r.warnings.includes('Chưa ghép khách MISA')) unmatched++;
      if (r.changedAfterPush) changed++;
      if (r.invalid) invalid++;
      totalAmount += r.amount;
    }
    return {
      byStatus,
      sepay,
      cashFlow,
      blocked,
      unmatched,
      changed,
      invalid,
      totalAmount: round2(totalAmount),
    };
  }
}

export interface MisaCallbackItem {
  org_refid?: string;
  success?: boolean;
  error_code?: string | null;
  error_message?: string | null;
  voucher_type?: number;
}

/** `Data` của get_call_back_detail_error: chuỗi JSON hoặc mảng; chấp nhận cả `{ data: [...] }`. */
export function parseCallbackItems(data: unknown): MisaCallbackItem[] {
  let value: unknown = data;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (Array.isArray(value)) {
    return value.flatMap((v) => {
      if (v && typeof v === 'object' && typeof (v as any).data === 'string') {
        return parseCallbackItems((v as any).data);
      }
      return [v as MisaCallbackItem];
    });
  }
  if (
    value &&
    typeof value === 'object' &&
    Array.isArray((value as any).data)
  ) {
    return parseCallbackItems((value as any).data);
  }
  return [];
}
