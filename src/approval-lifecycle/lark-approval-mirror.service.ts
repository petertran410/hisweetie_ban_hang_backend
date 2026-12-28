import { Inject, Injectable, Logger } from '@nestjs/common';
import * as lark from '@larksuiteoapi/node-sdk';
import { Prisma, type InternalFinanceEntry } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { LARK_CLIENT } from '../lark-sync/lark-client.provider';
import { InternalFundLedgerService } from '../internal-fund/internal-fund-ledger.service';
import { InternalFinanceCodeService } from '../internal-finance/internal-finance-code.service';
import {
  INTERNAL_FINANCE_CATEGORY,
  INTERNAL_FINANCE_EVIDENCE_STATUS,
  INTERNAL_FINANCE_STATUS,
  INTERNAL_FINANCE_SUBCATEGORY,
  LARK_APPROVAL_SOURCE_TYPE,
  WAREHOUSE_EXPENSE_ITEM,
} from '../internal-finance/internal-finance.constants';
import { VEHICLE_SERVICE } from '../vehicles/vehicles.constants';
import {
  larkFundCutoff,
  normalizeLabel,
  readPaymentVoucherDetails,
  readVehicleRepairVoucher,
  summarizeLarkInstance,
  type ApprovalFormItem,
  type LarkFormKind,
  type LarkInstanceSummary,
  type VehicleRepairVoucher,
} from './approval-lifecycle.constants';
import {
  FINANCE_AUDIT_ENTITY,
  FinanceAuditService,
  auditActor,
  branchLabel,
  entryKindLabel,
  formatDate,
  formatMoney,
  reasonSuffix,
  type AuditActor,
} from '../finance-audit';

/** Lý do Đã chi / Đã thu của phiếu sinh từ đơn Lark đã duyệt. */
export const LARK_APPROVED_REASON = 'Đã duyệt trên Lark Approval';
export const LARK_REVOKED_REASON = 'Đơn bị thu hồi trên Lark Approval';

export const LARK_DELETED_REASON = 'Đơn bị xóa trên Lark Approval';

const closedReason = (status: string) =>
  status === 'DELETED' ? LARK_DELETED_REASON : LARK_REVOKED_REASON;

const CLOSED_STATUSES = ['REVERTED', 'REJECTED', 'CANCELED', 'DELETED'];

const DAY = 86400000;

export interface LarkMirrorResult {
  summary: LarkInstanceSummary;
  suspectDuplicateOfId: number | null;
}

/**
 * Lưu bản sao đơn Lark do nhân viên tạo, và tạo / hủy dòng thu chi ở Tài
 * chính nội bộ khi đơn tiền mặt Kho HN / Kho SG được duyệt hoặc thu hồi (không
 * vào Phiếu chi kho). Không gọi lại webhook hay tự đổi trạng thái đơn.
 */
