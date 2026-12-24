import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Logger,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MISA_1 } from '../misa-sync/misa-company';
import { searchCustomerIds } from '../common/customer-search.util';
import { compareByLastPayment } from './debt-tracking-sort.util';
import { Prisma } from '@prisma/client';
import {
  DebtTrackingQueryDto,
  UpsertDebtPolicyDto,
  UpdateDebtNoteDto,
  CreateCollectionAttemptDto,
  EditCollectionAttemptDto,
} from './dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { LarkDebtNotificationService } from '../lark-sync/services/lark-debt-notification.service';
import { DebtTrackingCycleService } from './debt-tracking-cycle.service';
import {
  computeCustomerAging,
  evaluateFixedPaymentSchedule,
  evaluatePaymentFrequency,
  hasAnyDebtPolicy,
  type AgingInvoiceInput,
  type DebtPolicyInput,
} from './debt-aging.util';
import {
  evaluateAutoPaymentHistory,
  type AutoPaymentHistoryResult,
} from './payment-history.util';
import {
  DEBT_STATUS,
  DEBT_STATUS_WEIGHT,
  DEBT_TICKET_OPEN_STATUSES,
  DEBT_TICKET_TYPE,
  DEBT_TICKET_LINE_STATUS,
  INVOICE_STATUS_CANCELLED,
  MONEY_EPSILON,
} from './debt-tracking.constants';

/**
 * Số khách tối đa nạp vào bộ nhớ trong 1 lần tính.
 * Thực tế chỉ ~1.700 khách có dư nợ nên ngưỡng này rất thoáng; đặt ra để
 * phòng trường hợp dữ liệu phình bất thường, tránh treo tiến trình.
 */
const MAX_CUSTOMERS_SCAN = 5000;

/** Bản ghi chính sách công nợ đọc từ DB. */
export interface RawDebtPolicy {
  debtRuleType?: string | null;
  paymentScheduleType?: 'MONTHLY' | 'WEEKLY' | null;
  paymentScheduleDays?: unknown;
  hasCreditLimit: boolean;
  creditLimit: unknown;
  hasTermDays: boolean;
  termDays: number | null;
  paymentFrequency: number | null;
  debtForm: string | null;
  salePicId: number | null;
  accountantPicId: number | null;
  requireFullPaymentForInvoice?: boolean;
}

export interface LastPaymentInfo {
  id: number;
  code: string;
  amount: number;
  transDate: Date;
  method: string | null;
  description: string | null;
}

export interface OpenTicketInfo {
  ticketId: number;
  ticketCode: string;
  ticketStatus: string;
  lineId: number;
  assigneeId: number;
  assignee: { id: number; name: string } | null;
  minimumPayment: number | null;
  confirmedAmount: number | null;
  confirmedDate: Date | null;
  debtAtCreate: number;
  lineStatus: string;
  isPaid: boolean;
  ticketType: string;
  requiredPaymentAmount: number;
  note: string | null;
}

export interface CollectionAttemptView {
  id: number;
  role: 'ACCOUNTANT' | 'SALES';
  attemptDate: string;
  recordedAt: Date;
  recordedBy: { id: number; name: string };
  isActive: boolean;
  actionType: string;
  supersedesId: number | null;
}

@Injectable()
export class DebtTrackingService {
  private readonly logger = new Logger(DebtTrackingService.name);

  constructor(
    private prisma: PrismaService,
    private auditLogs: AuditLogsService,
    @Optional() private larkDebtNotification?: LarkDebtNotificationService,
    @Optional() private cycles?: DebtTrackingCycleService,
  ) {}

