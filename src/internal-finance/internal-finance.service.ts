import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { utcTs } from '../common/sql-time';
import { searchCustomerIds } from '../common/customer-search.util';
import { CashFlowsService } from '../cashflows/cashflows.service';
import { ApprovalLifecycleService } from '../approval-lifecycle/approval-lifecycle.service';
import {
  FinanceAccessService,
  type FinanceActor,
} from '../auth/finance-access.service';
import {
  EXPENSE_FIELD_IDS,
  larkLedgerCutoff,
  type ApprovalFormItem,
} from '../approval-lifecycle/approval-lifecycle.constants';
import {
  DELIVERY_EXPENSE_CATEGORIES,
  CASH_RECEIPT_BRANCH_IDS,
  INTERNAL_FINANCE_CATEGORY,
  INTERNAL_FINANCE_DIRECTION,
  INTERNAL_FINANCE_EVIDENCE_STATUS,
  INTERNAL_FINANCE_REVIEW_DECISION,
  INTERNAL_FINANCE_REVIEW_ROLE,
  PACKING_FEE_LABELS,
  INTERNAL_FINANCE_BRANCH_CODES,
  INTERNAL_FINANCE_SUBCATEGORY,
  INTERNAL_FINANCE_STATUS,
  INTERNAL_FINANCE_WEEKLY_STATUS,
  INTERNAL_FINANCE_BRANCH_IDS,
  LARK_APPROVAL_LOCK_REASON,
  LARK_APPROVAL_SOURCE_TYPE,
  OFFICE_BRANCH_IDS,
  VPSG_BRANCH_ID,
  WAREHOUSE_CASH_BRANCH_IDS,
  WAREHOUSE_EXPENSE_ITEM,
} from './internal-finance.constants';
import {
  CreateFuelEntryDto,
  CreateManualExpenseDto,
  CreateManualReceiptDto,
  CreateVehicleCareEntryDto,
  CreateWarehouseReceiptDto,
  CancelWarehouseReceiptDto,
  CheckWarehouseExpenseDto,
  BulkCheckWarehouseExpenseDto,
  AddInternalFinanceAttachmentsDto,
  CreateWarehouseExpenseDto,
  CreateFuelAdvanceEntryDto,
  FuelAdvanceQueryDto,
  SetFuelAdvanceExcludedDto,
  InternalFinanceQueryDto,
  LarkApprovalQueryDto,
  SalaryAdvanceQueryDto,
  MarkWarehouseExpenseIssuedDto,
  PostWarehouseReceiptDto,
  ConfirmWarehouseReceiptAmountDto,
  PrepareWeeklyBatchDto,
  ReviewInternalFinanceDto,
  UpdateWarehouseReceiptDto,
  UpdateWarehouseExpenseDto,
  UpdateVehicleEntryDto,
  VehicleEntryQueryDto,
  WarehouseExpenseQueryDto,
} from './dto';
import { InternalFinanceCodeService } from './internal-finance-code.service';
import {
  FUEL_ADVANCE_BATCH_BLOCK,
  FUEL_ADVANCE_BRANCH_ID,
  FUEL_ADVANCE_ENTRY_STATUS,
  FUEL_ADVANCE_FROM,
  FUEL_VOUCHER_FORM_HINT,
  buildFuelAdvanceLedger,
  fuelAdvanceEntryWhere,
  fuelAdvanceFromManual,
  fuelAdvanceFromVoucher,
  fuelAdvanceUsedWhere,
  fuelAdvanceEnabled,
  fuelApprovedAt,
  loadFuelAdvancePeriods,
  type FuelAdvancePeriod,
  fuelAdvancePeriodsOf,
  isFuelAdvanceEntry,
  isFuelAdvanceExcluded,
  lockFuelAdvanceConfig,
  serializeFuelAdvanceConfig,
  setFuelAdvanceExcluded,
  type FuelAdvanceIn,
} from './fuel-advance';
import { INVOICE_STATUS } from '../invoices/dto/invoice-status.constants';
import { InternalFundService } from '../internal-fund/internal-fund.service';
import {
  fundClosingDate,
  fundDateKey,
  fundDayStart,
  FUND_SOURCE_TYPE,
  InternalFundLedgerService,
  isLarkLedgerRecorded,
} from '../internal-fund/internal-fund-ledger.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import { VEHICLE_CHECK } from '../vehicles/vehicles.constants';
import {
  FINANCE_AUDIT_ENTITY,
  FinanceAuditService,
  auditActor,
  entryKindLabel,
  entryStatusLabel,
  formatBoolean,
  formatDate,
  formatMoney,
  newOpId,
  reasonSuffix,
  reviewDecisionLabel,
  reviewRoleLabel,
  type AuditActor,
  type FinanceAuditChange,
  type FinanceAuditEntry,
  type FinanceAuditSnapshot,
} from '../finance-audit';
import {
  ACTIVE_ROW,
  activeAttachments,
  activeInvoiceLinks,
  syncEntryAttachments,
  syncEntryInvoiceLinks,
  type DesiredAttachment,
} from './entry-files';
import {
  cancelWeeklyBatchInTx,
  entryBatchAddAudit,
  entryBatchRemoveAudit,
} from './weekly-batch-cancel';
import {
  WAREHOUSE_EXPENSE_EXPORT_SELECT,
  warehouseExpenseExportColumns,
  warehouseExpenseExportRow,
} from './warehouse-expense-export';
import {
  VEHICLE_ENTRY_EXPORT_SELECT,
  VEHICLE_ENTRY_NUMBER_FORMATS,
  createVehicleSummary,
  vehicleEntryExportColumns,
  vehicleEntryExportRow,
} from './vehicle-entry-export';
import {
  approvalHistory,
  endingStep,
  type ApprovalHistoryItem,
} from './approval-history';

type DbClient = PrismaService | any;

const WAREHOUSE_EXPENSE_SCOPES = [
  { key: 'hn', branchIds: [6] },
  { key: 'sg', branchIds: [1] },
  { key: 'vp', branchIds: [4, 7] },
] as const;

const WAREHOUSE_EXPENSE_CATEGORIES = [
  INTERNAL_FINANCE_CATEGORY.DELIVERY_FEE,
  INTERNAL_FINANCE_CATEGORY.FUEL,
  INTERNAL_FINANCE_CATEGORY.VEHICLE_CARE,
  INTERNAL_FINANCE_CATEGORY.OTHER_EXPENSE,
] as const;

/** Điều kiện gom phiếu chi vào Approval tuần theo chi nhánh. */
type WeeklyGatherOptions = {
  eligibleStatuses: string[];
  allowedCategories?: string[];
  requireBothChecks?: boolean;
};

/** Kho: chỉ gom phiếu đã được cả quản lý kho và kế toán kho tick. */
const WAREHOUSE_WEEKLY_OPTIONS: WeeklyGatherOptions = {
  eligibleStatuses: [
    INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
    INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
  ],
  allowedCategories: [...WAREHOUSE_EXPENSE_CATEGORIES],
  requireBothChecks: true,
};

/** Phiếu tick muộn hiện trong hộp thoại trước khi gửi Approval tuần. */
const LATE_WEEKLY_ENTRY_SELECT = {
  id: true,
  code: true,
  occurredAt: true,
  amount: true,
  description: true,
} satisfies Prisma.InternalFinanceEntrySelect;
type LateWeeklyEntry = Prisma.InternalFinanceEntryGetPayload<{
  select: typeof LATE_WEEKLY_ENTRY_SELECT;
}>;