@Injectable()
export class LarkApprovalMirrorService {
  private readonly logger = new Logger(LarkApprovalMirrorService.name);
  /** Tên người / phòng ban trong danh bạ Lark, nhớ trong phiên chạy. */
  private readonly contactNames = new Map<string, Promise<string | null>>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(LARK_CLIENT) private readonly larkClient: lark.Client,
    private readonly fundLedger: InternalFundLedgerService,
    private readonly codeService: InternalFinanceCodeService,
    private readonly financeAudit: FinanceAuditService,
  ) {}

  /** Mã đơn của một form trong khoảng thời gian (theo ngày tạo đơn). */
  async listInstanceCodes(approvalCode: string, from: Date, to: Date) {
    const codes: string[] = [];
    // Lark giới hạn khoảng thời gian mỗi lần gọi: chia cửa sổ 30 ngày.
    for (let start = from.getTime(); start < to.getTime(); start += 30 * DAY) {
      const end = Math.min(start + 30 * DAY, to.getTime());
      let pageToken: string | undefined;
      do {
        // SDK không có hàm cho API này: gọi thẳng GET /approval/v4/instances.
        // Lark thỉnh thoảng trả 503 / giới hạn tần suất: thử lại, chờ lâu dần.
        const token = pageToken;
        const response: any = await retryLark(async () => {
          const result: any = await this.larkClient.request({
            method: 'GET',
            url: '/open-apis/approval/v4/instances',
            params: {
              approval_code: approvalCode,
              start_time: String(start),
              end_time: String(end),
              page_size: 100,
              ...(token ? { page_token: token } : {}),
            },
          });
          if (result?.code && result.code !== 0)
            throw Object.assign(
              new Error(result.msg || `Lark Approval error ${result.code}`),
              { response: { data: { code: result.code } } },
            );
          return result;
        });
        codes.push(...(response?.data?.instance_code_list || []));
        pageToken = response?.data?.has_more
          ? response.data.page_token
          : undefined;
        await new Promise((resolve) => setTimeout(resolve, 400));
      } while (pageToken);
    }
    return [...new Set(codes)];
  }

  /** Đọc đơn và tìm phiếu POS có thể trùng; không ghi gì. */
  async inspect(kind: LarkFormKind, detail: any): Promise<LarkMirrorResult> {
    const form = parseForm(detail?.form);
    const fallback = larkTime(detail?.end_time) || larkTime(detail?.start_time);
    const summary = summarizeLarkInstance(kind, form, fallback);
    const suspectDuplicateOfId =
      summary.inScope && summary.direction === 'EXPENSE'
        ? await this.findSuspectDuplicate(summary)
        : null;
    return { summary, suspectDuplicateOfId };
  }

  async save(input: {
    instanceCode: string;
    approvalCode: string;
    kind: LarkFormKind;
    detail: any;
    approvalRequestId?: number | null;
    inspected?: LarkMirrorResult;
  }) {
    const { summary, suspectDuplicateOfId } =
      input.inspected || (await this.inspect(input.kind, input.detail));
    const raw = input.detail || {};
    const requester = raw.open_id
      ? await this.prisma.user.findFirst({
          where: { larkUserId: String(raw.open_id) },
          select: { id: true, name: true },
        })
      : null;
    // Tạm ứng lương: người ứng có thể chưa có tài khoản POS; tên và phòng ban
    // lấy từ danh bạ Lark, lưu kèm bản sao để trang Tạm ứng lương hiện.
    const salaryAdvance = input.kind === 'TAM_UNG_LUONG';
    const requesterName =
      requester?.name ??
      (salaryAdvance ? await this.larkUserName(raw.open_id) : null);
    const departmentName = salaryAdvance
      ? await this.larkDepartmentName(raw.department_id)
      : null;
    const detail = salaryAdvance
      ? { ...raw, posInfo: { requesterName, departmentName } }
      : raw;
    const data = {
      approvalCode: input.approvalCode,
      formKind: input.kind,
      status: String(detail.status || 'PENDING').toUpperCase(),
      serialNumber: detail.serial_number ? String(detail.serial_number) : null,
      requesterId: requester?.id ?? null,
      requesterName: requesterName ?? null,
      submittedAt: larkTime(detail.start_time),
      completedAt: larkTime(detail.end_time),
      amount: summary.amount,
      cashAmount: summary.cashAmount,
      method: summary.method,
      cashSource: summary.cashSource,
      description:
        salaryAdvance && requesterName
          ? `Tạm ứng lương - ${requesterName}`
          : summary.description,
      occurredAt: summary.occurredAt,
      branchId: summary.branchId,
      direction: summary.direction,
      inScope: summary.inScope,
      skipReason: summary.skipReason,
      suspectDuplicateOfId,
      detailSnapshot: detail as Prisma.InputJsonValue,
      syncedAt: new Date(),
      ...(input.approvalRequestId !== undefined
        ? { approvalRequestId: input.approvalRequestId }
        : {}),
    };
    return this.prisma.larkApprovalInstance.upsert({
      where: { instanceCode: input.instanceCode },
      create: { instanceCode: input.instanceCode, ...data },
      update: data,
    });
  }

  /** Tên một người trong danh bạ Lark (null nếu không đọc được). */
  larkUserName(openId: unknown) {
    return this.contactName(
      `user:${openId}`,
      async () => {
        const res: any = await this.larkClient.request({
          method: 'GET',
          url: `/open-apis/contact/v3/users/${openId}`,
          params: { user_id_type: 'open_id' },
        });
        return res?.data?.user?.name || null;
      },
      Boolean(openId),
    );
  }

  /** Tên phòng ban trong danh bạ Lark theo department_id của đơn. */
  larkDepartmentName(departmentId: unknown) {
    return this.contactName(
      `dept:${departmentId}`,
      async () => {
        const res: any = await this.larkClient.request({
          method: 'GET',
          url: `/open-apis/contact/v3/departments/${departmentId}`,
          params: { department_id_type: 'department_id' },
        });
        return res?.data?.department?.name || null;
      },
      Boolean(departmentId) && departmentId !== '0',
    );
  }

  private contactName(
    key: string,
    load: () => Promise<string | null>,
    enabled: boolean,
  ) {
    if (!enabled) return Promise.resolve(null);
    if (!this.contactNames.has(key))
      this.contactNames.set(
        key,
        retryLark(load, 3).catch((error: any) => {
          this.logger.warn(
            `Không đọc được danh bạ Lark ${key}: ${error?.message}`,
          );
          return null;
        }),
      );
    return this.contactNames.get(key)!;
  }

  /**
   * Sổ quỹ Lark Base (chép vào Quỹ nội bộ) đã có khoản này chưa: cùng kho, cùng
   * chiều thu / chi, cùng số tiền, lệch tối đa ~1 ngày.
   */
  async hasLedgerTwin(
    db: Prisma.TransactionClient | PrismaService,
    input: {
      branchId: number;
      receipt: boolean;
      amount: number;
      at: Date;
    },
  ) {
    const span = 36 * 3600000;
    const twin = await db.internalFundTransaction.findFirst({
      where: {
        branchId: input.branchId,
        sourceType: 'LEDGER_HISTORY',
        status: 'POSTED',
        transactionType: input.receipt ? 'RECEIPT' : 'EXPENSE',
        amount: input.amount,
        occurredAt: {
          gte: new Date(input.at.getTime() - span),
          lte: new Date(input.at.getTime() + span),
        },
      },
      select: { id: true },
    });
    return Boolean(twin);
  }

  linkRequest(instanceCode: string, approvalRequestId: number) {
    return this.prisma.larkApprovalInstance.update({
      where: { instanceCode },
      data: { approvalRequestId },
    });
  }

  /** Đơn đã có kết quả (không còn chờ duyệt) trong danh sách mã. */
  async settledCodes(instanceCodes: string[]) {
    const rows = await this.prisma.larkApprovalInstance.findMany({
      where: {
        instanceCode: { in: instanceCodes },
        status: { not: 'PENDING' },
      },
      select: { instanceCode: true },
    });
    return new Set(rows.map((row) => row.instanceCode));
  }

  /**
   * Đơn POS đang ghi "Đã duyệt", duyệt từ `since`: để hỏi lại Lark xem còn
   * không. Kèm đơn đã biết bị xóa, để làm nốt nếu lần trước hủy phiếu bị lỗi.
   */
  approvedSince(since: Date) {
    return this.prisma.larkApprovalInstance.findMany({
      where: {
        status: { in: ['APPROVED', 'DELETED'] },
        completedAt: { gte: since },
      },
      orderBy: { completedAt: 'desc' },
      select: {
        instanceCode: true,
        approvalCode: true,
        status: true,
        approvalRequestId: true,
      },
    });
  }

  /**
   * Đơn tiền mặt Kho HN / Kho SG đã duyệt thành một dòng Đã chi / Đã thu ở Tài
   * chính nội bộ (gắn với dòng quỹ đã ghi, không ghi quỹ lần nữa); đơn bị thu
   * hồi thì hủy dòng đó.
   *
   * `actor`: ai đưa kết quả Lark về (webhook, cron, script) để ghi lịch sử;
   * mặc định hệ thống Lark Approval, ghi thay người đề xuất.
   */
  async ensureEntry(approvalRequestId: number, actor?: AuditActor) {
    const request = await this.prisma.approvalRequest.findUnique({
      where: { id: approvalRequestId },
    });
    if (!request?.instanceCode || !request.clientUuid.startsWith('LARK:'))
      return null;
    const mirror = await this.prisma.larkApprovalInstance.findUnique({
      where: { instanceCode: request.instanceCode },
    });
    if (!mirror) return null;
    if (mirror.approvalRequestId !== request.id)
      await this.prisma.larkApprovalInstance.update({
        where: { id: mirror.id },
        data: { approvalRequestId: request.id },
      });
    // Chuyển tiền giữa hai quỹ không có phiếu: thu hồi / xóa thì hoàn cả hai quỹ.
    if (
      request.sourceType === 'INTERNAL_FUND_TRANSFER' &&
      request.sourceId &&
      ['REVERTED', 'DELETED'].includes(request.status)
    ) {
      const transferId = request.sourceId;
      const base = actor ?? auditActor.system('LARK', 'lark-approval');
      await this.prisma.$transaction((tx) =>
        this.fundLedger.cancelPostedTransfer(
          tx,
          transferId,
          request.createdById,
          closedReason(request.status),
          {
            ...base,
            onBehalfOfUserId:
              mirror.requesterId ?? base.onBehalfOfUserId ?? null,
          },
        ),
      );
      return null;
    }
    if (!mirror.inScope || !mirror.branchId || !mirror.direction) return null;
    const amount = mirror.cashAmount ?? mirror.amount;
    if (!amount) return null;
    const branchId = mirror.branchId;
    const sourceKey = `${LARK_APPROVAL_SOURCE_TYPE}:${request.instanceCode}`;
    const base = actor ?? auditActor.system('LARK', 'lark-approval');
    // Đơn tạo trên Lark: người được ghi thay là người tạo đơn trên bản sao
    // (chưa gắn tài khoản POS thì null), không phải createdById dự phòng (user 1).
    const by: AuditActor = {
      ...base,
      onBehalfOfUserId: mirror.requesterId ?? base.onBehalfOfUserId ?? null,
    };
    const auditMeta = {
      approvalRequestId: request.id,
      instanceCode: request.instanceCode,
      approvalStatus: request.status,
      formKind: mirror.formKind,
    };

    const form = voucherForm(request.formSnapshot, mirror.detailSnapshot);
    // Sửa chữa xe: phiếu nằm ở kho của xe, tiền vẫn trừ ở quỹ đã chọn.
    const repair =
      mirror.formKind === 'PHIEU_CHI'
        ? readVehicleRepairVoucher(
            latestForm(request.formSnapshot, mirror.detailSnapshot),
          )
        : null;

    return this.prisma.$transaction(async (tx) => {
      await this.fundLedger.lock(tx, [
        ...new Set([branchId, repair?.branchId ?? branchId]),
      ]);
      const existing = await tx.internalFinanceEntry.findUnique({
        where: { sourceKey },
      });

      if (CLOSED_STATUSES.includes(request.status)) {
        // PHIẾU CHI / PHIẾU CHI KHO đã hủy dòng quỹ khi thu hồi; PHIẾU THU thì chưa.
        const fundKey = fundSourceKey(request.sourceType, request.id);
        const fundRow =
          ['REVERTED', 'DELETED'].includes(request.status) && fundKey
            ? await tx.internalFundTransaction.findUnique({
                where: { sourceKey: fundKey },
              })
            : null;
        if (fundRow?.status === 'POSTED')
          await this.fundLedger.releaseCancelled(
            tx,
            fundRow,
            request.createdById,
            closedReason(request.status),
            by,
          );
        return this.cancelEntry(tx, existing, request.createdById, by, {
          ...auditMeta,
          approvalStatus: request.status,
          fundTransactionId: fundRow?.id ?? null,
        });
      }
      if (request.status !== 'APPROVED') return existing;

      const fundKey = fundSourceKey(request.sourceType, request.id);
      const found = fundKey
        ? await tx.internalFundTransaction.findUnique({
            where: { sourceKey: fundKey },
          })
        : null;
      // Chỉ dòng quỹ còn hiệu lực; dòng đã hủy tay coi như không có.
      const fundRow = found?.status === 'POSTED' ? found : null;
      const completedAt =
        request.completedAt || mirror.completedAt || new Date();
      // Sổ quỹ Lark đã ghi khoản này: trước ngày dùng POS của chi nhánh, hoặc có
      // dòng sổ trùng.
      const ledgerOnLark =
        !fundRow &&
        (completedAt.getTime() <
          larkFundCutoff(branchId, request.sourceType).getTime() ||
          (await this.hasLedgerTwin(tx, {
            branchId,
            receipt: mirror.direction === 'RECEIPT',
            amount: Number(amount),
            // PHIẾU CHI dò theo ngày duyệt, giống lúc quyết định ghi quỹ.
            at:
              mirror.formKind === 'PHIEU_CHI'
                ? completedAt
                : mirror.occurredAt || completedAt,
          })));
      // Đơn từ mốc trở đi mà quỹ không có tiền ra / vào: không tạo dòng "Đã chi".
      if (!existing && !fundRow && !ledgerOnLark) return null;
      let entry = existing;
      if (!entry) {
        const direction = mirror.direction!;
        const isReceipt = direction === 'RECEIPT';
        const salaryAdvance = mirror.formKind === 'TAM_UNG_LUONG';
        const care = repair
          ? await this.vehicleCareData(tx, repair, mirror)
          : null;
        const entryBranchId = care?.data.branchId ?? branchId;
        // Phiếu xe ghi tổng tiền của đơn; quỹ chỉ trừ phần tiền mặt.
        const entryAmount = care ? (mirror.amount ?? amount) : amount;
        const category = care
          ? care.data.category
          : salaryAdvance
            ? INTERNAL_FINANCE_CATEGORY.SALARY_ADVANCE
            : isReceipt
              ? INTERNAL_FINANCE_CATEGORY.CASH_FUND_RECEIPT
              : INTERNAL_FINANCE_CATEGORY.CASH_FUND_EXPENSE;
        const posInfo = (
          mirror.detailSnapshot as {
            posInfo?: {
              requesterName?: string | null;
              departmentName?: string | null;
            };
          } | null
        )?.posInfo;
        const occurredAt = mirror.occurredAt || completedAt;
        const ledgerRecorded = ledgerOnLark;
        const code = await this.codeService.nextCode(tx, {
          direction,
          category,
          branchId: entryBranchId,
          occurredAt,
        });
        // PHIẾU CHI: giữ khoản mục, phòng ban, phương thức, tổng tiền / tiền
        // mặt / chuyển khoản để hiện trên phiếu (không lưu mã Lark).
        const details =
          mirror.formKind === 'PHIEU_CHI'
            ? readPaymentVoucherDetails(form)
            : null;
        entry = await tx.internalFinanceEntry.create({
          data: {
            code,
            direction,
            category,
            ...(salaryAdvance
              ? { subCategory: INTERNAL_FINANCE_SUBCATEGORY.SALARY_ADVANCE }
              : {}),
            branchId: entryBranchId,
            amount: entryAmount,
            occurredAt,
            sourceType: LARK_APPROVAL_SOURCE_TYPE,
            sourceId: String(request.id),
            sourceKey,
            sourceSnapshot: {
              formKind: mirror.formKind,
              approvalRequestId: request.id,
              ...(mirror.cashSource ? { cashSource: mirror.cashSource } : {}),
              ...(details ? compactDetails(details) : {}),
              ...(salaryAdvance
                ? compactDetails({
                    method: mirror.method,
                    recipientName: posInfo?.requesterName,
                    department: posInfo?.departmentName,
                  })
                : {}),
              ...(care?.snapshot ?? {}),
              ...(ledgerRecorded ? { larkLedgerRecorded: true } : {}),
            },
            expenseItem: details?.expenseItem ?? undefined,
            description: mirror.description,
            ...(care?.data ?? {}),
            evidenceStatus: INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE,
            requiresEvidence: false,
            status: INTERNAL_FINANCE_STATUS.POSTED,
            cashIssued: true,
            cashIssuedAt: completedAt,
            cashIssuedBy: request.createdById,
            cashIssuedReason: LARK_APPROVED_REASON,
            posManagedAt: new Date(),
            // Tạm ứng lương: người đề xuất là người nhận tiền, không phải người chi.
            payerId: isReceipt || salaryAdvance ? null : mirror.requesterId,
            createdBy: request.createdById,
          },
        });
        await this.financeAudit.write(tx, {
          action: 'FIN_ENTRY_CREATE',
          entityType: FINANCE_AUDIT_ENTITY.ENTRY,
          entityId: entry.id,
          entityCode: entry.code,
          branchId: entryBranchId,
          actor: by,
          params: {
            kindLabel: entryKindLabel(category),
            code: entry.code,
            amount: Number(entryAmount),
          },
          snapshot: { lines: entryAuditLines(entry) },
          metadata: {
            ...auditMeta,
            fundTransactionId: fundRow?.id ?? null,
            larkLedgerRecorded: ledgerRecorded,
          },
        });
      }
      if (fundRow && !fundRow.entryId)
        await tx.internalFundTransaction.update({
          where: { id: fundRow.id },
          data: { entryId: entry.id },
        });
      if (mirror.entryId !== entry.id)
        await tx.larkApprovalInstance.update({
          where: { id: mirror.id },
          data: { entryId: entry.id },
        });
      return entry;
    });
  }

  /** Hủy phiếu của đơn Lark bị thu hồi / từ chối và ghi lịch sử. */
  private async cancelEntry(
    tx: Prisma.TransactionClient,
    existing: InternalFinanceEntry | null,
    userId: number,
    by: AuditActor,
    metadata: Record<string, unknown> & { approvalStatus: string },
  ) {
    const reason = closedReason(metadata.approvalStatus);
    if (!existing || existing.status === INTERNAL_FINANCE_STATUS.CANCELLED)
      return existing;
    // Chụp dòng trước khi hủy để ghi lịch sử.
    const before = { ...existing };
    const cancelled = await tx.internalFinanceEntry.update({
      where: { id: existing.id },
      data: {
        status: INTERNAL_FINANCE_STATUS.CANCELLED,
        cancelReason: reason,
        cancelledAt: new Date(),
        cancelledBy: userId,
        cashIssued: false,
      },
    });
    const issuedLabel = before.direction === 'RECEIPT' ? 'Đã thu' : 'Đã chi';
    await this.financeAudit.write(tx, {
      action: 'FIN_ENTRY_CANCEL',
      entityType: FINANCE_AUDIT_ENTITY.ENTRY,
      entityId: before.id,
      entityCode: before.code,
      branchId: before.branchId,
      actor: by,
      params: {
        kindLabel: entryKindLabel(before.category),
        code: before.code,
        reasonSuffix: reasonSuffix(reason),
      },
      changes: [
        ...this.financeAudit.diff(
          FINANCE_AUDIT_ENTITY.ENTRY,
          before,
          { ...before, ...cancelled },
          ['status', 'cancelReason'],
        ),
        ...(before.cashIssued
          ? [
              {
                field: 'cashIssued',
                label: issuedLabel,
                from: 'Có',
                to: 'Không',
                type: 'field_changed' as const,
                detail: { from: true, to: false },
              },
            ]
          : []),
      ],
      snapshot: {
        lines: entryAuditLines(before),
        cashIssuedAt: before.cashIssuedAt,
        cashIssuedBy: before.cashIssuedBy,
        cashIssuedReason: before.cashIssuedReason,
      },
      metadata: {
        ...metadata,
        statusBefore: before.status,
      },
    });
    return cancelled;
  }

  /**
   * Đơn PHIẾU CHI sửa chữa xe không dùng tiền mặt quỹ (chuyển khoản): duyệt thì
   * thành phiếu Chăm sóc xe, không ghi quỹ; thu hồi thì hủy phiếu. `eventStatus`
   * là trạng thái webhook báo: chi tiết đơn Lark không ghi "đã thu hồi" ở status.
   */
  async ensureVehicleCareEntry(
    instanceCode: string,
    actor?: AuditActor,
    eventStatus?: string | null,
  ) {
    const mirror = await this.prisma.larkApprovalInstance.findUnique({
      where: { instanceCode },
    });
    if (!mirror || mirror.formKind !== 'PHIEU_CHI' || mirror.inScope)
      return null;
    const detail = mirror.detailSnapshot as {
      form?: unknown;
      reverted?: boolean;
    } | null;
    const status =
      eventStatus === 'DELETED' || mirror.status === 'DELETED'
        ? 'DELETED'
        : eventStatus === 'REVERTED' || detail?.reverted === true
          ? 'REVERTED'
          : mirror.status;
    const closed = CLOSED_STATUSES.includes(status);
    if (!closed && status !== 'APPROVED') return null;
    const form = parseForm(detail?.form);
    const repair = readVehicleRepairVoucher(form);
    const amount = mirror.amount;
    const base = actor ?? auditActor.system('LARK', 'lark-approval');
    const by: AuditActor = {
      ...base,
      onBehalfOfUserId: mirror.requesterId ?? base.onBehalfOfUserId ?? null,
    };
    const userId = mirror.requesterId ?? 1;
    const auditMeta = {
      instanceCode,
      approvalStatus: status,
      formKind: mirror.formKind,
      fundTransactionId: null,
    };
    const sourceKey = `${LARK_APPROVAL_SOURCE_TYPE}:${instanceCode}`;

    if (closed)
      return this.prisma.$transaction(async (tx) =>
        this.cancelEntry(
          tx,
          await tx.internalFinanceEntry.findUnique({ where: { sourceKey } }),
          userId,
          by,
          auditMeta,
        ),
      );
    if (!repair || !amount) return null;

    return this.prisma.$transaction(async (tx) => {
      await this.fundLedger.lock(tx, [repair.branchId]);
      const existing = await tx.internalFinanceEntry.findUnique({
        where: { sourceKey },
      });
      // Phiếu đã hủy vì thu hồi thì không tạo lại.
      if (existing) return existing;
      const completedAt = mirror.completedAt || new Date();
      const occurredAt = mirror.occurredAt || completedAt;
      const category = INTERNAL_FINANCE_CATEGORY.VEHICLE_CARE;
      const care = await this.vehicleCareData(tx, repair, mirror);
      const code = await this.codeService.nextCode(tx, {
        direction: 'EXPENSE',
        category,
        branchId: repair.branchId,
        occurredAt,
      });
      const entry = await tx.internalFinanceEntry.create({
        data: {
          code,
          direction: 'EXPENSE',
          amount,
          occurredAt,
          sourceType: LARK_APPROVAL_SOURCE_TYPE,
          sourceId: String(mirror.id),
          sourceKey,
          ...care.data,
          sourceSnapshot: {
            formKind: mirror.formKind,
            ...compactDetails(readPaymentVoucherDetails(form)),
            ...care.snapshot,
          },
          evidenceStatus: INTERNAL_FINANCE_EVIDENCE_STATUS.COMPLETE,
          requiresEvidence: false,
          status: INTERNAL_FINANCE_STATUS.POSTED,
          cashIssued: true,
          cashIssuedAt: completedAt,
          cashIssuedBy: userId,
          cashIssuedReason: LARK_APPROVED_REASON,
          posManagedAt: new Date(),
          payerId: mirror.requesterId,
          createdBy: userId,
        },
      });
      await this.financeAudit.write(tx, {
        action: 'FIN_ENTRY_CREATE',
        entityType: FINANCE_AUDIT_ENTITY.ENTRY,
        entityId: entry.id,
        entityCode: entry.code,
        branchId: repair.branchId,
        actor: by,
        params: {
          kindLabel: entryKindLabel(category),
          code: entry.code,
          amount: Number(amount),
        },
        snapshot: { lines: entryAuditLines(entry) },
        metadata: auditMeta,
      });
      await tx.larkApprovalInstance.update({
        where: { id: mirror.id },
        data: { entryId: entry.id },
      });
      return entry;
    });
  }

  /** Các cột phiếu Chăm sóc xe (dịch vụ Sửa chữa) đọc từ đơn PHIẾU CHI. */
  private async vehicleCareData(
    tx: Prisma.TransactionClient,
    repair: VehicleRepairVoucher,
    mirror: { instanceCode: string; description: string | null },
  ) {
    const vehicles = await tx.vehicle.findMany({
      where: { branchId: repair.branchId },
      select: { id: true, label: true, plate: true },
      orderBy: [{ isActive: 'desc' }, { id: 'asc' }],
    });
    // Form ghi tên xe giống POS; tên đổi thì còn nhận ra qua biển số.
    const wanted = normalizeLabel(repair.vehicleLabel);
    const vehicle =
      vehicles.find((row) => normalizeLabel(row.label) === wanted) ||
      vehicles.find((row) => {
        const plate = normalizeLabel(row.plate);
        return plate && (wanted === plate || wanted.startsWith(`${plate} `));
      });
    if (!vehicle)
      this.logger.warn(
        `Đơn Lark ${mirror.instanceCode}: xe "${repair.vehicleLabel}" không có trong danh sách xe POS`,
      );
    const label = vehicle?.label ?? repair.vehicleLabel;
    const service = VEHICLE_SERVICE.REPAIR;
    return {
      data: {
        category: INTERNAL_FINANCE_CATEGORY.VEHICLE_CARE,
        subCategory: INTERNAL_FINANCE_SUBCATEGORY.VEHICLE_CARE,
        branchId: repair.branchId,
        description: `${service} - ${label}`,
        expenseItem: WAREHOUSE_EXPENSE_ITEM.VEHICLE_CARE,
        vehicleId: vehicle?.id ?? null,
        vehicleName: label,
        vehicleServiceType: service,
        vehicleServiceTypes: [service],
        vehicleOdo: repair.odo,
        note:
          [
            mirror.description,
            vehicle ? null : 'Xe trên đơn Lark không có trong danh sách xe POS',
          ]
            .filter(Boolean)
            .join(' | ') || null,
      },
      snapshot: {
        vehicle: label,
        serviceType: service,
        ...(repair.odo ? { odo: repair.odo } : {}),
      },
    };
  }

  /** Phiếu chi POS khác nguồn Lark, cùng quỹ, cùng số tiền, lệch tối đa 2 ngày. */
  private async findSuspectDuplicate(summary: LarkInstanceSummary) {
    const amount = summary.cashAmount ?? summary.amount;
    if (!summary.branchId || !amount || !summary.occurredAt) return null;
    const at = summary.occurredAt.getTime();
    const match = await this.prisma.internalFinanceEntry.findFirst({
      where: {
        branchId: summary.branchId,
        direction: 'EXPENSE',
        amount,
        status: { not: INTERNAL_FINANCE_STATUS.CANCELLED },
        sourceType: { not: LARK_APPROVAL_SOURCE_TYPE },
        occurredAt: { gte: new Date(at - 2 * DAY), lt: new Date(at + 3 * DAY) },
      },
      orderBy: { occurredAt: 'asc' },
      select: { id: true },
    });
    return match?.id ?? null;
  }
}