  // ================================================================
  // DANH SÁCH THEO DÕI CÔNG NỢ
  //
  // Thứ tự lấy dữ liệu bám đúng nghiệp vụ:
  //   1. Nợ hiện tại của khách    (customer.totalDebt — Formula A)
  //   2. Khoản thanh toán gần nhất (CashFlow thu)
  //   3. Rồi mới tới mốc báo đơn giao hàng để tính hạn
  // ================================================================
  async findAll(query: DebtTrackingQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;

    // ---- BƯỚC 1: nợ hiện tại + chính sách ----
    // Chỉ lấy khách CÓ chính sách công nợ (ít nhất một chiều bật) và ĐANG
    // có dư nợ. Khách tắt cả hai chiều = không công nợ ⇒ loại khỏi theo dõi.
    const policyWhere: Record<string, unknown> = { isActive: true };
    if (query.debtRuleType) policyWhere.debtRuleType = query.debtRuleType;

    if (query.hasCreditLimit !== undefined) {
      policyWhere.hasCreditLimit = query.hasCreditLimit;
    }
    if (query.hasTermDays !== undefined) {
      policyWhere.hasTermDays = query.hasTermDays;
    }
    if (
      query.debtRuleType === undefined &&
      query.hasCreditLimit === undefined &&
      query.hasTermDays === undefined
    ) {
      policyWhere.OR = [
        { debtRuleType: { not: 'NONE' } },
        { hasCreditLimit: true },
        { hasTermDays: true },
      ];
    }
    if (query.debtForm) policyWhere.debtForm = query.debtForm;
    const salePicIds = [
      ...(query.salePicIds ?? []),
      ...(query.salePicId ? [query.salePicId] : []),
    ];
    if (salePicIds.length) {
      policyWhere.salePicId = { in: [...new Set(salePicIds)] };
    }

    const customerWhere: Record<string, unknown> = {
      totalDebt: { gt: 0 },
      debtPolicy: { is: policyWhere },
    };

    if (query.branchId) customerWhere.branchId = query.branchId;

    if (query.search?.trim()) {
      const matchedIds = await searchCustomerIds(this.prisma, query.search);
      customerWhere.id = { in: matchedIds.length > 0 ? matchedIds : [-1] };
    }

    const customerGroupIds = [
      ...(query.customerGroupIds ?? []),
      ...(query.customerGroupId ? [query.customerGroupId] : []),
    ];
    if (customerGroupIds.length) {
      customerWhere.customerGroupDetails = {
        some: { customerGroupId: { in: [...new Set(customerGroupIds)] } },
      };
    }

    const accountantPics = [
      ...(query.accountantPics ?? []),
      ...(query.accountantPic ? [query.accountantPic] : []),
      ...(query.misaEmployeeCodes ?? []),
    ]
      .map((s) => String(s).trim())
      .filter(Boolean);

    if (accountantPics.length) {
      const uniquePics = [...new Set(accountantPics)];
      const matchingAccountObjects =
        await this.prisma.misaAccountObject.findMany({
          where: {
            misaCompany: MISA_1,
            isEmployee: true,
            OR: [
              { accountObjectCode: { in: uniquePics } },
              { accountObjectName: { in: uniquePics } },
            ],
          },
          select: { accountObjectCode: true, accountObjectName: true },
        });

      const allSearchTerms = new Set(uniquePics);
      for (const obj of matchingAccountObjects) {
        if (obj.accountObjectCode) allSearchTerms.add(obj.accountObjectCode);
        if (obj.accountObjectName) allSearchTerms.add(obj.accountObjectName);
      }

      const termsList = [...allSearchTerms];
      customerWhere.AND = [
        ...((customerWhere.AND as any[]) || []),
        {
          OR: [
            { misaEmployeeCode: { in: termsList } },
            { misaEmployeeName: { in: termsList } },
          ],
        },
      ];
    }

    const customers = await this.prisma.customer.findMany({
      where: customerWhere,
      take: MAX_CUSTOMERS_SCAN,
      select: {
        id: true,
        code: true,
        name: true,
        contactNumber: true,
        phone: true,
        misaEmployeeCode: true,
        misaEmployeeName: true,
        totalDebt: true,
        branchId: true,
        branch: { select: { id: true, name: true } },
        debtPolicy: true,
        debtNote: true,
      },
    });

    if (customers.length === 0) {
      return {
        data: [],
        pagination: { page, pageSize, total: 0, totalPages: 0 },
      };
    }

    const customerIds = customers.map((c) => c.id);

    // ---- BƯỚC 2: thanh toán (gần nhất + lịch sử trong tháng) ----
    const { lastPaymentMap, monthPaymentDates } =
      await this.getPaymentInfo(customerIds);

    // ---- BƯỚC 3: hóa đơn + mốc báo đơn giao hàng ----
    const invoiceMap = await this.getInvoicesForAging(customerIds);

    // ---- Phiếu thu hồi nợ đang mở ----
    const ticketMap = await this.getOpenTicketLines(customerIds);

    // ---- Lịch sử thanh toán tự tính 6 tháng ----
    const paymentHistoryMap = await this.getAutoPaymentHistories(customerIds);

    // ---- Người phụ trách ----
    const picMap = await this.getPicUsers(customers);
    const collectionAttemptMap =
      await this.getCollectionAttemptMap(customerIds);
    const cycleSummaryMap = this.cycles
      ? await this.cycles.getSummaries(customerIds)
      : new Map();

    // ---- Tính toán ----
    const now = new Date();
    let rows = customers.map((c) => {
      const policy = this.toPolicyInput(c.debtPolicy as RawDebtPolicy | null);
      const aging = computeCustomerAging(
        Number(c.totalDebt),
        invoiceMap.get(c.id) ?? [],
        policy,
        now,
      );

      const paymentDates = monthPaymentDates.get(c.id) ?? [];
      const frequency =
        policy.paymentScheduleType && policy.paymentScheduleDays?.length
          ? evaluateFixedPaymentSchedule(
              paymentDates,
              policy.paymentScheduleType,
              policy.paymentScheduleDays,
              now,
            )
          : evaluatePaymentFrequency(
              paymentDates,
              policy.paymentFrequency,
              now,
            );

      const p = c.debtPolicy as
        | (RawDebtPolicy & {
            paymentHistoryOverride?: string | null;
            paymentHistoryOverrideNote?: string | null;
            paymentHistoryOverriddenBy?: number | null;
            paymentHistoryOverriddenAt?: Date | null;
          })
        | null;
      const ruleType =
        p?.debtRuleType ??
        (policy.hasCreditLimit
          ? 'CREDIT_LIMIT'
          : policy.hasTermDays
            ? 'TERM_DAYS'
            : 'NONE');
      const autoPaymentHistory =
        paymentHistoryMap.get(c.id) ??
        evaluateAutoPaymentHistory({
          lateCount: 0,
          maxDaysOverdue: 0,
          currentOverdueDays: 0,
          sampleSize: 0,
        });
      const appliedPaymentHistory = p?.paymentHistoryOverride
        ? p.paymentHistoryOverride
        : autoPaymentHistory.history;
      const debtNote = c.debtNote as {
        note?: string | null;
        noteAt?: Date | null;
      } | null;

      return {
        customerId: c.id,
        code: c.code,
        name: c.name,
        contactNumber: c.contactNumber ?? c.phone ?? null,
        misaEmployeeName: c.misaEmployeeName ?? null,
        misaEmployeeCode: (c as any).misaEmployeeCode ?? null,
        branch: c.branch,

        // 1. Nợ hiện tại
        totalDebt: Number(c.totalDebt),

        // 2. Thanh toán gần nhất
        lastPayment: lastPaymentMap.get(c.id) ?? null,
        paymentFrequency: frequency,

        // 3. Hạn nợ tính từ mốc báo đơn
        policy: {
          debtRuleType: ruleType,
          hasCreditLimit: policy.hasCreditLimit,
          creditLimit: policy.creditLimit ?? null,
          hasTermDays: policy.hasTermDays,
          termDays: policy.termDays ?? null,
          paymentFrequency: policy.paymentFrequency ?? null,
          debtForm: p?.debtForm ?? null,
          paymentHistory: {
            auto: autoPaymentHistory,
            applied: appliedPaymentHistory,
            isOverridden: !!p?.paymentHistoryOverride,
            overrideNote: p?.paymentHistoryOverrideNote ?? null,
            overriddenAt: p?.paymentHistoryOverriddenAt ?? null,
          },
          salePic: p?.salePicId
            ? (() => {
                const salePic = picMap.get(p.salePicId);
                return salePic
                  ? {
                      id: salePic.id,
                      name: salePic.name,
                      canNotify: Boolean(salePic.larkUserId),
                    }
                  : null;
              })()
            : null,
          salePicId: p?.salePicId ?? null,
          requireFullPaymentForInvoice:
            p?.requireFullPaymentForInvoice ?? false,
          paymentScheduleType: p?.paymentScheduleType ?? null,
          paymentScheduleDays: Array.isArray(p?.paymentScheduleDays)
            ? p.paymentScheduleDays
            : null,
        },

        overdueAmount: aging.overdueAmount,
        dueAmount: aging.dueAmount,
        dueSoonAmount: aging.dueSoonAmount,
        notDueAmount: aging.notDueAmount,
        undeliveredAmount: aging.undeliveredAmount,
        unallocatedAmount: aging.unallocatedAmount,
        nearestDueDate: aging.nearestDueDate,
        maxDaysOverdue: aging.maxDaysOverdue,
        creditLimit: aging.creditLimit,
        creditUsageRatio: aging.creditUsageRatio,
        limitReached: aging.limitReached,
        overLimitAmount: aging.overLimitAmount,
        limitOverdueAmount: aging.limitOverdueAmount,
        invoiceRequiredAmount: aging.invoiceRequiredAmount,
        requiredPaymentAmount: aging.requiredPaymentAmount,
        requiredPaymentSource: aging.requiredPaymentSource,
        debtStatus: aging.debtStatus,
        outstandingCount: aging.outstandingInvoices.length,

        // Ghi chú dùng chung và lịch sử các lần đòi nợ
        note: debtNote?.note ?? null,
        noteAt: debtNote?.noteAt ?? null,
        accountantCollectionAttempts:
          collectionAttemptMap.get(c.id)?.ACCOUNTANT ?? [],
        salesCollectionAttempts: collectionAttemptMap.get(c.id)?.SALES ?? [],
        currentCycle: cycleSummaryMap.get(c.id)?.currentCycle
          ? {
              id: cycleSummaryMap.get(c.id)!.currentCycle!.id,
              startedAt: cycleSummaryMap.get(c.id)!.currentCycle!.startedAt,
              requiredPaymentAtStart: cycleSummaryMap.get(c.id)!.currentCycle!
                .requiredPaymentAtStart,
            }
          : null,
        closedCycleCount: cycleSummaryMap.get(c.id)?.closedCycleCount ?? 0,

        // Phiếu thu hồi nợ
        openTicket: ticketMap.get(c.id)?.openTicket ?? null,
        latestStopTicket: ticketMap.get(c.id)?.latestStopTicket ?? null,
      };
    });

    // ---- Lọc sau khi tính (giá trị suy ra, không có trong DB) ----
    if (query.paymentHistory) {
      rows = rows.filter(
        (r) => r.policy.paymentHistory.applied === query.paymentHistory,
      );
    }
    if (query.debtStatus) {
      rows = rows.filter((r) => r.debtStatus === query.debtStatus);
    }
    if (query.overLimitOnly) {
      rows = rows.filter((r) => r.overLimitAmount > MONEY_EPSILON);
    }
    if (query.withoutOpenTicket) {
      rows = rows.filter((r) => !r.openTicket);
    }

    // ---- Sắp xếp ----
    const dir = query.orderDirection === 'asc' ? 1 : -1;
    const orderBy = query.orderBy ?? 'debtStatus';
    rows.sort((a, b) => {
      switch (orderBy) {
        case 'totalDebt':
          return (a.totalDebt - b.totalDebt) * dir;
        case 'overdueAmount':
          return (a.overdueAmount - b.overdueAmount) * dir;
        case 'requiredPaymentAmount':
          return (a.requiredPaymentAmount - b.requiredPaymentAmount) * dir;
        case 'daysOverdue':
          return (a.maxDaysOverdue - b.maxDaysOverdue) * dir;
        case 'overLimit':
          return (a.overLimitAmount - b.overLimitAmount) * dir;
        case 'lastPaymentDate':
          return compareByLastPayment(a, b, dir);
        case 'name':
          return a.name.localeCompare(b.name, 'vi') * (dir === 1 ? 1 : -1);
        case 'debtStatus':
        default: {
          // Mặc định: nghiêm trọng nhất lên đầu, cùng mức thì nợ lớn hơn trước.
          const wa = DEBT_STATUS_WEIGHT[a.debtStatus] ?? 99;
          const wb = DEBT_STATUS_WEIGHT[b.debtStatus] ?? 99;
          if (wa !== wb) return wa - wb;
          if (a.maxDaysOverdue !== b.maxDaysOverdue)
            return b.maxDaysOverdue - a.maxDaysOverdue;
          return b.totalDebt - a.totalDebt;
        }
      }
    });

    const total = rows.length;
    const start = (page - 1) * pageSize;

    return {
      data: rows.slice(start, start + pageSize),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
      },
    };
  }

  async notifySaleDebt(customerIds: number[]) {
    const ids = [
      ...new Set(customerIds.filter((id) => Number.isInteger(id) && id > 0)),
    ];
    if (ids.length === 0) {
      throw new BadRequestException('Chưa chọn khách hàng để gửi nhắc công nợ');
    }
    if (ids.length > 50) {
      throw new BadRequestException(
        'Mỗi lần chỉ được gửi tối đa 50 khách hàng',
      );
    }
    if (!this.larkDebtNotification) {
      throw new BadRequestException('Chưa cấu hình dịch vụ gửi tin nhắn Lark');
    }

    const rows = await this.findAll({ page: 1, pageSize: MAX_CUSTOMERS_SCAN });
    const rowsById = new Map(rows.data.map((row) => [row.customerId, row]));
    const salePicIds = ids
      .map((id) => rowsById.get(id)?.policy.salePicId)
      .filter((id): id is number => Number.isInteger(id));
    const saleUsers = salePicIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: [...new Set(salePicIds)] }, isActive: true },
          select: { id: true, name: true, larkUserId: true },
        })
      : [];
    const saleUsersById = new Map(saleUsers.map((user) => [user.id, user]));

    type NotificationResult = {
      customerId: number;
      customerName: string;
      salePicName: string | null;
      status: 'SENT' | 'MISSING_SALE_PIC' | 'MISSING_LARK_USER' | 'ERROR';
      message?: string;
    };
    const results: NotificationResult[] = [];
    for (const customerId of ids) {
      const row = rowsById.get(customerId);
      if (!row) {
        results.push({
          customerId,
          customerName: '—',
          salePicName: null,
          status: 'ERROR' as const,
          message: 'Không tìm thấy khách trong danh sách theo dõi công nợ',
        });
        continue;
      }

      const salePicId = row.policy.salePicId;
      const salePic = salePicId ? saleUsersById.get(salePicId) : null;
      if (!salePicId || !salePic) {
        results.push({
          customerId,
          customerName: row.name,
          salePicName: null,
          status: 'MISSING_SALE_PIC' as const,
          message: 'Khách hàng chưa được gán Sale PIC',
        });
        continue;
      }
      if (!salePic.larkUserId?.trim()) {
        results.push({
          customerId,
          customerName: row.name,
          salePicName: salePic.name,
          status: 'MISSING_LARK_USER' as const,
          message: 'Sale PIC chưa được liên kết tài khoản Lark',
        });
        continue;
      }

      try {
        await this.larkDebtNotification.notifySaleDebtReminder({
          larkUserId: salePic.larkUserId.trim(),
          customerName: row.name,
          customerCode: row.code,
          totalDebt: row.totalDebt,
          requiredPaymentAmount: row.requiredPaymentAmount,
          debtStatus: row.debtStatus,
          nearestDueDate: row.nearestDueDate
            ? new Date(row.nearestDueDate).toLocaleDateString('vi-VN')
            : null,
          policyDescription: this.describePolicyForNotification(row.policy),
        });
        results.push({
          customerId,
          customerName: row.name,
          salePicName: salePic.name,
          status: 'SENT' as const,
        });
      } catch (error: any) {
        this.logger.warn(
          `Gửi nhắc công nợ cho Sale PIC của KH#${customerId} thất bại: ${error?.message || error}`,
        );
        results.push({
          customerId,
          customerName: row.name,
          salePicName: salePic.name,
          status: 'ERROR' as const,
          message: error?.message || 'Gửi tin nhắn Lark thất bại',
        });
      }
    }

    return {
      total: ids.length,
      sent: results.filter((result) => result.status === 'SENT').length,
      failed: results.filter((result) => result.status !== 'SENT').length,
      results,
    };
  }

  private describePolicyForNotification(policy: any): string {
    if (!policy) return '—';
    if (policy.debtRuleType === 'MONTHLY_SCHEDULE') {
      return `Thanh toán cố định tháng (ngày ${(policy.paymentScheduleDays ?? []).join(', ')})`;
    }
    if (policy.debtRuleType === 'WEEKLY_SCHEDULE') {
      const labels = [
        '',
        'Thứ 2',
        'Thứ 3',
        'Thứ 4',
        'Thứ 5',
        'Thứ 6',
        'Thứ 7',
        'Chủ nhật',
      ];
      return `Thanh toán cố định tuần (${(policy.paymentScheduleDays ?? [])
        .map((day: number) => labels[day] ?? day)
        .join(', ')})`;
    }
    if (policy.debtRuleType === 'TERM_DAYS') {
      return `Công nợ ${policy.termDays ?? '—'} ngày`;
    }
    if (policy.debtRuleType === 'CREDIT_LIMIT') return 'Hạn mức công nợ';
    return 'Không công nợ';
  }

  // ================================================================
  // TỔNG HỢP
  // ================================================================
  async getSummary(query: DebtTrackingQueryDto) {
    // Dùng lại findAll với pageSize lớn để số liệu tổng hợp và danh sách
    // không bao giờ lệch nhau về cách tính.
    const all = await this.findAll({
      ...query,
      page: 1,
      pageSize: MAX_CUSTOMERS_SCAN,
      debtStatus: undefined,
    });

    const rows = all.data;
    const sum = (f: (r: (typeof rows)[number]) => number) =>
      rows.reduce((acc, r) => acc + f(r), 0);
    const countBy = (st: string) =>
      rows.filter((r) => r.debtStatus === st).length;

    return {
      totalCustomers: rows.length,
      totalDebt: sum((r) => r.totalDebt),
      overdueAmount: sum((r) => r.overdueAmount),
      dueAmount: sum((r) => r.dueAmount),
      dueSoonAmount: sum((r) => r.dueSoonAmount),
      notDueAmount: sum((r) => r.notDueAmount),
      undeliveredAmount: sum((r) => r.undeliveredAmount),
      unallocatedAmount: sum((r) => r.unallocatedAmount),
      overLimitAmount: sum((r) => r.overLimitAmount),
      limitOverdueAmount: sum((r) => r.limitOverdueAmount),
      invoiceRequiredAmount: sum((r) => r.invoiceRequiredAmount),
      requiredPaymentAmount: sum((r) => r.requiredPaymentAmount),
      byDebtStatus: {
        OVERDUE: countBy(DEBT_STATUS.OVERDUE),
        DUE: countBy(DEBT_STATUS.DUE),
        NORMAL: countBy(DEBT_STATUS.NORMAL),
      },
      customersOverLimit: rows.filter((r) => r.overLimitAmount > MONEY_EPSILON)
        .length,
      customersWithOpenTicket: rows.filter((r) => r.openTicket).length,
    };
  }

  // ================================================================
  // CHI TIẾT MỘT KHÁCH
  // ================================================================
  async getDetail(customerId: number) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: {
        id: true,
        code: true,
        name: true,
        contactNumber: true,
        phone: true,
        misaEmployeeName: true,
        totalDebt: true,
        branch: { select: { id: true, name: true } },
        debtPolicy: true,
        debtNote: true,
      },
    });

    if (!customer) throw new NotFoundException('Không tìm thấy khách hàng');

    const policy = this.toPolicyInput(
      customer.debtPolicy as RawDebtPolicy | null,
    );
    const invoices =
      (await this.getInvoicesForAging([customerId])).get(customerId) ?? [];
    const now = new Date();
    const aging = computeCustomerAging(
      Number(customer.totalDebt),
      invoices,
      policy,
      now,
    );

    const [{ monthPaymentDates }, recentPayments, ticketLines] =
      await Promise.all([
        this.getPaymentInfo([customerId]),
        this.getRecentPayments(customerId, 20),
        this.prisma.debtTicketCustomer.findMany({
          where: { customerId },
          orderBy: { createdAt: 'desc' },
          take: 20,
          include: {
            ticket: {
              select: {
                id: true,
                code: true,
                status: true,
                ticketType: true,
                createdAt: true,
                closedAt: true,
                assignee: { select: { id: true, name: true } },
              },
            },
          },
        }),
      ]);

    const paymentDates = monthPaymentDates.get(customerId) ?? [];
    const frequency =
      policy.paymentScheduleType && policy.paymentScheduleDays?.length
        ? evaluateFixedPaymentSchedule(
            paymentDates,
            policy.paymentScheduleType,
            policy.paymentScheduleDays,
            now,
          )
        : evaluatePaymentFrequency(paymentDates, policy.paymentFrequency, now);

    return {
      customer: {
        id: customer.id,
        code: customer.code,
        name: customer.name,
        contactNumber: customer.contactNumber ?? customer.phone ?? null,
        misaEmployeeName: customer.misaEmployeeName ?? null,
        branch: customer.branch,
        totalDebt: Number(customer.totalDebt),
      },
      policy: customer.debtPolicy,
      note: customer.debtNote,
      aging,
      paymentFrequency: frequency,
      recentPayments,
      tickets: ticketLines.map((l) => ({
        ticketId: l.ticketId,
        ticketCode: l.ticket.code,
        ticketStatus: l.ticket.status,
        assignee: l.ticket.assignee,
        ticketType: l.ticket.ticketType,
        requiredPaymentAmount: Number(l.requiredPaymentAmount),
        debtAtCreate: Number(l.debtAtCreate),
        minimumPayment:
          l.minimumPayment !== null ? Number(l.minimumPayment) : null,
        confirmedAmount:
          l.confirmedAmount !== null ? Number(l.confirmedAmount) : null,
        confirmedDate: l.confirmedDate,
        status: l.status,
        isLatest: l.isLatest,
        paidAt: l.paidAt,
        paidAmount: l.paidAmount !== null ? Number(l.paidAmount) : null,
        createdAt: l.ticket.createdAt,
        closedAt: l.ticket.closedAt,
      })),
    };
  }

  // ================================================================
  // CHÍNH SÁCH CÔNG NỢ
  // ================================================================
  async getPolicy(customerId: number) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, code: true, name: true, totalDebt: true },
    });
    if (!customer) throw new NotFoundException('Không tìm thấy khách hàng');

    const policy = await this.prisma.customerDebtPolicy.findUnique({
      where: { customerId },
    });

    return { customer, policy };
  }

  async upsertPolicy(
    customerId: number,
    dto: UpsertDebtPolicyDto,
    userId: number,
  ) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true },
    });
    if (!customer) throw new NotFoundException('Không tìm thấy khách hàng');

    // Chỉ giữ tham số thuộc chiều đang BẬT, tránh dữ liệu rác gây hiểu nhầm
    // khi tắt một chiều (ví dụ tắt hạn mức mà creditLimit còn sót lại).
    if (
      dto.debtRuleType === undefined &&
      dto.hasCreditLimit &&
      dto.hasTermDays
    ) {
      throw new BadRequestException(
        'Mỗi khách hàng chỉ được chọn một loại quy tắc công nợ',
      );
    }

    const debtRuleType =
      dto.debtRuleType ??
      (dto.hasCreditLimit
        ? 'CREDIT_LIMIT'
        : dto.hasTermDays
          ? 'TERM_DAYS'
          : 'NONE');
    const isLimit = debtRuleType === 'CREDIT_LIMIT';
    const isTerm = debtRuleType === 'TERM_DAYS';
    const isSchedule =
      debtRuleType === 'MONTHLY_SCHEDULE' || debtRuleType === 'WEEKLY_SCHEDULE';
    const scheduleDays = isSchedule
      ? [...new Set((dto.paymentScheduleDays ?? []).map(Number))].sort(
          (a, b) => a - b,
        )
      : null;

    if (isSchedule && (!scheduleDays || scheduleDays.length === 0)) {
      throw new BadRequestException(
        'Vui lòng chọn ít nhất một ngày/thứ thanh toán cố định',
      );
    }
    if (
      debtRuleType === 'MONTHLY_SCHEDULE' &&
      scheduleDays!.some((d) => d < 1 || d > 31)
    ) {
      throw new BadRequestException('Ngày thanh toán tháng phải từ 1 đến 31');
    }
    if (
      debtRuleType === 'WEEKLY_SCHEDULE' &&
      scheduleDays!.some((d) => d < 1 || d > 7)
    ) {
      throw new BadRequestException('Thứ thanh toán tuần phải từ 1 đến 7');
    }

    const data = {
      debtRuleType,
      hasCreditLimit: isLimit,
      creditLimit: isLimit ? (dto.creditLimit ?? null) : null,
      hasTermDays: isTerm,
      termDays: isTerm ? (dto.termDays ?? null) : null,
      paymentFrequency: isSchedule
        ? scheduleDays!.length
        : (dto.paymentFrequency ?? null),
      paymentScheduleType:
        dto.paymentScheduleType ??
        (debtRuleType === 'MONTHLY_SCHEDULE'
          ? 'MONTHLY'
          : debtRuleType === 'WEEKLY_SCHEDULE'
            ? 'WEEKLY'
            : null),
      paymentScheduleDays: isSchedule ? (scheduleDays ?? []) : Prisma.JsonNull,
      debtForm: dto.debtForm ?? null,
      salePicId: dto.salePicId ?? null,
      isActive: dto.isActive ?? true,
    };

    // Contract mới (có debtRuleType): quy tắc cho nợ → không bắt trả đủ.
    // NONE + cờ false = "Chưa thiết lập" (khách cũ, chưa áp ràng buộc);
    // NONE không kèm cờ → mặc định bắt trả đủ ("Không công nợ").
    // Request cũ không gửi debtRuleType thì giữ nguyên cờ legacy.
    const normalizedRequireFullPayment =
      dto.debtRuleType === undefined
        ? dto.requireFullPaymentForInvoice
        : debtRuleType !== 'NONE'
          ? false
          : (dto.requireFullPaymentForInvoice ?? true);

    const createData = {
      ...data,
      requireFullPaymentForInvoice: normalizedRequireFullPayment ?? false,
    };
    const updateData =
      normalizedRequireFullPayment === undefined
        ? data
        : {
            ...data,
            requireFullPaymentForInvoice: normalizedRequireFullPayment,
          };

    return this.prisma.customerDebtPolicy.upsert({
      where: { customerId },
      create: {
        customerId,
        ...createData,
        createdBy: userId,
        updatedBy: userId,
      },
      update: { ...updateData, updatedBy: userId },
    });
  }

  // ================================================================
  // GHI CHÚ — một nguồn dùng chung
  // ================================================================
  async updateNote(customerId: number, dto: UpdateDebtNoteDto, userId: number) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true },
    });
    if (!customer) throw new NotFoundException('Không tìm thấy khách hàng');

    const now = new Date();
    const data: Record<string, unknown> = {};

    if (dto.note !== undefined) {
      data.note = dto.note || null;
      data.noteBy = userId;
      data.noteAt = dto.note ? now : null;
    }

    if (Object.keys(data).length === 0) {
      return this.prisma.customerDebtNote.findUnique({ where: { customerId } });
    }

    const saved = await this.prisma.customerDebtNote.upsert({
      where: { customerId },
      create: { customerId, ...data },
      update: data,
    });
    if (dto.note && this.cycles) {
      await this.cycles.ensureOpenCycle(customerId);
    }
    return saved;
  }

  async getCollectionAttempts(customerId: number) {
    const lastClosedAt = this.cycles
      ? (await this.cycles.getLastClosedAtMap([customerId])).get(customerId)
      : undefined;
    const rows = await this.prisma.customerDebtCollectionAttempt.findMany({
      where: {
        customerId,
        isActive: true,
        ...(lastClosedAt ? { recordedAt: { gt: lastClosedAt } } : {}),
      },
      orderBy: [{ role: 'asc' }, { attemptDate: 'asc' }, { recordedAt: 'asc' }],
      include: { recordedBy: { select: { id: true, name: true } } },
    });
    return {
      customerId,
      accountant: rows
        .filter((row) => row.role === 'ACCOUNTANT')
        .map((row) => this.serializeCollectionAttempt(row)),
      sales: rows
        .filter((row) => row.role === 'SALES')
        .map((row) => this.serializeCollectionAttempt(row)),
    };
  }

  async createCollectionAttempt(
    customerId: number,
    dto: CreateCollectionAttemptDto,
    userId: number,
  ) {
    const attemptDate = this.parseCollectionAttemptDate(dto.attemptDate);
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM customers WHERE id = ${customerId} FOR UPDATE`;
      const customer = await tx.customer.findUnique({
        where: { id: customerId },
        select: { id: true, code: true, name: true, branchId: true },
      });
      if (!customer) throw new NotFoundException('Không tìm thấy khách hàng');

      const openCycle = this.cycles
        ? await this.cycles.ensureOpenCycle(customerId, tx)
        : null;
      const lastClosedAt = this.cycles
        ? (await this.cycles.getLastClosedAtMap([customerId])).get(customerId)
        : undefined;
      const latest = await tx.customerDebtCollectionAttempt.findFirst({
        where: {
          customerId,
          role: dto.role,
          isActive: true,
          ...(lastClosedAt ? { recordedAt: { gt: lastClosedAt } } : {}),
        },
        orderBy: [{ attemptDate: 'desc' }, { recordedAt: 'desc' }],
        select: { attemptDate: true },
      });
      if (latest && attemptDate <= latest.attemptDate) {
        throw new BadRequestException(
          `Ngày đòi nợ ${dto.role === 'ACCOUNTANT' ? 'kế toán' : 'sale'} phải sau ngày ${this.formatDateOnly(latest.attemptDate)}.`,
        );
      }

      const created = await tx.customerDebtCollectionAttempt.create({
        data: {
          customerId,
          role: dto.role,
          attemptDate,
          recordedById: userId,
          cycleId: openCycle?.id ?? null,
        },
        include: { recordedBy: { select: { id: true, name: true } } },
      });
      return created;
    });

    await this.writeCollectionAttemptAudit('CREATE', created, null, userId);
    return this.serializeCollectionAttempt(created);
  }

  async editCollectionAttempt(
    customerId: number,
    attemptId: number,
    dto: EditCollectionAttemptDto,
    userId: number,
  ) {
    if (!dto.reason?.trim()) {
      throw new BadRequestException('Lý do chỉnh sửa không được để trống');
    }
    const attemptDate = this.parseCollectionAttemptDate(dto.attemptDate);
    const { created, previousDate } = await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM customers WHERE id = ${customerId} FOR UPDATE`;
        const current = await tx.customerDebtCollectionAttempt.findFirst({
          where: { id: attemptId, customerId, isActive: true },
          include: { recordedBy: { select: { id: true, name: true } } },
        });
        if (!current) throw new NotFoundException('Không tìm thấy lần đòi nợ');

        const lastClosedAt = this.cycles
          ? (await this.cycles.getLastClosedAtMap([customerId])).get(customerId)
          : undefined;
        const cycleFilter = lastClosedAt
          ? { recordedAt: { gt: lastClosedAt } }
          : {};
        const [previous, next] = await Promise.all([
          tx.customerDebtCollectionAttempt.findFirst({
            where: {
              customerId,
              role: current.role,
              isActive: true,
              id: { not: current.id },
              attemptDate: { lt: current.attemptDate },
              ...cycleFilter,
            },
            orderBy: { attemptDate: 'desc' },
            select: { attemptDate: true },
          }),
          tx.customerDebtCollectionAttempt.findFirst({
            where: {
              customerId,
              role: current.role,
              isActive: true,
              id: { not: current.id },
              attemptDate: { gt: current.attemptDate },
              ...cycleFilter,
            },
            orderBy: { attemptDate: 'asc' },
            select: { attemptDate: true },
          }),
        ]);
        if (previous && attemptDate <= previous.attemptDate) {
          throw new BadRequestException(
            `Ngày mới phải sau ngày ${this.formatDateOnly(previous.attemptDate)}.`,
          );
        }
        if (next && attemptDate >= next.attemptDate) {
          throw new BadRequestException(
            `Ngày mới phải trước ngày ${this.formatDateOnly(next.attemptDate)}.`,
          );
        }

        await tx.customerDebtCollectionAttempt.update({
          where: { id: current.id },
          data: { isActive: false },
        });
        const created = await tx.customerDebtCollectionAttempt.create({
          data: {
            customerId,
            role: current.role,
            attemptDate,
            recordedById: userId,
            supersedesId: current.id,
            actionType: 'EDIT',
            reason: dto.reason.trim(),
            cycleId: current.cycleId ?? null,
          },
          include: { recordedBy: { select: { id: true, name: true } } },
        });
        return {
          created,
          previousDate: current.attemptDate,
        };
      },
    );

    await this.writeCollectionAttemptAudit(
      'EDIT',
      created,
      attemptId,
      userId,
      dto.reason,
      previousDate,
    );
    return this.serializeCollectionAttempt(created);
  }

  private async getCollectionAttemptMap(customerIds: number[]) {
    const lastClosedAtMap = this.cycles
      ? await this.cycles.getLastClosedAtMap(customerIds)
      : new Map<number, Date>();
    const rows = await this.prisma.customerDebtCollectionAttempt.findMany({
      where: {
        customerId: { in: customerIds },
        isActive: true,
      },
      orderBy: [{ customerId: 'asc' }, { role: 'asc' }, { attemptDate: 'asc' }],
      include: { recordedBy: { select: { id: true, name: true } } },
    });
    const map = new Map<
      number,
      { ACCOUNTANT: CollectionAttemptView[]; SALES: CollectionAttemptView[] }
    >();
    for (const row of rows) {
      const lastClosedAt = lastClosedAtMap.get(row.customerId);
      if (lastClosedAt && row.recordedAt.getTime() <= lastClosedAt.getTime()) {
        continue;
      }
      const current = map.get(row.customerId) ?? { ACCOUNTANT: [], SALES: [] };
      if (row.role === 'ACCOUNTANT' || row.role === 'SALES') {
        current[row.role].push(this.serializeCollectionAttempt(row));
      }
      map.set(row.customerId, current);
    }
    return map;
  }

  private parseCollectionAttemptDate(value: string): Date {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    const today = new Date();
    const todayKey = this.formatDateOnly(
      new Date(
        Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()),
      ),
    );
    if (
      !Number.isInteger(year) ||
      !Number.isInteger(month) ||
      !Number.isInteger(day) ||
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      throw new BadRequestException('Ngày đòi nợ không hợp lệ.');
    }
    if (value > todayKey) {
      throw new BadRequestException(
        'Không thể chọn ngày đòi nợ trong tương lai.',
      );
    }
    return date;
  }

  private formatDateOnly(value: Date): string {
    return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(value.getUTCDate()).padStart(2, '0')}`;
  }

  private serializeCollectionAttempt(row: any): CollectionAttemptView {
    return {
      id: row.id,
      role: row.role,
      attemptDate: this.formatDateOnly(row.attemptDate),
      recordedAt: row.recordedAt,
      recordedBy: row.recordedBy,
      isActive: row.isActive,
      actionType: row.actionType,
      supersedesId: row.supersedesId ?? null,
    };
  }

  private async writeCollectionAttemptAudit(
    action: 'CREATE' | 'EDIT',
    row: any,
    supersedesId: number | null,
    userId: number,
    reason?: string,
    previousDate?: Date,
  ) {
    const [user, customer] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, branchId: true },
      }),
      this.prisma.customer.findUnique({
        where: { id: row.customerId },
        select: { id: true, code: true, name: true },
      }),
    ]);
    await this.auditLogs.create({
      actionType: 'POST',
      actionCode:
        action === 'CREATE'
          ? 'CUSTOMER_DEBT_COLLECTION_ATTEMPT_CREATE'
          : 'CUSTOMER_DEBT_COLLECTION_ATTEMPT_EDIT',
      entityType: 'customer_debt_collection_attempts',
      entityId: String(row.id),
      entityCode: customer?.code ?? undefined,
      category: 'customer_debt',
      severity: 'info',
      snapshot: {
        id: row.id,
        customerId: row.customerId,
        customerCode: customer?.code,
        customerName: customer?.name,
        role: row.role,
        attemptDate: this.formatDateOnly(row.attemptDate),
        supersedesId,
      },
      changes: supersedesId
        ? [
            {
              field: 'attemptDate',
              label: 'Ngày đòi nợ',
              from: previousDate ? this.formatDateOnly(previousDate) : null,
              to: this.formatDateOnly(row.attemptDate),
            },
            ...(reason
              ? [{ field: 'reason', label: 'Lý do chỉnh sửa', to: reason }]
              : []),
          ]
        : undefined,
      message:
        action === 'CREATE'
          ? `Thêm lần đòi nợ cho khách ${customer?.name ?? row.customerId}`
          : `Chỉnh sửa lần đòi nợ của khách ${customer?.name ?? row.customerId}${reason ? `: ${reason}` : ''}`,
      messageTemplate: `CUSTOMER_DEBT_COLLECTION_ATTEMPT_${action}`,
      userId,
      userName: user?.name ?? `User#${userId}`,
      branchId: user?.branchId ?? undefined,
      metadata: {
        customerId: row.customerId,
        role: row.role,
        supersedesId,
        reason,
      },
    });
  }

  // ================================================================
  // HELPERS
  // ================================================================

  private toPolicyInput(policy: RawDebtPolicy | null): DebtPolicyInput {
    if (!policy) return { hasCreditLimit: false, hasTermDays: false };
    const rule = policy.debtRuleType;
    const hasCreditLimit = rule
      ? rule === 'CREDIT_LIMIT'
      : !!policy.hasCreditLimit;
    const hasTermDays = rule ? rule === 'TERM_DAYS' : !!policy.hasTermDays;
    return {
      debtRuleType: rule,
      hasCreditLimit,
      creditLimit:
        policy.creditLimit !== null && policy.creditLimit !== undefined
          ? Number(policy.creditLimit)
          : null,
      hasTermDays,
      termDays: hasTermDays ? policy.termDays : null,
      paymentFrequency: policy.paymentFrequency,
      paymentScheduleType:
        rule === 'MONTHLY_SCHEDULE' || rule === 'WEEKLY_SCHEDULE'
          ? policy.paymentScheduleType
          : null,
      paymentScheduleDays:
        rule === 'MONTHLY_SCHEDULE' || rule === 'WEEKLY_SCHEDULE'
          ? Array.isArray(policy.paymentScheduleDays)
            ? policy.paymentScheduleDays.map(Number)
            : null
          : null,
    };
  }

  /**
   * Tự đánh giá thanh toán trong 6 tháng gần nhất từ InvoicePayment. Kết quả
   * chỉ là gợi ý; người dùng có thể override kèm lý do.
   */
  private async getAutoPaymentHistories(customerIds: number[]) {
    const now = new Date();
    const from = new Date(now);
    from.setMonth(from.getMonth() - 6);

    const [invoices, policies] = await Promise.all([
      this.prisma.invoice.findMany({
        where: {
          customerId: { in: customerIds },
          status: { notIn: [INVOICE_STATUS_CANCELLED] },
          deliveredAt: { not: null, gte: from },
          grandTotal: { gt: 0 },
        },
        select: {
          customerId: true,
          grandTotal: true,
          deliveredAt: true,
          payments: {
            where: { status: { not: 2 } },
            select: { amount: true, paymentDate: true },
          },
        },
      }),
      this.prisma.customerDebtPolicy.findMany({
        where: { customerId: { in: customerIds } },
        select: { customerId: true, hasTermDays: true, termDays: true },
      }),
    ]);

    const policyMap = new Map(policies.map((p) => [p.customerId, p]));
    const stats = new Map<
      number,
      { lateCount: number; maxDaysOverdue: number; sampleSize: number }
    >();

    for (const invoice of invoices) {
      if (!invoice.customerId || !invoice.deliveredAt) continue;
      const policy = policyMap.get(invoice.customerId);
      // Không có hạn theo ngày thì chưa đủ dữ liệu để chấm đúng/trễ.
      if (!policy?.hasTermDays || policy.termDays === null) continue;

      // Lịch sử thanh toán vẫn dùng ngày hết ân hạn làm mốc đánh giá đúng/trễ.
      const due = new Date(invoice.deliveredAt);
      due.setHours(0, 0, 0, 0);
      due.setDate(due.getDate() + policy.termDays + 5);

      const stat = stats.get(invoice.customerId) ?? {
        lateCount: 0,
        maxDaysOverdue: 0,
        sampleSize: 0,
      };
      stat.sampleSize++;

      const paid = invoice.payments.reduce(
        (sum, payment) => sum + Number(payment.amount),
        0,
      );
      const lastPayment = invoice.payments
        .map((payment) => payment.paymentDate)
        .sort((a, b) => b.getTime() - a.getTime())[0];
      const comparedAt =
        paid >= Number(invoice.grandTotal) - MONEY_EPSILON && lastPayment
          ? lastPayment
          : now;
      const overdueDays = Math.max(
        0,
        Math.floor((comparedAt.getTime() - due.getTime()) / 86400000),
      );

      if (overdueDays > 0) {
        stat.lateCount++;
        stat.maxDaysOverdue = Math.max(stat.maxDaysOverdue, overdueDays);
      }
      stats.set(invoice.customerId, stat);
    }

    return new Map(
      customerIds.map((customerId) => {
        const stat = stats.get(customerId) ?? {
          lateCount: 0,
          maxDaysOverdue: 0,
          sampleSize: 0,
        };
        return [
          customerId,
          evaluateAutoPaymentHistory({
            ...stat,
            currentOverdueDays: stat.maxDaysOverdue,
          }),
        ];
      }),
    );
  }

  async updatePaymentHistoryOverride(
    customerId: number,
    override: string,
    reason: string,
    userId: number,
  ) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true },
    });
    if (!customer) throw new NotFoundException('Không tìm thấy khách hàng');

    return this.prisma.customerDebtPolicy.upsert({
      where: { customerId },
      create: {
        customerId,
        hasCreditLimit: false,
        hasTermDays: false,
        paymentHistoryOverride: override,
        paymentHistoryOverrideNote: reason.trim(),
        paymentHistoryOverriddenBy: userId,
        paymentHistoryOverriddenAt: new Date(),
        createdBy: userId,
        updatedBy: userId,
      },
      update: {
        paymentHistoryOverride: override,
        paymentHistoryOverrideNote: reason.trim(),
        paymentHistoryOverriddenBy: userId,
        paymentHistoryOverriddenAt: new Date(),
        updatedBy: userId,
      },
    });
  }

  /**
   * Hóa đơn chưa hủy dùng để tính tuổi nợ.
   * Lấy `deliveredAt` (mốc báo đơn giao hàng đầu tiên) — nguồn gốc tính hạn.
   */
  private async getInvoicesForAging(customerIds: number[]) {
    const invoices = await this.prisma.invoice.findMany({
      where: {
        customerId: { in: customerIds },
        status: { notIn: [INVOICE_STATUS_CANCELLED] },
        grandTotal: { gt: 0 },
      },
      select: {
        id: true,
        code: true,
        customerId: true,
        grandTotal: true,
        deliveredAt: true,
        purchaseDate: true,
      },
      orderBy: { purchaseDate: 'desc' },
    });

    const map = new Map<number, AgingInvoiceInput[]>();
    for (const inv of invoices) {
      if (inv.customerId === null) continue;
      const arr = map.get(inv.customerId) ?? [];
      arr.push({
        id: inv.id,
        code: inv.code,
        grandTotal: Number(inv.grandTotal),
        deliveredAt: inv.deliveredAt,
        purchaseDate: inv.purchaseDate,
      });
      map.set(inv.customerId, arr);
    }
    return map;
  }

  /**
   * Thông tin thanh toán: khoản GẦN NHẤT + các ngày thanh toán trong tháng
   * hiện tại (phục vụ đánh giá cam kết tần suất "1 tháng N lần").
   *
   * Điều kiện lọc bám sát Formula A (common/customer-debt.util.ts): chỉ tính
   * phiếu THU chưa hủy và loại mã TTTUHD (thanh toán trước hóa đơn) để không
   * hiển thị khoản không thực sự làm giảm công nợ.
   */
  private async getPaymentInfo(customerIds: number[]) {
    const payments = await this.prisma.cashFlow.findMany({
      where: {
        partnerType: 'C',
        partnerId: { in: customerIds },
        isReceipt: true,
        status: { not: 2 },
        NOT: [{ code: { startsWith: 'TTTUHD' } }],
      },
      select: {
        id: true,
        code: true,
        partnerId: true,
        amount: true,
        transDate: true,
        method: true,
        description: true,
      },
      orderBy: { transDate: 'desc' },
    });

    const lastPaymentMap = new Map<number, LastPaymentInfo>();
    const monthPaymentDates = new Map<number, Date[]>();

    for (const p of payments) {
      if (p.partnerId === null) continue;

      // Đã sort giảm dần nên bản ghi đầu tiên gặp là mới nhất.
      if (!lastPaymentMap.has(p.partnerId)) {
        lastPaymentMap.set(p.partnerId, {
          id: p.id,
          code: p.code,
          amount: Number(p.amount),
          transDate: p.transDate,
          method: p.method,
          description: p.description,
        });
      }

      // Giữ toàn bộ ngày thu để lịch tuần có thể bắt đầu từ thứ 2 của
      // tháng trước và lịch tháng vẫn tự lọc theo tháng hiện tại.
      const arr = monthPaymentDates.get(p.partnerId) ?? [];
      arr.push(p.transDate);
      monthPaymentDates.set(p.partnerId, arr);
    }

    return { lastPaymentMap, monthPaymentDates };
  }

  private async getRecentPayments(customerId: number, take: number) {
    const rows = await this.prisma.cashFlow.findMany({
      where: {
        partnerType: 'C',
        partnerId: customerId,
        isReceipt: true,
        status: { not: 2 },
        NOT: [{ code: { startsWith: 'TTTUHD' } }],
      },
      select: {
        id: true,
        code: true,
        amount: true,
        transDate: true,
        method: true,
        description: true,
      },
      orderBy: { transDate: 'desc' },
      take,
    });
    return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
  }

  /**
   * Lấy phiếu STOP_DELIVERY mới nhất và phiếu STOP_DELIVERY đang mở của từng khách.
   */
  private async getOpenTicketLines(customerIds: number[]) {
    const lines = await this.prisma.debtTicketCustomer.findMany({
      where: {
        customerId: { in: customerIds },
        ticket: { ticketType: DEBT_TICKET_TYPE.STOP_DELIVERY },
      },
      include: {
        ticket: {
          select: {
            id: true,
            code: true,
            status: true,
            assigneeId: true,
            ticketType: true,
            createdAt: true,
            assignee: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: [{ isLatest: 'desc' }, { createdAt: 'desc' }],
    });

    const lastClosedAtMap = this.cycles
      ? await this.cycles.getLastClosedAtMap(customerIds)
      : new Map<number, Date>();
    const map = new Map<
      number,
      {
        openTicket: OpenTicketInfo | null;
        latestStopTicket: OpenTicketInfo | null;
      }
    >();
    for (const l of lines) {
      const lastClosedAt = lastClosedAtMap.get(l.customerId);
      const ticketCreatedAt = l.ticket.createdAt ?? l.createdAt;
      const isOpen = DEBT_TICKET_OPEN_STATUSES.includes(l.ticket.status);
      // Phiếu đã kết thúc thuộc chu kỳ cũ thì ẩn đi; phiếu đang mở luôn hiện
      // để người dùng kết thúc trước khi làm mới chu kỳ / tạo phiếu mới.
      if (
        !isOpen &&
        lastClosedAt &&
        ticketCreatedAt &&
        ticketCreatedAt.getTime() <= lastClosedAt.getTime()
      ) {
        continue;
      }
      const ticket = {
        ticketId: l.ticketId,
        ticketCode: l.ticket.code,
        ticketStatus: l.ticket.status,
        lineId: l.id,
        assigneeId: l.ticket.assigneeId,
        assignee: l.ticket.assignee,
        minimumPayment:
          l.minimumPayment !== null ? Number(l.minimumPayment) : null,
        confirmedAmount:
          l.confirmedAmount !== null ? Number(l.confirmedAmount) : null,
        confirmedDate: l.confirmedDate,
        debtAtCreate: Number(l.debtAtCreate),
        lineStatus: l.status,
        isPaid: l.status === DEBT_TICKET_LINE_STATUS.PAID,
        ticketType: l.ticket.ticketType,
        requiredPaymentAmount: Number(l.requiredPaymentAmount),
        note: l.note ?? null,
      };
      const current = map.get(l.customerId) ?? {
        openTicket: null,
        latestStopTicket: null,
      };
      if (!current.latestStopTicket) current.latestStopTicket = ticket;
      if (
        !current.openTicket &&
        DEBT_TICKET_OPEN_STATUSES.includes(l.ticket.status)
      )
        current.openTicket = ticket;
      map.set(l.customerId, current);
    }
    return map;
  }

  /** Nạp thông tin Sale PIC từ chính sách công nợ. */
  private async getPicUsers(
    customers: Array<{ debtPolicy: unknown }>,
  ): Promise<
    Map<number, { id: number; name: string; larkUserId: string | null }>
  > {
    const ids = new Set<number>();
    for (const c of customers) {
      const p = c.debtPolicy as RawDebtPolicy | null;
      if (p?.salePicId) ids.add(p.salePicId);
    }
    if (ids.size === 0) return new Map();

    const users = await this.prisma.user.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true, larkUserId: true },
    });
    return new Map(users.map((u) => [u.id, u]));
  }

  /** Dùng cho export: lấy toàn bộ dòng không phân trang. */
  async findAllForExport(query: DebtTrackingQueryDto) {
    const res = await this.findAll({
      ...query,
      page: 1,
      pageSize: MAX_CUSTOMERS_SCAN,
    });
    return res.data;
  }

  /**
   * Số tiền đến hạn của một khách — dùng làm GỢI Ý cho "Số tiền tối thiểu
   * cần phải thanh toán" khi tạo phiếu thu hồi nợ.
   */
  async getSuggestedMinimumPayment(customerId: number): Promise<number> {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { totalDebt: true, debtPolicy: true },
    });
    if (!customer) return 0;

    const policy = this.toPolicyInput(
      customer.debtPolicy as RawDebtPolicy | null,
    );
    if (!hasAnyDebtPolicy(policy)) return 0;

    const invoices =
      (await this.getInvoicesForAging([customerId])).get(customerId) ?? [];
    const aging = computeCustomerAging(
      Number(customer.totalDebt),
      invoices,
      policy,
    );

    return aging.requiredPaymentAmount;
  }
}