/** Tuần ISO (Thứ hai–Chủ nhật) của ngày yyyy-mm-dd: năm ISO và số tuần. */
export const isoWeekOf = (dateKey: string) => {
  const date = new Date(`${dateKey}T00:00:00Z`);
  // Thứ năm cùng tuần quyết định tuần thuộc năm nào.
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const year = date.getUTCFullYear();
  const week = Math.ceil(
    ((date.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7,
  );
  return { year, week };
};

const addDaysKey = (dateKey: string, days: number) =>
  new Date(Date.parse(`${dateKey}T00:00:00Z`) + days * 86400000)
    .toISOString()
    .slice(0, 10);

// Batch đã hủy không còn phiếu: số phiếu hiển thị là số phiếu lúc hủy.
const withCancelledCount = <
  T extends {
    status: string;
    cancelledEntryIds: number[];
    _count: { entries: number };
  },
>(
  batch: T,
): T =>
  batch.status === INTERNAL_FINANCE_WEEKLY_STATUS.CANCELLED
    ? { ...batch, _count: { entries: batch.cancelledEntryIds.length } }
    : batch;

/** Lý do mặc định khi hủy phiếu Tiền mặt kho không nhập lý do. */
const DEFAULT_RECEIPT_CANCEL_REASON = 'Hủy phiếu tiền mặt kho';

/** Batch chưa gửi Lark bị bỏ hết phiếu: tự hủy (giữ lại) với lý do này. */
const EMPTIED_BATCH_CANCEL_REASON = 'Tự hủy: đã bỏ hết phiếu khỏi batch';

// Đơn Lark kết thúc không duyệt: hiện lý do (bước từ chối / thu hồi cuối).
const ENDED_APPROVAL_STATUSES = ['REJECTED', 'CANCELED', 'DELETED', 'REVERTED'];

// Approval Lark đã kết thúc mà không duyệt: batch tuần được phép hủy.
const CANCELLABLE_WEEKLY_APPROVAL_STATUSES = [
  'CANCELED',
  'REJECTED',
  'DELETED',
  'REVERTED',
  'CREATE_FAILED',
];

type WarehouseExpenseAction =
  | 'view'
  | 'create'
  | 'update'
  | 'mark_issued'
  | 'check_manager'
  | 'check_accountant'
  | 'cancel'
  | 'request_review'
  | 'export';

/** Phiếu chi từ báo đơn không cập nhật theo báo đơn vì đang khóa. */
export type PackingFinanceLock = { code: string; reason: string };

type WeeklyApprovalAction = 'view' | 'prepare' | 'submit';

type WarehouseCashAction =
  | 'view'
  | 'create'
  | 'update'
  | 'post'
  | 'cancel'
  | 'confirm_amount';

@Injectable()
export class InternalFinanceService {
  private readonly logger = new Logger(InternalFinanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cashFlowsService: CashFlowsService,
    private readonly approvalLifecycle: ApprovalLifecycleService,
    private readonly config: ConfigService,
    private readonly codeService: InternalFinanceCodeService,
    private readonly access: FinanceAccessService,
    private readonly internalFund: InternalFundService,
    private readonly vehicles: VehiclesService,
    private readonly fundLedger: InternalFundLedgerService,
    private readonly financeAudit: FinanceAuditService,
  ) {}

  async findAll(query: InternalFinanceQueryDto) {
    const limit = Math.min(query.limit || 50, 100);
    const page = query.page || 1;
    const where = await this.buildEntryWhere(query);
    const direction = query.orderDirection === 'asc' ? 'asc' : 'desc';
    // Sắp xếp theo cột (Thời gian / Số tiền); cùng giá trị thì phiếu mới trước.
    const orderBy: Prisma.InternalFinanceEntryOrderByWithRelationInput[] =
      query.orderBy === 'amount'
        ? [{ amount: direction }, { occurredAt: 'desc' }, { id: 'desc' }]
        : [{ occurredAt: direction }, { id: direction }];

    const [data, total] = await Promise.all([
      this.prisma.internalFinanceEntry.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          branch: { select: { id: true, name: true } },
          customer: { select: { id: true, code: true, name: true } },
          packingSlip: { select: { id: true, code: true } },
          weeklyBatch: {
            select: {
              id: true,
              code: true,
              status: true,
              approvalRequestId: true,
            },
          },
          cashFlow: { select: { id: true, code: true, status: true } },
          cashIssuer: { select: { id: true, name: true } },
          managerReviewer: { select: { id: true, name: true } },
          accountantReviewer: { select: { id: true, name: true } },
          attachments: activeAttachments,
          invoiceLinks: activeInvoiceLinks({
            include: {
              invoice: {
                select: { id: true, code: true, customerId: true },
              },
            },
          }),
          reviews: {
            orderBy: { createdAt: 'desc' },
            take: 10,
            include: { reviewer: { select: { id: true, name: true } } },
          },
        },
      }),
      this.prisma.internalFinanceEntry.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit,
    };
  }

  async getSummary(query: InternalFinanceQueryDto) {
    const where: any = await this.buildEntryWhere(query);
    // Phiếu đã hủy / bị từ chối không tính vào tổng.
    const conditions = [
      ...(Array.isArray(where.AND) ? where.AND : []),
      ...(query.status
        ? []
        : [
            {
              status: {
                notIn: [
                  INTERNAL_FINANCE_STATUS.CANCELLED,
                  INTERNAL_FINANCE_STATUS.REJECTED,
                ],
              },
            },
          ]),
    ];
    const withCondition = (condition: any) =>
      conditions.length ? { AND: [...conditions, condition] } : condition;
    const [receipt, expense, posted, missingEvidence] = await Promise.all([
      this.prisma.internalFinanceEntry.aggregate({
        where: withCondition({
          direction: INTERNAL_FINANCE_DIRECTION.RECEIPT,
        }),
        _sum: { amount: true },
      }),
      this.prisma.internalFinanceEntry.aggregate({
        where: withCondition({
          direction: INTERNAL_FINANCE_DIRECTION.EXPENSE,
        }),
        _sum: { amount: true },
      }),
      this.prisma.internalFinanceEntry.aggregate({
        where: withCondition({ status: INTERNAL_FINANCE_STATUS.POSTED }),
        _sum: { amount: true },
      }),
      this.prisma.internalFinanceEntry.aggregate({
        where: withCondition({
          evidenceStatus: INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING,
        }),
        _sum: { amount: true },
      }),
    ]);
    const summary = {
      receipt: Number(receipt._sum.amount || 0),
      expense: Number(expense._sum.amount || 0),
      posted: Number(posted._sum.amount || 0),
      missingEvidence: Number(missingEvidence._sum.amount || 0),
    };
    return { ...summary, balance: summary.receipt - summary.expense };
  }

  async createManualReceipt(dto: CreateManualReceiptDto, userId: number) {
    const invoiceIds = [...new Set(dto.invoiceIds || [])];
    await this.validateBranch(dto.branchId);
    if (dto.method === 'cash' && !dto.cashSource?.trim()) {
      throw new BadRequestException('Phiếu thu tiền mặt phải có nguồn tiền');
    }
    let resolvedCustomerId = dto.customerId;
    if (invoiceIds.length > 0) {
      const invoices = await this.prisma.invoice.findMany({
        where: { id: { in: invoiceIds } },
        select: { id: true, customerId: true },
      });
      if (invoices.length !== invoiceIds.length) {
        throw new BadRequestException('Có hóa đơn không tồn tại');
      }
      const customerIds = new Set(
        invoices.map((invoice) => invoice.customerId),
      );
      if (customerIds.size > 1) {
        throw new BadRequestException(
          'Các hóa đơn phải thuộc cùng một khách hàng',
        );
      }
      resolvedCustomerId = invoices[0]?.customerId ?? resolvedCustomerId;
    }

    return this.prisma.$transaction(async (tx) => {
      const occurredAt = new Date(dto.occurredAt);
      const code = await this.codeService.nextCode(tx, {
        direction: INTERNAL_FINANCE_DIRECTION.RECEIPT,
        category: INTERNAL_FINANCE_CATEGORY.MANUAL_RECEIPT,
        branchId: dto.branchId,
        occurredAt,
      });
      const created = await tx.internalFinanceEntry.create({
        data: {
          code,
          direction: INTERNAL_FINANCE_DIRECTION.RECEIPT,
          category: INTERNAL_FINANCE_CATEGORY.MANUAL_RECEIPT,
          subCategory: INTERNAL_FINANCE_SUBCATEGORY.OTHER,
          branchId: dto.branchId,
          amount: dto.amount,
          occurredAt,
          sourceType: 'MANUAL_RECEIPT',
          sourceKey: `MANUAL_RECEIPT:${randomUUID()}`,
          sourceSnapshot: this.toJson({
            ...(dto.sourceSnapshot || {}),
            method: dto.method,
            ...(dto.cashSource ? { cashSource: dto.cashSource } : {}),
          }),
          description: dto.description,
          evidenceStatus: INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE,
          status: INTERNAL_FINANCE_STATUS.ACCOUNTANT_APPROVED,
          requiresEvidence: false,
          customerId: resolvedCustomerId,
          createdBy: userId,
          attachments: dto.attachments?.length
            ? {
                create: dto.attachments.map((file) => ({
                  kind: file.kind || 'EVIDENCE',
                  fileUrl: file.fileUrl,
                  fileName: file.fileName,
                  fileType: file.fileType,
                  fileSize: file.fileSize,
                  createdBy: userId,
                })),
              }
            : undefined,
          invoiceLinks: invoiceIds.length
            ? { create: invoiceIds.map((invoiceId) => ({ invoiceId })) }
            : undefined,
          reviews: {
            create: {
              role: INTERNAL_FINANCE_REVIEW_ROLE.ACCOUNTANT,
              decision: INTERNAL_FINANCE_REVIEW_DECISION.APPROVE,
              note: 'Phiếu thu thủ công được đánh dấu đã kiểm tra kế toán khi tạo.',
              reviewerId: userId,
            },
          },
        },
        include: this.entryInclude(),
      });
      await this.financeAudit.write(
        tx,
        this.entryCreateLog(created, auditActor.user(userId), {
          invoiceIds,
        }),
      );
      return created;
    });
  }

  async listWarehouseReceipts(query: InternalFinanceQueryDto) {
    const limit = Math.min(query.limit || 50, 100);
    const page = query.page || 1;
    const branchIds = (
      query.branchIds?.length ? query.branchIds : [...CASH_RECEIPT_BRANCH_IDS]
    ).filter((id) =>
      (CASH_RECEIPT_BRANCH_IDS as readonly number[]).includes(id),
    );
    const emptyTotals = { amount: 0, confirmedAmount: 0, difference: 0 };
    if (!branchIds.length)
      return { data: [], total: 0, page, limit, totals: emptyTotals };

    const conditions: any[] = [
      { direction: INTERNAL_FINANCE_DIRECTION.RECEIPT },
      { branchId: { in: branchIds } },
      { sourceType: { in: ['PACKING_SLIP', 'MANUAL_RECEIPT'] } },
      {
        category: {
          in: [
            INTERNAL_FINANCE_CATEGORY.CUSTOMER_RECEIPT,
            INTERNAL_FINANCE_CATEGORY.MANUAL_RECEIPT,
          ],
        },
      },
    ];
    if (query.receiptStatus === 'POSTED') {
      conditions.push({
        OR: [
          { status: INTERNAL_FINANCE_STATUS.POSTED },
          { cashFlowId: { not: null } },
        ],
      });
    } else if (query.receiptStatus === 'CANCELLED') {
      conditions.push({ status: INTERNAL_FINANCE_STATUS.CANCELLED });
    } else if (query.receiptStatus === 'OPEN') {
      conditions.push({
        cashFlowId: null,
        status: {
          notIn: [
            INTERNAL_FINANCE_STATUS.CANCELLED,
            INTERNAL_FINANCE_STATUS.REJECTED,
            INTERNAL_FINANCE_STATUS.POSTED,
          ],
        },
      });
    }
    if (query.confirmStatus === 'UNCONFIRMED') {
      conditions.push({ confirmedAmount: null });
    } else if (query.confirmStatus === 'CONFIRMED') {
      conditions.push({ confirmedAmount: { not: null } });
    } else if (query.confirmStatus === 'DIFFERENT') {
      // Prisma không so sánh hai cột: lấy id phiếu có số xác nhận khác số báo đơn.
      const rows = await this.prisma.$queryRaw<Array<{ id: number }>>`
        SELECT id FROM internal_finance_entries
        WHERE "confirmedAmount" IS NOT NULL
          AND "confirmedAmount" <> amount
          AND direction = 'RECEIPT'
          AND "branchId" IN (${Prisma.join(branchIds)})`;
      conditions.push({ id: { in: rows.map((row) => Number(row.id)) } });
    }
    if (query.fromDate || query.toDate) {
      const occurredAt: Record<string, Date> = {};
      if (query.fromDate) occurredAt.gte = fundDayStart(query.fromDate);
      if (query.toDate) occurredAt.lt = this.nextFundDayStart(query.toDate);
      conditions.push({ occurredAt });
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      const customerIds = await searchCustomerIds(this.prisma, search);
      conditions.push({
        OR: [
          { code: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
          { customerId: { in: customerIds } },
          { packingSlip: { code: { contains: search, mode: 'insensitive' } } },
          {
            invoiceLinks: {
              some: {
                ...ACTIVE_ROW,
                invoice: { code: { contains: search, mode: 'insensitive' } },
              },
            },
          },
        ],
      });
    }

    const where = { AND: conditions };
    // Dòng tổng: mọi phiếu khớp bộ lọc, trừ phiếu đã hủy (trừ khi đang lọc
    // đúng phiếu đã hủy).
    const totalConditions =
      query.receiptStatus === 'CANCELLED'
        ? conditions
        : [
            ...conditions,
            { status: { not: INTERNAL_FINANCE_STATUS.CANCELLED } },
          ];
    const [rows, total, sums, confirmedSums] = await Promise.all([
      this.warehouseReceiptPage(where, query, page, limit),
      this.prisma.internalFinanceEntry.count({ where }),
      this.prisma.internalFinanceEntry.aggregate({
        where: { AND: totalConditions },
        _sum: { amount: true },
      }),
      this.prisma.internalFinanceEntry.aggregate({
        where: {
          AND: [...totalConditions, { confirmedAmount: { not: null } }],
        },
        _sum: { amount: true, confirmedAmount: true },
      }),
    ]);
    const confirmedAmount = Number(confirmedSums._sum.confirmedAmount || 0);
    return {
      data: await this.decorateWarehouseRows(rows),
      total,
      page,
      limit,
      totals: {
        amount: Number(sums._sum.amount || 0),
        confirmedAmount,
        // Như cột Chênh lệch: số báo đơn − số xác nhận (dương = thiếu).
        difference: Number(confirmedSums._sum.amount || 0) - confirmedAmount,
      },
    };
  }

  /**
   * Một trang phiếu tiền mặt kho theo cột sắp xếp. Phiếu chưa xác nhận (không
   * có số xác nhận / chênh lệch) luôn nằm cuối khi sắp theo hai cột đó.
   */
  private async warehouseReceiptPage(
    where: Prisma.InternalFinanceEntryWhereInput,
    query: InternalFinanceQueryDto,
    page: number,
    limit: number,
  ) {
    const direction = query.orderDirection === 'asc' ? 'asc' : 'desc';
    const include = this.warehouseInclude();
    if (query.orderBy === 'difference') {
      // Chênh lệch là phép trừ hai cột, Prisma không sắp được: lấy số của mọi
      // phiếu khớp lọc, sắp ở đây rồi mới tải trang cần hiện.
      const keys = await this.prisma.internalFinanceEntry.findMany({
        where,
        select: { id: true, amount: true, confirmedAmount: true },
      });
      const sign = direction === 'asc' ? 1 : -1;
      const ids = keys
        .map((row) => ({
          id: row.id,
          diff:
            row.confirmedAmount === null
              ? null
              : Number(row.amount) - Number(row.confirmedAmount),
        }))
        .sort((a, b) => {
          if (a.diff === null || b.diff === null)
            return a.diff === b.diff ? b.id - a.id : a.diff === null ? 1 : -1;
          return sign * (a.diff - b.diff) || b.id - a.id;
        })
        .slice((page - 1) * limit, page * limit)
        .map((row) => row.id);
      const found = await this.prisma.internalFinanceEntry.findMany({
        where: { id: { in: ids } },
        include,
      });
      const byId = new Map(found.map((row) => [row.id, row]));
      return ids.flatMap((id) => byId.get(id) ?? []);
    }
    const orderBy: Prisma.InternalFinanceEntryOrderByWithRelationInput[] =
      query.orderBy === 'amount'
        ? [{ amount: direction }, { occurredAt: 'desc' }, { id: 'desc' }]
        : query.orderBy === 'confirmedAmount'
          ? [
              { confirmedAmount: { sort: direction, nulls: 'last' } },
              { occurredAt: 'desc' },
              { id: 'desc' },
            ]
          : [{ occurredAt: 'desc' }, { id: 'desc' }];
    return this.prisma.internalFinanceEntry.findMany({
      where,
      orderBy,
      skip: (page - 1) * limit,
      take: limit,
      include,
    });
  }

  async getWarehouseReceipt(id: number) {
    const entry = await this.prisma.internalFinanceEntry.findUnique({
      where: { id },
      include: this.warehouseInclude(),
    });
    if (!entry || !this.isWarehouseReceipt(entry)) {
      throw new NotFoundException('Không tìm thấy phiếu thu tiền mặt');
    }
    const [decorated] = await this.decorateWarehouseRows([entry]);
    if (this.isWarehouseSale(decorated)) {
      return { ...decorated, allocatableInvoices: [] };
    }
    const customerIds = this.customerIdsFromEntry(decorated);
    const allocatableInvoices = customerIds.length
      ? await this.prisma.invoice.findMany({
          where: {
            customerId: { in: customerIds },
            debtAmount: { gt: 0 },
            status: { not: INVOICE_STATUS.CANCELLED },
          },
          select: {
            id: true,
            code: true,
            customerId: true,
            debtAmount: true,
            purchaseDate: true,
          },
          orderBy: [{ purchaseDate: 'asc' }, { id: 'asc' }],
        })
      : [];
    // Hóa đơn của phiếu giao hàng hiện mặc định; hóa đơn khác bấm mới hiện.
    const linkedIds = new Set<number>([
      ...(decorated.invoiceLinks || []).map((link: any) =>
        Number(link.invoiceId ?? link.invoice?.id),
      ),
      ...(Array.isArray(this.snapshotOf(decorated).invoiceIds)
        ? (this.snapshotOf(decorated).invoiceIds as unknown[]).map(Number)
        : []),
    ]);
    return {
      ...decorated,
      allocatableInvoices: allocatableInvoices.map((invoice) => ({
        ...invoice,
        inPackingSlip: linkedIds.has(invoice.id),
      })),
    };
  }

  /**
   * Kế toán kho xác nhận số tiền mặt thực nhận của phiếu thu: đúng số báo đơn
   * (MATCH), tự nhập (MANUAL) hoặc bỏ xác nhận (CLEAR). Phiếu thu chỉ lập theo
   * số này; phiếu đã lập / đã hủy thì không đổi được.
   */
  async confirmWarehouseReceiptAmount(
    id: number,
    dto: ConfirmWarehouseReceiptAmountDto,
    userId: number,
  ) {
    const entry = await this.getOpenWarehouseReceipt(id);
    let data: Prisma.InternalFinanceEntryUncheckedUpdateInput;
    if (dto.mode === 'CLEAR') {
      data = {
        confirmedAmount: null,
        confirmedMode: null,
        confirmedBy: null,
        confirmedAt: null,
      };
    } else {
      const amount =
        dto.mode === 'MATCH' ? Number(entry.amount) : Number(dto.amount);
      if (!Number.isFinite(amount) || amount < 0) {
        throw new BadRequestException('Số tiền xác nhận không hợp lệ');
      }
      data = {
        confirmedAmount: amount,
        confirmedMode: dto.mode,
        confirmedBy: userId,
        confirmedAt: new Date(),
      };
    }
    const actor = auditActor.user(userId);
    return this.prisma.$transaction(async (tx) => {
      const review = await tx.internalFinanceReview.create({
        data: {
          entryId: id,
          role: INTERNAL_FINANCE_REVIEW_ROLE.ACCOUNTANT,
          decision: dto.mode === 'CLEAR' ? 'CLEAR_CONFIRM' : 'CONFIRM_AMOUNT',
          reason:
            dto.mode === 'CLEAR'
              ? 'Bỏ xác nhận số tiền thực nhận'
              : `Xác nhận thực nhận ${Number(data.confirmedAmount)}`,
          reviewerId: userId,
        },
      });
      await tx.internalFinanceEntry.update({ where: { id }, data });
      // Tiền mặt vào quỹ kho ngay khi kế toán kho xác nhận số thực nhận.
      await this.syncWarehouseReceiptFund(tx, id, userId, actor);
      const updated = await tx.internalFinanceEntry.findUnique({
        where: { id },
        include: this.warehouseInclude(),
      });
      const code = entry.code ?? `#${id}`;
      await this.financeAudit.write(tx, {
        ...(dto.mode === 'CLEAR'
          ? {
              action: 'FIN_ENTRY_CONFIRM_CLEAR' as const,
              params: { code },
            }
          : {
              action: 'FIN_ENTRY_CONFIRM_AMOUNT' as const,
              params: { code, amount: Number(data.confirmedAmount) },
            }),
        ...this.entryAudit(entry, actor),
        changes: this.financeAudit.diff(
          FINANCE_AUDIT_ENTITY.ENTRY,
          { confirmedAmount: entry.confirmedAmount ?? null },
          {
            confirmedAmount:
              updated?.confirmedAmount ?? data.confirmedAmount ?? null,
          },
        ),
        metadata: { mode: dto.mode, reviewId: review?.id ?? null },
      });
      const [decorated] = await this.decorateWarehouseRows([updated]);
      return decorated;
    });
  }

  /**
   * Dòng quỹ "Thu tiền khách" của phiếu Tiền mặt kho theo số kế toán kho xác
   * nhận: có xác nhận (> 0) thì ghi quỹ ngày báo đơn; đổi số / ngày / kho thì
   * hủy dòng cũ ghi lại; bỏ xác nhận hoặc hủy phiếu thì rút khỏi quỹ. Phiếu đã
   * lập giữ nguyên. Dòng đồng bộ từ Lark hoặc đã ghi trên sổ quỹ Lark thì không
   * ghi quỹ lần hai; phiếu văn phòng có ngày thu trước mốc sổ quỹ
   * (`larkLedgerCutoff`) cũng vậy.
   */
  private async syncWarehouseReceiptFund(
    tx: Prisma.TransactionClient,
    entryId: number,
    userId: number,
    actor?: AuditActor,
  ) {
    const entry = await tx.internalFinanceEntry.findUnique({
      where: { id: entryId },
    });
    if (
      !entry ||
      entry.direction !== INTERNAL_FINANCE_DIRECTION.RECEIPT ||
      entry.status === INTERNAL_FINANCE_STATUS.POSTED
    )
      return;
    const key = this.warehouseReceiptFundKey(entryId);
    const current = await tx.internalFundTransaction.findUnique({
      where: { sourceKey: key },
    });
    // Văn phòng: tiền thu trước mốc sổ quỹ đã nằm trong sổ quỹ Lark.
    const beforeOfficeLedger =
      (OFFICE_BRANCH_IDS as readonly number[]).includes(entry.branchId) &&
      new Date(entry.occurredAt) < larkLedgerCutoff(entry.branchId);
    const skip =
      entry.status === INTERNAL_FINANCE_STATUS.CANCELLED ||
      String(entry.sourceKey || '').startsWith('LARK_CASH:') ||
      isLarkLedgerRecorded(entry) ||
      beforeOfficeLedger;
    const amount =
      skip || entry.confirmedAmount === null
        ? 0
        : Number(entry.confirmedAmount);
    if (
      current &&
      Number(current.amount) === amount &&
      current.branchId === entry.branchId &&
      new Date(current.occurredAt).getTime() ===
        new Date(entry.occurredAt).getTime()
    )
      return;
    if (current)
      await this.fundLedger.cancelBySource(
        tx,
        key,
        userId,
        amount > 0
          ? 'Kế toán kho đổi số tiền thực nhận'
          : beforeOfficeLedger
            ? 'Ngày thu trước mốc sổ quỹ: đã ghi trên sổ quỹ Lark'
            : 'Bỏ xác nhận số tiền thực nhận',
        actor,
      );
    if (amount > 0)
      await this.fundLedger.postSystemTransaction(tx, {
        branchId: entry.branchId,
        transactionType: 'RECEIPT',
        codeKind: 'THU',
        amount,
        occurredAt: new Date(entry.occurredAt),
        description: entry.description || entry.code,
        sourceType: FUND_SOURCE_TYPE.WAREHOUSE_CASH_RECEIPT,
        sourceKey: key,
        sourceId: String(entryId),
        entryId,
        userId,
        ...(actor ? { auditActor: actor } : {}),
      });
  }

  /**
   * Điều kiện lọc phiếu chi kho theo quyền + bộ lọc (danh sách và báo cáo).
   * Xuất file: chỉ các kho vừa xem được vừa có quyền xuất.
   */
  private async warehouseExpenseConditions(
    query: WarehouseExpenseQueryDto,
    user: any,
    action: 'view' | 'export' = 'view',
  ): Promise<any[]> {
    const viewBranches = await this.allowedWarehouseExpenseBranches(
      user,
      'view',
    );
    const allowedBranches =
      action === 'view'
        ? viewBranches
        : (await this.allowedWarehouseExpenseBranches(user, action)).filter(
            (id) => viewBranches.includes(id),
          );
    const verb = action === 'export' ? 'xuất file' : 'xem';
    if (!allowedBranches.length) {
      throw new ForbiddenException(`Không có quyền ${verb} phiếu chi kho`);
    }
    if (
      query.branchId !== undefined &&
      !allowedBranches.includes(Number(query.branchId))
    ) {
      throw new ForbiddenException(
        `Không có quyền ${verb} phiếu chi của chi nhánh này`,
      );
    }
    const branchIds = query.branchId
      ? [Number(query.branchId)]
      : allowedBranches;
    const conditions: any[] = [
      { direction: INTERNAL_FINANCE_DIRECTION.EXPENSE },
      { branchId: { in: branchIds } },
      {
        OR: [
          { category: { in: [...WAREHOUSE_EXPENSE_CATEGORIES] } },
          // Văn phòng: khoản chi tiền mặt từ đơn PHIẾU CHI Lark là phiếu chi
          // văn phòng (không có báo đơn, xe hay Approval tuần).
          {
            branchId: { in: [...OFFICE_BRANCH_IDS] },
            category: INTERNAL_FINANCE_CATEGORY.CASH_FUND_EXPENSE,
          },
        ],
      },
      {
        NOT: {
          branchId: { in: [...OFFICE_BRANCH_IDS] },
          category: { in: ['DELIVERY_FEE', 'FUEL', 'VEHICLE_CARE'] },
        },
      },
      // Sửa chữa xe từ đơn PHIẾU CHI Lark chỉ xem ở Xe cộ: tiền đã đi theo đơn
      // Lark (quỹ hoặc chuyển khoản), không phải khoản kho chờ chi.
      {
        NOT: {
          category: INTERNAL_FINANCE_CATEGORY.VEHICLE_CARE,
          sourceType: LARK_APPROVAL_SOURCE_TYPE,
        },
      },
    ];
    if (query.category) conditions.push({ category: query.category });
    if (query.status) conditions.push({ status: query.status });
    // Phiếu đã hủy chỉ hiện khi lọc đúng trạng thái đó hoặc tìm theo mã
    // (link "Mở phiếu chi" trong tin Lark).
    else if (!query.search?.trim()) {
      conditions.push({
        status: { not: INTERNAL_FINANCE_STATUS.CANCELLED },
      });
    }
    if (query.cashIssued === 'ISSUED') {
      conditions.push({ cashIssued: true });
    } else if (query.cashIssued === 'NOT_ISSUED') {
      conditions.push({ cashIssued: false });
    }
    if (query.checkStatus === 'CHECKED') {
      conditions.push({
        managerReviewedAt: { not: null },
        accountantReviewedAt: { not: null },
      });
    } else if (query.checkStatus === 'UNCHECKED') {
      conditions.push({
        OR: [{ managerReviewedAt: null }, { accountantReviewedAt: null }],
      });
    }
    if (query.payerId) conditions.push({ payerId: query.payerId });
    if (query.expenseItem) conditions.push({ expenseItem: query.expenseItem });
    if (query.vehicleId) conditions.push({ vehicleId: query.vehicleId });
    if (query.fromDate || query.toDate) {
      const occurredAt: Record<string, Date> = {};
      if (query.fromDate) {
        occurredAt.gte = fundDayStart(query.fromDate);
      }
      if (query.toDate) {
        occurredAt.lt = this.nextFundDayStart(query.toDate);
      }
      conditions.push({ occurredAt });
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      conditions.push({
        OR: [
          { code: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
          { note: { contains: search, mode: 'insensitive' } },
          { vehicleName: { contains: search, mode: 'insensitive' } },
          // Phiếu cũ lưu mã loại phí ("FEE_GUI_BEN - …"): tìm "Phí gửi bến" vẫn ra.
          ...Object.entries(PACKING_FEE_LABELS)
            .filter(([, label]) =>
              label.toLowerCase().includes(search.toLowerCase()),
            )
            .map(([code]) => ({
              description: { contains: code },
            })),
          {
            packingSlip: {
              code: { contains: search, mode: 'insensitive' },
            },
          },
        ],
      });
    }

    return conditions;
  }

  /**
   * Báo cáo nhanh "ai đã chi bao nhiêu": cộng tiền theo người chi trên toàn bộ
   * phiếu khớp bộ lọc của trang Phiếu chi kho.
   */
  async warehouseExpensePayerSummary(
    query: WarehouseExpenseQueryDto,
    user: any,
  ) {
    return this.payerSummaryFor(
      await this.warehouseExpenseConditions(query, user),
    );
  }

  private async payerSummaryFor(conditions: any[]) {
    const groups = await this.prisma.internalFinanceEntry.groupBy({
      by: ['payerId'],
      where: { AND: conditions },
      _sum: { amount: true },
      _count: { _all: true },
    });
    const ids = groups
      .map((group) => group.payerId)
      .filter((id): id is number => id !== null);
    const users = ids.length
      ? await this.prisma.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(users.map((item) => [item.id, item.name]));
    const rows = groups
      .map((group) => ({
        payerId: group.payerId,
        name:
          group.payerId === null
            ? 'Chưa có người chi'
            : names.get(group.payerId) || `#${group.payerId}`,
        count: group._count._all,
        amount: Number(group._sum.amount || 0),
      }))
      .sort((a, b) =>
        a.payerId === null
          ? 1
          : b.payerId === null
            ? -1
            : a.name.localeCompare(b.name, 'vi'),
      );
    return {
      rows,
      total: rows.reduce((sum, row) => sum + row.amount, 0),
      count: rows.reduce((sum, row) => sum + row.count, 0),
    };
  }

  async listWarehouseExpenses(query: WarehouseExpenseQueryDto, user: any) {
    const page = query.page || 1;
    const limit = Math.min(query.limit || 50, 100);
    const conditions = await this.warehouseExpenseConditions(query, user);
    const where = { AND: conditions };
    const orderBy = this.warehouseExpenseOrderBy(query);
    const [data, total, sums, issued] = await Promise.all([
      this.prisma.internalFinanceEntry.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        include: this.warehouseExpenseInclude(),
      }),
      this.prisma.internalFinanceEntry.count({ where }),
      this.prisma.internalFinanceEntry.aggregate({
        where,
        _sum: { amount: true },
      }),
      this.prisma.internalFinanceEntry.aggregate({
        where: { AND: [...conditions, { cashIssued: true }] },
        _sum: { amount: true },
      }),
    ]);
    // Tổng của toàn bộ phiếu khớp bộ lọc (dòng tổng dưới tên cột).
    const totals = {
      amount: Number(sums._sum.amount || 0),
      issuedAmount: Number(issued._sum.amount || 0),
    };
    const periods = await loadFuelAdvancePeriods(this.prisma);
    return {
      // Phiếu xăng Kho HN trong khoảng bật: trừ vào tiền ứng xăng, không có "Đã chi".
      data: data.map((row) => ({
        ...row,
        fuelAdvance: isFuelAdvanceEntry(row, periods),
        // Đã tách khỏi tiền ứng, vào Approval tuần (nút trả về).
        fuelAdvanceExcluded: isFuelAdvanceExcluded(row, periods),
      })),
      total,
      page,
      limit,
      totals,
    };
  }

  /** Sắp xếp theo cột (Ngày chi / Số tiền); cùng giá trị thì phiếu mới trước. */
  private warehouseExpenseOrderBy(
    query: WarehouseExpenseQueryDto,
  ): Prisma.InternalFinanceEntryOrderByWithRelationInput[] {
    const direction = query.orderDirection === 'asc' ? 'asc' : 'desc';
    return query.orderBy === 'amount'
      ? [{ amount: direction }, { occurredAt: 'desc' }, { id: 'desc' }]
      : [{ occurredAt: direction }, { id: direction }];
  }

  /**
   * Xuất Excel toàn bộ phiếu chi kho khớp bộ lọc (mọi trang, cùng thứ tự với
   * bảng). Sheet 2: tổng theo người chi.
   */
  async exportWarehouseExpenses(
    query: WarehouseExpenseQueryDto,
    user: any,
    res: Response,
  ): Promise<void> {
    // Kiểm quyền trước khi đặt header để lỗi vẫn trả JSON như thường.
    const conditions = await this.warehouseExpenseConditions(
      query,
      user,
      'export',
    );
    const where = { AND: conditions };
    const orderBy = this.warehouseExpenseOrderBy(query);
    // Số cột "Chứng từ n" = số chứng từ nhiều nhất của một phiếu.
    const attachmentGroups =
      await this.prisma.internalFinanceAttachment.groupBy({
        by: ['entryId'],
        where: { entry: where, ...ACTIVE_ROW },
        _count: { _all: true },
      });
    const attachmentColumns = attachmentGroups.reduce(
      (max, group) => Math.max(max, group._count._all),
      0,
    );
    const payerSummary = await this.payerSummaryFor(conditions);

    const stamp = new Date(Date.now() + 7 * 3600 * 1000)
      .toISOString()
      .slice(0, 16)
      .replace(/[-:]/g, '')
      .replace('T', '-');
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=PhieuChiKho_${stamp}.xlsx`,
    );

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const headerStyle = (row: ExcelJS.Row) => {
      row.font = { bold: true };
      row.alignment = { vertical: 'middle', wrapText: true };
      row.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFD9E1F2' },
      };
    };

    const columns = warehouseExpenseExportColumns(attachmentColumns);
    const sheet = workbook.addWorksheet('Phiếu chi kho', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = columns;
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: columns.length },
    };
    headerStyle(sheet.getRow(1));
    sheet.getRow(1).commit();
    for (const key of ['quantity', 'unitPrice', 'amount'])
      sheet.getColumn(key).numFmt = '#,##0';

    const BATCH_SIZE = 500;
    let stt = 0;
    let totalAmount = 0;
    for (let skip = 0; ; skip += BATCH_SIZE) {
      const batch = await this.prisma.internalFinanceEntry.findMany({
        where,
        orderBy,
        skip,
        take: BATCH_SIZE,
        select: WAREHOUSE_EXPENSE_EXPORT_SELECT,
      });
      for (const entry of batch) {
        stt += 1;
        totalAmount += Number(entry.amount);
        const { row, dateHasTime } = warehouseExpenseExportRow(entry, stt);
        const excelRow = sheet.addRow(row);
        excelRow.getCell('date').numFmt = dateHasTime
          ? 'dd/mm/yyyy hh:mm'
          : 'dd/mm/yyyy';
        for (let index = 1; index <= entry.attachments.length; index++)
          excelRow.getCell(`file${index}`).font = {
            color: { argb: 'FF0563C1' },
            underline: true,
          };
        excelRow.commit();
      }
      if (batch.length < BATCH_SIZE) break;
    }
    const totalRow = sheet.addRow({
      code: `Tổng cộng (${stt} phiếu)`,
      amount: totalAmount,
    });
    totalRow.font = { bold: true };
    totalRow.commit();
    sheet.commit();

    const payerSheet = workbook.addWorksheet('Theo người chi', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    payerSheet.columns = [
      { header: 'Người chi', key: 'name', width: 28 },
      { header: 'Số phiếu', key: 'count', width: 10 },
      { header: 'Số tiền', key: 'amount', width: 16 },
    ];
    headerStyle(payerSheet.getRow(1));
    payerSheet.getRow(1).commit();
    payerSheet.getColumn('amount').numFmt = '#,##0';
    for (const item of payerSummary.rows)
      payerSheet
        .addRow({ name: item.name, count: item.count, amount: item.amount })
        .commit();
    const payerTotal = payerSheet.addRow({
      name: 'Tổng cộng',
      count: payerSummary.count,
      amount: payerSummary.total,
    });
    payerTotal.font = { bold: true };
    payerTotal.commit();
    payerSheet.commit();

    await workbook.commit();
  }

  async createWarehouseExpense(dto: CreateWarehouseExpenseDto, user: any) {
    await this.assertWarehouseExpensePermission(user, dto.branchId, 'create');
    await this.validateBranch(dto.branchId);
    const money = this.resolveExpenseAmount(
      dto.amount,
      dto.quantity,
      dto.unitPrice,
    );
    await this.assertPayer(dto.payerId);
    return this.createManualEntry({
      direction: INTERNAL_FINANCE_DIRECTION.EXPENSE,
      category: INTERNAL_FINANCE_CATEGORY.OTHER_EXPENSE,
      subCategory: INTERNAL_FINANCE_SUBCATEGORY.OTHER,
      branchId: dto.branchId,
      amount: money.amount,
      occurredAt: dto.occurredAt,
      sourceType: 'MANUAL_EXPENSE',
      description: dto.description.trim(),
      attachments: dto.attachments,
      expenseItem: dto.expenseItem,
      quantity: money.quantity,
      unitPrice: money.unitPrice,
      note: dto.note?.trim() || undefined,
      payerId: dto.payerId ?? user.id,
      userId: user.id,
      actor: auditActor.user(user),
    });
  }

  async updateWarehouseExpense(
    id: number,
    dto: UpdateWarehouseExpenseDto,
    user: any,
  ) {
    const branchHint = await this.prisma.internalFinanceEntry.findUnique({
      where: { id },
      select: { branchId: true },
    });
    if (!branchHint) throw new NotFoundException('Không tìm thấy khoản chi');
    await this.assertWarehouseExpensePermission(
      user,
      branchHint.branchId,
      'update',
    );
    return this.prisma.$transaction(async (tx) => {
      await this.internalFund.lockBranch(tx, [branchHint.branchId]);
      const entry = await tx.internalFinanceEntry.findUnique({
        where: { id },
        include: { weeklyBatch: true },
      });
      if (!entry || entry.direction !== INTERNAL_FINANCE_DIRECTION.EXPENSE) {
        throw new NotFoundException('Không tìm thấy khoản chi');
      }
      if (entry.sourceType === LARK_APPROVAL_SOURCE_TYPE)
        throw new BadRequestException(LARK_APPROVAL_LOCK_REASON);
      if (entry.sourceType !== 'MANUAL_EXPENSE') {
        throw new BadRequestException(
          'Khoản chi từ báo đơn, xăng dầu hoặc chăm sóc xe phải sửa tại nguồn phát sinh',
        );
      }
      this.assertExpenseOpenForEdit(entry);
      const touchesMoney =
        dto.amount !== undefined ||
        dto.quantity !== undefined ||
        dto.unitPrice !== undefined;
      const money = touchesMoney
        ? this.resolveExpenseAmount(
            dto.amount ?? Number(entry.amount),
            dto.quantity !== undefined
              ? dto.quantity
              : numberOrNull(entry.quantity),
            dto.unitPrice !== undefined
              ? dto.unitPrice
              : numberOrNull(entry.unitPrice),
          )
        : null;
      await this.assertPayer(dto.payerId);
      // Chứng từ bị bỏ giữ lại dòng (removedAt), không xóa cứng.
      const files = dto.attachments
        ? await syncEntryAttachments(tx, id, dto.attachments, user.id)
        : null;
      const updated = await tx.internalFinanceEntry.update({
        where: { id },
        data: {
          amount: money?.amount,
          quantity: money ? money.quantity : undefined,
          unitPrice: money ? money.unitPrice : undefined,
          expenseItem: dto.expenseItem,
          note: dto.note !== undefined ? dto.note.trim() || null : undefined,
          payerId: dto.payerId,
          occurredAt: dto.occurredAt ? new Date(dto.occurredAt) : undefined,
          description:
            dto.description !== undefined ? dto.description.trim() : undefined,
          evidenceStatus: dto.attachments
            ? dto.attachments.length
              ? INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE
              : INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING
            : undefined,
        },
        include: this.warehouseExpenseInclude(),
      });
      await this.financeAudit.write(
        tx,
        this.entryUpdateLog(entry, updated, auditActor.user(user), { files }),
      );
      return updated;
    });
  }

  async createWarehouseReceipt(dto: CreateWarehouseReceiptDto, userId: number) {
    this.assertWarehouseBranch(dto.branchId);
    const sale = dto.receiptKind === 'WAREHOUSE_SALE';
    const customers = sale
      ? { customerIds: [] as number[], invoiceIds: [] as number[] }
      : await this.resolveWarehouseCustomers(dto.customers || []);
    return this.prisma.$transaction(async (tx) => {
      const occurredAt = new Date(dto.occurredAt);
      const code = await this.codeService.nextCode(tx, {
        direction: INTERNAL_FINANCE_DIRECTION.RECEIPT,
        category: INTERNAL_FINANCE_CATEGORY.MANUAL_RECEIPT,
        branchId: dto.branchId,
        occurredAt,
      });
      const created = await tx.internalFinanceEntry.create({
        data: {
          code,
          direction: INTERNAL_FINANCE_DIRECTION.RECEIPT,
          category: INTERNAL_FINANCE_CATEGORY.MANUAL_RECEIPT,
          subCategory: sale
            ? INTERNAL_FINANCE_SUBCATEGORY.WAREHOUSE_ITEM_SALE
            : INTERNAL_FINANCE_SUBCATEGORY.OTHER,
          branchId: dto.branchId,
          amount: dto.amount,
          occurredAt,
          sourceType: 'MANUAL_RECEIPT',
          sourceKey: `MANUAL_RECEIPT:${randomUUID()}`,
          sourceSnapshot: this.toJson({
            method: 'cash',
            note: dto.note || '',
            customerIds: customers.customerIds,
            receiptKind: sale ? 'WAREHOUSE_SALE' : 'CUSTOMER',
            manual: true,
          }),
          description:
            dto.description?.trim() || (sale ? 'Bán đồ kho' : 'Thu tiền mặt'),
          evidenceStatus: dto.attachments?.length
            ? INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE
            : INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING,
          status: INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT,
          requiresEvidence: false,
          customerId: customers.customerIds[0] || null,
          createdBy: userId,
          attachments: dto.attachments?.length
            ? {
                create: dto.attachments.map((file) => ({
                  kind: file.kind || 'EVIDENCE',
                  fileUrl: file.fileUrl,
                  fileName: file.fileName,
                  fileType: file.fileType,
                  fileSize: file.fileSize,
                  createdBy: userId,
                })),
              }
            : undefined,
          invoiceLinks: customers.invoiceIds.length
            ? {
                create: customers.invoiceIds.map((invoiceId) => ({
                  invoiceId,
                })),
              }
            : undefined,
        },
        include: this.warehouseInclude(),
      });
      await this.financeAudit.write(
        tx,
        this.entryCreateLog(created, auditActor.user(userId), {
          receiptKind: sale ? 'WAREHOUSE_SALE' : 'CUSTOMER',
          customerIds: customers.customerIds,
          invoiceIds: customers.invoiceIds,
        }),
      );
      return created;
    });
  }

  async updateWarehouseReceipt(
    id: number,
    dto: UpdateWarehouseReceiptDto,
    userId: number,
  ) {
    const entry = await this.getOpenWarehouseReceipt(id);
    const snapshot = this.snapshotOf(entry);
    const auto = this.isAutoWarehouseReceipt(entry);
    const actor = auditActor.user(userId);
    // Ghi chú, danh sách khách hàng và loại phiếu nằm trong sourceSnapshot: so
    // sánh như trường. Danh sách khách lấy theo customerIdsFromEntry (snapshot +
    // hóa đơn + customerId) ở cả hai phía để phiếu cũ không sinh thay đổi giả;
    // giữ thứ tự vì khách đầu tiên là customerId. customerId đã nằm trong
    // customerIds nên không so sánh riêng (tránh hai dòng cho một thay đổi).
    const withNote = (row: any): any => {
      const view: Record<string, unknown> = {
        ...(row ?? {}),
        note: this.snapshotOf(row ?? {}).note ?? '',
        customerIds: this.customerIdsFromEntry(row ?? {}),
        receiptKind: this.isWarehouseSale(row) ? 'WAREHOUSE_SALE' : 'CUSTOMER',
      };
      delete view.customerId;
      return view;
    };
    if (auto) {
      if (
        dto.branchId !== undefined ||
        dto.amount !== undefined ||
        dto.occurredAt !== undefined ||
        dto.customers !== undefined ||
        dto.attachments !== undefined
      ) {
        throw new BadRequestException(
          'Dòng từ báo đơn chỉ sửa được nội dung và ghi chú',
        );
      }
      return this.prisma.$transaction(async (tx) => {
        const updated = await tx.internalFinanceEntry.update({
          where: { id },
          data: {
            description:
              dto.description !== undefined
                ? dto.description.trim()
                : entry.description,
            sourceSnapshot: this.toJson({
              ...snapshot,
              note: dto.note !== undefined ? dto.note : snapshot.note || '',
              contentEdited:
                dto.description !== undefined ||
                Boolean(snapshot.contentEdited),
              noteEdited:
                dto.note !== undefined || Boolean(snapshot.noteEdited),
            }),
          },
          include: this.warehouseInclude(),
        });
        await this.financeAudit.write(
          tx,
          this.entryUpdateLog(withNote(entry), withNote(updated), actor),
        );
        return updated;
      });
    }

    const branchId = dto.branchId ?? entry.branchId;
    this.assertWarehouseBranch(branchId);
    const sale = dto.receiptKind
      ? dto.receiptKind === 'WAREHOUSE_SALE'
      : this.isWarehouseSale(entry);
    const customers = sale
      ? { customerIds: [] as number[], invoiceIds: [] as number[] }
      : dto.customers
        ? await this.resolveWarehouseCustomers(dto.customers)
        : null;
    const linkedInvoiceIds = customers?.invoiceIds ?? [];
    // Đổi số tiền / ngày / kho: dòng quỹ theo số xác nhận được cập nhật cùng lúc.
    return this.prisma.$transaction(async (tx) => {
      // Hóa đơn / chứng từ bị bỏ giữ lại dòng (removedAt), không xóa cứng.
      const links =
        sale || customers
          ? await syncEntryInvoiceLinks(
              tx,
              id,
              linkedInvoiceIds.map((invoiceId) => ({ invoiceId })),
              userId,
            )
          : null;
      const files = dto.attachments
        ? await syncEntryAttachments(tx, id, dto.attachments, userId)
        : null;
      const updated = await tx.internalFinanceEntry.update({
        where: { id },
        data: {
          branchId,
          amount: dto.amount ?? Number(entry.amount),
          // Đổi số tiền thì kế toán kho phải xác nhận lại.
          ...(dto.amount !== undefined &&
          Number(dto.amount) !== Number(entry.amount)
            ? {
                confirmedAmount: null,
                confirmedMode: null,
                confirmedBy: null,
                confirmedAt: null,
              }
            : {}),
          occurredAt: dto.occurredAt ? new Date(dto.occurredAt) : undefined,
          description:
            dto.description !== undefined
              ? dto.description.trim()
              : entry.description,
          subCategory: sale
            ? INTERNAL_FINANCE_SUBCATEGORY.WAREHOUSE_ITEM_SALE
            : dto.receiptKind === 'CUSTOMER'
              ? INTERNAL_FINANCE_SUBCATEGORY.OTHER
              : undefined,
          customerId: sale
            ? null
            : customers
              ? customers.customerIds[0] || null
              : entry.customerId,
          evidenceStatus: dto.attachments
            ? dto.attachments.length
              ? INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE
              : INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING
            : undefined,
          sourceSnapshot: this.toJson({
            ...snapshot,
            method: 'cash',
            note: dto.note !== undefined ? dto.note : snapshot.note || '',
            customerIds: sale
              ? []
              : customers
                ? customers.customerIds
                : this.customerIdsFromEntry(entry),
            receiptKind: sale ? 'WAREHOUSE_SALE' : 'CUSTOMER',
            manual: true,
          }),
        },
        include: this.warehouseInclude(),
      });
      await this.syncWarehouseReceiptFund(tx, id, userId, actor);
      await this.financeAudit.write(
        tx,
        this.entryUpdateLog(withNote(entry), withNote(updated), actor, {
          files,
          links,
        }),
      );
      return updated;
    });
  }

  async postWarehouseReceipt(
    id: number,
    dto: PostWarehouseReceiptDto,
    userId: number,
  ) {
    const entry = await this.getWarehouseReceipt(id);
    if (entry.status === INTERNAL_FINANCE_STATUS.CANCELLED) {
      throw new BadRequestException('Phiếu thu đã hủy');
    }
    if (entry.status === INTERNAL_FINANCE_STATUS.POSTED) {
      throw new ConflictException('Phiếu thu đã được lập');
    }
    const customers = this.customerIdsFromEntry(entry);
    const sale = this.isWarehouseSale(entry);
    if (!sale && !customers.length) {
      throw new BadRequestException('Phiếu thu chưa có khách hàng');
    }
    // Kế toán công nợ chỉ lập phiếu thu theo số kế toán kho xác nhận thực nhận.
    if (entry.confirmedAmount === null || entry.confirmedAmount === undefined) {
      throw new BadRequestException(
        'Kế toán kho chưa xác nhận số tiền thực nhận',
      );
    }
    const received = Number(entry.confirmedAmount);
    if (!(received > 0)) {
      throw new BadRequestException(
        'Kế toán kho xác nhận chưa thu được tiền: không lập phiếu thu',
      );
    }
    const allocations = sale
      ? [{ customerId: 0, amount: received, invoices: [] }]
      : (dto.allocations || []).filter((item) => Number(item.amount) > 0);
    if (!sale) {
      await this.validateWarehouseAllocations(received, allocations);
    }
    const snapshot = this.snapshotOf(entry);
    const posted = this.postedCashFlows(snapshot);
    const done = new Set(posted.map((item) => Number(item.customerId)));
    const complete = allocations.every((item) => done.has(item.customerId));
    if (complete && (entry.cashFlowId || posted.length)) {
      throw new ConflictException('Phiếu thu đã được lập');
    }

    const actor = auditActor.user(userId);
    // Lần gọi này tự khóa phiếu (→ Đang lập) hay tiếp tục một lần lập dở.
    const claimedNow = entry.status !== INTERNAL_FINANCE_STATUS.POSTING;
    const postedBefore = posted.length;
    if (entry.status === INTERNAL_FINANCE_STATUS.POSTING) {
      const updatedAt = new Date(entry.updatedAt || 0).getTime();
      if (Date.now() - updatedAt < 20000) {
        throw new ConflictException(
          'Phiếu thu đang được lập, vui lòng tải lại',
        );
      }
    } else {
      const claimed = await this.prisma.internalFinanceEntry.updateMany({
        where: {
          id,
          cashFlowId: null,
          status: {
            in: [
              INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT,
              INTERNAL_FINANCE_STATUS.ACCOUNTANT_APPROVED,
              INTERNAL_FINANCE_STATUS.PENDING_MANAGER,
            ],
          },
        },
        data: { status: INTERNAL_FINANCE_STATUS.POSTING },
      });
      if (claimed.count !== 1) {
        throw new ConflictException('Phiếu thu đang được lập hoặc đã lập');
      }
    }

    // Từ đây các bước ghi ngoài transaction (khóa phiếu, tạo phiếu thu, gắn
    // cashFlowId) đã commit; lỗi giữa chừng thì ghi một dòng lịch sử "thất bại".
    let stage: 'cashFlows' | 'finalize' = 'cashFlows';
    try {
      let cashFlowId = entry.cashFlowId || null;
      if (sale && !entry.cashFlowId) {
        const created = await this.cashFlowsService.createStandaloneCashReceipt(
          {
            branchId: entry.branchId,
            amount: received,
            transDate: new Date(entry.occurredAt).toISOString(),
            description: entry.description || `Thu bán đồ kho ${entry.code}`,
            userId,
          },
        );
        if (!created?.cashFlow?.id) {
          throw new BadRequestException('Không tạo được phiếu thu');
        }
        cashFlowId = created.cashFlow.id;
        posted.push({
          id: created.cashFlow.id,
          code: created.cashFlow.code,
          customerId: 0,
          amount: received,
        });
        await this.prisma.internalFinanceEntry.update({
          where: { id },
          data: {
            status: INTERNAL_FINANCE_STATUS.POSTING,
            cashFlowId,
            sourceSnapshot: this.toJson({
              ...snapshot,
              method: 'cash',
              postedCashFlows: posted,
            }),
          },
        });
      }
      for (const allocation of sale ? [] : allocations) {
        if (done.has(allocation.customerId)) continue;
        const invoiceAllocs = (allocation.invoices || [])
          .filter((item) => Number(item.amount) > 0)
          .map((item) => ({
            invoiceId: item.invoiceId,
            amount: Number(item.amount),
          }));
        let result: { cashFlow?: { id: number; code: string } | null };
        try {
          result = await this.cashFlowsService.createCustomerPayment(
            {
              customerId: allocation.customerId,
              totalAmount: Number(allocation.amount),
              branchId: entry.branchId,
              transDate: new Date(entry.occurredAt).toISOString(),
              method: 'cash',
              collectorUserId: userId,
              description: entry.description || `Thu tiền mặt ${entry.code}`,
              ...(invoiceAllocs.length
                ? { allocateToInvoices: true, invoices: invoiceAllocs }
                : {}),
            } as any,
            userId,
          );
        } catch (error) {
          throw new BadRequestException(
            error instanceof Error ? error.message : 'Không lập được phiếu thu',
          );
        }
        const cashFlow = result?.cashFlow;
        if (!cashFlow?.id) {
          throw new BadRequestException('Không tạo được phiếu thu');
        }
        posted.push({
          id: cashFlow.id,
          code: cashFlow.code,
          customerId: allocation.customerId,
          amount: Number(allocation.amount),
        });
        done.add(allocation.customerId);
        cashFlowId = cashFlowId || cashFlow.id;
        await this.prisma.internalFinanceEntry.update({
          where: { id },
          data: {
            status: INTERNAL_FINANCE_STATUS.POSTING,
            cashFlowId,
            sourceSnapshot: this.toJson({
              ...snapshot,
              method: 'cash',
              postedCashFlows: posted,
            }),
          },
        });
      }

      // Tiền đã vào quỹ từ lúc kế toán kho xác nhận; phiếu xác nhận trước khi
      // đổi cách ghi quỹ thì ghi bù tại đây (không ghi lần hai).
      stage = 'finalize';
      return await this.prisma.$transaction(async (tx) => {
        await this.syncWarehouseReceiptFund(tx, id, userId, actor);
        const result = await tx.internalFinanceEntry.update({
          where: { id },
          data: {
            status: INTERNAL_FINANCE_STATUS.POSTED,
            posManagedAt: new Date(),
            cashFlowId,
            accountantReviewedBy: entry.accountantReviewedBy || userId,
            accountantReviewedAt: entry.accountantReviewedAt || new Date(),
            sourceSnapshot: this.toJson({
              ...snapshot,
              method: 'cash',
              postedCashFlows: posted,
            }),
          },
          include: this.warehouseInclude(),
        });
        await this.financeAudit.write(tx, {
          action: 'FIN_ENTRY_POST',
          ...this.entryAudit(entry, actor),
          params: {
            code: entry.code ?? `#${id}`,
            cashFlowCodes:
              posted
                .map((item) => item.code)
                .filter(Boolean)
                .join(', ') || '—',
          },
          changes: this.financeAudit.diff(
            FINANCE_AUDIT_ENTITY.ENTRY,
            { status: entry.status },
            { status: INTERNAL_FINANCE_STATUS.POSTED },
          ),
          snapshot: {
            lines: posted.map((item) => ({
              label: `Phiếu thu ${item.code || `#${item.id}`}`,
              value: formatMoney(item.amount),
            })),
          },
          metadata: {
            receivedAmount: received,
            postedCashFlows: posted,
            sale,
          },
        });
        return result;
      });
    } catch (error) {
      const newCashFlows = posted.slice(postedBefore);
      // Lần gọi này không khóa phiếu và không tạo phiếu thu nào: không có gì
      // mới để ghi lịch sử.
      if (claimedNow || newCashFlows.length) {
        const message =
          error instanceof Error ? error.message : String(error ?? '');
        try {
          await this.financeAudit.write(this.prisma, {
            action: 'FIN_ENTRY_POST_FAILED',
            ...this.entryAudit(entry, actor),
            params: {
              code: entry.code ?? `#${id}`,
              error: message.slice(0, 500) || 'Lỗi không xác định',
            },
            changes: claimedNow
              ? this.financeAudit.diff(
                  FINANCE_AUDIT_ENTITY.ENTRY,
                  { status: entry.status },
                  { status: INTERNAL_FINANCE_STATUS.POSTING },
                )
              : [],
            snapshot: {
              lines: posted.map((item) => ({
                label: `Phiếu thu ${item.code || `#${item.id}`}`,
                value: formatMoney(item.amount),
              })),
            },
            metadata: {
              partialPost: true,
              stage,
              receivedAmount: received,
              postedCashFlows: posted,
              newCashFlows,
              sale,
            },
          });
        } catch (auditError) {
          // Không che lỗi gốc của thao tác lập phiếu thu.
          this.logger.error(
            `Không ghi được lịch sử lập phiếu thu dở dang #${id}: ${
              auditError instanceof Error
                ? auditError.message
                : String(auditError)
            }`,
          );
        }
      }
      throw error;
    }
  }

  private warehouseReceiptFundKey(entryId: number) {
    return `WAREHOUSE_RECEIPT:${entryId}`;
  }

  async cancelWarehouseReceipt(
    id: number,
    dto: CancelWarehouseReceiptDto,
    userId: number,
  ) {
    const entry = await this.getWarehouseReceipt(id);
    if (entry.status === INTERNAL_FINANCE_STATUS.CANCELLED) {
      throw new BadRequestException('Phiếu tiền mặt kho đã hủy');
    }
    if (
      entry.status === INTERNAL_FINANCE_STATUS.REJECTED ||
      entry.status === INTERNAL_FINANCE_STATUS.POSTING
    ) {
      throw new BadRequestException(
        'Không thể hủy phiếu ở trạng thái hiện tại',
      );
    }

    const reason = dto.reason?.trim() || DEFAULT_RECEIPT_CANCEL_REASON;
    const actor = auditActor.user(userId);
    const cancelledCashFlows: Array<{ cashFlow: any; updated: any }> = [];
    const updated = await this.prisma.$transaction(async (tx) => {
      const log: FinanceAuditEntry[] = [];
      cancelledCashFlows.push(
        ...(await this.cancelWarehouseReceiptCore(
          tx,
          entry,
          dto.cancelCashFlows,
          userId,
          { reason, actor, log },
        )),
      );
      const result = await tx.internalFinanceEntry.update({
        where: { id },
        data: { status: INTERNAL_FINANCE_STATUS.CANCELLED },
        include: this.warehouseInclude(),
      });
      await this.financeAudit.write(tx, log);
      return result;
    });

    await this.logCancelledCashFlows(cancelledCashFlows, userId);

    return updated;
  }

  private receiptCashFlowIds(entry: any): number[] {
    return [
      ...new Set([
        ...this.postedCashFlows(this.snapshotOf(entry)).map((item) =>
          Number(item.id),
        ),
        ...(entry.cashFlowId ? [Number(entry.cashFlowId)] : []),
      ]),
    ]
      .filter((cashFlowId) => cashFlowId > 0)
      .sort((a, b) => a - b);
  }

  /**
   * Lõi hủy phiếu tiền mặt kho (nút Hủy và hủy báo đơn): ghi người hủy, lúc
   * hủy, lý do; dòng lịch sử đẩy vào `opts.log` để bên gọi ghi một lần.
   */
  private async cancelWarehouseReceiptCore(
    tx: Prisma.TransactionClient,
    entry: any,
    cancelCashFlows: boolean,
    userId: number,
    opts: { reason: string; actor: AuditActor; log: FinanceAuditEntry[] },
  ) {
    const cashFlowIds = this.receiptCashFlowIds(entry);
    const cancelled: Array<{ cashFlow: any; updated: any }> = [];
    if (cancelCashFlows) {
      for (const cashFlowId of cashFlowIds) {
        cancelled.push(
          await this.cashFlowsService.cancelInTransaction(tx, cashFlowId),
        );
      }
    }
    // Giữ phiếu thu công nợ thì tiền vẫn ở quỹ; hủy kèm (hoặc chưa có phiếu thu) thì rút khỏi quỹ.
    const fundReleased = cancelCashFlows || !cashFlowIds.length;
    if (fundReleased) {
      await this.fundLedger.cancelBySource(
        tx,
        this.warehouseReceiptFundKey(entry.id),
        userId,
        opts.reason,
        opts.actor,
      );
    }
    // Dòng lịch sử lấy trạng thái trước khi hủy.
    opts.log.push(
      this.entryCancelLog(entry, opts.actor, opts.reason, {
        cancelCashFlows,
        cashFlowIds,
        cancelledCashFlowIds: cancelCashFlows ? cashFlowIds : [],
        fundReleased,
      }),
    );
    const now = new Date();
    await tx.internalFinanceEntry.update({
      where: { id: entry.id },
      data: {
        status: INTERNAL_FINANCE_STATUS.CANCELLED,
        posManagedAt: now,
        cancelReason: opts.reason,
        cancelledAt: now,
        cancelledBy: userId,
      },
    });
    return cancelled;
  }

  async logCancelledCashFlows(
    results: Array<{ cashFlow: any; updated: any }>,
    userId: number,
  ) {
    for (const result of results) {
      await this.cashFlowsService.logCancellation(result, userId);
    }
  }

  private async openPackingSlipEntries(db: DbClient, packingSlipId: number) {
    return db.internalFinanceEntry.findMany({
      where: {
        packingSlipId,
        status: {
          notIn: [
            INTERNAL_FINANCE_STATUS.REJECTED,
            INTERNAL_FINANCE_STATUS.CANCELLED,
          ],
        },
      },
      include: { weeklyBatch: { select: { id: true, status: true } } },
      orderBy: { id: 'asc' },
    });
  }

  private packingSlipCancelBlock(entries: any[]): string | null {
    for (const entry of entries) {
      if (entry.direction === INTERNAL_FINANCE_DIRECTION.EXPENSE) {
        if (entry.cashIssued || entry.cashFlowId)
          return 'Không thể hủy báo đơn: khoản phí của báo đơn đã được ghi Đã chi';
        if (
          entry.weeklyBatch &&
          entry.weeklyBatch.status !== INTERNAL_FINANCE_WEEKLY_STATUS.READY
        )
          return 'Không thể hủy báo đơn: khoản phí của báo đơn đã gửi Approval tuần';
      } else if (entry.status === INTERNAL_FINANCE_STATUS.POSTING) {
        return 'Phiếu thu của báo đơn đang được lập, vui lòng thử lại sau';
      }
    }
    return null;
  }

  // Cho màn báo đơn biết có cần hỏi "hủy kèm phiếu thu" trước khi hủy không.
  async packingSlipCancelCheck(packingSlipId: number) {
    const entries = await this.openPackingSlipEntries(
      this.prisma,
      packingSlipId,
    );
    return {
      receiptCashFlowCount: entries
        .filter(
          (entry: any) =>
            entry.direction === INTERNAL_FINANCE_DIRECTION.RECEIPT,
        )
        .reduce(
          (sum: number, entry: any) =>
            sum + this.receiptCashFlowIds(entry).length,
          0,
        ),
      blockedReason: this.packingSlipCancelBlock(entries),
    };
  }

  async cancelPackingSlipEntriesInTransaction(
    tx: Prisma.TransactionClient,
    packingSlip: { id: number; branchId: number },
    userId: number,
    cancelCashFlows?: boolean,
  ) {
    await this.internalFund.lockBranch(tx, [Number(packingSlip.branchId)]);
    const entries = await this.openPackingSlipEntries(tx, packingSlip.id);
    const blocked = this.packingSlipCancelBlock(entries);
    if (blocked) throw new BadRequestException(blocked);
    const cancelled: Array<{ cashFlow: any; updated: any }> = [];
    if (!entries.length) return cancelled;
    const slip = await tx.packingSlip.findUnique({
      where: { id: packingSlip.id },
      select: { code: true },
    });
    const reason = `Hủy báo đơn ${slip?.code || `#${packingSlip.id}`}`;
    const actor = auditActor.user(userId, 'packing-slip');
    const log: FinanceAuditEntry[] = [];
    for (const entry of entries) {
      if (entry.direction === INTERNAL_FINANCE_DIRECTION.RECEIPT) {
        if (
          this.receiptCashFlowIds(entry).length &&
          cancelCashFlows === undefined
        ) {
          throw new BadRequestException(
            'Báo đơn đã có phiếu thu; cần chọn hủy kèm hay giữ phiếu thu',
          );
        }
        cancelled.push(
          ...(await this.cancelWarehouseReceiptCore(
            tx,
            entry,
            Boolean(cancelCashFlows),
            userId,
            { reason, actor, log },
          )),
        );
        continue;
      }
      if (entry.weeklyBatchId)
        await this.fundLedger.detachFromBatch(tx, entry, {
          actor,
          reason,
          keepStatus: true,
        });
      log.push(
        this.entryCancelLog(entry, actor, reason, {
          packingSlipId: packingSlip.id,
          weeklyBatchId: entry.weeklyBatchId ?? null,
        }),
      );
      await tx.internalFinanceEntry.update({
        where: { id: entry.id },
        data: {
          status: INTERNAL_FINANCE_STATUS.CANCELLED,
          cancelReason: reason,
          cancelledAt: new Date(),
          cancelledBy: userId,
        },
      });
    }
    await this.financeAudit.write(tx, log);
    return cancelled;
  }

  async createManualExpense(dto: CreateManualExpenseDto, user: any) {
    await this.assertWarehouseExpensePermission(user, dto.branchId, 'create');
    await this.validateBranch(dto.branchId);
    return this.createManualEntry({
      direction: INTERNAL_FINANCE_DIRECTION.EXPENSE,
      category: dto.category,
      subCategory:
        dto.category === INTERNAL_FINANCE_CATEGORY.SALARY_ADVANCE
          ? INTERNAL_FINANCE_SUBCATEGORY.SALARY_ADVANCE
          : INTERNAL_FINANCE_SUBCATEGORY.OTHER,
      branchId: dto.branchId,
      amount: dto.amount,
      occurredAt: dto.occurredAt,
      sourceType: 'MANUAL_EXPENSE',
      description: dto.description,
      sourceSnapshot: dto.sourceSnapshot,
      attachments: dto.attachments,
      userId: user.id,
      actor: auditActor.user(user),
    });
  }

  async createFuel(dto: CreateFuelEntryDto, user: any) {
    await this.vehicles.assertPermission(user, dto.branchId, 'create');
    await this.validateBranch(dto.branchId);
    const vehicle = await this.vehicles.requireForBranch(
      dto.vehicleId,
      dto.branchId,
    );
    await this.assertPayer(dto.payerId);
    const liters = fuelLiters(dto.amount, dto.unitPrice, dto.liters);
    return this.createManualEntry({
      direction: INTERNAL_FINANCE_DIRECTION.EXPENSE,
      category: INTERNAL_FINANCE_CATEGORY.FUEL,
      subCategory: INTERNAL_FINANCE_SUBCATEGORY.FUEL,
      branchId: dto.branchId,
      amount: dto.amount,
      occurredAt: dto.occurredAt,
      sourceType: 'FUEL',
      description: `Xăng dầu - ${vehicle.label}`,
      sourceSnapshot: {
        vehicle: vehicle.label,
        location: dto.location,
        unitPrice: dto.unitPrice,
        liters: liters ?? undefined,
        odo: dto.odo,
      },
      vehicleId: vehicle.id,
      vehicleName: vehicle.label,
      vehicleOdo: dto.odo,
      vehicleLiters: liters ?? undefined,
      vehicleUnitPrice: dto.unitPrice,
      vehicleLocation: dto.location?.trim() || undefined,
      expenseItem: WAREHOUSE_EXPENSE_ITEM.FUEL,
      note: dto.note?.trim() || undefined,
      payerId: dto.payerId ?? user.id,
      attachments: dto.attachments,
      userId: user.id,
      actor: auditActor.user(user),
      include: this.vehicleEntryInclude(),
    });
  }

  async createVehicleCare(dto: CreateVehicleCareEntryDto, user: any) {
    await this.vehicles.assertPermission(user, dto.branchId, 'create');
    await this.validateBranch(dto.branchId);
    const vehicle = await this.vehicles.requireForBranch(
      dto.vehicleId,
      dto.branchId,
    );
    await this.assertPayer(dto.payerId);
    const serviceTypes = Array.from(new Set(dto.serviceTypes));
    const serviceLabel = serviceTypes.join(', ');
    return this.createManualEntry({
      direction: INTERNAL_FINANCE_DIRECTION.EXPENSE,
      category: INTERNAL_FINANCE_CATEGORY.VEHICLE_CARE,
      subCategory: INTERNAL_FINANCE_SUBCATEGORY.VEHICLE_CARE,
      branchId: dto.branchId,
      amount: dto.amount,
      occurredAt: dto.occurredAt,
      sourceType: 'VEHICLE_CARE',
      description: `${serviceLabel} - ${vehicle.label}`,
      sourceSnapshot: {
        vehicle: vehicle.label,
        serviceType: serviceLabel,
        location: dto.location,
        odo: dto.odo,
        dueAt: dto.dueAt ? fundDateKey(dto.dueAt) : undefined,
      },
      vehicleId: vehicle.id,
      vehicleName: vehicle.label,
      vehicleServiceType: serviceLabel,
      vehicleServiceTypes: serviceTypes,
      vehicleDueAt: dto.dueAt ? fundClosingDate(dto.dueAt) : undefined,
      vehicleOdo: dto.odo,
      vehicleLocation: dto.location?.trim() || undefined,
      expenseItem: WAREHOUSE_EXPENSE_ITEM.VEHICLE_CARE,
      note: dto.note?.trim() || undefined,
      payerId: dto.payerId ?? user.id,
      attachments: dto.attachments,
      userId: user.id,
      actor: auditActor.user(user),
      include: this.vehicleEntryInclude(),
    });
  }

  async listVehicleEntries(query: VehicleEntryQueryDto, user: any) {
    const page = query.page || 1;
    const limit = Math.min(query.limit || 50, 100);
    const { where, isFuel } = await this.vehicleEntryWhere(query, user);
    const [rows, total] = await Promise.all([
      this.prisma.internalFinanceEntry.findMany({
        where,
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: this.vehicleEntryInclude(),
      }),
      this.prisma.internalFinanceEntry.count({ where }),
    ]);
    if (!isFuel) return { data: rows, total, page, limit };

    const [metrics, periods] = await Promise.all([
      this.vehicles.fuelMetrics(
        rows.map((row: any) => row.vehicleId).filter(Boolean),
      ),
      loadFuelAdvancePeriods(this.prisma),
    ]);
    return {
      data: rows.map((row: any) => ({
        ...row,
        metrics: metrics.get(row.id) || null,
        // Phiếu xăng Kho HN trong khoảng bật: trừ vào tiền ứng xăng, không vào Approval tuần.
        fuelAdvance: isFuelAdvanceEntry(row, periods),
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * Xuất Excel toàn bộ phiếu xe khớp bộ lọc (mọi trang, cùng thứ tự với bảng).
   * Sheet 2: tổng theo xe. Cần quyền `vehicles:export` ở chi nhánh; không lọc
   * chi nhánh thì file chỉ gồm các chi nhánh được xuất.
   */
  async exportVehicleEntries(
    query: VehicleEntryQueryDto,
    user: any,
    res: Response,
  ): Promise<void> {
    // Kiểm quyền trước khi đặt header để lỗi vẫn trả JSON như thường.
    const { where, isFuel } = await this.vehicleEntryWhere(
      query,
      user,
      'export',
    );
    const orderBy: Prisma.InternalFinanceEntryOrderByWithRelationInput[] = [
      { occurredAt: 'desc' },
      { id: 'desc' },
    ];
    const attachmentGroups =
      await this.prisma.internalFinanceAttachment.groupBy({
        by: ['entryId'],
        where: { entry: where, ...ACTIVE_ROW },
        _count: { _all: true },
      });
    const attachmentColumns = attachmentGroups.reduce(
      (max, group) => Math.max(max, group._count._all),
      0,
    );
    // Chỉ số xăng tính trên toàn bộ phiếu của các xe (kỳ trước/sau có thể nằm
    // ngoài bộ lọc ngày), giống bảng.
    const metrics = isFuel
      ? await this.vehicles.fuelMetrics(
          (
            await this.prisma.internalFinanceEntry.groupBy({
              by: ['vehicleId'],
              where,
            })
          )
            .map((group) => group.vehicleId)
            .filter((id): id is number => Boolean(id)),
        )
      : new Map();

    const stamp = new Date(Date.now() + 7 * 3600 * 1000)
      .toISOString()
      .slice(0, 16)
      .replace(/[-:]/g, '')
      .replace('T', '-');
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=XeCo_${isFuel ? 'XangDau' : 'ChamSocXe'}_${stamp}.xlsx`,
    );

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const headerStyle = (row: ExcelJS.Row) => {
      row.font = { bold: true };
      row.alignment = { vertical: 'middle', wrapText: true };
      row.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFD9E1F2' },
      };
    };

    const columns = vehicleEntryExportColumns(isFuel, attachmentColumns);
    const sheet = workbook.addWorksheet(isFuel ? 'Xăng dầu' : 'Chăm sóc xe', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = columns;
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: columns.length },
    };
    headerStyle(sheet.getRow(1));
    sheet.getRow(1).commit();
    for (const column of columns) {
      const format = VEHICLE_ENTRY_NUMBER_FORMATS[column.key];
      if (format) sheet.getColumn(column.key).numFmt = format;
    }
    sheet.getColumn('date').numFmt = 'dd/mm/yyyy hh:mm';
    if (!isFuel) sheet.getColumn('dueAt').numFmt = 'dd/mm/yyyy';

    const summary = createVehicleSummary();
    const fuelAdvancePeriods = await loadFuelAdvancePeriods(this.prisma);
    const BATCH_SIZE = 500;
    let stt = 0;
    let totalAmount = 0;
    let totalLiters = 0;
    for (let skip = 0; ; skip += BATCH_SIZE) {
      const batch = await this.prisma.internalFinanceEntry.findMany({
        where,
        orderBy,
        skip,
        take: BATCH_SIZE,
        select: VEHICLE_ENTRY_EXPORT_SELECT,
      });
      for (const entry of batch) {
        stt += 1;
        totalAmount += Number(entry.amount);
        totalLiters += Number(entry.vehicleLiters || 0);
        const entryMetrics = metrics.get(entry.id) || null;
        summary.add(entry, entryMetrics);
        const excelRow = sheet.addRow(
          vehicleEntryExportRow(entry, stt, entryMetrics, fuelAdvancePeriods),
        );
        for (let index = 1; index <= entry.attachments.length; index++)
          excelRow.getCell(`file${index}`).font = {
            color: { argb: 'FF0563C1' },
            underline: true,
          };
        excelRow.commit();
      }
      if (batch.length < BATCH_SIZE) break;
    }
    const totalRow = sheet.addRow({
      code: `Tổng cộng (${stt} phiếu)`,
      amount: totalAmount,
      ...(isFuel ? { liters: totalLiters } : {}),
    });
    totalRow.font = { bold: true };
    totalRow.commit();
    sheet.commit();

    const summarySheet = workbook.addWorksheet('Theo xe', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    summarySheet.columns = isFuel
      ? [
          { header: 'Xe', key: 'vehicle', width: 26 },
          { header: 'Chi nhánh', key: 'branch', width: 14 },
          { header: 'Số phiếu', key: 'count', width: 10 },
          { header: 'Tổng lít', key: 'liters', width: 12 },
          { header: 'Tổng tiền', key: 'amount', width: 15 },
          { header: 'Km đã tính', key: 'km', width: 12 },
          { header: 'l/100km thực tế', key: 'litersPer100Km', width: 15 },
          { header: 'Định mức l/100km', key: 'norm', width: 16 },
          { header: 'Phiếu bất thường', key: 'abnormal', width: 16 },
        ]
      : [
          { header: 'Xe', key: 'vehicle', width: 26 },
          { header: 'Chi nhánh', key: 'branch', width: 14 },
          { header: 'Số phiếu', key: 'count', width: 10 },
          { header: 'Tổng chi phí', key: 'amount', width: 15 },
        ];
    headerStyle(summarySheet.getRow(1));
    summarySheet.getRow(1).commit();
    summarySheet.getColumn('amount').numFmt = '#,##0';
    if (isFuel) {
      summarySheet.getColumn('liters').numFmt = '#,##0.00';
      summarySheet.getColumn('km').numFmt = '#,##0';
      summarySheet.getColumn('litersPer100Km').numFmt = '0.00';
      summarySheet.getColumn('norm').numFmt = '0.00';
    }
    for (const item of summary.rows())
      summarySheet
        .addRow({
          vehicle: item.vehicle,
          branch: item.branch,
          count: item.count,
          amount: item.amount,
          ...(isFuel
            ? {
                liters: item.liters,
                km: item.km || '',
                // Tổng lít ÷ tổng km của các kỳ đã tính được (không phải trung
                // bình các con số l/100km).
                litersPer100Km: item.km
                  ? Math.round((item.kmLiters / item.km) * 10000) / 100
                  : '',
                norm: item.norm ?? 'Chưa đặt',
                abnormal: item.abnormal,
              }
            : {}),
        })
        .commit();
    const summaryTotal = summarySheet.addRow({
      vehicle: 'Tổng cộng',
      count: stt,
      amount: totalAmount,
      ...(isFuel ? { liters: totalLiters } : {}),
    });
    summaryTotal.font = { bold: true };
    summaryTotal.commit();
    summarySheet.commit();

    await workbook.commit();
  }

  /**
   * Điều kiện lọc phiếu xe dùng chung cho danh sách (`vehicles:view`) và xuất
   * file (cần cả `vehicles:view` lẫn `vehicles:export` ở cùng chi nhánh, như
   * Phiếu chi kho): chi nhánh có quyền, bộ lọc sidebar, ô tìm kiếm và lọc kiểm tra.
   */
  private async vehicleEntryWhere(
    query: VehicleEntryQueryDto,
    user: any,
    action: 'view' | 'export' = 'view',
  ) {
    const verb = action === 'export' ? 'xuất file' : 'xem';
    const viewable = await this.vehicles.allowedBranches(user, ['view']);
    const allowed =
      action === 'export'
        ? (await this.vehicles.allowedBranches(user, ['export'])).filter(
            (branchId) => viewable.includes(branchId),
          )
        : viewable;
    if (!allowed.length) {
      throw new ForbiddenException(`Không có quyền ${verb} phiếu xe`);
    }
    if (query.branchId !== undefined && !allowed.includes(query.branchId)) {
      throw new ForbiddenException(
        `Không có quyền ${verb} phiếu xe của chi nhánh này`,
      );
    }
    const branchIds = query.branchId ? [query.branchId] : allowed;
    const isFuel = query.category === INTERNAL_FINANCE_CATEGORY.FUEL;
    const conditions: any[] = [
      { direction: INTERNAL_FINANCE_DIRECTION.EXPENSE },
      { category: query.category },
      { branchId: { in: branchIds } },
      // Phiếu đã hủy chỉ hiện khi lọc đúng trạng thái đó hoặc tìm theo mã
      // (link "Sửa ở Xe cộ" trong tin Lark).
      query.status
        ? { status: query.status }
        : query.search?.trim()
          ? {}
          : { status: { not: INTERNAL_FINANCE_STATUS.CANCELLED } },
    ];
    if (query.vehicleId) conditions.push({ vehicleId: query.vehicleId });
    if (query.serviceType) {
      conditions.push({ vehicleServiceTypes: { has: query.serviceType } });
    }
    if (query.fromDate || query.toDate) {
      const occurredAt: Record<string, Date> = {};
      if (query.fromDate) occurredAt.gte = fundDayStart(query.fromDate);
      if (query.toDate) occurredAt.lt = this.nextFundDayStart(query.toDate);
      conditions.push({ occurredAt });
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      conditions.push({
        OR: [
          { code: { contains: search, mode: 'insensitive' } },
          { vehicleName: { contains: search, mode: 'insensitive' } },
          { vehicleLocation: { contains: search, mode: 'insensitive' } },
          { note: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
        ],
      });
    }
    if (query.check && isFuel) {
      const vehicleIds = query.vehicleId
        ? [query.vehicleId]
        : (
            await this.prisma.vehicle.findMany({
              where: { branchId: { in: branchIds } },
              select: { id: true },
            })
          ).map((vehicle) => vehicle.id);
      const metrics = await this.vehicles.fuelMetrics(vehicleIds);
      const matched: number[] = [];
      for (const [entryId, item] of metrics) {
        // Phiếu ODO lệch thứ tự / nhảy xa cũng tính là bất thường.
        const checks = [
          item.consumptionCheck,
          item.costCheck,
          item.odoCheck ? VEHICLE_CHECK.ABNORMAL : null,
        ];
        const abnormal = checks.includes(VEHICLE_CHECK.ABNORMAL);
        const normal = checks.includes(VEHICLE_CHECK.NORMAL);
        if (
          query.check === VEHICLE_CHECK.ABNORMAL
            ? abnormal
            : normal && !abnormal
        ) {
          matched.push(entryId);
        }
      }
      conditions.push({ id: { in: matched } });
    }

    return {
      where: { AND: conditions } as Prisma.InternalFinanceEntryWhereInput,
      isFuel,
    };
  }

  /**
   * Trang Tiền ứng xăng xe Kho HN: đơn PHIẾU CHI ứng xăng đã duyệt cộng vào,
   * phiếu xăng đủ 2 tick trừ ra. Chỉ đọc, không ghi quỹ (đơn PHIẾU CHI đã trừ
   * quỹ theo nguồn tiền mặt như mọi đơn khác).
   */
  async fuelAdvanceLedger(query: FuelAdvanceQueryDto, user: any) {
    await this.vehicles.assertPermission(user, FUEL_ADVANCE_BRANCH_ID, 'view');
    const periods = await loadFuelAdvancePeriods(this.prisma);
    const from = query.fromDate ? fundDayStart(query.fromDate) : undefined;
    const to = query.toDate ? this.nextFundDayStart(query.toDate) : undefined;
    // Lọc thô theo chữ khoản mục trong form; khớp đủ 3 ô ở fuelAdvanceFromVoucher.
    const vouchers = await this.prisma.$queryRaw<
      Array<{
        id: number;
        completedAt: Date | null;
        amount: Prisma.Decimal | null;
        description: string | null;
        requesterName: string | null;
        form: string | null;
      }>
    >`
      SELECT id, completed_at AS "completedAt", amount, description,
             requester_name AS "requesterName",
             detail_snapshot->>'form' AS form
      FROM lark_approval_instances
      WHERE form_kind = 'PHIEU_CHI'
        AND status = 'APPROVED'
        AND completed_at >= ${utcTs(FUEL_ADVANCE_FROM)}
        ${to ? Prisma.sql`AND completed_at < ${utcTs(to)}` : Prisma.empty}
        AND detail_snapshot->>'form' ILIKE ${FUEL_VOUCHER_FORM_HINT}`;
    const manual = await this.prisma.fuelAdvanceEntry.findMany({
      where: {
        branchId: FUEL_ADVANCE_BRANCH_ID,
        status: FUEL_ADVANCE_ENTRY_STATUS.ACTIVE,
        ...(to ? { occurredAt: { lt: to } } : {}),
      },
    });
    const manualCreators = await this.userNames(
      manual.map((row) => row.createdBy),
    );
    const advances = [
      ...vouchers
        .map((row) => fuelAdvanceFromVoucher(row))
        .filter((row): row is FuelAdvanceIn => Boolean(row)),
      ...manual.map((row) =>
        fuelAdvanceFromManual({
          ...row,
          creatorName: manualCreators.get(row.createdBy) ?? null,
        }),
      ),
    ];
    const entries = await this.prisma.internalFinanceEntry.findMany({
      where: {
        AND: [
          fuelAdvanceUsedWhere(periods),
          ...(to ? [{ occurredAt: { lt: to } }] : []),
        ],
      },
      select: {
        id: true,
        code: true,
        amount: true,
        occurredAt: true,
        vehicleName: true,
        managerReviewedAt: true,
        accountantReviewedAt: true,
        creator: { select: { id: true, name: true } },
      },
    });
    const usages = entries.map((entry) => ({
      id: entry.id,
      code: entry.code,
      at: fuelApprovedAt(entry),
      occurredAt: entry.occurredAt,
      amount: Number(entry.amount),
      vehicle: entry.vehicleName,
      creatorId: entry.creator?.id ?? null,
      creatorName: entry.creator?.name ?? null,
    }));
    return {
      ...buildFuelAdvanceLedger(advances, usages, { from, to }),
      // Đang tắt: phiếu xăng có giờ đổ từ lúc tắt vào Approval tuần.
      enabled: fuelAdvanceEnabled(periods),
      periods,
    };
  }

  /**
   * Khoản ứng xăng Kho HN đã đi tiền ngoài đơn PHIẾU CHI Lark (vd ứng trước khi
   * POS có tính năng này): chỉ cộng vào tiền ứng, không ghi quỹ.
   */
  async createFuelAdvanceEntry(dto: CreateFuelAdvanceEntryDto, user: any) {
    await this.vehicles.assertPermission(
      user,
      FUEL_ADVANCE_BRANCH_ID,
      'manage',
    );
    const occurredAt = fundDayStart(dto.occurredAt);
    if (occurredAt.getTime() < FUEL_ADVANCE_FROM.getTime())
      throw new BadRequestException(
        `Tiền ứng xăng tính từ ${fundDateKey(FUEL_ADVANCE_FROM)
          .split('-')
          .reverse()
          .join('/')}: chọn ngày từ mốc này`,
      );
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.fuelAdvanceEntry.create({
        data: {
          branchId: FUEL_ADVANCE_BRANCH_ID,
          occurredAt,
          amount: dto.amount,
          note: dto.note?.trim() || null,
          createdBy: user.id,
        },
      });
      await this.financeAudit.write(tx, {
        action: 'FIN_FUEL_ADVANCE_CREATE',
        entityType: FINANCE_AUDIT_ENTITY.FUEL_ADVANCE,
        entityId: created?.id ?? 0,
        branchId: FUEL_ADVANCE_BRANCH_ID,
        actor: auditActor.user(user),
        params: { amount: Number(dto.amount), date: formatDate(occurredAt) },
        snapshot: {
          lines: [
            { label: 'Số tiền', value: formatMoney(dto.amount) },
            { label: 'Ngày', value: formatDate(occurredAt) },
            ...(created?.note
              ? [{ label: 'Ghi chú', value: String(created.note) }]
              : []),
          ],
        },
      });
      return created;
    });
  }

  async cancelFuelAdvanceEntry(id: number, reason: string, user: any) {
    await this.vehicles.assertPermission(
      user,
      FUEL_ADVANCE_BRANCH_ID,
      'manage',
    );
    const trimmed = this.requireCancelReason(reason);
    return this.prisma.$transaction(async (tx) => {
      const entry = await tx.fuelAdvanceEntry.findUnique({
        where: { id },
      });
      if (!entry) throw new NotFoundException('Không tìm thấy khoản ứng');
      if (entry.status === FUEL_ADVANCE_ENTRY_STATUS.CANCELLED)
        throw new BadRequestException('Khoản ứng đã hủy');
      const updated = await tx.fuelAdvanceEntry.update({
        where: { id },
        data: {
          status: FUEL_ADVANCE_ENTRY_STATUS.CANCELLED,
          cancelReason: trimmed,
          cancelledBy: user.id,
          cancelledAt: new Date(),
        },
      });
      await this.financeAudit.write(tx, {
        action: 'FIN_FUEL_ADVANCE_CANCEL',
        entityType: FINANCE_AUDIT_ENTITY.FUEL_ADVANCE,
        entityId: id,
        branchId: entry.branchId ?? FUEL_ADVANCE_BRANCH_ID,
        actor: auditActor.user(user),
        params: {
          amount: Number(entry.amount),
          reasonSuffix: reasonSuffix(trimmed),
        },
        changes: this.financeAudit.diff(
          FINANCE_AUDIT_ENTITY.FUEL_ADVANCE,
          { status: entry.status },
          { status: FUEL_ADVANCE_ENTRY_STATUS.CANCELLED },
        ),
        snapshot: {
          lines: [
            { label: 'Số tiền', value: formatMoney(entry.amount) },
            { label: 'Ngày', value: formatDate(entry.occurredAt) },
            ...(entry.note
              ? [{ label: 'Ghi chú', value: String(entry.note) }]
              : []),
          ],
        },
      });
      return updated;
    });
  }

  /**
   * Tách một phiếu xăng Kho HN khỏi tiền ứng để vào Approval tuần, hoặc trả về.
   * Chỉ phiếu này đổi luồng; khoảng bật và phiếu khác giữ nguyên.
   */
  async setFuelAdvanceExcluded(
    id: number,
    dto: SetFuelAdvanceExcludedDto,
    user: any,
  ) {
    await this.vehicles.assertPermission(
      user,
      FUEL_ADVANCE_BRANCH_ID,
      'manage',
    );
    const reason = dto.reason?.trim();
    if (!reason) throw new BadRequestException('Cần nhập lý do');
    return this.prisma.$transaction(async (tx) => {
      // Cùng khóa với gom tuần / gửi Approval / Đã chi.
      await this.internalFund.lockBranch(tx, [FUEL_ADVANCE_BRANCH_ID]);
      const locked = await lockFuelAdvanceConfig(tx);
      if (!locked) throw new BadRequestException('Chưa có cài đặt hệ thống');
      const entry = await tx.internalFinanceEntry.findUnique({
        where: { id },
      });
      if (!entry) throw new NotFoundException('Không tìm thấy phiếu xăng');
      const periods = fuelAdvancePeriodsOf(locked.config);
      if (dto.excluded && !isFuelAdvanceEntry(entry, periods))
        throw new BadRequestException('Phiếu này không trừ vào tiền ứng xăng');
      if (!dto.excluded && !isFuelAdvanceExcluded(entry, periods))
        throw new BadRequestException(
          'Phiếu này chưa được tách khỏi tiền ứng xăng',
        );
      if (
        entry.status === INTERNAL_FINANCE_STATUS.CANCELLED ||
        entry.status === INTERNAL_FINANCE_STATUS.REJECTED
      )
        throw new BadRequestException('Phiếu đã hủy hoặc bị từ chối');
      if (entry.cashIssued || entry.cashFlowId)
        throw new BadRequestException('Phiếu đã chi, không đổi được luồng');
      if (entry.weeklyBatchId)
        throw new BadRequestException(
          'Phiếu đang nằm trong Approval tuần: bỏ phiếu khỏi tuần trước',
        );
      await tx.settings.update({
        where: { id: locked.settingsId },
        data: {
          fuelAdvancePeriods: serializeFuelAdvanceConfig(
            setFuelAdvanceExcluded(locked.config, id, dto.excluded),
          ),
        },
      });
      await this.financeAudit.write(tx, {
        action: dto.excluded
          ? 'FIN_FUEL_ADVANCE_EXCLUDE'
          : 'FIN_FUEL_ADVANCE_INCLUDE',
        ...this.entryAudit(entry, auditActor.user(user)),
        params: {
          code: entry.code,
          amount: Number(entry.amount),
          reasonSuffix: reasonSuffix(reason),
        },
        snapshot: this.entrySnapshot(entry),
      });
      return { id, excluded: dto.excluded };
    });
  }

  /** Tên user theo id (khoản ứng nhập tay không có quan hệ tới bảng user). */
  private async userNames(ids: number[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map<number, string>();
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(users.map((row) => [row.id, row.name]));
  }

  async updateVehicleEntry(id: number, dto: UpdateVehicleEntryDto, user: any) {
    const branchHint = await this.prisma.internalFinanceEntry.findUnique({
      where: { id },
      select: { branchId: true },
    });
    if (!branchHint) throw new NotFoundException('Không tìm thấy phiếu xe');
    await this.vehicles.assertPermission(user, branchHint.branchId, 'update');
    await this.assertPayer(dto.payerId);
    return this.prisma.$transaction(async (tx) => {
      await this.internalFund.lockBranch(tx, [branchHint.branchId]);
      const entry = await tx.internalFinanceEntry.findUnique({ where: { id } });
      this.assertVehicleEntry(entry);
      this.assertExpenseOpenForEdit(entry);

      const isFuel = entry.category === INTERNAL_FINANCE_CATEGORY.FUEL;
      const vehicle =
        dto.vehicleId !== undefined && dto.vehicleId !== entry.vehicleId
          ? await this.vehicles.requireForBranch(dto.vehicleId, entry.branchId)
          : null;
      const vehicleLabel = vehicle?.label ?? entry.vehicleName ?? '';
      const serviceTypes =
        !isFuel && dto.serviceTypes
          ? Array.from(new Set(dto.serviceTypes))
          : null;
      const serviceLabel = serviceTypes
        ? serviceTypes.join(', ')
        : entry.vehicleServiceType || '';
      const amount = dto.amount ?? Number(entry.amount);
      const unitPrice =
        dto.unitPrice !== undefined
          ? dto.unitPrice
          : numberOrNull(entry.vehicleUnitPrice);
      const fuelChanged =
        dto.amount !== undefined ||
        dto.unitPrice !== undefined ||
        dto.liters !== undefined;
      const liters =
        isFuel && fuelChanged
          ? fuelLiters(amount, unitPrice, dto.liters)
          : undefined;
      const snapshot = this.snapshotOf(entry);
      // Chứng từ bị bỏ giữ lại dòng (removedAt), không xóa cứng.
      const files = dto.attachments
        ? await syncEntryAttachments(tx, id, dto.attachments, user.id)
        : null;

      const updated = await tx.internalFinanceEntry.update({
        where: { id },
        data: {
          amount: dto.amount,
          occurredAt: dto.occurredAt ? new Date(dto.occurredAt) : undefined,
          ...(vehicle
            ? { vehicleId: vehicle.id, vehicleName: vehicle.label }
            : {}),
          vehicleOdo: dto.odo,
          vehicleLocation:
            dto.location !== undefined
              ? dto.location.trim() || null
              : undefined,
          ...(isFuel
            ? { vehicleUnitPrice: dto.unitPrice, vehicleLiters: liters }
            : {
                ...(serviceTypes
                  ? {
                      vehicleServiceTypes: serviceTypes,
                      vehicleServiceType: serviceLabel,
                    }
                  : {}),
                vehicleDueAt:
                  dto.dueAt === undefined
                    ? undefined
                    : dto.dueAt
                      ? fundClosingDate(dto.dueAt)
                      : null,
              }),
          note: dto.note !== undefined ? dto.note.trim() || null : undefined,
          payerId: dto.payerId,
          // Phiếu chuyển từ Lark giữ nguyên nội dung gốc.
          description:
            entry.sourceType === 'LARK_IMPORT'
              ? undefined
              : isFuel
                ? `Xăng dầu - ${vehicleLabel}`
                : `${serviceLabel} - ${vehicleLabel}`,
          sourceSnapshot: this.toJson({
            ...snapshot,
            vehicle: vehicleLabel,
            ...(isFuel ? {} : { serviceType: serviceLabel }),
            ...(dto.location !== undefined ? { location: dto.location } : {}),
            ...(dto.odo !== undefined ? { odo: dto.odo } : {}),
            ...(isFuel && dto.unitPrice !== undefined
              ? { unitPrice: dto.unitPrice }
              : {}),
            ...(liters !== undefined ? { liters } : {}),
            ...(!isFuel && dto.dueAt !== undefined
              ? { dueAt: dto.dueAt ? fundDateKey(dto.dueAt) : null }
              : {}),
          }),
          ...(dto.attachments
            ? {
                evidenceStatus: dto.attachments.length
                  ? INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE
                  : INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING,
              }
            : {}),
        },
        include: this.vehicleEntryInclude(),
      });
      await this.financeAudit.write(
        tx,
        this.entryUpdateLog(entry, updated, auditActor.user(user), { files }),
      );
      return updated;
    });
  }

  async cancelVehicleEntry(id: number, user: any, reason: string) {
    const trimmed = this.requireCancelReason(reason);
    const branchHint = await this.prisma.internalFinanceEntry.findUnique({
      where: { id },
      select: { branchId: true },
    });
    if (!branchHint) throw new NotFoundException('Không tìm thấy phiếu xe');
    await this.vehicles.assertPermission(user, branchHint.branchId, 'update');
    return this.prisma.$transaction(async (tx) => {
      await this.internalFund.lockBranch(tx, [branchHint.branchId]);
      const entry = await tx.internalFinanceEntry.findUnique({
        where: { id },
        include: { weeklyBatch: { select: { status: true } } },
      });
      this.assertVehicleEntry(entry);
      return this.cancelExpenseInTx(
        tx,
        entry,
        user,
        trimmed,
        this.vehicleEntryInclude(),
      );
    });
  }

  async review(
    id: number,
    role: string,
    dto: ReviewInternalFinanceDto,
    userId: number,
  ) {
    const entry = await this.prisma.internalFinanceEntry.findUnique({
      where: { id },
    });
    if (!entry) throw new NotFoundException('Không tìm thấy dòng tài chính');
    if (entry.direction === INTERNAL_FINANCE_DIRECTION.EXPENSE) {
      await this.assertWarehouseExpensePermissionByUserId(
        userId,
        entry.branchId,
        'update',
      );
    } else {
      await this.assertCashFlowPermission(userId, entry.branchId, 'update');
    }

    if (role === 'accountant') {
      if (entry.status !== INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT) {
        throw new BadRequestException(
          'Dòng tài chính không còn ở bước kiểm tra kế toán',
        );
      }
      return this.reviewAsAccountant(entry, dto, userId);
    }
    if (role === 'manager') {
      if (entry.direction === INTERNAL_FINANCE_DIRECTION.RECEIPT) {
        throw new BadRequestException('Phiếu thu không cần bước duyệt quản lý');
      }
      if (entry.status !== INTERNAL_FINANCE_STATUS.PENDING_MANAGER) {
        throw new BadRequestException(
          'Dòng tài chính không còn ở bước kiểm tra quản lý',
        );
      }
      return this.reviewAsManager(entry, dto, userId);
    }
    throw new BadRequestException('Vai trò review không hợp lệ');
  }

  async addAttachments(
    id: number,
    dto: AddInternalFinanceAttachmentsDto,
    userId: number,
  ) {
    const entry = await this.prisma.internalFinanceEntry.findUnique({
      where: { id },
    });
    if (!entry) throw new NotFoundException('Không tìm thấy dòng tài chính');
    if (entry.direction === INTERNAL_FINANCE_DIRECTION.EXPENSE) {
      await this.assertWarehouseExpensePermissionByUserId(
        userId,
        entry.branchId,
        'update',
      );
    } else {
      await this.assertCashFlowPermission(userId, entry.branchId, 'update');
    }
    if (
      [
        INTERNAL_FINANCE_STATUS.POSTED,
        INTERNAL_FINANCE_STATUS.REJECTED,
        INTERNAL_FINANCE_STATUS.CANCELLED,
      ].includes(entry.status as any)
    ) {
      throw new BadRequestException(
        'Dòng tài chính đã kết thúc, không thể bổ sung chứng từ',
      );
    }
    if (!dto.attachments?.length) {
      throw new BadRequestException('Cần có ít nhất một chứng từ');
    }

    return this.prisma.$transaction(async (tx) => {
      const data = dto.attachments.map((file) => ({
        entryId: id,
        kind: file.kind || 'EVIDENCE',
        fileUrl: file.fileUrl,
        fileName: file.fileName,
        fileType: file.fileType,
        fileSize: file.fileSize,
        createdBy: userId,
      }));
      await tx.internalFinanceAttachment.createMany({ data });
      const updated = await tx.internalFinanceEntry.update({
        where: { id },
        data: {
          evidenceStatus: INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE,
          exceptionReason: null,
          exceptionDueAt: null,
        },
        include: this.entryInclude(),
      });
      await this.financeAudit.write(tx, {
        action: 'FIN_ENTRY_ATTACHMENTS_CHANGE',
        ...this.entryAudit(entry, auditActor.user(userId)),
        params: {
          code: entry.code ?? `#${id}`,
          added: data.length,
          removed: 0,
        },
        changes: [
          ...this.fileChanges({ added: data }),
          ...this.financeAudit.diff(
            FINANCE_AUDIT_ENTITY.ENTRY,
            { evidenceStatus: entry.evidenceStatus ?? null },
            { evidenceStatus: INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE },
          ),
        ],
      });
      return updated;
    });
  }

  private async buildEntryWhere(query: InternalFinanceQueryDto): Promise<any> {
    const conditions: any[] = [];

    if (query.branchIds?.length) {
      conditions.push({ branchId: { in: query.branchIds } });
    }
    if (query.direction) conditions.push({ direction: query.direction });
    if (query.category) conditions.push({ category: query.category });
    if (query.subCategory) conditions.push({ subCategory: query.subCategory });
    if (query.status) conditions.push({ status: query.status });
    if (query.accountantStatus === 'PENDING') {
      conditions.push({ status: INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT });
    } else if (query.accountantStatus === 'APPROVED') {
      conditions.push({
        status: {
          in: [
            INTERNAL_FINANCE_STATUS.ACCOUNTANT_APPROVED,
            INTERNAL_FINANCE_STATUS.PENDING_MANAGER,
            INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
            INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
            INTERNAL_FINANCE_STATUS.IN_WEEKLY_APPROVAL,
            INTERNAL_FINANCE_STATUS.APPROVED,
            INTERNAL_FINANCE_STATUS.POSTED,
          ],
        },
      });
    }
    if (query.managerStatus === 'PENDING') {
      conditions.push({ status: INTERNAL_FINANCE_STATUS.PENDING_MANAGER });
    } else if (query.managerStatus === 'APPROVED') {
      conditions.push({
        status: {
          in: [
            INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
            INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
            INTERNAL_FINANCE_STATUS.IN_WEEKLY_APPROVAL,
            INTERNAL_FINANCE_STATUS.APPROVED,
            INTERNAL_FINANCE_STATUS.POSTED,
          ],
        },
      });
    } else if (query.managerStatus === 'NOT_REQUIRED') {
      conditions.push({ direction: INTERNAL_FINANCE_DIRECTION.RECEIPT });
    }
    if (query.weeklyApprovalStatus === 'READY') {
      conditions.push({
        status: INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
      });
    } else if (query.weeklyApprovalStatus === 'IN_APPROVAL') {
      conditions.push({ status: INTERNAL_FINANCE_STATUS.IN_WEEKLY_APPROVAL });
    } else if (query.weeklyApprovalStatus === 'APPROVED') {
      conditions.push({
        status: {
          in: [
            INTERNAL_FINANCE_STATUS.APPROVED,
            INTERNAL_FINANCE_STATUS.POSTED,
          ],
        },
      });
    } else if (query.weeklyApprovalStatus === 'NOT_REQUIRED') {
      conditions.push({ direction: INTERNAL_FINANCE_DIRECTION.RECEIPT });
    }
    if (query.posted === 'POSTED') {
      conditions.push({ cashFlowId: { not: null } });
    }
    if (query.posted === 'UNPOSTED') {
      conditions.push({ cashFlowId: null });
    }
    if (query.cashIssued === 'ISSUED') {
      conditions.push({ cashIssued: true });
    } else if (query.cashIssued === 'NOT_ISSUED') {
      conditions.push({ cashIssued: false });
    }
    if (query.evidenceStatus) {
      conditions.push({ evidenceStatus: query.evidenceStatus });
    }
    if (query.sourceType) conditions.push({ sourceType: query.sourceType });
    if (query.fromDate || query.toDate) {
      const occurredAt: Record<string, Date> = {};
      if (query.fromDate) {
        occurredAt.gte = fundDayStart(query.fromDate);
      }
      if (query.toDate) {
        occurredAt.lt = this.nextFundDayStart(query.toDate);
      }
      conditions.push({ occurredAt });
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      const customerIds = await searchCustomerIds(this.prisma, search);
      conditions.push({
        OR: [
          { code: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
          { customerId: { in: customerIds } },
        ],
      });
    }

    return conditions.length ? { AND: conditions } : {};
  }

  async findWeeklyBatches(query: InternalFinanceQueryDto) {
    return this.loadWeeklyBatches(
      this.weeklyBatchWhere(query),
      0,
      Math.min(query.limit || 50, 100),
    );
  }

  /** Approval tuần có phân trang, kèm tổng số batch và tổng tiền mọi trang. */
  async findWeeklyBatchPage(query: InternalFinanceQueryDto) {
    const where = this.weeklyBatchWhere(query);
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(query.limit || 20, 100);
    const [data, summary, active] = await Promise.all([
      this.loadWeeklyBatches(where, (page - 1) * limit, limit),
      this.prisma.internalFinanceWeeklyBatch.aggregate({
        where,
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      // Số batch / tổng chi đầu trang không tính batch đã hủy (trừ khi đang lọc
      // đúng "Đã hủy"); danh sách vẫn hiện batch đã hủy.
      query.status
        ? null
        : this.prisma.internalFinanceWeeklyBatch.aggregate({
            where: {
              ...where,
              status: { not: INTERNAL_FINANCE_WEEKLY_STATUS.CANCELLED },
            },
            _count: { _all: true },
            _sum: { totalAmount: true },
          }),
    ]);
    const counted = active || summary;
    return {
      data,
      total: summary._count._all,
      batchCount: counted._count._all,
      totalAmount: Number(counted._sum.totalAmount || 0),
      page,
      limit,
    };
  }

  private weeklyBatchWhere(query: InternalFinanceQueryDto) {
    const where: any = {};
    if (query.branchIds?.length) where.branchId = { in: query.branchIds };
    if (query.status) where.status = query.status;
    if (query.fromDate || query.toDate) {
      where.weekStart = {};
      if (query.fromDate) {
        // Mốc tuần lưu theo đầu ngày giờ VN (12/10 0h VN = 11/10 17h UTC).
        where.weekStart.gte = fundDayStart(query.fromDate);
      }
      if (query.toDate) {
        where.weekStart.lte = fundDayStart(query.toDate);
      }
    }
    return where;
  }

  private async loadWeeklyBatches(where: any, skip: number, take: number) {
    const batches = await this.prisma.internalFinanceWeeklyBatch.findMany({
      where,
      orderBy: [{ weekStart: 'desc' }, { id: 'desc' }],
      skip,
      take,
      include: {
        branch: { select: { id: true, name: true } },
        canceller: { select: { id: true, name: true } },
        approvalRequest: {
          select: {
            id: true,
            status: true,
            instanceCode: true,
            currentNode: true,
          },
        },
        _count: { select: { entries: true } },
      },
    });
    const ids = batches.map((batch) => batch.id);
    const notes = await this.approvalNotes(
      batches
        .map((batch) => batch.approvalRequest)
        .filter(
          (request): request is NonNullable<typeof request> =>
            !!request && ENDED_APPROVAL_STATUSES.includes(request.status),
        )
        .map((request) => request.id),
    );
    if (!ids.length) return [];
    const cashIssuedRows = await this.prisma.internalFinanceEntry.groupBy({
      by: ['weeklyBatchId'],
      where: {
        weeklyBatchId: { in: ids },
        cashIssued: true,
      },
      _count: { _all: true },
    });
    const cashIssuedByBatch = new Map(
      cashIssuedRows.map((row) => [row.weeklyBatchId, row._count._all]),
    );
    return batches.map((batch) => ({
      ...withCancelledCount(batch),
      cashIssuedCount: cashIssuedByBatch.get(batch.id) || 0,
      approvalNote: batch.approvalRequest
        ? notes.get(batch.approvalRequest.id) || null
        : null,
    }));
  }

  /** Bước từ chối / thu hồi cuối cùng của các đơn Lark kết thúc không duyệt. */
  private async approvalNotes(requestIds: number[]) {
    const notes = new Map<
      number,
      Omit<ApprovalHistoryItem, 'openId'> & {
        userName: string | null;
      }
    >();
    if (!requestIds.length) return notes;
    const requests = await this.prisma.approvalRequest.findMany({
      where: { id: { in: requestIds } },
      select: { id: true, detailSnapshot: true },
    });
    const steps = requests
      .map((request) => ({
        id: request.id,
        step: endingStep(approvalHistory(request.detailSnapshot)),
      }))
      .filter((row) => row.step);
    const names = await this.larkUserNames(
      steps.map((row) => row.step!.openId),
    );
    for (const { id, step } of steps) {
      const { openId, ...rest } = step!;
      notes.set(id, { ...rest, userName: names.get(openId || '') || null });
    }
    return notes;
  }

  /** Lịch sử duyệt đầy đủ của một đơn, tên người lấy theo tài khoản POS. */
  private async approvalTimeline(detailSnapshot: unknown) {
    const history = approvalHistory(detailSnapshot);
    const names = await this.larkUserNames(history.map((item) => item.openId));
    return history.map(({ openId, ...rest }) => ({
      ...rest,
      userName: names.get(openId || '') || null,
    }));
  }

  private async larkUserNames(openIds: Array<string | null>) {
    const ids = [...new Set(openIds.filter((id): id is string => !!id))];
    if (!ids.length) return new Map<string, string>();
    const users = await this.prisma.user.findMany({
      where: { larkUserId: { in: ids } },
      select: { larkUserId: true, name: true },
    });
    return new Map(
      users
        .filter((user) => user.larkUserId)
        .map((user) => [user.larkUserId!, user.name]),
    );
  }

  async findWeeklyBatch(id: number) {
    const entryQuery = {
      orderBy: [{ occurredAt: 'asc' as const }, { id: 'asc' as const }],
      include: {
        branch: { select: { id: true, name: true } },
        packingSlip: { select: { id: true, code: true } },
        cashIssuer: { select: { id: true, name: true } },
        payer: { select: { id: true, name: true } },
        vehicle: { select: { id: true, label: true, plate: true } },
        attachments: activeAttachments,
        invoiceLinks: activeInvoiceLinks({
          include: { invoice: { select: { id: true, code: true } } },
        }),
      },
    };
    const batch = await this.prisma.internalFinanceWeeklyBatch.findUnique({
      where: { id },
      include: {
        branch: { select: { id: true, name: true } },
        canceller: { select: { id: true, name: true } },
        approvalRequest: {
          select: {
            id: true,
            status: true,
            instanceCode: true,
            currentNode: true,
            detailSnapshot: true,
          },
        },
        entries: entryQuery,
        _count: { select: { entries: true } },
      },
    });
    if (!batch) throw new NotFoundException('Không tìm thấy batch tuần');
    const { approvalRequest, ...rest } = batch;
    const { detailSnapshot, ...request } = approvalRequest || {};
    // Batch đã hủy: phiếu đã được trả về, hiện lại các phiếu lúc hủy.
    const entries =
      batch.status === INTERNAL_FINANCE_WEEKLY_STATUS.CANCELLED
        ? await this.prisma.internalFinanceEntry.findMany({
            where: { id: { in: batch.cancelledEntryIds } },
            ...entryQuery,
          })
        : batch.entries;
    return {
      ...withCancelledCount(rest),
      entries,
      approvalRequest: approvalRequest ? request : null,
      approvalHistory: approvalRequest
        ? await this.approvalTimeline(detailSnapshot)
        : [],
    };
  }

  async prepareWeeklyBatch(dto: PrepareWeeklyBatchDto, userId: number) {
    return this.prepareWeeklyBatchInternal(dto, userId, {
      eligibleStatuses: [
        INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
        INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
      ],
    });
  }

  async prepareWarehouseExpenseBatch(dto: PrepareWeeklyBatchDto, user: any) {
    await this.assertWeeklyApprovalPermission(user, dto.branchId, 'prepare');
    // Kho: chỉ gom phiếu đã được cả quản lý kho và kế toán kho tick.
    if (this.isWarehouseBranch(dto.branchId)) {
      return this.prepareWeeklyBatchInternal(
        dto,
        user.id,
        WAREHOUSE_WEEKLY_OPTIONS,
      );
    }
    return this.prepareWeeklyBatchInternal(dto, user.id, {
      eligibleStatuses: [
        INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT,
        INTERNAL_FINANCE_STATUS.ACCOUNTANT_APPROVED,
        INTERNAL_FINANCE_STATUS.PENDING_MANAGER,
        INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
        INTERNAL_FINANCE_STATUS.APPROVED,
        INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
      ],
      allowedCategories: [4, 7].includes(dto.branchId)
        ? ['OTHER_EXPENSE']
        : [...WAREHOUSE_EXPENSE_CATEGORIES],
    });
  }

  private async prepareWeeklyBatchInternal(
    dto: PrepareWeeklyBatchDto,
    userId: number,
    options: WeeklyGatherOptions,
  ) {
    await this.validateBranch(dto.branchId);
    const weekStart = fundDayStart(dto.weekStart);
    const weekEnd = new Date(
      fundDayStart(dto.weekEnd).getTime() + 86400000 - 1,
    );
    // Tuần tổng hợp luôn đủ 7 ngày Thứ hai–Chủ nhật; phiếu tuần trước gộp qua
    // "Phiếu sót tuần trước", không kéo dài khoảng ngày.
    const startKey = fundDateKey(weekStart);
    if (
      new Date(`${startKey}T00:00:00Z`).getUTCDay() !== 1 ||
      fundDateKey(weekEnd) !== addDaysKey(startKey, 6)
    ) {
      throw new BadRequestException(
        'Tuần tổng hợp phải đủ 7 ngày, từ Thứ hai đến Chủ nhật',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await this.internalFund.lockBranch(tx, [dto.branchId]);
      // Batch đã hủy được giữ lại; tuần đó gom lại thì tạo batch mới.
      const existing = await tx.internalFinanceWeeklyBatch.findFirst({
        where: {
          branchId: dto.branchId,
          weekStart,
          weekEnd,
          status: { not: INTERNAL_FINANCE_WEEKLY_STATUS.CANCELLED },
        },
        include: {
          entries: true,
          branch: true,
          approvalRequest: true,
        },
      });
      if (
        existing &&
        ![
          INTERNAL_FINANCE_WEEKLY_STATUS.DRAFT,
          INTERNAL_FINANCE_WEEKLY_STATUS.READY,
        ].includes(existing.status as any)
      ) {
        throw new BadRequestException(
          'Batch tuần đã được gửi Approval hoặc đã ghi nhận, không thể chuẩn bị lại',
        );
      }

      const fuelAdvancePeriods = await loadFuelAdvancePeriods(tx);
      const entries = await tx.internalFinanceEntry.findMany({
        where: {
          ...this.weeklyEligibleWhere(
            dto.branchId,
            options,
            fuelAdvancePeriods,
          ),
          OR: [
            // Phiếu trong tuần (chưa vào tuần nào, hoặc đang ở batch này).
            {
              occurredAt: { gte: weekStart, lte: weekEnd },
              weeklyBatchId: existing ? { in: [existing.id] } : null,
            },
            ...(existing
              ? [
                  {
                    occurredAt: { gte: weekStart, lte: weekEnd },
                    weeklyBatchId: null,
                  },
                  // Phiếu sót tuần trước đã được thêm tay vào batch: giữ lại.
                  { occurredAt: { lt: weekStart }, weeklyBatchId: existing.id },
                ]
              : []),
          ],
        },
        select: {
          id: true,
          code: true,
          amount: true,
          status: true,
          branchId: true,
        },
      });
      if (entries.length === 0) {
        if (existing && !options.requireBothChecks) return existing;
        const reason = options.requireBothChecks
          ? await this.explainNoEligibleEntries(tx, {
              branchId: dto.branchId,
              weekStart,
              weekEnd,
              categories: options.allowedCategories,
              excludeBatchId: existing?.id,
              carryOverIgnored: true,
              fuelAdvancePeriods,
            })
          : '';
        throw new BadRequestException(
          `Không có khoản chi đủ điều kiện để tổng hợp tuần${reason}`,
        );
      }

      const totalAmount = entries.reduce(
        (sum, entry) => sum + Number(entry.amount),
        0,
      );
      const isoWeek = isoWeekOf(startKey);
      const code = `TCNB-TUAN-${
        INTERNAL_FINANCE_BRANCH_CODES[dto.branchId] || `B${dto.branchId}`
      }-${isoWeek.year}-W${String(isoWeek.week).padStart(2, '0')}-${startKey}-${fundDateKey(weekEnd)}`;

      // Phiếu thêm vào / bỏ ra so với batch đang có (tính trước khi `set`).
      const keep = new Set(entries.map((entry) => entry.id));
      const before = new Set((existing?.entries ?? []).map((row) => row.id));
      const addedEntries = entries.filter((entry) => !before.has(entry.id));
      const droppedEntries = (existing?.entries ?? []).filter(
        (entry) => !keep.has(entry.id),
      );
      if (existing) {
        // Gom lại batch chưa gửi: phiếu bị bỏ ra (vd bỏ tích gộp phiếu sót)
        // trả về trạng thái chờ gom, không kẹt ở "đã gom tuần".
        const dropped = droppedEntries.map((entry) => entry.id);
        if (dropped.length)
          await tx.internalFinanceEntry.updateMany({
            where: {
              id: { in: dropped },
              status: INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
            },
            data: { status: INTERNAL_FINANCE_STATUS.MANAGER_APPROVED },
          });
      }

      const batch = existing
        ? await tx.internalFinanceWeeklyBatch.update({
            where: { id: existing.id },
            data: {
              totalAmount,
              preparedAt: new Date(),
              status: INTERNAL_FINANCE_WEEKLY_STATUS.READY,
              entries: {
                set: entries.map((entry) => ({ id: entry.id })),
              },
            },
            include: { entries: true, branch: true },
          })
        : await tx.internalFinanceWeeklyBatch.create({
            data: {
              code: await this.uniqueBatchCode(tx, code),
              branchId: dto.branchId,
              weekStart,
              weekEnd,
              totalAmount,
              status: INTERNAL_FINANCE_WEEKLY_STATUS.READY,
              preparedAt: new Date(),
              createdBy: userId,
              entries: {
                connect: entries.map((entry) => ({ id: entry.id })),
              },
            },
            include: { entries: true, branch: true },
          });

      await tx.internalFinanceEntry.updateMany({
        where: { id: { in: entries.map((entry) => entry.id) } },
        data: {
          status: INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
          posManagedAt: new Date(),
        },
      });

      const actor = auditActor.user(userId);
      const batchRef = {
        id: batch?.id ?? existing?.id ?? 0,
        code: batch?.code ?? existing?.code ?? code,
      };
      const batchBase = {
        entityType: FINANCE_AUDIT_ENTITY.BATCH,
        entityId: batchRef.id,
        entityCode: batchRef.code,
        branchId: dto.branchId,
        actor,
      };
      const batchChanges = existing
        ? this.financeAudit.diff(
            FINANCE_AUDIT_ENTITY.BATCH,
            { status: existing.status, totalAmount: existing.totalAmount },
            { status: INTERNAL_FINANCE_WEEKLY_STATUS.READY, totalAmount },
          )
        : [];
      // Phiếu vẫn trong batch nhưng đổi trạng thái về "đã gom tuần" (vd bị bỏ
      // tick rồi tick lại): ghi riêng từng phiếu.
      const restatused = entries.filter(
        (entry) =>
          before.has(entry.id) &&
          entry.status !== INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
      );
      // Gom lại mà không đổi gì (cùng phiếu, cùng tổng, cùng trạng thái): không
      // ghi dòng "Gom lại tuần".
      const unchanged =
        !addedEntries.length &&
        !droppedEntries.length &&
        !restatused.length &&
        !batchChanges.length;
      const readyLabel = entryStatusLabel(
        INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
      );
      await this.financeAudit.write(tx, [
        ...(existing
          ? unchanged
            ? []
            : [
                {
                  action: 'FIN_BATCH_REPREPARE' as const,
                  ...batchBase,
                  params: {
                    batchCode: batchRef.code,
                    added: addedEntries.length,
                    dropped: droppedEntries.length,
                    totalAmount,
                  },
                  changes: batchChanges,
                  metadata: {
                    addedEntryIds: addedEntries.map((entry) => entry.id),
                    droppedEntryIds: droppedEntries.map((entry) => entry.id),
                    restatusedEntryIds: restatused.map((entry) => entry.id),
                    entryCount: entries.length,
                  },
                },
              ]
          : [
              {
                action: 'FIN_BATCH_PREPARE' as const,
                ...batchBase,
                params: {
                  batchCode: batchRef.code,
                  count: entries.length,
                  totalAmount,
                },
                snapshot: {
                  lines: [
                    {
                      label: 'Tuần',
                      value: `${formatDate(weekStart)} – ${formatDate(weekEnd)}`,
                    },
                    { label: 'Số phiếu', value: String(entries.length) },
                    { label: 'Tổng tiền', value: formatMoney(totalAmount) },
                  ],
                },
                metadata: { entryIds: entries.map((entry) => entry.id) },
              },
            ]),
        ...restatused.map((entry) => ({
          action: 'FIN_ENTRY_WEEKLY_STATUS' as const,
          ...this.entryAudit(entry, actor),
          params: {
            code: entry.code,
            batchCode: batchRef.code,
            statusLabel: readyLabel,
          },
          changes: this.financeAudit.diff(
            FINANCE_AUDIT_ENTITY.ENTRY,
            { status: entry.status },
            { status: INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL },
          ),
          metadata: { batchId: batchRef.id },
        })),
        ...addedEntries.map((entry) =>
          entryBatchAddAudit({
            entry,
            batch: batchRef,
            actor,
            statusBefore: entry.status,
            statusAfter: INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
          }),
        ),
        ...droppedEntries.map((entry) =>
          entryBatchRemoveAudit({
            entry,
            batch: batchRef,
            actor,
            reason: 'Gom lại tuần: phiếu không còn thuộc tuần này',
            statusBefore: entry.status,
            statusAfter:
              entry.status === INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL
                ? INTERNAL_FINANCE_STATUS.MANAGER_APPROVED
                : entry.status,
          }),
        ),
      ]);

      return batch;
    });
  }

  /** Điều kiện phiếu chi gom được vào Approval tuần (chưa xét ngày / batch). */
  private weeklyEligibleWhere(
    branchId: number,
    options: WeeklyGatherOptions,
    fuelAdvancePeriods: FuelAdvancePeriod[],
  ): Prisma.InternalFinanceEntryWhereInput {
    return {
      branchId,
      direction: INTERNAL_FINANCE_DIRECTION.EXPENSE,
      status: { in: options.eligibleStatuses },
      ...(options.allowedCategories?.length
        ? { category: { in: options.allowedCategories } }
        : {}),
      cashFlowId: null,
      cashIssued: false,
      // Phiếu xăng Kho HN trong khoảng bật trừ vào tiền ứng xăng, không gom tuần.
      NOT: fuelAdvanceEntryWhere(fuelAdvancePeriods),
      // Kho: dòng đồng bộ về cũng gom được khi đã đủ hai tick. Chi nhánh
      // khác giữ nguyên: khoản nhập lịch sử chỉ để hiển thị.
      ...(options.requireBothChecks
        ? {
            managerReviewedAt: { not: null },
            accountantReviewedAt: { not: null },
          }
        : { sourceType: { not: 'LARK_IMPORT' } }),
    };
  }

  /**
   * Phiếu chi kho trong tuần của batch đã đủ điều kiện gom nhưng chưa nằm trong
   * batch nào: thường là phiếu được tick sau lần Tổng hợp gần nhất. Bấm "Tổng
   * hợp lại" sẽ gom đúng các phiếu này. Batch văn phòng: không xét.
   */
  private async lateWeeklyEntries(
    db: Prisma.TransactionClient | PrismaService,
    batch: { branchId: number; weekStart: Date; weekEnd: Date },
  ): Promise<LateWeeklyEntry[]> {
    if (!this.isWarehouseBranch(batch.branchId)) return [];
    const fuelAdvancePeriods = await loadFuelAdvancePeriods(db);
    return db.internalFinanceEntry.findMany({
      where: {
        ...this.weeklyEligibleWhere(
          batch.branchId,
          WAREHOUSE_WEEKLY_OPTIONS,
          fuelAdvancePeriods,
        ),
        occurredAt: { gte: batch.weekStart, lte: batch.weekEnd },
        weeklyBatchId: null,
      },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: LATE_WEEKLY_ENTRY_SELECT,
    });
  }

  /** Trước khi gửi Lark: phiếu đủ tick sau lần Tổng hợp gần nhất của batch. */
  async warehouseBatchLateEntries(batchId: number, user: any) {
    const batch = await this.prisma.internalFinanceWeeklyBatch.findUnique({
      where: { id: batchId },
      select: { id: true, branchId: true, weekStart: true, weekEnd: true },
    });
    if (!batch) throw new NotFoundException('Không tìm thấy batch tuần');
    if (
      !(await this.access.can(user, batch.branchId, 'weekly_approval:prepare'))
    )
      await this.assertWeeklyApprovalPermission(user, batch.branchId, 'submit');
    const entries = await this.lateWeeklyEntries(this.prisma, batch);
    return {
      count: entries.length,
      amount: entries.reduce((sum, entry) => sum + Number(entry.amount), 0),
      entries: entries.map((entry) => ({
        ...entry,
        amount: Number(entry.amount),
      })),
    };
  }

  /** Mã batch đã có (batch cũ đã hủy của cùng tuần) thì thêm đuôi -L2, -L3… */
  private async uniqueBatchCode(tx: Prisma.TransactionClient, base: string) {
    const taken = new Set(
      (
        await tx.internalFinanceWeeklyBatch.findMany({
          where: { code: { startsWith: base } },
          select: { code: true },
        })
      ).map((row) => row.code),
    );
    if (!taken.has(base)) return base;
    let round = 2;
    while (taken.has(`${base}-L${round}`)) round++;
    return `${base}-L${round}`;
  }

  // Kho: nói rõ vì sao khoảng ngày không gom được phiếu nào.
  private async explainNoEligibleEntries(
    tx: Prisma.TransactionClient,
    scope: {
      branchId: number;
      weekStart: Date;
      weekEnd: Date;
      categories?: string[];
      excludeBatchId?: number;
      /** Đang bỏ tích "Gộp phiếu sót": báo số phiếu sót bị bỏ qua. */
      carryOverIgnored?: boolean;
      fuelAdvancePeriods: FuelAdvancePeriod[];
    },
  ) {
    const fuelAdvanceWhere = fuelAdvanceEntryWhere(scope.fuelAdvancePeriods);
    const inWeek: Prisma.InternalFinanceEntryWhereInput = {
      branchId: scope.branchId,
      direction: INTERNAL_FINANCE_DIRECTION.EXPENSE,
      occurredAt: { gte: scope.weekStart, lte: scope.weekEnd },
      status: { not: INTERNAL_FINANCE_STATUS.CANCELLED },
      ...(scope.categories?.length
        ? { category: { in: scope.categories } }
        : {}),
    };
    // Phiếu xăng Kho HN trong khoảng bật không gom tuần: đếm riêng để báo lý do.
    const base: Prisma.InternalFinanceEntryWhereInput = {
      AND: [inWeek, { NOT: fuelAdvanceWhere }],
    };
    const free: Prisma.InternalFinanceEntryWhereInput = scope.excludeBatchId
      ? {
          OR: [
            { weeklyBatchId: null },
            { weeklyBatchId: scope.excludeBatchId },
          ],
        }
      : { weeklyBatchId: null };
    const [inOtherBatch, issued, unchecked, fuelAdvance] = await Promise.all([
      tx.internalFinanceEntry.count({
        where: {
          AND: [
            base,
            { weeklyBatchId: { not: null } },
            ...(scope.excludeBatchId
              ? [{ NOT: { weeklyBatchId: scope.excludeBatchId } }]
              : []),
          ],
        },
      }),
      tx.internalFinanceEntry.count({
        where: {
          AND: [
            base,
            free,
            { OR: [{ cashIssued: true }, { cashFlowId: { not: null } }] },
          ],
        },
      }),
      tx.internalFinanceEntry.count({
        where: {
          AND: [
            base,
            free,
            { cashIssued: false, cashFlowId: null },
            {
              OR: [{ managerReviewedAt: null }, { accountantReviewedAt: null }],
            },
          ],
        },
      }),
      tx.internalFinanceEntry.count({
        where: { AND: [inWeek, fuelAdvanceWhere] },
      }),
    ]);
    const range = [scope.weekStart, scope.weekEnd]
      .map((date) => fundDateKey(date).split('-').reverse().join('/'))
      .join('–');
    const leftover = scope.carryOverIgnored
      ? await tx.internalFinanceEntry.count({
          where: {
            branchId: scope.branchId,
            direction: INTERNAL_FINANCE_DIRECTION.EXPENSE,
            occurredAt: {
              lt: scope.weekStart,
            },
            weeklyBatchId: null,
            cashIssued: false,
            cashFlowId: null,
            managerReviewedAt: { not: null },
            accountantReviewedAt: { not: null },
            status: {
              in: [
                INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
                INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
              ],
            },
            ...(scope.categories?.length
              ? { category: { in: scope.categories } }
              : {}),
            NOT: fuelAdvanceWhere,
          },
        })
      : 0;
    const parts = [
      unchecked && `${unchecked} phiếu chưa đủ tick Quản lý kho/Kế toán kho`,
      issued && `${issued} phiếu đã chi`,
      inOtherBatch && `${inOtherBatch} phiếu đã thuộc batch tuần khác`,
      fuelAdvance && `${fuelAdvance} phiếu xăng trừ vào tiền ứng xăng`,
      leftover &&
        `${leftover} phiếu sót tuần trước (thêm vào approval sau khi đã có batch tuần này)`,
    ].filter(Boolean);
    return ` ${range}: ${
      parts.length
        ? parts.join(', ')
        : 'không có phiếu chi nào trong khoảng này'
    }`;
  }

  async createWeeklyApproval(
    batchId: number,
    userId: number,
    detailUrl?: string,
    viewUrl?: string,
    /** Người gửi đã thấy phiếu tick muộn và vẫn chọn gửi. */
    allowLateEntries = false,
  ) {
    const batch = await this.prisma.internalFinanceWeeklyBatch.findUnique({
      where: { id: batchId },
      include: { branch: true },
    });
    if (!batch) throw new NotFoundException('Không tìm thấy batch tuần');
    if (batch.approvalRequestId) {
      return this.approvalLifecycle.findOne(batch.approvalRequestId);
    }
    if (batch.status !== INTERNAL_FINANCE_WEEKLY_STATUS.READY) {
      throw new BadRequestException('Batch chưa sẵn sàng tạo Approval');
    }

    const kind =
      batch.branchId === 6
        ? 'EXPENSE_HN'
        : batch.branchId === 1
          ? 'EXPENSE_SG'
          : 'EXPENSE_VP';
    const from = fundDateKey(batch.weekStart);
    const to = fundDateKey(batch.weekEnd);
    const week = String(isoWeekOf(from).week);
    const ids =
      kind === 'EXPENSE_HN'
        ? EXPENSE_FIELD_IDS.HN
        : kind === 'EXPENSE_SG'
          ? EXPENSE_FIELD_IDS.SG
          : EXPENSE_FIELD_IDS.VP;
    const form: ApprovalFormItem[] = [
      { id: ids.week, type: 'input', value: week },
      { id: ids.from, type: 'input', value: from },
      { id: ids.to, type: 'input', value: to },
      {
        id: EXPENSE_FIELD_IDS.common.amount,
        type: 'amount',
        value: Number(batch.totalAmount),
      },
      {
        id: EXPENSE_FIELD_IDS.common.detail,
        type: 'input',
        value: detailUrl || this.batchLink(batch.id),
      },
      {
        id: EXPENSE_FIELD_IDS.common.view,
        type: 'input',
        value: viewUrl || this.batchLink(batch.id),
      },
    ];
    if (kind === 'EXPENSE_VP') {
      form.push(
        {
          id: EXPENSE_FIELD_IDS.VP.method,
          type: 'radioV2',
          value: 'ml65570v-ih3r0g47mu-0',
        },
        {
          id: EXPENSE_FIELD_IDS.VP.cashSource,
          type: 'radioV2',
          value:
            batch.branchId === 7
              ? 'ml657iu1-n0lwb0zjbi-0'
              : 'ml657iu1-7mvb2xfgje6-0',
        },
      );
    }

    const actor = auditActor.user(userId);
    const batchBase = {
      entityType: FINANCE_AUDIT_ENTITY.BATCH,
      entityId: batch.id,
      entityCode: batch.code,
      branchId: batch.branchId,
      actor,
    };
    // Lịch sử đổi trạng thái entry trong Approval tuần (dùng cho gửi và hoàn tác).
    const weeklyStatusRows = (
      entries: Array<{ id: number; code: string; branchId: number }>,
      from: string,
      to: string,
    ) => {
      const statusLabel = entryStatusLabel(to);
      return entries.map((entry) => ({
        action: 'FIN_ENTRY_WEEKLY_STATUS' as const,
        ...this.entryAudit(entry, actor),
        params: { code: entry.code, batchCode: batch.code, statusLabel },
        changes: this.financeAudit.diff(
          FINANCE_AUDIT_ENTITY.ENTRY,
          { status: from },
          { status: to },
        ),
        metadata: { batchId: batch.id },
      }));
    };
    await this.prisma.$transaction(async (tx) => {
      await this.internalFund.lockBranch(tx, [batch.branchId]);
      // Batch gom trước khi bật lại luồng tiền ứng: phải gom lại để phiếu xăng rơi ra.
      const fuelAdvancePeriods = await loadFuelAdvancePeriods(tx);
      const fuelAdvance = await tx.internalFinanceEntry.count({
        where: {
          AND: [
            { weeklyBatchId: batch.id },
            fuelAdvanceEntryWhere(fuelAdvancePeriods),
          ],
        },
      });
      if (fuelAdvance) throw new BadRequestException(FUEL_ADVANCE_BATCH_BLOCK);
      // Phiếu đủ tick sau lần Tổng hợp: chỉ gửi khi người gửi đã chọn bỏ qua.
      if (!allowLateEntries) {
        const late = await this.lateWeeklyEntries(tx, batch);
        if (late.length)
          throw new ConflictException(
            `Có ${late.length} phiếu chi trong tuần đã đủ tick sau lần Tổng hợp gần nhất: bấm Tổng hợp lại, hoặc chọn Vẫn tạo approval Lark`,
          );
      }
      const claimed = await tx.internalFinanceWeeklyBatch.updateMany({
        where: {
          id: batch.id,
          status: 'READY',
          approvalRequestId: null,
          updatedAt: batch.updatedAt,
        },
        data: { status: 'IN_APPROVAL' },
      });
      if (claimed.count !== 1)
        throw new ConflictException('Batch đã thay đổi hoặc đang gửi Approval');
      const submitted =
        (await tx.internalFinanceEntry.findMany({
          where: {
            weeklyBatchId: batch.id,
            status: 'READY_FOR_WEEKLY_APPROVAL',
          },
          select: { id: true, code: true, branchId: true },
        })) ?? [];
      await tx.internalFinanceEntry.updateMany({
        where: { weeklyBatchId: batch.id, status: 'READY_FOR_WEEKLY_APPROVAL' },
        data: { status: 'IN_WEEKLY_APPROVAL' },
      });
      // Lịch sử gửi duyệt commit cùng lúc đổi trạng thái (trước khi gọi Lark):
      // sự kiện Lark tới sớm vẫn nằm sau dòng này. Mã Approval chưa có: dòng
      // FIN_APPROVAL_CREATE cùng opId nối đơn với batch.
      await this.financeAudit.write(tx, [
        {
          action: 'FIN_BATCH_SUBMIT',
          ...batchBase,
          params: {
            batchCode: batch.code,
            totalAmount: Number(batch.totalAmount),
          },
          changes: this.financeAudit.diff(
            FINANCE_AUDIT_ENTITY.BATCH,
            { status: batch.status },
            { status: INTERNAL_FINANCE_WEEKLY_STATUS.IN_APPROVAL },
          ),
          metadata: {
            kind,
            entryIds: submitted.map((entry) => entry.id),
          },
        },
        ...weeklyStatusRows(
          submitted,
          INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
          INTERNAL_FINANCE_STATUS.IN_WEEKLY_APPROVAL,
        ),
      ]);
    });

    try {
      const request = await this.approvalLifecycle.create(
        {
          kind,
          branchId: batch.branchId,
          // Có id batch: batch bị hủy rồi tổng hợp lại cùng khoảng ngày phải ra
          // Approval mới, không dính Approval cũ (POS và Lark chống trùng theo mã).
          clientUuid: `INTERNAL_FINANCE_WEEK:${batch.id}:${batch.branchId}:${from}:${to}`,
          sourceType: 'INTERNAL_FINANCE_WEEKLY',
          sourceId: batch.id,
          form,
        },
        userId,
        // Cùng opId: FIN_APPROVAL_CREATE đi chung nhóm với FIN_BATCH_SUBMIT.
        actor,
      );

      await this.prisma.internalFinanceWeeklyBatch.update({
        where: { id: batch.id },
        data: {
          approvalRequestId: request.id,
        },
      });

      return request;
    } catch (error) {
      await this.prisma.$transaction(async (tx) => {
        await this.internalFund.lockBranch(tx, [batch.branchId]);
        // Phiếu sắp trả về: đọc mới (trong lúc gọi Lark có thể đã rời batch).
        const reverting =
          (await tx.internalFinanceEntry.findMany({
            where: { weeklyBatchId: batch.id, status: 'IN_WEEKLY_APPROVAL' },
            select: { id: true, code: true, branchId: true },
          })) ?? [];
        const reset = await tx.internalFinanceWeeklyBatch.updateMany({
          where: {
            id: batch.id,
            status: 'IN_APPROVAL',
            approvalRequestId: null,
          },
          data: { status: 'READY' },
        });
        const didReset = reset.count === 1;
        if (didReset)
          await tx.internalFinanceEntry.updateMany({
            where: { weeklyBatchId: batch.id, status: 'IN_WEEKLY_APPROVAL' },
            data: { status: 'READY_FOR_WEEKLY_APPROVAL' },
          });
        // Không trả về được (sự kiện Lark / hủy đã đổi batch): dòng của thao tác
        // đó đã ghi trạng thái, ở đây chỉ ghi lỗi.
        await this.financeAudit.write(tx, [
          {
            action: 'FIN_BATCH_SUBMIT_FAILED',
            ...batchBase,
            params: {
              batchCode: batch.code,
              error: String(
                error instanceof Error ? error.message : error || 'Lỗi',
              ).slice(0, 500),
            },
            changes: didReset
              ? this.financeAudit.diff(
                  FINANCE_AUDIT_ENTITY.BATCH,
                  { status: INTERNAL_FINANCE_WEEKLY_STATUS.IN_APPROVAL },
                  { status: INTERNAL_FINANCE_WEEKLY_STATUS.READY },
                )
              : [],
            metadata: { reset: didReset },
          },
          ...(didReset
            ? weeklyStatusRows(
                reverting,
                INTERNAL_FINANCE_STATUS.IN_WEEKLY_APPROVAL,
                INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
              )
            : []),
        ]);
      });
      throw error;
    }
  }

  async createWarehouseExpenseApproval(
    batchId: number,
    user: any,
    detailUrl?: string,
    viewUrl?: string,
    allowLateEntries = false,
  ) {
    const batch = await this.prisma.internalFinanceWeeklyBatch.findUnique({
      where: { id: batchId },
      select: { id: true, branchId: true },
    });
    if (!batch) throw new NotFoundException('Không tìm thấy batch tuần');
    await this.assertWeeklyApprovalPermission(user, batch.branchId, 'submit');
    return this.createWeeklyApproval(
      batchId,
      user.id,
      detailUrl,
      viewUrl,
      allowLateEntries,
    );
  }

  /** Phiếu sót tuần trước có thể gộp vào tuần bắt đầu từ `weekStart`. */
  async warehouseCarryOver(user: any, branchId: number, weekStart: string) {
    await this.assertWeeklyApprovalPermission(user, branchId, 'prepare');
    if (!this.isWarehouseBranch(branchId)) return { data: [], total: 0 };
    const start = fundDayStart(weekStart);
    const fuelAdvancePeriods = await loadFuelAdvancePeriods(this.prisma);
    const data = await this.prisma.internalFinanceEntry.findMany({
      where: {
        branchId,
        direction: INTERNAL_FINANCE_DIRECTION.EXPENSE,
        category: { in: [...WAREHOUSE_EXPENSE_CATEGORIES] },
        occurredAt: { lt: start },
        weeklyBatchId: null,
        cashIssued: false,
        cashFlowId: null,
        NOT: fuelAdvanceEntryWhere(fuelAdvancePeriods),
        managerReviewedAt: { not: null },
        accountantReviewedAt: { not: null },
        status: {
          in: [
            INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
            INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
          ],
        },
      },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        code: true,
        occurredAt: true,
        description: true,
        amount: true,
      },
    });
    return {
      data,
      total: data.reduce((sum, row) => sum + Number(row.amount), 0),
    };
  }

  /**
   * Thêm phiếu sót tuần trước vào batch chưa gửi Lark: từng phiếu hoặc tất cả.
   * Chỉ nhận phiếu đủ điều kiện phiếu sót; phiếu khác bị bỏ qua.
   */
  async addCarryOverEntries(batchId: number, entryIds: number[], user: any) {
    const found = await this.prisma.internalFinanceWeeklyBatch.findUnique({
      where: { id: batchId },
      select: { branchId: true },
    });
    if (!found) throw new NotFoundException('Không tìm thấy batch tuần');
    await this.assertWeeklyApprovalPermission(user, found.branchId, 'prepare');
    const ids = [...new Set(entryIds)];

    return this.prisma.$transaction(async (tx) => {
      await this.internalFund.lockBranch(tx, [found.branchId]);
      const batch = await tx.internalFinanceWeeklyBatch.findUnique({
        where: { id: batchId },
      });
      if (
        !batch ||
        batch.approvalRequestId ||
        batch.status !== INTERNAL_FINANCE_WEEKLY_STATUS.READY
      ) {
        throw new BadRequestException(
          'Chỉ thêm được vào batch chưa gửi Approval Lark',
        );
      }
      const fuelAdvancePeriods = await loadFuelAdvancePeriods(tx);
      const eligible = await tx.internalFinanceEntry.findMany({
        where: {
          id: { in: ids },
          branchId: batch.branchId,
          direction: INTERNAL_FINANCE_DIRECTION.EXPENSE,
          category: { in: [...WAREHOUSE_EXPENSE_CATEGORIES] },
          occurredAt: { lt: batch.weekStart },
          weeklyBatchId: null,
          cashIssued: false,
          cashFlowId: null,
          NOT: fuelAdvanceEntryWhere(fuelAdvancePeriods),
          managerReviewedAt: { not: null },
          accountantReviewedAt: { not: null },
          status: {
            in: [
              INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
              INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
            ],
          },
        },
        select: {
          id: true,
          code: true,
          amount: true,
          status: true,
          branchId: true,
        },
      });
      if (!eligible.length) {
        throw new BadRequestException(
          'Không có phiếu sót đủ điều kiện để thêm vào approval',
        );
      }
      const added = eligible.map((row) => row.id);
      await tx.internalFinanceEntry.updateMany({
        where: { id: { in: added } },
        data: {
          weeklyBatchId: batch.id,
          status: INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
          posManagedAt: new Date(),
        },
      });
      const sum = await tx.internalFinanceEntry.aggregate({
        where: { weeklyBatchId: batch.id },
        _sum: { amount: true },
      });
      await tx.internalFinanceWeeklyBatch.update({
        where: { id: batch.id },
        data: { totalAmount: sum._sum.amount || 0 },
      });
      const actor = auditActor.user(user);
      const batchRef = { id: batch.id, code: batch.code };
      await this.financeAudit.write(tx, [
        {
          action: 'FIN_BATCH_ADD_ENTRIES',
          entityType: FINANCE_AUDIT_ENTITY.BATCH,
          entityId: batch.id,
          entityCode: batch.code,
          branchId: batch.branchId,
          actor,
          params: {
            batchCode: batch.code,
            count: eligible.length,
            totalAmount: eligible.reduce(
              (total, row) => total + Number(row.amount ?? 0),
              0,
            ),
          },
          changes: this.financeAudit.diff(
            FINANCE_AUDIT_ENTITY.BATCH,
            { totalAmount: batch.totalAmount ?? null },
            { totalAmount: sum._sum.amount || 0 },
          ),
          metadata: {
            entryIds: added,
            skippedIds: ids.filter((id) => !added.includes(id)),
          },
        },
        ...eligible.map((entry) =>
          entryBatchAddAudit({
            entry,
            batch: batchRef,
            actor,
            statusBefore: entry.status,
            statusAfter: INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
            metadata: { carryOver: true },
          }),
        ),
      ]);
      return {
        added: added.length,
        skipped: ids.filter((id) => !added.includes(id)).length,
      };
    });
  }

  /**
   * Bỏ phiếu khỏi batch chưa gửi Lark (thêm nhầm): phiếu giữ nguyên hai tick,
   * trở về chờ gom; batch tính lại tổng tiền, hết phiếu thì hủy batch (giữ
   * lại, trạng thái Đã hủy).
   */
  async removeWeeklyBatchEntries(
    batchId: number,
    entryIds: number[],
    user: any,
  ) {
    const found = await this.prisma.internalFinanceWeeklyBatch.findUnique({
      where: { id: batchId },
      select: { branchId: true },
    });
    if (!found) throw new NotFoundException('Không tìm thấy batch tuần');
    await this.assertWeeklyApprovalPermission(user, found.branchId, 'prepare');

    return this.prisma.$transaction(async (tx) => {
      await this.internalFund.lockBranch(tx, [found.branchId]);
      const batch = await tx.internalFinanceWeeklyBatch.findUnique({
        where: { id: batchId },
      });
      if (
        !batch ||
        batch.approvalRequestId ||
        batch.status !== INTERNAL_FINANCE_WEEKLY_STATUS.READY
      ) {
        throw new BadRequestException(
          'Chỉ bỏ được phiếu khỏi batch chưa gửi Approval Lark',
        );
      }
      const where = { id: { in: entryIds }, weeklyBatchId: batch.id };
      const targets = await tx.internalFinanceEntry.findMany({
        where,
        select: {
          id: true,
          code: true,
          amount: true,
          status: true,
          branchId: true,
          managerReviewedAt: true,
          accountantReviewedAt: true,
        },
      });
      const removed = targets.length;
      if (!removed) {
        throw new BadRequestException('Phiếu không nằm trong batch này');
      }
      await tx.internalFinanceEntry.updateMany({
        where: {
          ...where,
          managerReviewedAt: { not: null },
          accountantReviewedAt: { not: null },
        },
        data: {
          weeklyBatchId: null,
          status: INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
        },
      });
      await tx.internalFinanceEntry.updateMany({
        where,
        data: {
          weeklyBatchId: null,
          status: INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT,
        },
      });
      const rest = await tx.internalFinanceEntry.aggregate({
        where: { weeklyBatchId: batch.id },
        _sum: { amount: true },
        _count: { _all: true },
      });
      const batchCancelled = !rest._count._all;
      const remainingTotal = Number(rest._sum.amount || 0);
      // Hết phiếu: hủy batch (giữ lại, trạng thái Đã hủy), không xóa.
      if (batchCancelled) {
        await tx.internalFinanceWeeklyBatch.update({
          where: { id: batch.id },
          data: {
            status: INTERNAL_FINANCE_WEEKLY_STATUS.CANCELLED,
            cancelledAt: new Date(),
            cancelledBy: user.id,
            cancelReason: EMPTIED_BATCH_CANCEL_REASON,
            cancelledEntryIds: targets.map((entry) => entry.id),
          },
        });
      } else {
        await tx.internalFinanceWeeklyBatch.update({
          where: { id: batch.id },
          data: { totalAmount: rest._sum.amount || 0 },
        });
      }

      const actor = auditActor.user(user);
      const batchRef = { id: batch.id, code: batch.code };
      const batchBase = {
        entityType: FINANCE_AUDIT_ENTITY.BATCH,
        entityId: batch.id,
        entityCode: batch.code,
        branchId: batch.branchId,
        actor,
      };
      await this.financeAudit.write(tx, [
        {
          action: 'FIN_BATCH_REMOVE_ENTRIES',
          ...batchBase,
          params: {
            batchCode: batch.code,
            count: removed,
            totalAmount: targets.reduce(
              (total, row) => total + Number(row.amount ?? 0),
              0,
            ),
          },
          changes: batchCancelled
            ? []
            : this.financeAudit.diff(
                FINANCE_AUDIT_ENTITY.BATCH,
                { totalAmount: batch.totalAmount ?? null },
                { totalAmount: remainingTotal },
              ),
          metadata: {
            entryIds: targets.map((entry) => entry.id),
            remainingTotal,
            batchCancelled,
          },
        },
        ...(batchCancelled
          ? [
              {
                action: 'FIN_BATCH_CANCEL' as const,
                ...batchBase,
                params: {
                  batchCode: batch.code,
                  reasonSuffix: reasonSuffix(EMPTIED_BATCH_CANCEL_REASON),
                },
                changes: this.financeAudit.diff(
                  FINANCE_AUDIT_ENTITY.BATCH,
                  {
                    status: batch.status,
                    cancelReason: batch.cancelReason ?? null,
                  },
                  {
                    status: INTERNAL_FINANCE_WEEKLY_STATUS.CANCELLED,
                    cancelReason: EMPTIED_BATCH_CANCEL_REASON,
                  },
                ),
                snapshot: {
                  lines: [
                    { label: 'Số phiếu lúc hủy', value: String(removed) },
                    {
                      label: 'Tổng tiền',
                      value: formatMoney(batch.totalAmount),
                    },
                  ],
                },
                metadata: {
                  cancelledEntryIds: targets.map((entry) => entry.id),
                },
              },
            ]
          : []),
        ...targets.map((entry) =>
          entryBatchRemoveAudit({
            entry,
            batch: batchRef,
            actor,
            statusBefore: entry.status,
            statusAfter:
              entry.managerReviewedAt && entry.accountantReviewedAt
                ? INTERNAL_FINANCE_STATUS.MANAGER_APPROVED
                : INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT,
            metadata: { batchCancelled },
          }),
        ),
      ]);
      // batchDeleted giữ cho giao diện cũ (cùng giá trị batchCancelled).
      return {
        removed,
        batchCancelled,
        batchDeleted: batchCancelled,
      };
    });
  }

  // Hủy batch chưa gửi Lark, hoặc có Approval Lark đã kết thúc mà không duyệt:
  // trả phiếu về Phiếu chi kho (giữ tick, Đã chi, quỹ) để tổng hợp lại; batch
  // giữ lại với trạng thái "Đã hủy". Approval đang duyệt / đã duyệt thì không hủy.
  async cancelWarehouseExpenseBatch(
    batchId: number,
    user: any,
    reason: string,
  ) {
    const trimmed = this.requireCancelReason(reason);
    const found = await this.prisma.internalFinanceWeeklyBatch.findUnique({
      where: { id: batchId },
      select: { branchId: true },
    });
    if (!found) throw new NotFoundException('Không tìm thấy batch tuần');
    await this.assertWeeklyApprovalPermission(user, found.branchId, 'prepare');

    return this.prisma.$transaction(async (tx) => {
      await this.internalFund.lockBranch(tx, [found.branchId]);
      const batch = await tx.internalFinanceWeeklyBatch.findUnique({
        where: { id: batchId },
        select: {
          id: true,
          code: true,
          status: true,
          approvalRequest: { select: { status: true } },
        },
      });
      if (!batch) throw new NotFoundException('Không tìm thấy batch tuần');
      if (batch.status === INTERNAL_FINANCE_WEEKLY_STATUS.CANCELLED)
        throw new BadRequestException('Batch tuần đã hủy');
      const approvalStatus = batch.approvalRequest?.status;
      if (
        ['IN_APPROVAL', 'APPROVED'].includes(batch.status) ||
        (approvalStatus &&
          !CANCELLABLE_WEEKLY_APPROVAL_STATUSES.includes(approvalStatus))
      ) {
        throw new BadRequestException(
          'Approval tuần đang duyệt hoặc đã duyệt, không thể hủy batch',
        );
      }

      const released = await cancelWeeklyBatchInTx(
        tx,
        batch.id,
        {
          cancelledBy: user.id,
          reason: trimmed,
          actor: auditActor.user(user),
        },
        this.financeAudit,
      );
      return { id: batch.id, code: batch.code, released };
    });
  }

  async listWarehouseExpenseBatches(query: InternalFinanceQueryDto, user: any) {
    const allowedBranches = await this.allowedWeeklyApprovalBranches(
      user,
      'view',
    );
    if (!allowedBranches.length) {
      throw new ForbiddenException('Không có quyền xem Approval tuần');
    }
    const requested = query.branchIds?.length
      ? query.branchIds.map(Number)
      : allowedBranches;
    if (requested.some((branchId) => !allowedBranches.includes(branchId))) {
      throw new ForbiddenException(
        'Không có quyền xem phiếu chi của chi nhánh này',
      );
    }
    return this.findWeeklyBatches({
      ...query,
      branchIds: requested,
    });
  }

  async pageWarehouseExpenseBatches(query: InternalFinanceQueryDto, user: any) {
    const allowedBranches = await this.allowedWeeklyApprovalBranches(
      user,
      'view',
    );
    if (!allowedBranches.length) {
      throw new ForbiddenException('Không có quyền xem Approval tuần');
    }
    const requested = query.branchIds?.length
      ? query.branchIds.map(Number)
      : allowedBranches;
    if (requested.some((branchId) => !allowedBranches.includes(branchId))) {
      throw new ForbiddenException(
        'Không có quyền xem phiếu chi của chi nhánh này',
      );
    }
    return this.findWeeklyBatchPage({ ...query, branchIds: requested });
  }

  async getWarehouseExpenseBatch(id: number, user: any) {
    const batch = await this.prisma.internalFinanceWeeklyBatch.findUnique({
      where: { id },
      select: { id: true, branchId: true },
    });
    if (!batch) throw new NotFoundException('Không tìm thấy batch tuần');
    await this.assertWeeklyApprovalPermission(user, batch.branchId, 'view');
    return this.findWeeklyBatch(id);
  }

  async markWarehouseExpenseIssued(
    entryId: number,
    user: any,
    dto: MarkWarehouseExpenseIssuedDto,
  ) {
    const entry = await this.prisma.internalFinanceEntry.findUnique({
      where: { id: entryId },
      select: { id: true, branchId: true },
    });
    if (!entry) throw new NotFoundException('Không tìm thấy khoản chi');
    await this.assertWarehouseExpensePermission(
      user,
      entry.branchId,
      'mark_issued',
    );
    return this.internalFund.postExpenseEntry(
      entryId,
      user.id,
      dto.cashIssued,
      dto.reason,
    );
  }

  // Hủy phiếu chi kho bị từ chối hẳn: chỉ khi chưa Đã chi và chưa vào Approval
  // tuần đang duyệt/đã duyệt. Phiếu trong batch chưa gửi Lark được gỡ ra trước.
  async cancelWarehouseExpense(entryId: number, user: any, reason: string) {
    const trimmed = this.requireCancelReason(reason);
    const hint = await this.prisma.internalFinanceEntry.findUnique({
      where: { id: entryId },
      select: { branchId: true },
    });
    if (!hint) throw new NotFoundException('Không tìm thấy khoản chi');
    await this.assertWarehouseExpensePermission(user, hint.branchId, 'cancel');

    return this.prisma.$transaction(async (tx) => {
      await this.internalFund.lockBranch(tx, [hint.branchId]);
      const entry = await tx.internalFinanceEntry.findUnique({
        where: { id: entryId },
        include: { weeklyBatch: { select: { status: true } } },
      });
      if (!entry || entry.direction !== INTERNAL_FINANCE_DIRECTION.EXPENSE) {
        throw new NotFoundException('Không tìm thấy khoản chi');
      }
      if (entry.sourceType === LARK_APPROVAL_SOURCE_TYPE)
        throw new BadRequestException(LARK_APPROVAL_LOCK_REASON);
      return this.cancelExpenseInTx(
        tx,
        entry,
        user,
        trimmed,
        this.warehouseExpenseInclude(),
      );
    });
  }

  /**
   * Sửa chứng từ của phiếu chi đồng bộ từ LarkBase (không có báo đơn / phiếu xe
   * để sửa ở nguồn): thay cả danh sách để vừa thêm vừa bỏ file sai. Phiếu đã
   * chi, đã hủy hoặc đang trong Approval tuần đã gửi thì khóa.
   */
  async replaceWarehouseExpenseAttachments(
    id: number,
    dto: AddInternalFinanceAttachmentsDto,
    user: any,
  ) {
    const hint = await this.prisma.internalFinanceEntry.findUnique({
      where: { id },
      select: { branchId: true },
    });
    if (!hint) throw new NotFoundException('Không tìm thấy khoản chi');
    await this.assertWarehouseExpensePermission(user, hint.branchId, 'update');
    return this.prisma.$transaction(async (tx) => {
      const entry = await tx.internalFinanceEntry.findUnique({
        where: { id },
        include: { weeklyBatch: { select: { status: true } } },
      });
      if (!entry || entry.direction !== INTERNAL_FINANCE_DIRECTION.EXPENSE)
        throw new NotFoundException('Không tìm thấy khoản chi');
      if (
        entry.sourceType !== 'LARK_IMPORT' ||
        ['FUEL', 'VEHICLE_CARE'].includes(entry.category)
      )
        throw new BadRequestException(
          'Chỉ sửa chứng từ trực tiếp cho phiếu đồng bộ từ Lark; phiếu khác sửa ở báo đơn / Xe cộ / form phiếu',
        );
      if (entry.status === INTERNAL_FINANCE_STATUS.CANCELLED)
        throw new BadRequestException('Phiếu chi đã hủy');
      if (entry.cashIssued || entry.cashFlowId)
        throw new BadRequestException('Phiếu đã chi: không sửa được chứng từ');
      if (entry.weeklyBatch && entry.weeklyBatch.status !== 'READY')
        throw new BadRequestException(
          'Phiếu đang nằm trong Approval tuần đã gửi duyệt, không sửa được',
        );
      const files = dto.attachments || [];
      // File bị bỏ giữ lại dòng (removedAt), không xóa cứng.
      const synced = await syncEntryAttachments(tx, id, files, user.id);
      await tx.internalFinanceReview.create({
        data: {
          entryId: id,
          role: INTERNAL_FINANCE_REVIEW_ROLE.MANAGER,
          decision: 'UPDATE_EVIDENCE',
          reason: `Sửa chứng từ: còn ${files.length} file`,
          reviewerId: user.id,
        },
      });
      const evidenceStatus = files.length
        ? INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE
        : INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING;
      const updated = await tx.internalFinanceEntry.update({
        where: { id },
        data: { evidenceStatus },
        include: this.warehouseExpenseInclude(),
      });
      // Ghi lịch sử khi có file thêm / gỡ HOẶC trạng thái chứng từ đổi (lưu
      // lại cùng danh sách vẫn có thể đổi Thiếu ↔ Đủ chứng từ).
      const changes = [
        ...this.fileChanges(synced),
        ...this.financeAudit.diff(
          FINANCE_AUDIT_ENTITY.ENTRY,
          { evidenceStatus: entry.evidenceStatus ?? null },
          { evidenceStatus },
        ),
      ];
      if (changes.length)
        await this.financeAudit.write(tx, {
          action: 'FIN_ENTRY_ATTACHMENTS_CHANGE',
          ...this.entryAudit(entry, auditActor.user(user)),
          params: {
            code: entry.code ?? `#${id}`,
            added: synced.added.length,
            removed: synced.removed.length,
          },
          changes,
          metadata: this.removedFilesMeta(synced.removed),
        });
      return updated;
    });
  }

  private requireCancelReason(reason: string) {
    const trimmed = reason?.trim();
    if (!trimmed) throw new BadRequestException('Cần nhập lý do hủy phiếu');
    return trimmed;
  }

  /** Lõi hủy phiếu chi dùng chung cho Phiếu chi kho và Xe cộ (đã khóa quỹ). */
  private async cancelExpenseInTx(
    tx: Prisma.TransactionClient,
    entry: {
      id: number;
      code?: string | null;
      category?: string | null;
      branchId?: number | null;
      status: string;
      cashIssued: boolean;
      cashFlowId: number | null;
      weeklyBatchId: number | null;
      weeklyBatch?: { status: string } | null;
    },
    user: any,
    reason: string,
    include: any,
  ) {
    if (entry.status === INTERNAL_FINANCE_STATUS.CANCELLED) {
      throw new BadRequestException('Phiếu chi đã được hủy');
    }
    if (entry.cashIssued || entry.cashFlowId) {
      throw new BadRequestException(
        'Phiếu đã chi: hủy giao dịch ở Quỹ nội bộ trước rồi mới hủy phiếu',
      );
    }
    if (entry.weeklyBatch && entry.weeklyBatch.status !== 'READY') {
      throw new BadRequestException(
        'Phiếu đang nằm trong Approval tuần đã gửi duyệt, không thể hủy',
      );
    }
    const actor = auditActor.user(user);
    if (entry.weeklyBatchId) {
      // Trạng thái phiếu đặt ngay bên dưới: không để sổ quỹ đổi trạng thái.
      await this.fundLedger.detachFromBatch(tx, entry, {
        actor,
        reason: `Hủy phiếu ${entry.code || `#${entry.id}`}${reasonSuffix(reason)}`,
        keepStatus: true,
      });
    }
    const now = new Date();
    const review = await tx.internalFinanceReview.create({
      data: {
        entryId: entry.id,
        role: INTERNAL_FINANCE_REVIEW_ROLE.MANAGER,
        decision: 'CANCEL',
        reason,
        reviewerId: user.id,
      },
    });
    const log = this.entryCancelLog(entry, actor, reason, {
      reviewId: review?.id ?? null,
      weeklyBatchId: entry.weeklyBatchId ?? null,
    });
    const updated = await tx.internalFinanceEntry.update({
      where: { id: entry.id },
      data: {
        status: INTERNAL_FINANCE_STATUS.CANCELLED,
        cancelReason: reason,
        cancelledAt: now,
        cancelledBy: user.id,
        posManagedAt: now,
      },
      include,
    });
    await this.financeAudit.write(tx, log);
    return updated;
  }

  async updateCashIssued(entryId: number, cashIssued: boolean, userId: number) {
    return this.internalFund.postExpenseEntry(entryId, userId, cashIssued);
  }

  // Tick kiểm tra của quản lý kho / kế toán kho: độc lập, không cần thứ tự.
  /**
   * Tick hàng loạt một cột (Quản lý kho / Kế toán kho): mỗi phiếu chạy đúng
   * luật tick từng phiếu; phiếu không tick được thì bỏ qua và báo lý do.
   */
  async bulkCheckWarehouseExpenses(
    user: any,
    dto: BulkCheckWarehouseExpenseDto,
  ) {
    const ids = [...new Set(dto.ids)];
    const entries = await this.prisma.internalFinanceEntry.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        code: true,
        managerReviewedAt: true,
        accountantReviewedAt: true,
      },
    });
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const updated: any[] = [];
    const skipped: Array<{ id: number; code: string; reason: string }> = [];
    let alreadyChecked = 0;
    // Mỗi phiếu một dòng lịch sử, chung mã thao tác.
    const opId = newOpId();
    for (const id of ids) {
      const entry = byId.get(id);
      if (!entry) {
        skipped.push({ id, code: String(id), reason: 'Không tìm thấy phiếu' });
        continue;
      }
      const at =
        dto.role === 'manager'
          ? entry.managerReviewedAt
          : entry.accountantReviewedAt;
      // Đã tick sẵn thì giữ nguyên người và giờ tick cũ.
      if (at) {
        alreadyChecked += 1;
        continue;
      }
      try {
        updated.push(
          await this.checkWarehouseExpense(
            id,
            user,
            {
              role: dto.role,
              checked: true,
            },
            opId,
          ),
        );
      } catch (error: any) {
        skipped.push({
          id,
          code: entry.code,
          reason: error?.message || 'Không tick được',
        });
      }
    }
    return { updated, skipped, alreadyChecked };
  }

  /** `opId`: tick hàng loạt dùng chung một mã thao tác cho lịch sử. */
  async checkWarehouseExpense(
    entryId: number,
    user: any,
    dto: CheckWarehouseExpenseDto,
    opId?: string,
  ) {
    const hint = await this.prisma.internalFinanceEntry.findUnique({
      where: { id: entryId },
      select: { branchId: true },
    });
    if (!hint) throw new NotFoundException('Không tìm thấy khoản chi');
    const actor = auditActor.user(user, 'http', opId);
    if (hint.branchId === VPSG_BRANCH_ID)
      return this.reviewVpsgExpense(entryId, user, dto, actor);
    if (!this.isWarehouseBranch(hint.branchId)) {
      throw new BadRequestException(
        'Tick kiểm tra chỉ áp dụng cho phiếu chi kho',
      );
    }
    const manager = dto.role === 'manager';
    await this.assertWarehouseExpensePermission(
      user,
      hint.branchId,
      manager ? 'check_manager' : 'check_accountant',
    );
    return this.prisma.$transaction(async (tx) => {
      await this.internalFund.lockBranch(tx, [hint.branchId]);
      const entry = await tx.internalFinanceEntry.findUnique({
        where: { id: entryId },
        include: { weeklyBatch: { select: { id: true, status: true } } },
      });
      if (!entry || entry.direction !== INTERNAL_FINANCE_DIRECTION.EXPENSE) {
        throw new NotFoundException('Không tìm thấy khoản chi');
      }
      if (entry.sourceType === LARK_APPROVAL_SOURCE_TYPE)
        throw new BadRequestException(LARK_APPROVAL_LOCK_REASON);
      if (
        entry.cashIssued ||
        entry.cashFlowId ||
        [
          INTERNAL_FINANCE_STATUS.CANCELLED,
          INTERNAL_FINANCE_STATUS.REJECTED,
        ].includes(entry.status as any)
      ) {
        throw new BadRequestException(
          'Khoản chi đã chi hoặc đã hủy, không thể đổi tick kiểm tra',
        );
      }
      if (
        entry.weeklyBatch &&
        entry.weeklyBatch.status !== INTERNAL_FINANCE_WEEKLY_STATUS.READY
      ) {
        throw new BadRequestException(
          'Khoản chi đã gửi Approval tuần, không thể đổi tick kiểm tra',
        );
      }
      // Tick tính theo thời điểm kiểm tra: dòng đồng bộ về có tick nhưng có thể
      // không kèm người.
      const now = new Date();
      const managerAt = manager
        ? dto.checked
          ? now
          : null
        : entry.managerReviewedAt;
      const accountantAt = manager
        ? entry.accountantReviewedAt
        : dto.checked
          ? now
          : null;
      const both = Boolean(managerAt && accountantAt);
      const roleLabel = reviewRoleLabel(dto.role);
      const code = entry.code || `#${entryId}`;
      // Bỏ tick khi phiếu đã nằm trong batch chưa gửi: rút khỏi batch.
      if (!both && entry.weeklyBatchId) {
        await this.fundLedger.detachFromBatch(tx, entry, {
          actor,
          reason: `Bỏ tick ${roleLabel} phiếu ${code}`,
          keepStatus: true,
        });
      }
      await tx.internalFinanceReview.create({
        data: {
          entryId,
          role: manager
            ? INTERNAL_FINANCE_REVIEW_ROLE.MANAGER
            : INTERNAL_FINANCE_REVIEW_ROLE.ACCOUNTANT,
          decision: dto.checked
            ? INTERNAL_FINANCE_REVIEW_DECISION.APPROVE
            : 'UNCHECK',
          reviewerId: user.id,
        },
      });
      const status = both
        ? entry.weeklyBatchId
          ? INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL
          : INTERNAL_FINANCE_STATUS.MANAGER_APPROVED
        : INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT;
      const tickBefore = manager
        ? entry.managerReviewedAt
        : entry.accountantReviewedAt;
      const statusBefore = entry.status;
      const updated = await tx.internalFinanceEntry.update({
        where: { id: entryId },
        data: {
          posManagedAt: now,
          ...(manager
            ? {
                managerReviewedBy: dto.checked ? user.id : null,
                managerReviewedAt: managerAt,
              }
            : {
                accountantReviewedBy: dto.checked ? user.id : null,
                accountantReviewedAt: accountantAt,
              }),
          status,
        },
        include: this.warehouseExpenseInclude(),
      });
      await this.financeAudit.write(
        tx,
        this.entryTickLog(
          entry,
          actor,
          dto,
          { before: tickBefore, after: manager ? managerAt : accountantAt },
          { before: statusBefore, after: status },
          { bulk: Boolean(opId) },
        ),
      );
      return updated;
    });
  }

  /**
   * Phiếu chi tay VPSG chỉ cần Kế toán duyệt: tick là Đã chi và trừ quỹ VPSG,
   * bỏ tick là hoàn lại quỹ và quay về chờ duyệt.
   */
  private async reviewVpsgExpense(
    entryId: number,
    user: any,
    dto: CheckWarehouseExpenseDto,
    actor: AuditActor,
  ) {
    if (dto.role === 'manager')
      throw new BadRequestException('Phiếu chi VPSG chỉ cần Kế toán duyệt');
    await this.assertWarehouseExpensePermission(
      user,
      VPSG_BRANCH_ID,
      'check_accountant',
    );
    const adjust = await this.access.can(
      user,
      VPSG_BRANCH_ID,
      'internal_fund:adjust',
    );
    return this.prisma.$transaction(async (tx) => {
      await this.internalFund.lockBranch(tx, [VPSG_BRANCH_ID]);
      const entry = await tx.internalFinanceEntry.findUnique({
        where: { id: entryId },
      });
      if (!entry || entry.direction !== INTERNAL_FINANCE_DIRECTION.EXPENSE)
        throw new NotFoundException('Không tìm thấy khoản chi');
      if (entry.sourceType === LARK_APPROVAL_SOURCE_TYPE)
        throw new BadRequestException(LARK_APPROVAL_LOCK_REASON);
      if (entry.sourceType !== 'MANUAL_EXPENSE')
        throw new BadRequestException('Chỉ phiếu chi tay cần Kế toán duyệt');
      if (
        [
          INTERNAL_FINANCE_STATUS.CANCELLED,
          INTERNAL_FINANCE_STATUS.REJECTED,
        ].includes(entry.status as any)
      )
        throw new BadRequestException('Khoản chi đã hủy');
      const approved = Boolean(entry.accountantReviewedAt && entry.cashIssued);
      if (dto.checked === approved)
        return tx.internalFinanceEntry.findUnique({
          where: { id: entryId },
          include: this.warehouseExpenseInclude(),
        });
      const tickBefore = entry.accountantReviewedAt;
      const statusBefore = entry.status;
      if (dto.checked) {
        await this.fundLedger.issueReviewedExpense(
          tx,
          entry,
          user.id,
          adjust,
          actor,
        );
      } else {
        await this.fundLedger.revertReviewedExpense(
          tx,
          entry,
          user.id,
          adjust,
          actor,
        );
      }
      await tx.internalFinanceReview.create({
        data: {
          entryId,
          role: INTERNAL_FINANCE_REVIEW_ROLE.ACCOUNTANT,
          decision: dto.checked
            ? INTERNAL_FINANCE_REVIEW_DECISION.APPROVE
            : 'UNCHECK',
          reviewerId: user.id,
        },
      });
      const now = new Date();
      const status = dto.checked
        ? INTERNAL_FINANCE_STATUS.APPROVED
        : INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT;
      const updated = await tx.internalFinanceEntry.update({
        where: { id: entryId },
        data: {
          posManagedAt: now,
          accountantReviewedBy: dto.checked ? user.id : null,
          accountantReviewedAt: dto.checked ? now : null,
          status,
          ...(dto.checked
            ? {}
            : {
                cashIssued: false,
                cashIssuedAt: null,
                cashIssuedBy: null,
                cashIssuedReason: null,
              }),
        },
        include: this.warehouseExpenseInclude(),
      });
      // Dòng quỹ (trừ / hoàn quỹ VPSG) do sổ quỹ ghi, cùng mã thao tác.
      await this.financeAudit.write(
        tx,
        this.entryTickLog(
          entry,
          actor,
          dto,
          { before: tickBefore, after: dto.checked ? now : null },
          { before: statusBefore, after: status },
          { vpsg: true, cashIssued: Boolean(dto.checked) },
        ),
      );
      return updated;
    });
  }

  private isWarehouseBranch(branchId: number) {
    return (WAREHOUSE_CASH_BRANCH_IDS as readonly number[]).includes(
      Number(branchId),
    );
  }

  async normalizeLegacyCodes(user?: any) {
    const actor = user?.id
      ? auditActor.user(user)
      : auditActor.system('SYSTEM', 'maintenance:normalize-codes');
    return this.prisma.$transaction(async (tx) => {
      const entries = await tx.internalFinanceEntry.findMany({
        where: {
          code: { startsWith: 'IFE-' },
        },
        select: {
          id: true,
          code: true,
          direction: true,
          category: true,
          branchId: true,
          occurredAt: true,
        },
        orderBy: { id: 'asc' },
      });
      const updated: Array<{ id: number; from: string; to: string }> = [];
      for (const entry of entries) {
        const code = await this.codeService.nextCode(tx, {
          direction: entry.direction,
          category: entry.category,
          branchId: entry.branchId,
          occurredAt: entry.occurredAt,
        });
        await tx.internalFinanceEntry.update({
          where: { id: entry.id },
          data: { code },
        });
        updated.push({ id: entry.id, from: entry.code, to: code });
      }
      await this.financeAudit.write(
        tx,
        updated.map((row) => ({
          action: 'FIN_ENTRY_CODE_NORMALIZE' as const,
          entityType: FINANCE_AUDIT_ENTITY.ENTRY,
          entityId: row.id,
          entityCode: row.to,
          branchId: entries.find((entry) => entry.id === row.id)?.branchId,
          actor,
          params: { from: row.from, to: row.to },
          changes: [
            {
              field: 'code',
              label: 'Mã phiếu',
              from: row.from,
              to: row.to,
              type: 'field_changed' as const,
              detail: { from: row.from, to: row.to },
            },
          ],
          metadata: { codeBefore: row.from },
        })),
      );
      return { updated: updated.length, entries: updated };
    });
  }

  async postWeeklyBatch(batchId: number, userId: number) {
    void batchId;
    void userId;
    throw new BadRequestException(
      'Phiếu chi chưa có thao tác ghi CashFlow; hãy đánh dấu Đã chi trên từng dòng sau khi Approval tuần được duyệt',
    );
  }

  async postEntry(entryId: number, userId: number) {
    const entry = await this.prisma.internalFinanceEntry.findUnique({
      where: { id: entryId },
    });
    if (!entry) throw new NotFoundException('Không tìm thấy dòng tài chính');
    if (entry.direction === INTERNAL_FINANCE_DIRECTION.EXPENSE) {
      throw new BadRequestException(
        'Khoản chi phải được ghi nhận theo batch Approval tuần',
      );
    }
    void userId;
    throw new BadRequestException(
      'Phiếu thu nội bộ dùng Approval tại Quỹ nội bộ; thu khách dùng Tiền mặt kho',
    );
  }

  private async createManualEntry(input: {
    direction: string;
    category: string;
    subCategory?: string;
    branchId: number;
    amount: number;
    occurredAt: string;
    sourceType: string;
    description?: string;
    sourceSnapshot?: Record<string, unknown>;
    attachments?: Array<{
      fileUrl: string;
      fileName?: string;
      fileType?: string;
      fileSize?: number;
      kind?: string;
    }>;
    vehicleName?: string;
    vehicleServiceType?: string;
    vehicleOdo?: number;
    vehicleLiters?: number;
    vehicleUnitPrice?: number;
    vehicleLocation?: string;
    vehicleId?: number;
    vehicleDueAt?: Date;
    vehicleServiceTypes?: string[];
    payerId?: number;
    expenseItem?: string;
    quantity?: number | null;
    unitPrice?: number | null;
    note?: string;
    include?: Record<string, unknown>;
    userId: number;
    /** Người tạo cho lịch sử; mặc định theo `userId`. */
    actor?: AuditActor;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const occurredAt = new Date(input.occurredAt);
      const code = await this.codeService.nextCode(tx, {
        direction: input.direction,
        category: input.category,
        branchId: input.branchId,
        occurredAt,
      });
      const created = await tx.internalFinanceEntry.create({
        data: {
          code,
          direction: input.direction,
          category: input.category,
          subCategory: input.subCategory || input.category,
          branchId: input.branchId,
          amount: input.amount,
          occurredAt,
          sourceType: input.sourceType,
          sourceKey: `${input.sourceType}:${randomUUID()}`,
          sourceSnapshot: this.toJson(input.sourceSnapshot),
          description: input.description,
          evidenceStatus: input.attachments?.length
            ? INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE
            : INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING,
          status: INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT,
          requiresEvidence: true,
          vehicleName: input.vehicleName,
          vehicleServiceType: input.vehicleServiceType,
          vehicleOdo: input.vehicleOdo,
          vehicleLiters: input.vehicleLiters,
          vehicleUnitPrice: input.vehicleUnitPrice,
          vehicleLocation: input.vehicleLocation,
          vehicleId: input.vehicleId,
          vehicleDueAt: input.vehicleDueAt,
          vehicleServiceTypes: input.vehicleServiceTypes,
          payerId: input.payerId,
          expenseItem: input.expenseItem,
          quantity: input.quantity ?? undefined,
          unitPrice: input.unitPrice ?? undefined,
          note: input.note,
          createdBy: input.userId,
          attachments: input.attachments?.length
            ? {
                create: input.attachments.map((file) => ({
                  kind: file.kind || 'EVIDENCE',
                  fileUrl: file.fileUrl,
                  fileName: file.fileName,
                  fileType: file.fileType,
                  fileSize: file.fileSize,
                  createdBy: input.userId,
                })),
              }
            : undefined,
        },
        include: input.include || this.entryInclude(),
      });
      await this.financeAudit.write(
        tx,
        this.entryCreateLog(
          created,
          input.actor ?? auditActor.user(input.userId),
          { sourceType: input.sourceType },
        ),
      );
      return created;
    });
  }

  private resolveExpenseAmount(
    amount?: number | null,
    quantity?: number | null,
    unitPrice?: number | null,
  ) {
    if ((quantity == null) !== (unitPrice == null)) {
      throw new BadRequestException('Cần nhập cả số lượng và đơn giá');
    }
    const hasLine = quantity != null && unitPrice != null;
    const total = hasLine
      ? Math.round((quantity as number) * (unitPrice as number) * 100) / 100
      : amount;
    if (!total || total <= 0) {
      throw new BadRequestException('Số tiền khoản chi phải lớn hơn 0');
    }
    return {
      amount: total,
      quantity: hasLine ? quantity : null,
      unitPrice: hasLine ? unitPrice : null,
    };
  }

  private async assertPayer(payerId?: number | null) {
    if (!payerId) return;
    const payer = await this.prisma.user.findUnique({
      where: { id: payerId },
      select: { id: true },
    });
    if (!payer) throw new BadRequestException('Không tìm thấy người chi');
  }

  /** Khoản chi còn sửa/hủy được: chưa vào batch tuần, chưa chi, chưa kết thúc. */
  private assertExpenseOpenForEdit(entry: any) {
    if (
      entry.cashFlowId ||
      entry.cashIssued ||
      entry.weeklyBatchId ||
      [
        INTERNAL_FINANCE_STATUS.READY_FOR_WEEKLY_APPROVAL,
        INTERNAL_FINANCE_STATUS.IN_WEEKLY_APPROVAL,
        INTERNAL_FINANCE_STATUS.APPROVED,
        INTERNAL_FINANCE_STATUS.POSTED,
        INTERNAL_FINANCE_STATUS.REJECTED,
        INTERNAL_FINANCE_STATUS.CANCELLED,
      ].includes(entry.status)
    ) {
      throw new BadRequestException(
        'Khoản chi đã được tổng hợp hoặc kết thúc, không thể sửa',
      );
    }
  }

  private assertVehicleEntry(entry: any): asserts entry {
    if (
      !entry ||
      entry.direction !== INTERNAL_FINANCE_DIRECTION.EXPENSE ||
      !['FUEL', 'VEHICLE_CARE'].includes(entry.category) ||
      !['FUEL', 'VEHICLE_CARE', 'LARK_IMPORT'].includes(entry.sourceType)
    ) {
      // Phiếu chuyển từ Lark còn mở cũng sửa/hủy như phiếu tạo trên POS.
      throw new NotFoundException('Không tìm thấy phiếu xe có thể chỉnh sửa');
    }
  }

  private vehicleEntryInclude() {
    return {
      branch: { select: { id: true, name: true } },
      creator: { select: { id: true, name: true } },
      payer: { select: { id: true, name: true } },
      vehicle: {
        select: {
          id: true,
          label: true,
          plate: true,
          driver: { select: { id: true, name: true } },
        },
      },
      weeklyBatch: { select: { id: true, code: true, status: true } },
      canceller: { select: { id: true, name: true } },
      attachments: activeAttachments,
    };
  }

  private async reviewAsAccountant(
    entry: any,
    dto: ReviewInternalFinanceDto,
    userId: number,
  ) {
    if (dto.decision === INTERNAL_FINANCE_REVIEW_DECISION.MARK_MISSING) {
      if (!dto.reason) {
        throw new BadRequestException('Ghi nhận thiếu chứng từ phải có lý do');
      }
      return this.applyReview(
        entry,
        userId,
        INTERNAL_FINANCE_REVIEW_ROLE.ACCOUNTANT,
        dto,
        {
          evidenceStatus: INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING,
          status:
            entry.direction === INTERNAL_FINANCE_DIRECTION.EXPENSE
              ? INTERNAL_FINANCE_STATUS.PENDING_MANAGER
              : INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT,
        },
      );
    }
    if (dto.decision === INTERNAL_FINANCE_REVIEW_DECISION.REJECT) {
      return this.applyReview(
        entry,
        userId,
        INTERNAL_FINANCE_REVIEW_ROLE.ACCOUNTANT,
        dto,
        {
          status: INTERNAL_FINANCE_STATUS.REJECTED,
        },
      );
    }
    if (dto.decision !== INTERNAL_FINANCE_REVIEW_DECISION.APPROVE) {
      throw new BadRequestException('Kế toán chỉ được xác nhận hoặc từ chối');
    }
    if (
      entry.requiresEvidence &&
      entry.evidenceStatus === INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING
    ) {
      throw new BadRequestException('Khoản chi đang thiếu chứng từ');
    }
    return this.applyReview(
      entry,
      userId,
      INTERNAL_FINANCE_REVIEW_ROLE.ACCOUNTANT,
      dto,
      {
        status:
          entry.direction === INTERNAL_FINANCE_DIRECTION.RECEIPT
            ? INTERNAL_FINANCE_STATUS.ACCOUNTANT_APPROVED
            : INTERNAL_FINANCE_STATUS.PENDING_MANAGER,
        evidenceStatus: INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE,
      },
    );
  }

  private async reviewAsManager(
    entry: any,
    dto: ReviewInternalFinanceDto,
    userId: number,
  ) {
    if (!entry.accountantReviewedBy) {
      throw new BadRequestException('Khoản này chưa được kế toán kiểm tra');
    }
    if (dto.decision === INTERNAL_FINANCE_REVIEW_DECISION.REJECT) {
      return this.applyReview(
        entry,
        userId,
        INTERNAL_FINANCE_REVIEW_ROLE.MANAGER,
        dto,
        {
          status: INTERNAL_FINANCE_STATUS.REJECTED,
        },
      );
    }
    if (dto.decision === INTERNAL_FINANCE_REVIEW_DECISION.EXCEPTION_APPROVE) {
      if (
        entry.evidenceStatus !== INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING ||
        !dto.reason ||
        !dto.dueAt
      ) {
        throw new BadRequestException(
          'Duyệt ngoại lệ phải có trạng thái thiếu chứng từ, lý do và hạn bổ sung',
        );
      }
      return this.applyReview(
        entry,
        userId,
        INTERNAL_FINANCE_REVIEW_ROLE.MANAGER,
        dto,
        {
          status: INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
          evidenceStatus: INTERNAL_FINANCE_EVIDENCE_STATUS.EXCEPTION_APPROVED,
          exceptionReason: dto.reason,
          exceptionDueAt: dto.dueAt ? new Date(dto.dueAt) : null,
        },
      );
    }
    if (dto.decision !== INTERNAL_FINANCE_REVIEW_DECISION.APPROVE) {
      throw new BadRequestException(
        'Quản lý chỉ được duyệt, duyệt ngoại lệ hoặc từ chối',
      );
    }
    if (entry.evidenceStatus === INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING) {
      throw new BadRequestException(
        'Khoản chi thiếu chứng từ phải dùng Duyệt ngoại lệ',
      );
    }
    return this.applyReview(
      entry,
      userId,
      INTERNAL_FINANCE_REVIEW_ROLE.MANAGER,
      dto,
      {
        status: INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
        evidenceStatus: INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE,
      },
    );
  }

  private async applyReview(
    entry: any,
    userId: number,
    role: string,
    dto: ReviewInternalFinanceDto,
    data: Record<string, unknown>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const review = await tx.internalFinanceReview.create({
        data: {
          entryId: entry.id,
          role,
          decision: dto.decision,
          note: dto.note,
          reason: dto.reason,
          dueAt: dto.dueAt ? new Date(dto.dueAt) : undefined,
          reviewerId: userId,
        },
      });
      const updateData: any = {
        ...data,
        ...(role === INTERNAL_FINANCE_REVIEW_ROLE.ACCOUNTANT
          ? { accountantReviewedBy: userId, accountantReviewedAt: new Date() }
          : { managerReviewedBy: userId, managerReviewedAt: new Date() }),
      };
      const updated = await tx.internalFinanceEntry.update({
        where: { id: entry.id },
        data: updateData,
        include: this.entryInclude(),
      });
      const reject = dto.decision === INTERNAL_FINANCE_REVIEW_DECISION.REJECT;
      await this.financeAudit.write(tx, {
        ...(reject
          ? { action: 'FIN_ENTRY_REJECT' as const }
          : { action: 'FIN_ENTRY_REVIEW' as const }),
        ...this.entryAudit(entry, auditActor.user(userId)),
        params: {
          roleLabel: reviewRoleLabel(role),
          decisionLabel: reviewDecisionLabel(dto.decision),
          code: entry.code ?? `#${entry.id}`,
          reasonSuffix: reasonSuffix(dto.reason),
        },
        changes: this.financeAudit.diff(FINANCE_AUDIT_ENTITY.ENTRY, entry, {
          ...entry,
          ...data,
        }),
        metadata: {
          reviewId: review?.id ?? null,
          role,
          decision: dto.decision,
          ...(dto.note ? { note: dto.note } : {}),
          ...(dto.dueAt ? { dueAt: dto.dueAt } : {}),
        },
      });
      return { entry: updated, review };
    });
  }

  private async validateBranch(branchId: number) {
    if (
      !(INTERNAL_FINANCE_BRANCH_IDS as readonly number[]).includes(branchId)
    ) {
      throw new BadRequestException(
        `Chi nhánh ${branchId} không thuộc phạm vi tài chính nội bộ`,
      );
    }
    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
      select: { id: true, isActive: true },
    });
    if (!branch || !branch.isActive) {
      throw new BadRequestException(
        `Chi nhánh ${branchId} không tồn tại hoặc đang tắt`,
      );
    }
  }

  private async syncPackingSlipEntries(
    db: DbClient,
    packingSlip: any,
    userId: number,
  ): Promise<{ locked: PackingFinanceLock[] }> {
    const locked: PackingFinanceLock[] = [];
    if (
      !(INTERNAL_FINANCE_BRANCH_IDS as readonly number[]).includes(
        Number(packingSlip.branchId),
      )
    ) {
      return { locked };
    }
    await this.internalFund.lockBranch(db, [Number(packingSlip.branchId)]);
    // Đồng bộ chạy trong transaction của báo đơn: lịch sử ghi cùng tx đó,
    // một mã thao tác cho cả lần lưu báo đơn.
    const actor = auditActor.user(userId, 'packing-slip');
    const auditLog: FinanceAuditEntry[] = [];
    const files = packingSlip.expenseFiles || [];
    const images = packingSlip.images || [];
    const attachmentData = [
      ...files.map((file: any) => ({
        kind: 'EVIDENCE',
        fileUrl: file.fileUrl,
        fileName: file.fileName,
        fileType: file.fileType,
        fileSize: file.fileSize,
      })),
      ...images.map((image: any) => ({
        kind: 'IMAGE',
        fileUrl: image.imageUrl,
      })),
    ];
    const invoiceIds = (packingSlip.invoices || [])
      .map((row: any) => row.invoiceId)
      .filter(Boolean);
    const orderIds = (packingSlip.invoices || [])
      .map((row: any) => row.invoice?.orderId)
      .filter(Boolean);
    const customerId =
      (packingSlip.invoices || []).find((row: any) => row.invoice?.customerId)
        ?.invoice?.customerId ??
      (packingSlip.invoices || []).find(
        (row: any) => row.consignment?.customerId,
      )?.consignment?.customerId ??
      null;
    // Nội dung phí giống phiếu đồng bộ từ LarkBase:
    // "[Loại phí] - [Tên khách] - [Mã hóa đơn]".
    const invoiceCodes = [
      ...new Set(
        (packingSlip.invoices || [])
          .map((row: any) => row.invoice?.code)
          .filter(Boolean),
      ),
    ].join(', ');
    const customerName =
      (customerId
        ? (
            await db.customer.findUnique({
              where: { id: customerId },
              select: { name: true },
            })
          )?.name
        : null) ||
      (packingSlip.invoices || []).find((row: any) => row.invoice?.customerName)
        ?.invoice?.customerName ||
      '';
    const feeDescription = (category: string) =>
      [
        PACKING_FEE_LABELS[category] || category,
        customerName,
        invoiceCodes || packingSlip.code,
      ]
        // Tên khách trong DB hay dư khoảng trắng: gộp lại cho gọn.
        .map((part) =>
          String(part || '')
            .replace(/\s+/g, ' ')
            .trim(),
        )
        .filter(Boolean)
        .join(' - ');
    const activeKeys: string[] = [];
    const expenseItems = [
      ['FEE_GUI_BEN', packingSlip.hasFeeGuiBen, packingSlip.feeGuiBen],
      ['FEE_GRAB', packingSlip.hasFeeGrab, packingSlip.feeGrab],
      ['SHIPPING_OUT', packingSlip.hasCuocGuiHang, packingSlip.cuocGuiHang],
      ['SHIPPING_IN', packingSlip.hasCuocNhanHang, packingSlip.cuocNhanHang],
    ] as const;

    for (const [category, enabled, rawAmount] of expenseItems) {
      if (![1, 6].includes(Number(packingSlip.branchId))) continue;
      const amount = Number(rawAmount || 0);
      if (!enabled || amount <= 0) continue;
      const sourceKey = `PACKING_SLIP:${packingSlip.id}:${category}`;
      activeKeys.push(sourceKey);
      const fee = await this.upsertPackingEntry(db, {
        sourceKey,
        sourceId: String(packingSlip.id),
        category: DELIVERY_EXPENSE_CATEGORIES[0],
        subCategory: category,
        amount,
        branchId: packingSlip.branchId,
        packingSlipId: packingSlip.id,
        description: feeDescription(category),
        sourceSnapshot: {
          packingSlipId: packingSlip.id,
          packingSlipCode: packingSlip.code,
          feeCategory: category,
          expensePayerId: packingSlip.expensePayerId,
          invoiceIds,
          orderIds,
        },
        payerId: packingSlip.expensePayerId ?? null,
        expenseItem: WAREHOUSE_EXPENSE_ITEM.DELIVERY,
        occurredAt: packingSlip.createdAt,
        customerId,
        invoiceIds,
        attachments: attachmentData,
        userId,
        locked,
        actor,
        auditLog,
      });
      // Phiếu đồng bộ từ Lark đứng thay phiếu phí này: giữ, không hủy.
      if (fee?.sourceKey) activeKeys.push(fee.sourceKey);
    }

    const cashAmount = Number(packingSlip.cashAmount || 0);
    // Kho và văn phòng: báo đơn thu tiền mặt thì sinh phiếu Tiền mặt kho.
    const warehouseBranch = (
      CASH_RECEIPT_BRANCH_IDS as readonly number[]
    ).includes(Number(packingSlip.branchId));
    const customerIds = this.packingCustomerIds(packingSlip);
    if (
      warehouseBranch &&
      !packingSlip.cancelledAt &&
      packingSlip.paymentMethod === 'cash' &&
      cashAmount > 0
    ) {
      const sourceKey = `PACKING_SLIP:${packingSlip.id}:CUSTOMER_RECEIPT`;
      activeKeys.push(sourceKey);
      const receipt = await this.upsertPackingEntry(db, {
        sourceKey,
        sourceId: String(packingSlip.id),
        category: INTERNAL_FINANCE_CATEGORY.CUSTOMER_RECEIPT,
        subCategory: INTERNAL_FINANCE_SUBCATEGORY.OTHER,
        direction: INTERNAL_FINANCE_DIRECTION.RECEIPT,
        amount: cashAmount,
        branchId: packingSlip.branchId,
        packingSlipId: packingSlip.id,
        description: `Thu tiền mặt báo đơn ${packingSlip.code}`,
        sourceSnapshot: {
          packingSlipId: packingSlip.id,
          packingSlipCode: packingSlip.code,
          paymentMethod: packingSlip.paymentMethod,
          cashAmount,
          invoiceIds,
          orderIds,
          customerIds,
          method: 'cash',
        },
        occurredAt: packingSlip.createdAt,
        customerId: customerIds[0] ?? customerId,
        invoiceIds,
        attachments: attachmentData,
        userId,
        preserveUserText: true,
        reopenIfCancelled: true,
        actor,
        auditLog,
      });
      // Báo đơn đổi số tiền / kho: số xác nhận bị bỏ thì dòng quỹ cũng rút ra.
      await this.syncWarehouseReceiptFund(db, receipt.id, userId, actor);
    }

    const feeCodes = Object.keys(PACKING_FEE_LABELS);
    const dropWhere = {
      packingSlipId: packingSlip.id,
      cashIssued: false,
      // Chỉ phiếu sinh từ báo đơn, hoặc phiếu phí đồng bộ từ Lark khi báo đơn
      // bỏ loại phí đó; phiếu Lark khác gắn báo đơn giữ nguyên.
      AND: [
        {
          OR: [
            { sourceType: 'PACKING_SLIP' },
            {
              sourceType: 'LARK_IMPORT',
              subCategory: { in: feeCodes },
            },
          ],
        },
      ],
      OR: [
        { direction: 'RECEIPT' },
        { direction: 'EXPENSE', weeklyBatchId: null },
      ],
      sourceKey: { notIn: activeKeys.length ? activeKeys : ['__none__'] },
      status: {
        in: [
          INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT,
          INTERNAL_FINANCE_STATUS.ACCOUNTANT_APPROVED,
          INTERNAL_FINANCE_STATUS.PENDING_MANAGER,
          INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
        ],
      },
    };
    // Lấy phiếu bị bỏ trước để ghi người hủy, lý do và lịch sử từng phiếu.
    const dropped: any[] = await db.internalFinanceEntry.findMany({
      where: dropWhere,
      select: {
        id: true,
        code: true,
        branchId: true,
        direction: true,
        category: true,
        status: true,
        amount: true,
        occurredAt: true,
        description: true,
        cancelReason: true,
      },
    });
    if (dropped.length) {
      const cancelReason = `Báo đơn ${packingSlip.code} bỏ khoản này`;
      for (const row of dropped)
        auditLog.push(
          this.entryCancelLog(row, actor, cancelReason, {
            packingSlipId: packingSlip.id,
          }),
        );
      await db.internalFinanceEntry.updateMany({
        where: { ...dropWhere, id: { in: dropped.map((row) => row.id) } },
        data: {
          status: INTERNAL_FINANCE_STATUS.CANCELLED,
          cancelReason,
          cancelledBy: userId,
          cancelledAt: new Date(),
        },
      });
    }
    // Báo đơn bỏ thu tiền mặt: phiếu đã xác nhận phải rút tiền khỏi quỹ.
    for (const receipt of dropped.filter(
      (row) => row.direction === INTERNAL_FINANCE_DIRECTION.RECEIPT,
    ))
      await this.syncWarehouseReceiptFund(db, receipt.id, userId, actor);
    await this.financeAudit.write(db, auditLog);
    return { locked };
  }

  // Vì sao phiếu từ báo đơn không được cập nhật theo báo đơn (null: sửa được).
  private packingLockReason(
    existing: {
      cashFlowId: number | null;
      cashIssued: boolean;
      weeklyBatchId: number | null;
      status: string;
      weeklyBatch?: { code: string; status: string } | null;
    },
    direction: string,
    editableStatuses: string[],
  ): string | null {
    if (existing.cashIssued || existing.cashFlowId) return 'đã chi';
    if (
      direction === INTERNAL_FINANCE_DIRECTION.EXPENSE &&
      existing.weeklyBatchId
    ) {
      const batch = existing.weeklyBatch;
      return batch?.status === 'READY'
        ? `đang trong Approval tuần ${batch.code} (chưa gửi Lark): bỏ tick Quản lý kho/Kế toán kho hoặc hủy batch rồi lưu lại báo đơn`
        : `đang trong Approval tuần ${batch?.code || ''} đã gửi duyệt`;
    }
    if (!editableStatuses.includes(existing.status)) {
      return existing.status === INTERNAL_FINANCE_STATUS.CANCELLED
        ? 'phiếu chi đã hủy'
        : 'phiếu chi đã kết thúc';
    }
    return null;
  }

  async syncPackingSlipEntriesInTransaction(
    db: DbClient,
    packingSlip: any,
    userId: number,
  ) {
    return this.syncPackingSlipEntries(db, packingSlip, userId);
  }

  private async upsertPackingEntry(
    db: DbClient,
    data: {
      sourceKey: string;
      sourceId: string;
      category: string;
      subCategory?: string;
      direction?: string;
      amount: number;
      branchId: number;
      packingSlipId: number;
      occurredAt?: Date;
      customerId?: number | null;
      description: string;
      sourceSnapshot: Record<string, unknown>;
      invoiceIds: number[];
      attachments: DesiredAttachment[];
      userId: number;
      payerId?: number | null;
      expenseItem?: string;
      preserveUserText?: boolean;
      reopenIfCancelled?: boolean;
      /** Gom phiếu chi đang khóa mà báo đơn đổi số tiền/chứng từ để báo lại. */
      locked?: PackingFinanceLock[];
      /** Người lưu báo đơn; dòng lịch sử đẩy vào `auditLog` (bên gọi ghi). */
      actor?: AuditActor;
      auditLog?: FinanceAuditEntry[];
    },
  ) {
    const include = {
      attachments: { where: ACTIVE_ROW, select: { fileUrl: true } },
      weeklyBatch: { select: { code: true, status: true } },
    };
    const actor = data.actor ?? auditActor.user(data.userId, 'packing-slip');
    const packingCode = String(
      data.sourceSnapshot.packingSlipCode ?? `#${data.packingSlipId}`,
    );
    const direction = data.direction || INTERNAL_FINANCE_DIRECTION.EXPENSE;
    // Báo đơn chưa có phiếu phí POS nhưng đã có phiếu đồng bộ từ Lark cùng
    // loại phí: cập nhật phiếu Lark đó, không tạo phiếu thứ hai.
    const existing =
      (await db.internalFinanceEntry.findUnique({
        where: { sourceKey: data.sourceKey },
        include,
      })) ||
      (direction === INTERNAL_FINANCE_DIRECTION.EXPENSE && data.subCategory
        ? await db.internalFinanceEntry.findFirst({
            where: {
              packingSlipId: data.packingSlipId,
              sourceType: 'LARK_IMPORT',
              direction,
              subCategory: data.subCategory,
              status: { not: INTERNAL_FINANCE_STATUS.CANCELLED },
            },
            orderBy: { id: 'asc' },
            include,
          })
        : null);
    const evidenceStatus = data.attachments.length
      ? INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE
      : INTERNAL_FINANCE_EVIDENCE_STATUS.MISSING;
    const requiresEvidence = direction === INTERNAL_FINANCE_DIRECTION.EXPENSE;
    if (existing) {
      const editableStatuses: string[] = [
        INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT,
        INTERNAL_FINANCE_STATUS.ACCOUNTANT_APPROVED,
        INTERNAL_FINANCE_STATUS.PENDING_MANAGER,
        INTERNAL_FINANCE_STATUS.MANAGER_APPROVED,
        ...(data.reopenIfCancelled ? [INTERNAL_FINANCE_STATUS.CANCELLED] : []),
      ];
      const lockReason = this.packingLockReason(
        existing,
        direction,
        editableStatuses,
      );
      if (lockReason) {
        // Phiếu chi khóa thì giữ nguyên; chỉ báo khi báo đơn thực sự đổi
        // số tiền hoặc chứng từ để người sửa biết phiếu chi chưa cập nhật.
        if (data.locked) {
          const fileKey = (files: Array<{ fileUrl?: unknown }>) =>
            files
              .map((file) => String(file.fileUrl || ''))
              .sort()
              .join('|');
          const oldFiles = Array.isArray(existing.attachments)
            ? existing.attachments
            : [];
          if (
            Number(existing.amount) !== Number(data.amount) ||
            fileKey(oldFiles) !== fileKey(data.attachments)
          ) {
            data.locked.push({ code: existing.code, reason: lockReason });
          }
        }
        return existing;
      }
      // Đổi số tiền sau khi đã tick kiểm tra thì phải kiểm tra lại.
      const recheck =
        existing.status === INTERNAL_FINANCE_STATUS.MANAGER_APPROVED &&
        Number(existing.amount) !== Number(data.amount);
      const previousSnapshot = this.snapshotOf(existing);
      const keepContent = Boolean(
        data.preserveUserText && previousSnapshot.contentEdited,
      );
      const keepNote = Boolean(
        data.preserveUserText && previousSnapshot.noteEdited,
      );
      // Phiếu đã trừ trên sổ quỹ Lark (theo số cũ) mà báo đơn đổi số tiền:
      // báo để người dùng điều chỉnh quỹ tay; dấu vẫn giữ để không trừ lần hai.
      const ledgerRecorded = isLarkLedgerRecorded(existing);
      if (
        ledgerRecorded &&
        data.locked &&
        Number(existing.amount) !== Number(data.amount)
      )
        data.locked.push({
          code: existing.code,
          reason: `đã trừ trên sổ quỹ Lark theo số cũ ${Number(existing.amount)}`,
        });
      const nextCode = !String(existing.code || '').startsWith('TCNB-')
        ? await this.codeService.nextCode(db, {
            direction,
            category: data.category,
            branchId: data.branchId,
            occurredAt: data.occurredAt || new Date(),
          })
        : undefined;
      const before = { ...existing };
      const reopened = existing.status === INTERNAL_FINANCE_STATUS.CANCELLED;
      // Hóa đơn / chứng từ bị bỏ giữ lại dòng (removedAt), không xóa cứng.
      const links = await syncEntryInvoiceLinks(
        db,
        existing.id,
        data.invoiceIds.map((invoiceId) => ({ invoiceId })),
        data.userId,
      );
      const files = await syncEntryAttachments(
        db,
        existing.id,
        data.attachments,
        data.userId,
      );
      const updated = await db.internalFinanceEntry.update({
        where: { id: existing.id },
        data: {
          ...(nextCode ? { code: nextCode } : {}),
          amount: data.amount,
          description: keepContent ? existing.description : data.description,
          branchId: data.branchId,
          occurredAt: data.occurredAt || undefined,
          customerId: data.customerId ?? undefined,
          payerId: data.payerId,
          expenseItem: data.expenseItem,
          subCategory: data.subCategory || data.category,
          requiresEvidence,
          evidenceStatus: requiresEvidence
            ? evidenceStatus
            : INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE,
          status:
            existing.status === INTERNAL_FINANCE_STATUS.CANCELLED || recheck
              ? INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT
              : existing.status,
          // Mở lại phiếu đã hủy: bỏ thông tin hủy cũ (giữ trong lịch sử).
          ...(reopened
            ? { cancelReason: null, cancelledAt: null, cancelledBy: null }
            : {}),
          ...(recheck
            ? {
                managerReviewedBy: null,
                managerReviewedAt: null,
                accountantReviewedBy: null,
                accountantReviewedAt: null,
              }
            : {}),
          // Báo đơn đổi số tiền mặt: kế toán kho phải xác nhận lại.
          ...(Number(existing.amount) !== Number(data.amount)
            ? {
                confirmedAmount: null,
                confirmedMode: null,
                confirmedBy: null,
                confirmedAt: null,
              }
            : {}),
          sourceSnapshot: {
            // Phiếu đồng bộ từ Lark giữ thông tin gốc của Lark.
            ...(existing.sourceType === 'LARK_IMPORT' ? previousSnapshot : {}),
            ...data.sourceSnapshot,
            // Không làm mất dấu "đã trừ trên sổ quỹ Lark".
            ...(ledgerRecorded
              ? {
                  larkLedgerRecorded: true,
                  ...(previousSnapshot.larkLedgerCode
                    ? { larkLedgerCode: previousSnapshot.larkLedgerCode }
                    : {}),
                }
              : {}),
            ...(keepContent ? { contentEdited: true } : {}),
            ...(keepNote
              ? { note: previousSnapshot.note, noteEdited: true }
              : {}),
          },
        },
      });
      const extraChanges: FinanceAuditChange[] = nextCode
        ? [
            {
              field: 'code',
              label: 'Mã phiếu',
              from: String(before.code ?? ''),
              to: nextCode,
              type: 'field_changed',
              detail: { from: before.code ?? null, to: nextCode },
            },
          ]
        : [];
      if (reopened) {
        data.auditLog?.push({
          action: 'FIN_ENTRY_REOPEN',
          ...this.entryAudit(updated ?? before, actor),
          params: {
            kindLabel: entryKindLabel(before.category),
            code: updated?.code ?? before.code ?? `#${before.id}`,
            reasonSuffix: reasonSuffix(`theo báo đơn ${packingCode}`),
          },
          changes: [
            ...this.financeAudit.diff(
              FINANCE_AUDIT_ENTITY.ENTRY,
              before,
              updated ?? {},
            ),
            ...extraChanges,
            ...this.fileChanges(files),
            ...this.invoiceLinkChanges(links),
          ],
          snapshot: {
            lines: [
              {
                label: 'Lý do hủy trước đó',
                value: String(before.cancelReason || '—'),
              },
              {
                label: 'Hủy lúc',
                value: formatDate(before.cancelledAt),
              },
            ],
            cancelledBefore: {
              cancelReason: before.cancelReason ?? null,
              cancelledAt: before.cancelledAt ?? null,
              cancelledBy: before.cancelledBy ?? null,
            },
          },
          metadata: {
            packingSlipId: data.packingSlipId,
            ...this.removedFilesMeta(files.removed),
          },
        });
      } else {
        data.auditLog?.push(
          ...this.entryUpdateLog(before, updated ?? {}, actor, {
            files,
            links,
            extraChanges,
            sourceSuffix: ` theo báo đơn ${packingCode}`,
            metadata: { packingSlipId: data.packingSlipId },
          }),
        );
      }
      return updated;
    }
    const nextCode = await this.codeService.nextCode(db, {
      direction,
      category: data.category,
      branchId: data.branchId,
      occurredAt: data.occurredAt || new Date(),
    });
    const created = await db.internalFinanceEntry.create({
      data: {
        code: nextCode!,
        direction,
        category: data.category,
        subCategory: data.subCategory || data.category,
        branchId: data.branchId,
        amount: data.amount,
        occurredAt: data.occurredAt || new Date(),
        sourceType: 'PACKING_SLIP',
        sourceId: data.sourceId,
        sourceKey: data.sourceKey,
        sourceSnapshot: data.sourceSnapshot,
        description: data.description,
        evidenceStatus: requiresEvidence
          ? evidenceStatus
          : INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE,
        status: INTERNAL_FINANCE_STATUS.PENDING_ACCOUNTANT,
        requiresEvidence,
        createdBy: data.userId,
        payerId: data.payerId ?? undefined,
        expenseItem: data.expenseItem,
        packingSlipId: data.packingSlipId,
        customerId: data.customerId ?? undefined,
        invoiceLinks: data.invoiceIds.length
          ? { create: data.invoiceIds.map((invoiceId) => ({ invoiceId })) }
          : undefined,
        attachments: data.attachments.length
          ? {
              create: data.attachments.map((file: any) => ({
                ...file,
                createdBy: data.userId,
              })),
            }
          : undefined,
      },
    });
    data.auditLog?.push(
      ...this.entryCreateLog(created, actor, {
        packingSlipId: data.packingSlipId,
        sourceKey: data.sourceKey,
      }),
    );
    return created;
  }

  private packingCustomerIds(packingSlip: any): number[] {
    const ids = new Set<number>();
    for (const row of packingSlip.invoices || []) {
      const invoiceCustomer = Number(row.invoice?.customerId);
      const consignmentCustomer = Number(row.consignment?.customerId);
      if (invoiceCustomer) ids.add(invoiceCustomer);
      if (consignmentCustomer) ids.add(consignmentCustomer);
    }
    return [...ids];
  }

  private assertWarehouseBranch(branchId: number) {
    if (!(CASH_RECEIPT_BRANCH_IDS as readonly number[]).includes(branchId)) {
      throw new BadRequestException(
        'Phiếu thu tiền mặt chỉ dùng cho kho và văn phòng',
      );
    }
  }

  private isAutoWarehouseReceipt(entry: {
    sourceType?: string | null;
    sourceKey?: string | null;
  }) {
    return (
      entry.sourceType === 'PACKING_SLIP' ||
      String(entry.sourceKey || '').startsWith('PACKING_SLIP:')
    );
  }

  private isWarehouseSale(entry: any) {
    const snapshot = this.snapshotOf(entry || {});
    return (
      entry?.subCategory === INTERNAL_FINANCE_SUBCATEGORY.WAREHOUSE_ITEM_SALE ||
      snapshot.receiptKind === 'WAREHOUSE_SALE'
    );
  }

  private isWarehouseReceipt(entry: any) {
    return (
      entry?.direction === INTERNAL_FINANCE_DIRECTION.RECEIPT &&
      (CASH_RECEIPT_BRANCH_IDS as readonly number[]).includes(entry.branchId) &&
      ['PACKING_SLIP', 'MANUAL_RECEIPT'].includes(entry.sourceType) &&
      [
        INTERNAL_FINANCE_CATEGORY.CUSTOMER_RECEIPT,
        INTERNAL_FINANCE_CATEGORY.MANUAL_RECEIPT,
      ].includes(entry.category)
    );
  }

  private async getOpenWarehouseReceipt(id: number) {
    const entry = await this.prisma.internalFinanceEntry.findUnique({
      where: { id },
      include: this.warehouseInclude(),
    });
    if (!entry || !this.isWarehouseReceipt(entry)) {
      throw new NotFoundException('Không tìm thấy phiếu thu tiền mặt');
    }
    if (
      entry.cashFlowId ||
      entry.status === INTERNAL_FINANCE_STATUS.POSTED ||
      entry.status === INTERNAL_FINANCE_STATUS.POSTING
    ) {
      throw new BadRequestException('Phiếu thu đã lập hoặc đang được lập');
    }
    if (
      entry.status === INTERNAL_FINANCE_STATUS.CANCELLED ||
      entry.status === INTERNAL_FINANCE_STATUS.REJECTED
    ) {
      throw new BadRequestException('Phiếu thu đã hủy');
    }
    return entry;
  }

  private async resolveWarehouseCustomers(
    customers: Array<{ customerId: number; invoiceIds?: number[] }>,
  ) {
    const customerIds = [...new Set(customers.map((item) => item.customerId))];
    if (!customerIds.length) {
      throw new BadRequestException('Cần chọn ít nhất một khách hàng');
    }
    const found = await this.prisma.customer.findMany({
      where: { id: { in: customerIds } },
      select: { id: true },
    });
    if (found.length !== customerIds.length) {
      throw new BadRequestException('Có khách hàng không tồn tại');
    }
    const invoiceIds = [
      ...new Set(customers.flatMap((item) => item.invoiceIds || [])),
    ];
    if (!invoiceIds.length) return { customerIds, invoiceIds };
    const invoices = await this.prisma.invoice.findMany({
      where: { id: { in: invoiceIds } },
      select: { id: true, code: true, customerId: true },
    });
    if (invoices.length !== invoiceIds.length) {
      throw new BadRequestException('Có hóa đơn không tồn tại');
    }
    for (const invoice of invoices) {
      if (!customerIds.includes(Number(invoice.customerId))) {
        throw new BadRequestException(
          `Hóa đơn ${invoice.code} không thuộc khách hàng đã chọn`,
        );
      }
    }
    return { customerIds, invoiceIds };
  }

  /**
   * Phân bổ tiền thực nhận cho khách: tổng bằng số kế toán kho xác nhận. Khách
   * có thể ngoài báo đơn (tài xế thu hộ nợ cũ); hóa đơn phải đúng của khách.
   */
  private async validateWarehouseAllocations(
    received: number,
    allocations: Array<{
      customerId: number;
      amount: number;
      invoices?: Array<{ invoiceId: number; amount: number }>;
    }>,
  ) {
    if (!allocations.length) {
      throw new BadRequestException('Chưa có phân bổ khách hàng');
    }
    const allocationIds = allocations.map((item) => item.customerId);
    if (new Set(allocationIds).size !== allocationIds.length) {
      throw new BadRequestException('Mỗi khách hàng chỉ được phân bổ một lần');
    }
    const found = await this.prisma.customer.findMany({
      where: { id: { in: allocationIds } },
      select: { id: true },
    });
    if (found.length !== allocationIds.length) {
      throw new BadRequestException('Có khách hàng không tồn tại');
    }
    const cents = (value: number) => Math.round(Number(value) * 100);
    const total = allocations.reduce(
      (sum, item) => sum + Number(item.amount),
      0,
    );
    if (cents(total) !== cents(received)) {
      throw new BadRequestException(
        `Tổng phân bổ (${total}) phải bằng số tiền kế toán kho xác nhận (${received})`,
      );
    }
    const requestedIds = [
      ...new Set(
        allocations.flatMap((allocation) =>
          (allocation.invoices || [])
            .filter((item) => Number(item.amount) > 0)
            .map((item) => item.invoiceId),
        ),
      ),
    ];
    const invoices = requestedIds.length
      ? await this.prisma.invoice.findMany({
          where: {
            id: { in: requestedIds },
            debtAmount: { gt: 0 },
            status: { not: INVOICE_STATUS.CANCELLED },
          },
          select: { id: true, code: true, customerId: true, debtAmount: true },
        })
      : [];
    const invoiceById = new Map(
      invoices.map((invoice) => [invoice.id, invoice]),
    );
    for (const allocation of allocations) {
      let invoiceTotal = 0;
      for (const item of allocation.invoices || []) {
        if (!(Number(item.amount) > 0)) continue;
        const invoice = invoiceById.get(item.invoiceId);
        if (!invoice) {
          throw new BadRequestException(
            'Hóa đơn không còn nợ hoặc không tồn tại',
          );
        }
        if (Number(invoice.customerId) !== allocation.customerId) {
          throw new BadRequestException(
            `Hóa đơn ${invoice.code} không thuộc khách hàng được phân bổ`,
          );
        }
        if (cents(item.amount) > cents(Number(invoice.debtAmount))) {
          throw new BadRequestException(
            `Số tiền hóa đơn ${invoice.code} vượt quá số còn nợ`,
          );
        }
        invoiceTotal += Number(item.amount);
      }
      if (cents(invoiceTotal) > cents(Number(allocation.amount))) {
        throw new BadRequestException(
          'Tiền phân bổ hóa đơn vượt quá phần tiền của khách',
        );
      }
    }
  }

  private customerIdsFromEntry(entry: any): number[] {
    const snapshot = this.snapshotOf(entry);
    const fromSnapshot = Array.isArray(snapshot.customerIds)
      ? snapshot.customerIds.map(Number).filter((id) => id > 0)
      : [];
    const fromInvoices = (entry.invoiceLinks || [])
      .map((link: any) => Number(link.invoice?.customerId))
      .filter((id: number) => id > 0);
    const ids = [...fromSnapshot, ...fromInvoices];
    if (entry.customerId) ids.push(Number(entry.customerId));
    return [...new Set(ids)];
  }

  private postedCashFlows(snapshot: Record<string, unknown>) {
    return Array.isArray(snapshot.postedCashFlows)
      ? snapshot.postedCashFlows.map((item: any) => ({
          id: Number(item.id),
          code: String(item.code || ''),
          customerId: Number(item.customerId),
          amount: Number(item.amount || 0),
        }))
      : [];
  }

  private async decorateWarehouseRows(rows: any[]) {
    const ids = [
      ...new Set(rows.flatMap((row) => this.customerIdsFromEntry(row))),
    ];
    const customers = ids.length
      ? await this.prisma.customer.findMany({
          where: { id: { in: ids } },
          select: { id: true, code: true, name: true },
        })
      : [];
    const byId = new Map(customers.map((customer) => [customer.id, customer]));
    return rows.map((row) => {
      const snapshot = this.snapshotOf(row);
      const posted = this.postedCashFlows(snapshot);
      const linked = this.customerIdsFromEntry(row)
        .map((id) => byId.get(id))
        .filter(Boolean);
      const customerName =
        typeof snapshot.customerName === 'string'
          ? snapshot.customerName.trim()
          : '';
      const customers = linked.length
        ? linked
        : customerName
          ? [
              {
                id: 0,
                code:
                  typeof snapshot.customerCode === 'string'
                    ? snapshot.customerCode
                    : null,
                name: customerName,
              },
            ]
          : [];
      return {
        ...row,
        customers,
        // Chênh lệch số báo đơn với số kế toán kho xác nhận (dương = thiếu).
        difference:
          row.confirmedAmount === null || row.confirmedAmount === undefined
            ? null
            : Number(row.amount) - Number(row.confirmedAmount),
        note: typeof snapshot.note === 'string' ? snapshot.note : '',
        postedCashFlows: posted.length
          ? posted
          : row.cashFlow
            ? [
                {
                  id: row.cashFlow.id,
                  code: row.cashFlow.code,
                  customerId: row.customerId,
                  amount: Number(row.amount),
                },
              ]
            : [],
      };
    });
  }

  private warehouseExpenseScopeForBranch(branchId: number) {
    return WAREHOUSE_EXPENSE_SCOPES.find((scope) =>
      (scope.branchIds as readonly number[]).includes(Number(branchId)),
    );
  }

  /** Kho (HN, SG, VP) user được thao tác Approval tuần theo quyền `weekly_approval:*`. */
  private async allowedWeeklyApprovalBranches(
    user: any,
    action: WeeklyApprovalAction,
  ): Promise<number[]> {
    if (!user?.id) return [];
    return this.access.branchesFor(
      user,
      `weekly_approval:${action}`,
      WAREHOUSE_EXPENSE_SCOPES.flatMap((scope) => [...scope.branchIds]),
    );
  }

  private async assertWeeklyApprovalPermission(
    user: FinanceActor,
    branchId: number,
    action: WeeklyApprovalAction,
  ) {
    if (!this.warehouseExpenseScopeForBranch(branchId)) {
      throw new ForbiddenException(
        'Chi nhánh không thuộc phạm vi Approval tuần',
      );
    }
    if (!(await this.access.can(user, branchId, `weekly_approval:${action}`))) {
      throw new ForbiddenException(
        action === 'view'
          ? 'Không có quyền xem Approval tuần của chi nhánh này'
          : action === 'prepare'
            ? 'Không có quyền tổng hợp tuần ở chi nhánh này'
            : 'Không có quyền tạo approval tuần ở chi nhánh này',
      );
    }
  }

  // Quyền theo vai trò × chi nhánh; chi nhánh phải thuộc danh sách của user.
  private async allowedWarehouseExpenseBranches(
    user: any,
    action: WarehouseExpenseAction,
  ): Promise<number[]> {
    if (!user?.id) return [];
    return this.access.branchesFor(
      user,
      `warehouse_expense:${action}`,
      WAREHOUSE_EXPENSE_SCOPES.flatMap((scope) => [...scope.branchIds]),
    );
  }

  private async assertWarehouseExpensePermissionByUserId(
    userId: number,
    branchId: number,
    action: WarehouseExpenseAction,
  ) {
    await this.assertWarehouseExpensePermission(userId, branchId, action);
  }

  private async assertCashFlowPermission(
    userId: number,
    branchId: number,
    action: 'view' | 'create' | 'update',
  ) {
    if (!(await this.access.can(userId, branchId, `cash_flows:${action}`))) {
      throw new ForbiddenException(
        `Không có quyền cash_flows:${action} cho chi nhánh này`,
      );
    }
  }

  private async assertWarehouseExpensePermission(
    user: FinanceActor,
    branchId: number,
    action: WarehouseExpenseAction,
  ) {
    if (!this.warehouseExpenseScopeForBranch(branchId)) {
      throw new ForbiddenException(
        'Chi nhánh không thuộc phạm vi phiếu chi kho',
      );
    }
    if (
      !(await this.access.can(user, branchId, `warehouse_expense:${action}`))
    ) {
      throw new ForbiddenException(
        `Không có quyền ${action} phiếu chi kho cho chi nhánh này`,
      );
    }
  }

  /** Kho mà user được xem / thao tác tiền mặt kho. */
  async warehouseCashBranches(user: FinanceActor, action: WarehouseCashAction) {
    return this.access.branchesFor(
      user,
      `warehouse_cash:${action}`,
      CASH_RECEIPT_BRANCH_IDS,
    );
  }

  async assertWarehouseCash(
    user: FinanceActor,
    action: WarehouseCashAction,
    branchId: number,
  ) {
    if (!(await this.access.can(user, branchId, `warehouse_cash:${action}`))) {
      throw new ForbiddenException(
        `Không có quyền ${action} tiền mặt kho cho chi nhánh này`,
      );
    }
  }

  /** Kiểm quyền theo chi nhánh của chính phiếu tiền mặt kho. */
  async assertWarehouseCashEntry(
    user: FinanceActor,
    action: WarehouseCashAction,
    entryId: number,
  ) {
    const entry = await this.prisma.internalFinanceEntry.findUnique({
      where: { id: entryId },
      select: { branchId: true },
    });
    if (!entry) throw new NotFoundException('Không tìm thấy phiếu tiền mặt');
    await this.assertWarehouseCash(user, action, entry.branchId);
  }

  /**
   * Trang "Đơn Lark Approval": mọi đơn PHIẾU THU / PHIẾU CHI / PHIẾU CHI KHO
   * nhân viên tạo trên Lark, kèm phiếu POS đã tạo hoặc lý do không tạo. Không
   * trả mã đơn Lark cho giao diện.
   */
  async listLarkApprovals(query: LarkApprovalQueryDto, user: FinanceActor) {
    const allowed = await this.access.branchesFor(
      user,
      'lark_approval:view',
      INTERNAL_FINANCE_BRANCH_IDS,
    );
    if (!allowed.length)
      throw new ForbiddenException('Không có quyền xem đơn Lark Approval');
    const requested = query.branchIds?.length
      ? query.branchIds.map(Number)
      : null;
    if (requested?.some((branchId) => !allowed.includes(branchId)))
      throw new ForbiddenException('Không có quyền xem đơn của chi nhánh này');
    const and: Prisma.LarkApprovalInstanceWhereInput[] = [
      // Đơn không gắn quỹ (chuyển khoản) không thuộc chi nhánh nào.
      requested
        ? { branchId: { in: requested } }
        : { OR: [{ branchId: { in: allowed } }, { branchId: null }] },
    ];
    if (query.formKind) and.push({ formKind: query.formKind });
    if (query.status) and.push({ status: query.status });
    if (query.scope) and.push({ inScope: query.scope === 'IN' });
    if (query.suspect === 'true')
      and.push({ suspectDuplicateOfId: { not: null } });
    if (query.fromDate || query.toDate)
      and.push({
        occurredAt: {
          ...(query.fromDate ? { gte: fundDayStart(query.fromDate) } : {}),
          ...(query.toDate
            ? { lt: new Date(fundDayStart(query.toDate).getTime() + 86400000) }
            : {}),
        },
      });
    const search = query.search?.trim();
    if (search) {
      const entryIds = (
        await this.prisma.internalFinanceEntry.findMany({
          where: {
            sourceType: LARK_APPROVAL_SOURCE_TYPE,
            code: { contains: search, mode: 'insensitive' },
          },
          select: { id: true },
          take: 50,
        })
      ).map((row) => row.id);
      and.push({
        OR: [
          { description: { contains: search, mode: 'insensitive' } },
          { requesterName: { contains: search, mode: 'insensitive' } },
          ...(entryIds.length ? [{ entryId: { in: entryIds } }] : []),
        ],
      });
    }
    const where: Prisma.LarkApprovalInstanceWhereInput = { AND: and };
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(query.limit || 50, 200);
    const [rows, summary] = await Promise.all([
      this.prisma.larkApprovalInstance.findMany({
        where,
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.larkApprovalInstance.aggregate({
        where,
        _count: { _all: true },
        _sum: { amount: true },
      }),
    ]);
    const linkedIds = [
      ...new Set(
        rows.flatMap((row) =>
          [row.entryId, row.suspectDuplicateOfId].filter(
            (id): id is number => typeof id === 'number',
          ),
        ),
      ),
    ];
    const entries = linkedIds.length
      ? await this.prisma.internalFinanceEntry.findMany({
          where: { id: { in: linkedIds } },
          select: { id: true, code: true, status: true },
        })
      : [];
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const branches = await this.prisma.branch.findMany({
      where: { id: { in: [...INTERNAL_FINANCE_BRANCH_IDS] } },
      select: { id: true, name: true },
    });
    const branchName = new Map(branches.map((row) => [row.id, row.name]));
    return {
      data: rows.map((row) => ({
        id: row.id,
        formKind: row.formKind,
        status: row.status,
        requesterName: row.requesterName,
        submittedAt: row.submittedAt,
        completedAt: row.completedAt,
        occurredAt: row.occurredAt,
        amount: row.amount === null ? null : Number(row.amount),
        cashAmount: row.cashAmount === null ? null : Number(row.cashAmount),
        method: row.method,
        cashSource: row.cashSource,
        description: row.description,
        branchId: row.branchId,
        branchName: row.branchId ? branchName.get(row.branchId) || null : null,
        direction: row.direction,
        inScope: row.inScope,
        skipReason: row.skipReason,
        entry: row.entryId ? byId.get(row.entryId) || null : null,
        suspectDuplicate: row.suspectDuplicateOfId
          ? byId.get(row.suspectDuplicateOfId) || null
          : null,
        syncedAt: row.syncedAt,
      })),
      total: summary._count._all,
      totalAmount: Number(summary._sum.amount || 0),
      page,
      limit,
    };
  }

  /**
   * Trang Tạm ứng lương: đơn TẠM ỨNG LƯƠNG trên Lark (bản sao), cả chuyển
   * khoản lẫn tiền mặt. Có quyền xem ở một chi nhánh là xem toàn công ty vì
   * đơn chuyển khoản không thuộc quỹ nào.
   */
  async listSalaryAdvances(query: SalaryAdvanceQueryDto, user: FinanceActor) {
    const allowed = await this.access.branchesFor(
      user,
      'salary_advance:view',
      INTERNAL_FINANCE_BRANCH_IDS,
    );
    if (!allowed.length)
      throw new ForbiddenException('Không có quyền xem tạm ứng lương');
    const and: Prisma.LarkApprovalInstanceWhereInput[] = [
      { formKind: 'TAM_UNG_LUONG' },
    ];
    if (query.branchIds?.length)
      and.push({ branchId: { in: query.branchIds.map(Number) } });
    if (query.method === 'CASH') and.push({ cashAmount: { not: null } });
    if (query.method === 'TRANSFER') and.push({ cashAmount: null });
    if (query.requester) and.push({ requesterName: query.requester });
    if (query.fromDate || query.toDate)
      and.push({
        occurredAt: {
          ...(query.fromDate ? { gte: fundDayStart(query.fromDate) } : {}),
          ...(query.toDate
            ? { lt: new Date(fundDayStart(query.toDate).getTime() + 86400000) }
            : {}),
        },
      });
    const search = query.search?.trim();
    if (search)
      and.push({
        OR: [
          { requesterName: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
        ],
      });
    // Tổng và "Theo người" chỉ tính đơn đã duyệt.
    const approvedWhere: Prisma.LarkApprovalInstanceWhereInput = {
      AND: [...and, { status: 'APPROVED' }],
    };
    if (query.status) and.push({ status: query.status });
    const where: Prisma.LarkApprovalInstanceWhereInput = { AND: and };
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(query.limit || 50, 200);
    const [rows, count, approved, byPerson] = await Promise.all([
      this.prisma.larkApprovalInstance.findMany({
        where,
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.larkApprovalInstance.count({ where }),
      this.prisma.larkApprovalInstance.aggregate({
        where: approvedWhere,
        _count: { _all: true },
        _sum: { amount: true, cashAmount: true },
      }),
      this.prisma.larkApprovalInstance.groupBy({
        by: ['requesterName'],
        where: approvedWhere,
        _count: { _all: true },
        _sum: { amount: true, cashAmount: true },
        _max: { occurredAt: true },
      }),
    ]);
    const entryIds = rows
      .map((row) => row.entryId)
      .filter((id): id is number => typeof id === 'number');
    const entries = entryIds.length
      ? await this.prisma.internalFinanceEntry.findMany({
          where: { id: { in: entryIds } },
          select: {
            id: true,
            code: true,
            status: true,
            fundTransaction: { select: { code: true, status: true } },
          },
        })
      : [];
    const entryById = new Map(entries.map((entry) => [entry.id, entry]));
    const branches = await this.prisma.branch.findMany({
      where: { id: { in: [...INTERNAL_FINANCE_BRANCH_IDS] } },
      select: { id: true, name: true },
    });
    const branchName = new Map(branches.map((row) => [row.id, row.name]));
    const num = (value: Prisma.Decimal | null | undefined) =>
      value === null || value === undefined ? null : Number(value);
    return {
      data: rows.map((row) => {
        const posInfo = (
          row.detailSnapshot as {
            posInfo?: { departmentName?: string | null };
          } | null
        )?.posInfo;
        return {
          id: row.id,
          status: row.status,
          serialNumber: row.serialNumber,
          requesterName: row.requesterName,
          department: posInfo?.departmentName || null,
          requestDate: row.occurredAt,
          submittedAt: row.submittedAt,
          completedAt: row.completedAt,
          amount: num(row.amount),
          cash: row.cashAmount !== null,
          method: row.method,
          cashSource: row.cashSource,
          branchId: row.branchId,
          branchName: row.branchId
            ? branchName.get(row.branchId) || null
            : null,
          inScope: row.inScope,
          skipReason: row.skipReason,
          entry: row.entryId ? entryById.get(row.entryId) || null : null,
        };
      }),
      total: count,
      totals: {
        approvedCount: approved._count._all,
        approvedAmount: num(approved._sum.amount) || 0,
        approvedCashAmount: num(approved._sum.cashAmount) || 0,
      },
      byPerson: byPerson
        .map((row) => ({
          requesterName: row.requesterName,
          count: row._count._all,
          amount: num(row._sum.amount) || 0,
          cashAmount: num(row._sum.cashAmount) || 0,
          lastRequestDate: row._max.occurredAt,
        }))
        .sort((a, b) => b.amount - a.amount),
      page,
      limit,
    };
  }

  /** Chi nhánh user được xem ở trang Tài chính nội bộ. */
  async financeViewBranches(user: FinanceActor) {
    return this.access.branchesFor(
      user,
      'internal_finance:view',
      INTERNAL_FINANCE_BRANCH_IDS,
    );
  }

  financeAccessSummary(user: FinanceActor) {
    return this.access.summary(user);
  }

  async assertSuperAdmin(user: FinanceActor) {
    if (!(await this.access.isSuperAdmin(user)))
      throw new ForbiddenException('Chỉ Super Admin được đồng bộ dữ liệu');
  }

  private warehouseExpenseInclude() {
    return {
      ...this.entryInclude(),
      creator: { select: { id: true, name: true } },
      managerReviewer: { select: { id: true, name: true } },
      accountantReviewer: { select: { id: true, name: true } },
      fundTransaction: { select: { id: true, code: true, status: true } },
      canceller: { select: { id: true, name: true } },
      _count: { select: { reviewNotes: true } },
      branch: { select: { id: true, name: true } },
      packingSlip: { select: { id: true, code: true } },
      weeklyBatch: {
        select: {
          id: true,
          code: true,
          status: true,
          approvalRequestId: true,
          approvalRequest: {
            select: {
              id: true,
              status: true,
              instanceCode: true,
              currentNode: true,
            },
          },
        },
      },
      cashFlow: { select: { id: true, code: true, status: true } },
    };
  }

  private warehouseInclude() {
    return {
      branch: { select: { id: true, name: true } },
      customer: { select: { id: true, code: true, name: true } },
      packingSlip: { select: { id: true, code: true } },
      cashFlow: { select: { id: true, code: true, status: true } },
      confirmer: { select: { id: true, name: true } },
      attachments: activeAttachments,
      invoiceLinks: activeInvoiceLinks({
        include: {
          invoice: {
            select: {
              id: true,
              code: true,
              customerId: true,
              debtAmount: true,
              grandTotal: true,
              customer: { select: { id: true, code: true, name: true } },
            },
          },
        },
      }),
    };
  }

  // ---- Lịch sử tài chính nội bộ (audit_logs, category internal_finance) ----

  /** Phần chung của dòng lịch sử một phiếu. */
  private entryAudit(
    entry: { id: number; code?: string | null; branchId?: number | null },
    actor: AuditActor,
  ) {
    return {
      entityType: FINANCE_AUDIT_ENTITY.ENTRY,
      entityId: entry.id,
      entityCode: entry.code ?? null,
      branchId: entry.branchId ?? null,
      actor,
    };
  }

  /** Vài dòng tóm tắt phiếu (số tiền, ngày, nội dung, trạng thái). */
  private entrySnapshot(entry: AuditEntryRow): FinanceAuditSnapshot {
    return {
      lines: [
        { label: 'Số tiền', value: formatMoney(entry.amount) },
        { label: 'Ngày', value: formatDate(entry.occurredAt) },
        ...(entry.description
          ? [{ label: 'Nội dung', value: String(entry.description) }]
          : []),
        ...(entry.status
          ? [{ label: 'Trạng thái', value: entryStatusLabel(entry.status) }]
          : []),
      ],
    };
  }

  private entryCreateLog(
    entry: AuditEntryRow | null | undefined,
    actor: AuditActor,
    metadata?: Record<string, unknown>,
  ): FinanceAuditEntry[] {
    if (!entry) return [];
    return [
      {
        action: 'FIN_ENTRY_CREATE',
        ...this.entryAudit(entry, actor),
        params: {
          kindLabel: entryKindLabel(entry.category),
          code: entry.code ?? `#${entry.id}`,
          amount:
            entry.amount === undefined || entry.amount === null
              ? null
              : Number(entry.amount),
        },
        snapshot: this.entrySnapshot(entry),
        metadata,
      },
    ];
  }

  /**
   * Dòng "Sửa phiếu": so sánh trước/sau theo whitelist + chứng từ / hóa đơn
   * thêm, gỡ. Không đổi gì thì không ghi ([]).
   */
  private entryUpdateLog(
    before: AuditEntryRow,
    after: AuditEntryRow | Record<string, unknown> | null | undefined,
    actor: AuditActor,
    extra: {
      files?: { added?: AuditFileRow[]; removed?: AuditFileRow[] } | null;
      links?: {
        added?: AuditLinkRow[];
        revived?: AuditLinkRow[];
        removed?: AuditLinkRow[];
      } | null;
      extraChanges?: FinanceAuditChange[];
      sourceSuffix?: string;
      metadata?: Record<string, unknown>;
    } = {},
  ): FinanceAuditEntry[] {
    const next = (after ?? {}) as Record<string, unknown>;
    const changes = [
      ...this.financeAudit.diff(
        FINANCE_AUDIT_ENTITY.ENTRY,
        before as Record<string, unknown>,
        next,
      ),
      ...(extra.extraChanges ?? []),
      ...this.fileChanges(extra.files ?? {}),
      ...this.invoiceLinkChanges(extra.links ?? {}),
    ];
    if (!changes.length) return [];
    const row = { ...before, ...next } as AuditEntryRow;
    return [
      {
        action: 'FIN_ENTRY_UPDATE',
        ...this.entryAudit(row, actor),
        params: {
          kindLabel: entryKindLabel(row.category),
          code: row.code ?? `#${row.id}`,
          sourceSuffix: extra.sourceSuffix ?? '',
        },
        changes,
        metadata: {
          ...(extra.metadata ?? {}),
          ...this.removedFilesMeta(extra.files?.removed),
        },
      },
    ];
  }

  /** Dòng "Hủy phiếu": trạng thái + lý do; `entry` là dòng trước khi hủy. */
  private entryCancelLog(
    entry: AuditEntryRow,
    actor: AuditActor,
    reason: string,
    metadata?: Record<string, unknown>,
  ): FinanceAuditEntry {
    return {
      action: 'FIN_ENTRY_CANCEL',
      ...this.entryAudit(entry, actor),
      params: {
        kindLabel: entryKindLabel(entry.category),
        code: entry.code ?? `#${entry.id}`,
        reasonSuffix: reasonSuffix(reason),
      },
      changes: this.financeAudit.diff(
        FINANCE_AUDIT_ENTITY.ENTRY,
        {
          status: entry.status ?? null,
          cancelReason: entry.cancelReason ?? null,
        },
        { status: INTERNAL_FINANCE_STATUS.CANCELLED, cancelReason: reason },
      ),
      snapshot: this.entrySnapshot(entry),
      metadata: { statusBefore: entry.status ?? null, ...(metadata ?? {}) },
    };
  }

  /** Dòng tick / bỏ tick kiểm tra (Quản lý kho / Kế toán kho). */
  private entryTickLog(
    entry: AuditEntryRow,
    actor: AuditActor,
    dto: CheckWarehouseExpenseDto,
    tick: { before: unknown; after: unknown },
    status: { before: string | null; after: string },
    metadata?: Record<string, unknown>,
  ): FinanceAuditEntry {
    const roleLabel = reviewRoleLabel(dto.role);
    const field =
      dto.role === 'manager' ? 'managerReviewedAt' : 'accountantReviewedAt';
    const changes: FinanceAuditChange[] = [];
    if (Boolean(tick.before) !== Boolean(tick.after))
      changes.push({
        field,
        label: `Tick ${roleLabel}`,
        from: formatBoolean(Boolean(tick.before)),
        to: formatBoolean(Boolean(tick.after)),
        type: 'field_changed',
        detail: { from: tick.before ?? null, to: tick.after ?? null },
      });
    changes.push(
      ...this.financeAudit.diff(
        FINANCE_AUDIT_ENTITY.ENTRY,
        { status: status.before },
        { status: status.after },
      ),
    );
    return {
      ...(dto.checked
        ? { action: 'FIN_ENTRY_CHECK' as const }
        : { action: 'FIN_ENTRY_UNCHECK' as const }),
      ...this.entryAudit(entry, actor),
      params: { roleLabel, code: entry.code ?? `#${entry.id}` },
      changes,
      metadata: { role: dto.role, ...(metadata ?? {}) },
    };
  }

  /** Chứng từ thêm / gỡ dạng item_added / item_removed. */
  private fileChanges(files: {
    added?: AuditFileRow[];
    removed?: AuditFileRow[];
  }): FinanceAuditChange[] {
    const name = (file: AuditFileRow) =>
      String(file.fileName || file.fileUrl || '');
    return [
      ...(files.removed ?? []).map(
        (file): FinanceAuditChange => ({
          field: 'attachments',
          label: 'Chứng từ',
          from: name(file),
          to: '—',
          type: 'item_removed',
          detail: fileRef(file),
        }),
      ),
      ...(files.added ?? []).map(
        (file): FinanceAuditChange => ({
          field: 'attachments',
          label: 'Chứng từ',
          from: '—',
          to: name(file),
          type: 'item_added',
          detail: fileRef(file),
        }),
      ),
    ];
  }

  /** metadata.removedAttachments: file đã gỡ (trang Lịch sử hiện tên + link). */
  private removedFilesMeta(removed?: AuditFileRow[] | null) {
    return removed?.length
      ? { removedAttachments: removed.map((file) => fileRef(file)) }
      : undefined;
  }

  /** Hóa đơn liên kết thêm / khôi phục / gỡ. */
  private invoiceLinkChanges(links: {
    added?: AuditLinkRow[];
    revived?: AuditLinkRow[];
    removed?: AuditLinkRow[];
  }): FinanceAuditChange[] {
    return [
      ...(links.removed ?? []).map(
        (link): FinanceAuditChange => ({
          field: 'invoiceLinks',
          label: 'Hóa đơn',
          from: `#${link.invoiceId}`,
          to: '—',
          type: 'item_removed',
          detail: { invoiceId: link.invoiceId },
        }),
      ),
      ...[...(links.added ?? []), ...(links.revived ?? [])].map(
        (link): FinanceAuditChange => ({
          field: 'invoiceLinks',
          label: 'Hóa đơn',
          from: '—',
          to: `#${link.invoiceId}`,
          type: 'item_added',
          detail: { invoiceId: link.invoiceId },
        }),
      ),
    ];
  }

  private snapshotOf(entry: {
    sourceSnapshot?: unknown;
  }): Record<string, unknown> {
    return entry.sourceSnapshot &&
      typeof entry.sourceSnapshot === 'object' &&
      !Array.isArray(entry.sourceSnapshot)
      ? (entry.sourceSnapshot as Record<string, unknown>)
      : {};
  }

  private entryInclude() {
    return {
      branch: { select: { id: true, name: true } },
      customer: { select: { id: true, code: true, name: true } },
      cashIssuer: { select: { id: true, name: true } },
      payer: { select: { id: true, name: true } },
      vehicle: { select: { id: true, label: true, plate: true } },
      attachments: activeAttachments,
      invoiceLinks: activeInvoiceLinks({
        include: { invoice: { select: { id: true, code: true } } },
      }),
      reviews: {
        orderBy: { createdAt: 'desc' as const },
        take: 10,
        include: { reviewer: { select: { id: true, name: true } } },
      },
    };
  }

  private toJson(
    value?: Record<string, unknown>,
  ): Prisma.InputJsonValue | undefined {
    return value
      ? (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue)
      : undefined;
  }

  private startOfDay(value: Date) {
    return new Date(
      Date.UTC(
        value.getUTCFullYear(),
        value.getUTCMonth(),
        value.getUTCDate(),
        0,
        0,
        0,
        0,
      ),
    );
  }

  private endOfDay(value: Date) {
    return new Date(
      Date.UTC(
        value.getUTCFullYear(),
        value.getUTCMonth(),
        value.getUTCDate(),
        23,
        59,
        59,
        999,
      ),
    );
  }

  private startOfDateString(value: string) {
    const [year, month, day] = value.slice(0, 10).split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
  }

  /** Đầu ngày kế tiếp theo giờ Việt Nam, khớp cách cắt ngày của batch tuần. */
  private nextFundDayStart(value: string) {
    return new Date(fundDayStart(value).getTime() + 86400000);
  }

  private nextDateStart(value: string) {
    const date = this.startOfDateString(value);
    date.setUTCDate(date.getUTCDate() + 1);
    return date;
  }

  private dateOnly(value: Date) {
    return value.toISOString().slice(0, 10);
  }

  private dateKey(value: Date) {
    return this.dateOnly(value).replace(/-/g, '');
  }

  private batchLink(batchId: number) {
    const base = (
      this.config.get<string>('FRONTEND_URL') || 'http://localhost:3050'
    ).replace(/\/$/, '');
    return `${base}/tai-chinh/approval-tuan?batchId=${batchId}`;
  }
}

/** Các trường của phiếu mà dòng lịch sử cần (dòng DB đầy đủ cũng hợp). */
type AuditEntryRow = {
  id: number;
  code?: string | null;
  branchId?: number | null;
  category?: string | null;
  status?: string | null;
  amount?: unknown;
  occurredAt?: unknown;
  description?: string | null;
  cancelReason?: string | null;
};

type AuditFileRow = {
  id?: number | null;
  kind?: string | null;
  fileUrl?: string | null;
  fileName?: string | null;
};

type AuditLinkRow = { invoiceId: number };

/** Tham chiếu gọn của một chứng từ cho changes / metadata lịch sử. */
function fileRef(file: AuditFileRow) {
  return {
    id: file.id ?? null,
    kind: file.kind ?? null,
    fileUrl: file.fileUrl ?? null,
    fileName: file.fileName ?? null,
  };
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Số lít = Số tiền / Đơn giá khi người nhập không ghi số lít (như công thức Lark). */
function fuelLiters(
  amount: number,
  unitPrice?: number | null,
  liters?: number | null,
): number | null {
  if (liters != null) return liters;
  if (!unitPrice || unitPrice <= 0) return null;
  return Math.round((amount / unitPrice) * 10000) / 10000;
}