/** Lark báo gọi quá nhanh (mã 99991400, HTTP 400/429). */
function isRateLimited(error: unknown) {
  const err = error as {
    response?: { status?: number; data?: { code?: number } };
    message?: string;
  };
  return (
    err?.response?.data?.code === 99991400 ||
    err?.response?.status === 429 ||
    /frequency limit/i.test(err?.message || '')
  );
}

/**
 * Gọi lại API Lark khi lỗi tạm thời: 503 thì chờ ngắn, gọi quá nhanh
 * (99991400) thì chờ lâu dần tới khi Lark mở lại hạn mức.
 */
export async function retryLark<T>(
  run: () => Promise<T>,
  attempts = 8,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= attempts) throw error;
      const wait = isRateLimited(error) ? 5000 * attempt : 1500 * attempt;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/** Form của đơn: bản POS lưu lúc nhận, không có thì lấy từ bản sao chi tiết. */
function voucherForm(formSnapshot: unknown, detailSnapshot: unknown) {
  const own = parseForm((formSnapshot as { form?: unknown } | null)?.form);
  if (own.length) return own;
  return parseForm((detailSnapshot as { form?: unknown } | null)?.form);
}

/** Form bản Lark mới nhất (người duyệt có thể sửa ô), không có thì bản lúc nhận. */
function latestForm(formSnapshot: unknown, detailSnapshot: unknown) {
  const latest = parseForm((detailSnapshot as { form?: unknown } | null)?.form);
  if (latest.length) return latest;
  return parseForm((formSnapshot as { form?: unknown } | null)?.form);
}

/** Tóm tắt phiếu cho lịch sử (loại, quỹ, số tiền, ngày, nội dung). */
function entryAuditLines(entry: {
  category: string;
  branchId: number;
  amount: unknown;
  occurredAt: Date;
  description?: string | null;
}) {
  return [
    { label: 'Loại phiếu', value: entryKindLabel(entry.category) },
    { label: 'Quỹ', value: branchLabel(entry.branchId) },
    { label: 'Số tiền', value: formatMoney(entry.amount) },
    { label: 'Ngày', value: formatDate(entry.occurredAt) },
    { label: 'Nội dung', value: entry.description || '—' },
  ];
}

/** Bỏ ô trống để snapshot gọn. */
function compactDetails(details: object) {
  return Object.fromEntries(
    Object.entries(details).filter(
      ([, value]) => value !== null && value !== undefined && value !== '',
    ),
  );
}

/** Dòng quỹ mà đơn Lark đã ghi, theo loại đơn. */
export function fundSourceKey(sourceType: string | null, requestId: number) {
  if (sourceType === 'LARK_PAYMENT_VOUCHER')
    return `PAYMENT_VOUCHER:${requestId}`;
  if (sourceType === 'LARK_SALARY_ADVANCE')
    return `SALARY_ADVANCE:${requestId}`;
  if (sourceType === 'INTERNAL_FUND_RECEIPT') return `RECEIPT:${requestId}`;
  return null;
}

export function parseForm(raw: unknown): ApprovalFormItem[] {
  if (Array.isArray(raw)) return raw as ApprovalFormItem[];
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Lark trả thời gian dạng chuỗi mili giây. */
export function larkTime(value: unknown): Date | null {
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms);
}
