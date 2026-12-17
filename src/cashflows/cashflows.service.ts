import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { roundMoney } from '../common/money.util';
import { searchCustomersAndSavedNames } from '../common/customer-search.util';
import {
  CreateCashFlowDto,
  UpdateCashFlowDto,
  CashFlowQueryDto,
  CreatePaymentDto,
  CreateCustomerPaymentDto,
  CreateSupplierPaymentDto,
} from './dto';
import {
  getCategoryFromActionCode,
  getSeverityFromActionCode,
  renderAuditMessage,
} from '../audit-logs/audit-templates';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { buildChanges } from '../audit-logs/audit-diff.utils';
import { recalcCustomerDebt as recalcCustomerDebtUtil } from 'src/common/customer-debt.util';
import { recalcInvoicePaidTotals } from 'src/common/invoice-paid-totals.util';
import { findInvoiceMirrorsOfOrderPayments } from 'src/orders/order-payment-mirror.util';
import {
  INVOICE_STATUS,
  getStatusLabel,
} from '../invoices/dto/invoice-status.constants';
import { recalcSupplierDebt as recalcSupplierDebtUtil } from 'src/common/supplier-debt.util';
import { SUPPLIER_DEBT_PO_WHERE } from 'src/common/supplier-debt.util';
import { Response } from 'express';
import * as ExcelJS from 'exceljs';
import { PayablesService } from '../manufacturers/payables.service';
import {
  firstFreeCashFlowCode,
  latestCashFlowCodeNumber,
  lockCashFlowCodes,
  lockSupplierPaymentCodes,
  maxCashFlowCodeNumber,
} from './cash-flow-code.util';
import { CODE_LOCK_TX_OPTIONS } from '../common/document-code-lock.util';

const CASH_FLOW_LIST_SELECT = {
  id: true,
  code: true,
  branchId: true,
  cashFlowGroupId: true,
  isReceipt: true,
  amount: true,
  currency: true,
  exchangeRate: true,
  foreignAmount: true,
  transDate: true,
  method: true,
  accountId: true,
  partnerType: true,
  partnerId: true,
  partnerName: true,
  contactNumber: true,
  address: true,
  wardName: true,
  description: true,
  sepayReferenceCode: true,
  status: true,
  statusValue: true,
  usedForFinancialReporting: true,
  createdBy: true,
  collectorUserId: true,
  createdAt: true,
  updatedAt: true,
  branch: { select: { id: true, name: true } },
  cashFlowGroup: { select: { id: true, name: true } },
  account: {
    select: { id: true, bankName: true, accountNumber: true },
  },
  creator: { select: { id: true, name: true } },
  collector: { select: { id: true, name: true } },
  collectionBranch: { select: { id: true, name: true } },
  approvalRequest: {
    select: {
      id: true,
      kind: true,
      approvalCode: true,
      instanceCode: true,
      clientUuid: true,
      status: true,
      currentNode: true,
    },
  },
} as const;

/** Loại chứng từ liên quan — trùng tên `CodeEntity` của CodeLink ở frontend. */
export type CashFlowRelatedEntity =
  | 'invoice'
  | 'order'
  | 'production'
  | 'purchase-order'
  | 'order-supplier';

export interface CashFlowRelatedCode {
  entity: CashFlowRelatedEntity;
  code: string;
}

/** Trường xuất hóa đơn của khách / NCC (cột "Thông tin xuất hóa đơn"). */
const CUSTOMER_INVOICE_INFO_SELECT = {
  type: true,
  organization: true,
  invoiceBuyerName: true,
  taxCode: true,
  invoiceCccdCmnd: true,
  invoiceAddress: true,
  invoiceEmail: true,
} as const;
const SUPPLIER_INVOICE_INFO_SELECT = {
  organization: true,
  taxCode: true,
} as const;

type CustomerInvoiceInfo = {
  type: number;
  organization: string | null;
  invoiceBuyerName: string | null;
  taxCode: string | null;
  invoiceCccdCmnd: string | null;
  invoiceAddress: string | null;
  invoiceEmail: string | null;
};
type SupplierInvoiceInfo = {
  organization: string | null;
  taxCode: string | null;
};

type InvoiceInfoField<T> = readonly [
  field: keyof T & string,
  label: string | null,
];

/**
 * Trường của ô "Thông tin xuất hóa đơn" theo loại người nộp/nhận, đúng thứ tự
 * hiển thị; nhãn null = dòng tiêu đề (khách tổ chức: tên công ty, cá nhân: tên
 * người mua, NCC: tên công ty). Dùng chung cho nội dung ô, bộ lọc "có / không
 * có" và ô tìm, nên lọc và tìm chỉ xét đúng các trường người dùng nhìn thấy.
 */
const INVOICE_INFO_FIELDS: {
  customerOrg: readonly InvoiceInfoField<CustomerInvoiceInfo>[];
  customerPerson: readonly InvoiceInfoField<CustomerInvoiceInfo>[];
  supplier: readonly InvoiceInfoField<SupplierInvoiceInfo>[];
} = {
  customerOrg: [
    ['organization', null],
    ['invoiceBuyerName', 'Người mua'],
    ['taxCode', 'MST'],
    ['invoiceAddress', 'Địa chỉ'],
    ['invoiceEmail', 'Email'],
  ],
  customerPerson: [
    ['invoiceBuyerName', null],
    ['taxCode', 'MST'],
    ['invoiceCccdCmnd', 'CCCD'],
    ['invoiceAddress', 'Địa chỉ'],
    ['invoiceEmail', 'Email'],
  ],
  supplier: [
    ['organization', null],
    ['taxCode', 'MST'],
  ],
};

/**
 * Thông tin xuất hóa đơn của người nộp/nhận, mỗi phần tử 1 dòng — cùng luật với
 * cột trên bảng sổ quỹ (`InvoiceInfoCell`) và thẻ "Thông tin xuất hóa đơn" của
 * khách / NCC. Bỏ trường trống; đối tượng khác → [].
 */
export function invoiceInfoLines(
  partnerType: string | null | undefined,
  customer?: CustomerInvoiceInfo | null,
  supplier?: SupplierInvoiceInfo | null,
): string[] {
  const lines = <T>(row: T, fields: readonly InvoiceInfoField<T>[]) =>
    fields.flatMap(([field, label]) => {
      const value = String(row[field] ?? '').trim();
      return value ? [label ? `${label}: ${value}` : value] : [];
    });
  if (partnerType === 'C' && customer) {
    return lines(
      customer,
      Number(customer.type) === 1
        ? INVOICE_INFO_FIELDS.customerOrg
        : INVOICE_INFO_FIELDS.customerPerson,
    );
  }
  if (partnerType === 'S' && supplier) {
    return lines(supplier, INVOICE_INFO_FIELDS.supplier);
  }
  return [];
}

/**
 * Điều kiện SQL "ô thông tin xuất hóa đơn có trường thỏa `test`" — `test` nhận
 * tên cột. Khách xét theo loại (`type` 1 = tổ chức) như `invoiceInfoLines`.
 * Tên cột lấy từ hằng INVOICE_INFO_FIELDS, không bao giờ từ input.
 */
function invoiceInfoSql(
  table: 'customers' | 'suppliers',
  test: (column: Prisma.Sql) => Prisma.Sql,
): Prisma.Sql {
  const anyField = (fields: readonly (readonly [string, unknown])[]) =>
    Prisma.join(
      fields.map(([field]) => test(Prisma.raw(`"${field}"`))),
      ' OR ',
    );
  return table === 'customers'
    ? Prisma.sql`CASE WHEN type = 1 THEN (${anyField(INVOICE_INFO_FIELDS.customerOrg)}) ELSE (${anyField(INVOICE_INFO_FIELDS.customerPerson)}) END`
    : anyField(INVOICE_INFO_FIELDS.supplier);
}

/** Số id tối đa lấy từ ô tìm (giữ dưới giới hạn 32767 tham số của Postgres). */
const INVOICE_INFO_SEARCH_LIMIT = 5000;

@Injectable()
export class CashFlowsService {
  constructor(
    private prisma: PrismaService,
    private auditLogsService: AuditLogsService,
    private payables?: PayablesService,
  ) {}

  async create(dto: CreateCashFlowDto, userId: number) {
    return this.prisma.$transaction(async (tx) => {
      const method = dto.method || 'cash';
      const code = await this.generateManualCode(dto.isReceipt, method, tx);

      const statusValue = dto.isReceipt ? 'Đã thanh toán' : 'Đã chi';

      // Validate currency snapshot
      const currency = dto.currency || 'VND';
      if (!['VND', 'CNY'].includes(currency)) {
        throw new Error('Currency chỉ chấp nhận VND hoặc CNY');
      }
      if (currency === 'CNY' && (!dto.exchangeRate || dto.exchangeRate <= 0)) {
        throw new Error('NCC nước ngoài (CNY) phải có tỉ giá > 0');
      }

      let customerDebtSnapshot: number | null = null;
      const createdCtnIds: number[] = [];
      const createdInvoicePaymentIds: number[] = [];

      if (dto.affectDebt && dto.partnerId && dto.partnerType === 'C') {
        const invoiceIds = [
          ...new Set([
            ...(dto.invoiceAllocations || []).map((item) => item.invoiceId),
            ...(dto.debtOffsets || []).map((item) => item.invoiceId),
          ]),
        ].sort((a, b) => a - b);
        for (const invoiceId of invoiceIds) {
          await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${invoiceId} FOR UPDATE`;
        }

        const customer = await tx.customer.findUnique({
          where: { id: dto.partnerId },
          select: { id: true, totalDebt: true },
        });

        if (customer) {
          const debtHolderId = customer.id;
          const debtHolder = customer;

          const debtChange = dto.isReceipt ? -dto.amount : dto.amount;
          const newTotalDebt = roundMoney(
            Number(debtHolder?.totalDebt || 0) + debtChange,
          );

          await tx.customer.update({
            where: { id: debtHolderId },
            data: { totalDebt: newTotalDebt },
          });

          customerDebtSnapshot = newTotalDebt;
        }

        if (
          dto.allocateToInvoices &&
          dto.invoiceAllocations &&
          dto.invoiceAllocations.length > 0
        ) {
          for (const allocation of dto.invoiceAllocations) {
            const invoice = await tx.invoice.findUnique({
              where: { id: allocation.invoiceId },
            });

            if (!invoice) {
              throw new Error(
                `Không tìm thấy hóa đơn ID ${allocation.invoiceId}`,
              );
            }

            const belongsToPartner =
              invoice.customerId === dto.partnerId ||
              invoice.parentCustomerId === dto.partnerId;

            if (!belongsToPartner) {
              throw new Error(
                `Hóa đơn ${invoice.code} không thuộc về khách hàng này`,
              );
            }

            const existingPayments = await tx.invoicePayment.findMany({
              where: { invoiceId: allocation.invoiceId },
            });
            const paymentSequence = existingPayments.length + 1;
            const paymentCode = `TT${invoice.code}-${paymentSequence}`;

            const invPayment = await tx.invoicePayment.create({
              data: {
                code: paymentCode,
                invoiceId: allocation.invoiceId,
                amount: allocation.amount,
                paymentDate: dto.transDate
                  ? new Date(dto.transDate)
                  : new Date(),
                paymentMethod: method,
                accountId: dto.accountId,
                description: `Thu tiền hóa đơn ${invoice.code} - Lần ${paymentSequence}`,
                status: 1,
              },
            });
            createdInvoicePaymentIds.push(invPayment.id);

            // Tổng invoicePayment còn active (loại đã hủy)
            const allPayments = await tx.invoicePayment.findMany({
              where: {
                invoiceId: allocation.invoiceId,
                status: { not: 2 },
              },
            });
            const sumPayments = allPayments.reduce(
              (sum: number, p: any) => sum + Number(p.amount),
              0,
            );

            // Tổng CTN còn active (manual_offset, status=4) — tránh ghi đè mất phần CTN
            const ctns = await tx.returnOrder.findMany({
              where: {
                invoiceId: allocation.invoiceId,
                refundType: 'manual_offset',
                status: 4,
              },
              select: { refundAmount: true },
            });
            const sumCtns = ctns.reduce(
              (sum: number, c: any) => sum + Number(c.refundAmount),
              0,
            );

            const paidAmount = roundMoney(sumPayments + sumCtns);

            const debtAmount = roundMoney(
              Number(invoice.grandTotal) - paidAmount,
            );
            const currentStatus = invoice.status;
            let newStatus = currentStatus;

            if (debtAmount <= 0) {
              // Chỉ chuyển sang COMPLETED khi đã giao thành công (DELIVERED)
              if (currentStatus === INVOICE_STATUS.DELIVERED) {
                newStatus = INVOICE_STATUS.COMPLETED;
              }
            } else {
              // Hoàn tác: COMPLETED → DELIVERED
              if (currentStatus === INVOICE_STATUS.COMPLETED) {
                newStatus = INVOICE_STATUS.DELIVERED;
              }
            }

            await tx.invoice.update({
              where: { id: allocation.invoiceId },
              data: {
                paidAmount,
                debtAmount,
                status: newStatus,
                statusValue: getStatusLabel(newStatus),
              },
            });
          }
        }

        if (
          dto.allocateToInvoices &&
          dto.debtOffsets &&
          dto.debtOffsets.length > 0
        ) {
          const user = await tx.user.findUnique({
            where: { id: userId },
            select: { name: true },
          });

          for (const debtOffset of dto.debtOffsets) {
            const invoiceData = await tx.invoice.findUnique({
              where: { id: debtOffset.invoiceId },
            });

            if (!invoiceData) {
              throw new Error(
                `Không tìm thấy hóa đơn ID ${debtOffset.invoiceId}`,
              );
            }

            const belongsToPartner =
              invoiceData.customerId === dto.partnerId ||
              invoiceData.parentCustomerId === dto.partnerId;

            if (!belongsToPartner) {
              throw new Error(`Hóa đơn không thuộc về khách hàng này`);
            }

            if (
              roundMoney(debtOffset.amount) >
              roundMoney(Number(invoiceData.debtAmount))
            ) {
              throw new Error(
                `Số tiền cấn trừ ${debtOffset.amount} vượt quá công nợ ${invoiceData.debtAmount} của hóa đơn ${invoiceData.code}`,
              );
            }

            const lastCtn = await tx.returnOrder.findFirst({
              where: { refundType: 'manual_offset' },
              orderBy: { id: 'desc' },
              select: { code: true },
            });
            let nextCtnNum = 1;
            if (lastCtn?.code?.startsWith('CTN')) {
              nextCtnNum = parseInt(lastCtn.code.slice(3)) + 1;
            }
            const ctnCode = `CTN${nextCtnNum.toString().padStart(6, '0')}`;

            const newPaidAmount = roundMoney(
              Number(invoiceData.paidAmount) + debtOffset.amount,
            );
            const newDebtAmount = Math.max(
              0,
              roundMoney(Number(invoiceData.debtAmount) - debtOffset.amount),
            );
            const currentStatus = invoiceData.status;
            let invoiceStatus = currentStatus;

            if (newDebtAmount <= 0) {
              // Chỉ chuyển sang COMPLETED khi đã giao thành công (DELIVERED)
              if (currentStatus === INVOICE_STATUS.DELIVERED) {
                invoiceStatus = INVOICE_STATUS.COMPLETED;
              }
            } else {
              // Hoàn tác: COMPLETED → DELIVERED
              if (currentStatus === INVOICE_STATUS.COMPLETED) {
                invoiceStatus = INVOICE_STATUS.DELIVERED;
              }
            }

            await tx.invoice.update({
              where: { id: debtOffset.invoiceId },
              data: {
                paidAmount: newPaidAmount,
                debtAmount: newDebtAmount,
                status: invoiceStatus,
                statusValue: getStatusLabel(invoiceStatus),
              },
            });

            const ctn = await tx.returnOrder.create({
              // ← SỬA: thêm const ctn =
              data: {
                code: ctnCode,
                invoiceId: debtOffset.invoiceId,
                customerId: dto.partnerId,
                parentCustomerId: dto.partnerId,
                branchId: dto.branchId,
                status: 4,
                statusValue: 'Hoàn thành',
                totalReturnAmount: 0,
                refundAmount: debtOffset.amount,
                refundType: 'manual_offset',
                refundConfirmedBy: userId,
                refundConfirmedByName: user?.name || 'System',
                refundConfirmedAt: dto.transDate
                  ? new Date(dto.transDate)
                  : new Date(),
                customerDebtSnapshot: customerDebtSnapshot ?? 0,
                createdBy: userId,
                createdByName: user?.name || 'System',
              },
            });
            createdCtnIds.push(ctn.id); // ← THÊM
          }

          let creditToConsume = dto.debtOffsets.reduce(
            (sum: number, d: any) => sum + d.amount,
            0,
          );

          if (creditToConsume > 0) {
            const overpaidInvoices = await tx.invoice.findMany({
              where: {
                customerId: dto.partnerId,
                debtAmount: { lt: 0 },
                status: { not: 2 },
              },
              select: { id: true, debtAmount: true, status: true },
              orderBy: { purchaseDate: 'asc' },
            });

            for (const inv of overpaidInvoices) {
              if (creditToConsume <= 0) break;
              const available = Math.abs(Number(inv.debtAmount));
              const consume = Math.min(available, creditToConsume);
              await tx.invoice.update({
                where: { id: inv.id },
                data: {
                  debtAmount: roundMoney(Number(inv.debtAmount) + consume),
                  status: 1,
                  statusValue: 'Hoàn thành',
                },
              });
              creditToConsume = roundMoney(creditToConsume - consume);
            }
          }
        }
      }

      const cashFlow = await tx.cashFlow.create({
        data: {
          code,
          branchId: dto.branchId,
          cashFlowGroupId: dto.cashFlowGroupId,
          collectionBranchId: dto.collectionBranchId,
          isReceipt: dto.isReceipt,
          amount: dto.amount,
          currency,
          exchangeRate: dto.exchangeRate ?? 1,
          foreignAmount: dto.foreignAmount ?? null,
          transDate: dto.transDate ? new Date(dto.transDate) : new Date(),
          method: method,
          accountId: dto.accountId,
          partnerType: dto.partnerType,
          partnerId: dto.partnerId,
          partnerName: dto.partnerName,
          contactNumber: dto.contactNumber,
          address: dto.address,
          wardName: dto.wardName,
          usedForFinancialReporting: dto.usedForFinancialReporting ?? 1,
          description: dto.description,
          status: 0,
          statusValue,
          createdBy: userId,
          collectorUserId: dto.collectorUserId || userId,
          customerDebtSnapshot,
        },
        include: {
          branch: { select: { id: true, name: true } },
          cashFlowGroup: { select: { id: true, name: true } },
          account: {
            select: { id: true, bankName: true, accountNumber: true },
          },
          creator: { select: { id: true, name: true } },
          collectionBranch: { select: { id: true, name: true } },
        },
      });

      // ── Link CTN → CashFlow ── ← THÊM
      if (createdCtnIds.length > 0) {
        await tx.returnOrder.updateMany({
          where: { id: { in: createdCtnIds } },
          data: { cashFlowId: cashFlow.id },
        });
      }

      if (createdInvoicePaymentIds.length > 0) {
        await tx.invoicePayment.updateMany({
          where: { id: { in: createdInvoicePaymentIds } },
          data: { cashFlowId: cashFlow.id },
        });
      }

      // [FIX-11] Recalc Supplier.debt khi tạo cashflow tự do partnerType='S'.
      // Sổ quỹ tự do chỉ ảnh hưởng debt qua cashflow. Formula B mới đối xứng KH:
      // cashflow là single source duy nhất nên gọi recalc sẽ tự đúng.
      // isReceipt=true → +amount (NCC ứng cho mình → mình nợ thêm),
      // isReceipt=false → -amount (mình bớt nợ).
      if (dto.affectDebt && dto.partnerId && dto.partnerType === 'S') {
        await this.recalcSupplierDebt(dto.partnerId, tx);

        // Snapshot supplier debt vào cashflow vừa tạo, đối xứng KH.
        const updatedSupplier = await tx.supplier.findUnique({
          where: { id: dto.partnerId },
          select: { debt: true },
        });
        await tx.cashFlow.update({
          where: { id: cashFlow.id },
          data: {
            supplierDebtSnapshot: updatedSupplier
              ? Number(updatedSupplier.debt)
              : null,
          },
        });
      }

      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      await this.auditLogsService.create({
        actionType: 'POST',
        actionCode: 'CASHFLOW_CREATE',
        entityType: 'cashflows',
        entityId: cashFlow.id.toString(),
        entityCode: cashFlow.code,
        category: getCategoryFromActionCode('CASHFLOW_CREATE'),
        severity: getSeverityFromActionCode('CASHFLOW_CREATE'),
        snapshot: this.buildCashFlowSnapshot(cashFlow),
        message: renderAuditMessage('CASHFLOW_CREATE', {
          flowType: cashFlow.isReceipt ? 'Thu' : 'Chi',
          amount: Number(cashFlow.amount),
          description: cashFlow.description || '',
        }),
        messageTemplate: 'CASHFLOW_CREATE',
        userId,
        userName: user?.name || 'System',
        branchId: cashFlow.branchId,
      });

      return {
        ...cashFlow,
        branchName: cashFlow.branch?.name,
        cashFlowGroupName: cashFlow.cashFlowGroup?.name,
        collectionBranchName: cashFlow.collectionBranch?.name,
        creatorName: cashFlow.creator?.name,
      };
    }, CODE_LOCK_TX_OPTIONS);
  }

  async createApprovalCashFlow(
    params: {
      approvalRequestId: number;
      branchId: number;
      amount: number;
      transDate?: string;
      description?: string;
      isReceipt?: boolean;
      method?: string;
    },
    userId: number,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Khóa mã phiếu thu/chi TRƯỚC mọi khóa/ghi khác trong giao dịch này
      // (xem cash-flow-code.util) để không có 2 giao dịch chờ nhau.
      await lockCashFlowCodes(tx);
      const request = await tx.approvalRequest.findUnique({
        where: { id: params.approvalRequestId },
        select: {
          id: true,
          status: true,
          branchId: true,
          cashFlowId: true,
        },
      });

      if (!request) throw new Error('Không tìm thấy yêu cầu Approval');
      if (request.status !== 'APPROVED') {
        throw new Error('Approval chưa được duyệt');
      }
      if (request.cashFlowId) {
        const existing = await tx.cashFlow.findUnique({
          where: { id: request.cashFlowId },
        });
        return { cashFlow: existing, alreadyPosted: true };
      }
      if (request.branchId && request.branchId !== params.branchId) {
        throw new Error('Chi nhánh Approval không khớp chi nhánh dòng tiền');
      }

      const claimed = await tx.approvalRequest.updateMany({
        where: {
          id: request.id,
          status: 'APPROVED',
          cashFlowId: null,
        },
        data: { status: 'POSTING' },
      });
      if (claimed.count !== 1) {
        throw new Error('Approval đang được ghi nhận hoặc đã có dòng tiền');
      }

      try {
        const method = params.method || 'cash';
        const isReceipt = params.isReceipt ?? false;
        const code = await this.generateManualCode(isReceipt, method, tx);
        const cashFlow = await tx.cashFlow.create({
          data: {
            code,
            branchId: params.branchId,
            isReceipt,
            amount: params.amount,
            transDate: params.transDate
              ? new Date(params.transDate)
              : new Date(),
            method,
            usedForFinancialReporting: 1,
            description: params.description,
            status: 0,
            statusValue: isReceipt ? 'Đã thanh toán' : 'Đã chi',
            createdBy: userId,
            collectorUserId: userId,
          },
          include: {
            branch: { select: { id: true, name: true } },
          },
        });

        await tx.approvalRequest.update({
          where: { id: request.id },
          data: {
            status: 'APPROVED',
            cashFlowId: cashFlow.id,
          },
        });

        return { cashFlow, alreadyPosted: false };
      } catch (error) {
        await tx.approvalRequest.update({
          where: { id: request.id },
          data: { status: 'APPROVED' },
        });
        throw error;
      }
    }, CODE_LOCK_TX_OPTIONS);
  }

  async createApprovalTransferCashFlows(
    params: {
      approvalRequestId: number;
      sourceBranchId: number;
      destinationBranchId: number;
      amount: number;
      transDate?: string;
      description?: string;
      method?: string;
    },
    userId: number,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Khóa mã phiếu thu/chi TRƯỚC mọi khóa/ghi khác trong giao dịch này
      // (xem cash-flow-code.util) để không có 2 giao dịch chờ nhau.
      await lockCashFlowCodes(tx);
      const request = await tx.approvalRequest.findUnique({
        where: { id: params.approvalRequestId },
        select: {
          id: true,
          status: true,
          cashFlowId: true,
          detailSnapshot: true,
        },
      });
      if (!request) throw new Error('Không tìm thấy yêu cầu Approval');
      if (request.status !== 'APPROVED') {
        throw new Error('Approval chưa được duyệt');
      }
      if (request.cashFlowId) {
        return { cashFlows: [], alreadyPosted: true };
      }
      if (params.sourceBranchId === params.destinationBranchId) {
        throw new Error('Nơi đi và nơi nhận không được trùng nhau');
      }

      const claimed = await tx.approvalRequest.updateMany({
        where: {
          id: request.id,
          status: 'APPROVED',
          cashFlowId: null,
        },
        data: { status: 'POSTING' },
      });
      if (claimed.count !== 1) {
        throw new Error('Approval đang được ghi nhận hoặc đã có dòng tiền');
      }

      try {
        const method = params.method || 'cash';
        if (method !== 'cash' && method !== 'transfer') {
          throw new Error('Phương thức chuyển quỹ không hợp lệ');
        }
        const date = params.transDate ? new Date(params.transDate) : new Date();
        const sourceCode = await this.generateManualCode(false, method, tx);
        const destinationCode = await this.generateManualCode(true, method, tx);
        const description =
          params.description || `Chuyển quỹ từ chi nhánh ${params.sourceBranchId}`;

        const source = await tx.cashFlow.create({
          data: {
            code: sourceCode,
            branchId: params.sourceBranchId,
            isReceipt: false,
            amount: params.amount,
            transDate: date,
            method,
            usedForFinancialReporting: 1,
            description,
            status: 0,
            statusValue: 'Đã chi',
            createdBy: userId,
            collectorUserId: userId,
          },
        });
        const destination = await tx.cashFlow.create({
          data: {
            code: destinationCode,
            branchId: params.destinationBranchId,
            isReceipt: true,
            amount: params.amount,
            transDate: date,
            method,
            usedForFinancialReporting: 1,
            description,
            status: 0,
            statusValue: 'Đã thanh toán',
            createdBy: userId,
            collectorUserId: userId,
          },
        });

        const previousDetail =
          request.detailSnapshot &&
          typeof request.detailSnapshot === 'object' &&
          !Array.isArray(request.detailSnapshot)
            ? request.detailSnapshot
            : {};
        await tx.approvalRequest.update({
          where: { id: request.id },
          data: {
            status: 'APPROVED',
            cashFlowId: source.id,
            detailSnapshot: {
              ...(previousDetail as Record<string, unknown>),
              transferCashFlowIds: [source.id, destination.id],
            },
          },
        });

        return {
          cashFlows: [source, destination],
          alreadyPosted: false,
        };
      } catch (error) {
        await tx.approvalRequest.update({
          where: { id: request.id },
          data: { status: 'APPROVED' },
        });
        throw error;
      }
    }, CODE_LOCK_TX_OPTIONS);
  }

  async createInternalFinanceCashFlow(
    params: {
      entryId: number;
      branchId: number;
      amount: number;
      transDate?: string;
      description?: string;
      method?: string;
      isReceipt: boolean;
      markCashIssued?: boolean;
    },
    userId: number,
  ) {
    return this.prisma.$transaction(
      (tx) =>
        this.createInternalFinanceCashFlowInTransaction(tx, params, userId),
      CODE_LOCK_TX_OPTIONS,
    );
  }

  async createInternalFinanceCashFlowInTransaction(
    tx: any,
    params: {
      entryId: number;
      branchId: number;
      amount: number;
      transDate?: string;
      description?: string;
      method?: string;
      isReceipt: boolean;
      markCashIssued?: boolean;
    },
    userId: number,
  ) {
    // Khóa mã phiếu thu/chi trước khi "giữ chỗ" phiếu tài chính bên dưới
    // (xem cash-flow-code.util) để không có 2 giao dịch chờ nhau.
    await lockCashFlowCodes(tx);
    const entry = await tx.internalFinanceEntry.findUnique({
      where: { id: params.entryId },
      include: {
        invoiceLinks: {
          // Bỏ liên kết hóa đơn đã gỡ khỏi phiếu.
          where: { removedAt: null },
          include: {
            invoice: {
              select: {
                id: true,
                code: true,
                customerId: true,
                parentCustomerId: true,
                grandTotal: true,
                debtAmount: true,
                paidAmount: true,
                status: true,
              },
            },
          },
        },
      },
    });
    if (!entry)
      throw new BadRequestException('Không tìm thấy dòng tài chính nội bộ');
    if (entry.cashFlowId) {
      const existing = await tx.cashFlow.findUnique({
        where: { id: entry.cashFlowId },
      });
      return { cashFlow: existing, alreadyPosted: true };
    }
    if (!this.canPostInternalFinanceEntry(entry)) {
      throw new BadRequestException(
        'Dòng tài chính chưa đủ điều kiện ghi nhận',
      );
    }
    if (entry.branchId !== params.branchId) {
      throw new BadRequestException('Chi nhánh dòng tài chính không khớp');
    }

    const claimed = await tx.internalFinanceEntry.updateMany({
      where: {
        id: entry.id,
        cashFlowId: null,
        status: {
          in:
            entry.direction === 'RECEIPT'
              ? ['ACCOUNTANT_APPROVED']
              : ['APPROVED'],
        },
      },
      data: { status: 'POSTING' },
    });
    if (claimed.count !== 1) {
      throw new BadRequestException(
        'Dòng tài chính đang được ghi nhận hoặc đã ghi nhận',
      );
    }

    try {
      const method = params.method || 'cash';
      const code = await this.generateManualCode(
        params.isReceipt,
        method,
        tx,
      );
      const cashFlow = await tx.cashFlow.create({
        data: {
          code,
          branchId: params.branchId,
          isReceipt: params.isReceipt,
          amount: params.amount,
          transDate: params.transDate
            ? new Date(params.transDate)
            : new Date(),
          method,
          usedForFinancialReporting: 1,
          description: params.description || entry.description,
          status: 0,
          statusValue: params.isReceipt ? 'Đã thanh toán' : 'Đã chi',
          createdBy: userId,
          collectorUserId: userId,
        },
        include: {
          branch: { select: { id: true, name: true } },
        },
      });

      if (params.isReceipt && entry.invoiceLinks.length > 0) {
        let remaining = params.amount;
        for (const link of entry.invoiceLinks) {
          if (remaining <= 0) break;
          const invoice = link.invoice;
          const outstanding = Math.max(
            0,
            Number(invoice.debtAmount ?? invoice.grandTotal),
          );
          const allocation = Math.min(remaining, outstanding);
          if (allocation <= 0) continue;

          const paymentCount = await tx.invoicePayment.count({
            where: { invoiceId: invoice.id },
          });
          const payment = await tx.invoicePayment.create({
            data: {
              code: `TT${invoice.code}-${paymentCount + 1}`,
              invoiceId: invoice.id,
              amount: allocation,
              paymentDate: params.transDate
                ? new Date(params.transDate)
                : new Date(),
              paymentMethod: method,
              description: `Thu tiền hóa đơn ${invoice.code} từ ${entry.code}`,
              status: 1,
              cashFlowId: cashFlow.id,
            },
          });
          const activePayments = await tx.invoicePayment.findMany({
            where: { invoiceId: invoice.id, status: { not: 2 } },
            select: { amount: true },
          });
          const paidAmount = activePayments.reduce(
            (sum: number, item: any) => sum + Number(item.amount || 0),
            0,
          );
          const debtAmount = Math.max(
            0,
            Number(invoice.grandTotal) - paidAmount,
          );
          await tx.invoice.update({
            where: { id: invoice.id },
            data: {
              paidAmount,
              debtAmount,
              status:
                debtAmount <= 0 && invoice.status === 7 ? 1 : invoice.status,
              statusValue:
                debtAmount <= 0 && invoice.status === 7
                  ? 'Hoàn thành'
                  : undefined,
            },
          });
          void payment;
          remaining -= allocation;
        }
      }

      await tx.internalFinanceEntry.update({
        where: { id: entry.id },
        data: {
          status: 'POSTED',
          cashFlowId: cashFlow.id,
          ...(params.markCashIssued
            ? {
                cashIssued: true,
                cashIssuedAt: new Date(),
                cashIssuedBy: userId,
              }
            : {}),
        },
      });
      return { cashFlow, alreadyPosted: false };
    } catch (error) {
      await tx.internalFinanceEntry.update({
        where: { id: entry.id },
        data: { status: entry.status },
      });
      throw error;
    }
  }

  private canPostInternalFinanceEntry(entry: any) {
    if (entry.direction === 'RECEIPT') {
      return entry.status === 'ACCOUNTANT_APPROVED';
    }
    return entry.direction === 'EXPENSE' && entry.status === 'APPROVED';
  }

  async findAll(query: CashFlowQueryDto, currentUser?: any) {
    const {
      branchIds,
      code,
      search,
      userIds,
      accountId,
      accountIds,
      partnerType,
      method,
      cashFlowGroupId,
      usedForFinancialReporting,
      partnerName,
      contactNumber,
      isReceipt,
      startDate,
      endDate,
      status,
      ids,
      invoiceId,
      limit,
      pageSize = 20,
      currentItem = 0,
      includeSummary,
      includeRelatedCodes,
    } = query;

    const take = limit || pageSize;

    const where = await this.buildCashFlowWhere(query, currentUser);

    if (invoiceId) {
      where.code = { contains: 'TT' };
      const invoice = await this.prisma.invoice.findUnique({
        where: { id: invoiceId },
        select: { code: true },
      });
      if (invoice) {
        where.code = {
          contains: invoice.code,
        };
      }
      where.invoicePayments = {
        some: {
          invoiceId: invoiceId,
        },
      };
    }

    const [cashFlows, total, summary] = await Promise.all([
      this.prisma.cashFlow.findMany({
        where,
        select: CASH_FLOW_LIST_SELECT,
        orderBy: [{ transDate: 'desc' }, { id: 'desc' }],
        skip: currentItem,
        take: take,
      }),
      this.prisma.cashFlow.count({ where }),
      includeSummary
        ? this.getCashFlowListSummary(query, currentUser)
        : Promise.resolve(undefined),
    ]);

    const cashFlowIds = cashFlows.map((cashFlow) => cashFlow.id);

    // Gom partnerId theo partnerType để batch query mã KH / mã NCC (tránh N+1).
    const customerIds = [
      ...new Set(
        cashFlows
          .filter((cf) => cf.partnerType === 'C' && cf.partnerId)
          .map((cf) => cf.partnerId as number),
      ),
    ];
    const supplierIds = [
      ...new Set(
        cashFlows
          .filter((cf) => cf.partnerType === 'S' && cf.partnerId)
          .map((cf) => cf.partnerId as number),
      ),
    ];

    const [customers, suppliers, debtOffsetGroups, relatedCodesMap] = await Promise.all([
      // Kèm thông tin xuất hóa đơn của người nộp/nhận (cột "Thông tin xuất HĐ").
      customerIds.length
        ? this.prisma.customer.findMany({
            where: { id: { in: customerIds } },
            select: {
              id: true,
              code: true,
              name: true,
              ...CUSTOMER_INVOICE_INFO_SELECT,
            },
          })
        : Promise.resolve([]),
      supplierIds.length
        ? this.prisma.supplier.findMany({
            where: { id: { in: supplierIds } },
            select: {
              id: true,
              code: true,
              name: true,
              ...SUPPLIER_INVOICE_INFO_SELECT,
            },
          })
        : Promise.resolve([]),
      cashFlowIds.length
        ? this.prisma.returnOrder.groupBy({
            by: ['cashFlowId'],
            where: {
              cashFlowId: { in: cashFlowIds },
              refundType: 'manual_offset',
              status: { not: 5 },
            },
            _sum: { refundAmount: true },
          })
        : Promise.resolve([]),
      includeRelatedCodes
        ? this.getRelatedCodesByCashFlow(cashFlows)
        : Promise.resolve(undefined),
    ]);

    const customerMap = new Map(customers.map((c) => [c.id, c] as const));
    const supplierMap = new Map(suppliers.map((s) => [s.id, s] as const));
    const debtOffsetMap = new Map<number, number>(
      (debtOffsetGroups as Array<{
        cashFlowId: number | null;
        _sum: { refundAmount: unknown };
      }>)
        .filter((group) => group.cashFlowId !== null)
        .map(
          (group): [number, number] => [
            group.cashFlowId as number,
            Number(group._sum.refundAmount || 0),
          ],
        ),
    );

    const data = cashFlows.map((cashFlow) => ({
      ...cashFlow,
      branchName: cashFlow.branch?.name,
      cashFlowGroupName: cashFlow.cashFlowGroup?.name,
      collectionBranchName: cashFlow.collectionBranch?.name,
      creatorName: cashFlow.creator?.name,
      collectorName: cashFlow.collector?.name ?? cashFlow.creator?.name,
      customer:
        cashFlow.partnerType === 'C' && cashFlow.partnerId
          ? (customerMap.get(cashFlow.partnerId) ?? null)
          : null,
      supplier:
        cashFlow.partnerType === 'S' && cashFlow.partnerId
          ? (supplierMap.get(cashFlow.partnerId) ?? null)
          : null,
      debtOffsetTotal: debtOffsetMap.get(cashFlow.id) || 0,
      ...(relatedCodesMap
        ? { relatedCodes: relatedCodesMap.get(cashFlow.id) ?? [] }
        : {}),
    }));

    return {
      total,
      pageSize: take,
      data,
      ...(summary ? { summary } : {}),
    };
  }

  /**
   * Mã chứng từ liên quan của từng phiếu (1 trang danh sách / 1 lô xuất file) —
   * cùng nguồn và cùng luật ghép với tab "Mã phiếu liên quan"
   * (`getRelatedInvoicePayments`): dòng thanh toán khớp qua FK `cashFlowId`
   * hoặc mã bắt đầu bằng mã phiếu. Gộp truy vấn cho cả lô để tránh N+1.
   */
  private async getRelatedCodesByCashFlow(
    cashFlows: Array<{ id: number; code: string | null }>,
  ): Promise<Map<number, CashFlowRelatedCode[]>> {
    const result = new Map<number, CashFlowRelatedCode[]>();
    const ids = cashFlows.map((cf) => cf.id);
    if (ids.length === 0) return result;

    const idSet = new Set(ids);
    // Mã phiếu → id, và danh sách mã theo độ dài. Mã rỗng khớp mọi dòng → bỏ.
    const idsByCode = new Map<string, number[]>();
    for (const cf of cashFlows) {
      if (!cf.code) continue;
      const list = idsByCode.get(cf.code) ?? [];
      list.push(cf.id);
      idsByCode.set(cf.code, list);
    }
    const codesByLength = new Map<number, string[]>();
    for (const code of idsByCode.keys()) {
      const list = codesByLength.get(code.length) ?? [];
      list.push(code);
      codesByLength.set(code.length, list);
    }

    // "Mã dòng bắt đầu bằng mã phiếu" viết thành `left(code, L) IN (...)` theo
    // từng độ dài L: Postgres băm danh sách mã nên chỉ quét bảng 1 lượt cho cả
    // lô. Dùng N mẫu `LIKE 'x%'` thì mỗi dòng phải so N lần (DB collation en_US
    // nên LIKE tiền tố cũng không dùng được index) — chậm ~10 lần ở lô 500 phiếu.
    const prefixMatch = codesByLength.size
      ? Prisma.join(
          [...codesByLength].map(
            ([len, codes]) =>
              Prisma.sql`left(p.code, ${len}::int) IN (SELECT unnest(${codes}::text[]))`,
          ),
          ' OR ',
        )
      : Prisma.sql`FALSE`;
    const fkMatch = Prisma.sql`p."cashFlowId" IN (SELECT unnest(${ids}::int[]))`;

    type LinkedPayment = {
      code: string;
      cashFlowId: number | null;
      docCode: string | null;
    };

    const [
      invoicePayments,
      orderPayments,
      debtOffsets,
      purchaseOrderPayments,
      orderSupplierPayments,
      payableAllocations,
    ] = await Promise.all([
      this.prisma.$queryRaw<LinkedPayment[]>`
        SELECT p.code, p."cashFlowId", d.code AS "docCode"
        FROM invoice_payments p
        JOIN invoices d ON d.id = p."invoiceId"
        WHERE ${fkMatch} OR ${prefixMatch}
        ORDER BY p."paymentDate" DESC`,
      this.prisma.$queryRaw<LinkedPayment[]>`
        SELECT p.code, NULL::int AS "cashFlowId", d.code AS "docCode"
        FROM order_payments p
        JOIN orders d ON d.id = p."orderId"
        WHERE ${prefixMatch}
        ORDER BY p."paymentDate" DESC`,
      this.prisma.returnOrder.findMany({
        where: { cashFlowId: { in: ids }, refundType: 'manual_offset' },
        select: { cashFlowId: true, invoice: { select: { code: true } } },
        orderBy: { refundConfirmedAt: 'desc' },
      }),
      this.prisma.$queryRaw<LinkedPayment[]>`
        SELECT p.code, p."cashFlowId", d.code AS "docCode"
        FROM purchase_order_payments p
        JOIN purchase_orders d ON d.id = p."purchaseOrderId"
        WHERE ${fkMatch} OR ${prefixMatch}
        ORDER BY p."paymentDate" DESC`,
      this.prisma.$queryRaw<LinkedPayment[]>`
        SELECT p.code, p."cashFlowId", d.code AS "docCode"
        FROM order_supplier_payments p
        JOIN order_suppliers d ON d.id = p."orderSupplierId"
        WHERE ${fkMatch} OR ${prefixMatch}
        ORDER BY p."paymentDate" DESC`,
      this.prisma.payableAllocation.findMany({
        where: { batch: { cashFlowId: { in: ids } }, targetType: 'production' },
        select: { targetCode: true, batch: { select: { cashFlowId: true } } },
      }),
    ]);

    // Phiếu sở hữu 1 dòng thanh toán: FK trỏ tới phiếu, hoặc mã dòng bắt đầu
    // bằng mã phiếu (giữ đúng luật của tab chi tiết).
    const lengths = [...codesByLength.keys()];
    const ownersOf = (p: LinkedPayment) => {
      const owners = new Set<number>();
      if (p.cashFlowId != null && idSet.has(p.cashFlowId)) {
        owners.add(p.cashFlowId);
      }
      for (const len of lengths) {
        for (const id of idsByCode.get(p.code.slice(0, len)) ?? []) {
          owners.add(id);
        }
      }
      return owners;
    };

    const add = (
      cashFlowId: number,
      entity: CashFlowRelatedEntity,
      code?: string | null,
    ) => {
      const value = code?.trim();
      if (!value) return;
      const list = result.get(cashFlowId) ?? [];
      if (!list.some((r) => r.entity === entity && r.code === value)) {
        list.push({ entity, code: value });
        result.set(cashFlowId, list);
      }
    };
    const addPayments = (
      rows: LinkedPayment[],
      entity: CashFlowRelatedEntity,
    ) => {
      for (const p of rows) {
        for (const id of ownersOf(p)) add(id, entity, p.docCode);
      }
    };

    // Thứ tự hiển thị giống tab chi tiết: HĐ → đơn hàng → phiếu SX → PN → PDN.
    addPayments(invoicePayments, 'invoice');
    for (const o of debtOffsets) {
      if (o.cashFlowId != null) add(o.cashFlowId, 'invoice', o.invoice?.code);
    }
    addPayments(orderPayments, 'order');
    for (const a of payableAllocations) {
      const id = a.batch?.cashFlowId;
      if (id != null) add(id, 'production', a.targetCode);
    }
    addPayments(purchaseOrderPayments, 'purchase-order');
    addPayments(orderSupplierPayments, 'order-supplier');

    return result;
  }

  private async getCashFlowListSummary(
    query: CashFlowQueryDto,
    currentUser?: any,
  ) {
    const baseWhere = await this.buildCashFlowExportWhere(query);
    const periodWhere = { ...baseWhere };
    if (currentUser && !currentUser.canViewOtherStaffData) {
      periodWhere.createdBy = currentUser.id;
    }
    if (query.status === undefined) {
      periodWhere.status = { not: 2 };
    }

    const openingWhere = { ...baseWhere };
    if (currentUser && !currentUser.canViewOtherStaffData) {
      openingWhere.createdBy = currentUser.id;
    }
    if (query.ids && query.ids.length > 0) {
      periodWhere.id = { in: query.ids };
      openingWhere.id = { in: query.ids };
    }
    if (query.startDate) {
      openingWhere.transDate = { lt: new Date(query.startDate) };
    } else {
      openingWhere.id = { in: [] };
    }
    openingWhere.status = 0;

    if (query.invoiceId) {
      const invoice = await this.prisma.invoice.findUnique({
        where: { id: query.invoiceId },
        select: { code: true },
      });
      periodWhere.code = { contains: invoice?.code || 'TT' };
      periodWhere.invoicePayments = {
        some: { invoiceId: query.invoiceId },
      };
      openingWhere.code = { contains: invoice?.code || 'TT' };
      openingWhere.invoicePayments = {
        some: { invoiceId: query.invoiceId },
      };
    }

    const [periodGroups, openingGroups] = await Promise.all([
      this.prisma.cashFlow.groupBy({
        by: ['isReceipt'],
        where: periodWhere,
        _sum: { amount: true },
      }),
      this.prisma.cashFlow.groupBy({
        by: ['isReceipt'],
        where: openingWhere,
        _sum: { amount: true },
      }),
    ]);

    let totalReceipt = 0;
    let totalPayment = 0;
    for (const group of periodGroups) {
      const amount = Number(group._sum.amount || 0);
      if (group.isReceipt) totalReceipt = amount;
      else totalPayment = amount;
    }

    let openingReceipt = 0;
    let openingPayment = 0;
    for (const group of openingGroups) {
      const amount = Number(group._sum.amount || 0);
      if (group.isReceipt) openingReceipt = amount;
      else openingPayment = amount;
    }

    const openingBalance = openingReceipt - openingPayment;
    return {
      openingBalance,
      totalReceipt,
      totalPayment,
      closingBalance: openingBalance + totalReceipt - totalPayment,
    };
  }

  async findOne(id: number) {
    const cashFlow = await this.prisma.cashFlow.findUnique({
      where: { id },
      include: {
        branch: {
          select: {
            id: true,
            name: true,
          },
        },
        cashFlowGroup: {
          select: {
            id: true,
            name: true,
          },
        },
        account: {
          select: {
            id: true,
            bankName: true,
            bankCode: true,
            accountNumber: true,
          },
        },
        creator: {
          select: {
            id: true,
            name: true,
          },
        },
        collector: {
          select: {
            id: true,
            name: true,
          },
        },
        approvalRequest: {
          select: {
            id: true,
            kind: true,
            approvalCode: true,
            instanceCode: true,
            clientUuid: true,
            status: true,
            currentNode: true,
          },
        },
      },
    });

    if (!cashFlow) {
      return null;
    }

    let customer: any = null;
    if (cashFlow.partnerType === 'C' && cashFlow.partnerId) {
      customer = await this.prisma.customer.findUnique({
        where: { id: cashFlow.partnerId },
      });
    }

    let supplier: any = null;
    if (cashFlow.partnerType === 'S' && cashFlow.partnerId) {
      supplier = await this.prisma.supplier.findUnique({
        where: { id: cashFlow.partnerId },
        select: {
          id: true,
          code: true,
          name: true,
          contactNumber: true,
          address: true,
          debt: true,
        },
      });
    }

    return {
      ...cashFlow,
      branchName: cashFlow.branch?.name,
      cashFlowGroupName: cashFlow.cashFlowGroup?.name,
      creatorName: cashFlow.creator?.name,
      collectorName: cashFlow.collector?.name ?? cashFlow.creator?.name,
      customer,
      supplier,
    };
  }

  async update(id: number, dto: UpdateCashFlowDto, userId?: number) {
    if (await this.prisma.payablePaymentBatch.findUnique({ where: { cashFlowId: id } })) {
      throw new BadRequestException('Phiếu chi có phân bổ công nợ; hãy hủy lần thanh toán và tạo lại');
    }
    const result = await this.prisma.$transaction(async (tx) => {
      const existingCashFlow = await tx.cashFlow.findUnique({
        where: { id },
      });

      if (!existingCashFlow) {
        throw new Error('Không tìm thấy phiếu thu/chi');
      }
      const accountKeys = [existingCashFlow, {
        partnerType: dto.partnerType ?? existingCashFlow.partnerType,
        partnerId: dto.partnerId ?? existingCashFlow.partnerId,
      }].filter((row) => row.partnerId && (row.partnerType === 'S' || row.partnerType === 'M'))
        .map((row) => `${row.partnerType}:${row.partnerId}`);
      for (const key of [...new Set(accountKeys)].sort()) {
        const [type, accountId] = key.split(':');
        await this.payables!.lock(tx, type as 'S' | 'M', Number(accountId));
      }

      const cashFlow = await tx.cashFlow.update({
        where: { id },
        data: {
          branchId: dto.branchId,
          cashFlowGroupId: dto.cashFlowGroupId,
          amount: dto.amount,
          ...(dto.currency !== undefined ? { currency: dto.currency } : {}),
          ...(dto.exchangeRate !== undefined
            ? { exchangeRate: dto.exchangeRate }
            : {}),
          ...(dto.foreignAmount !== undefined
            ? { foreignAmount: dto.foreignAmount }
            : {}),
          transDate: dto.transDate ? new Date(dto.transDate) : undefined,
          method: dto.method,
          accountId: dto.accountId,
          partnerType: dto.partnerType,
          partnerId: dto.partnerId,
          partnerName: dto.partnerName,
          contactNumber: dto.contactNumber,
          address: dto.address,
          wardName: dto.wardName,
          usedForFinancialReporting: dto.usedForFinancialReporting,
          description: dto.description,
          ...(dto.collectorId ? { createdBy: dto.collectorId } : {}),
        },
        include: {
          branch: { select: { id: true, name: true } },
          cashFlowGroup: { select: { id: true, name: true } },
          account: {
            select: { id: true, bankName: true, accountNumber: true },
          },
          creator: { select: { id: true, name: true } },
        },
      });

      // [Fix] Recalc customer.totalDebt cho cả OLD và NEW customer (nếu khác nhau)
      // Xử lý cả case đổi partnerId, đổi partnerType, hoặc giữ nguyên
      const customerIdsToRecalc = new Set<number>();
      if (existingCashFlow.partnerType === 'C' && existingCashFlow.partnerId) {
        customerIdsToRecalc.add(existingCashFlow.partnerId);
      }
      if (cashFlow.partnerType === 'C' && cashFlow.partnerId) {
        customerIdsToRecalc.add(cashFlow.partnerId);
      }
      for (const cid of customerIdsToRecalc) {
        await this.recalcCustomerDebt(cid, tx);
      }

      // [FIX-10a] Đối xứng KH: recalc supplier cho cả OLD và NEW supplier
      // (nếu khác nhau). Formula B mới dùng cashflow làm single source nên
      // recalc tự đồng bộ.
      const supplierIdsToRecalc = new Set<number>();
      if (existingCashFlow.partnerType === 'S' && existingCashFlow.partnerId) {
        supplierIdsToRecalc.add(existingCashFlow.partnerId);
      }
      if (cashFlow.partnerType === 'S' && cashFlow.partnerId) {
        supplierIdsToRecalc.add(cashFlow.partnerId);
      }
      for (const sid of supplierIdsToRecalc) {
        await this.recalcSupplierDebt(sid, tx);
        await this.payables!.assertCreditCoverage(tx, 'S', sid);
      }
      for (const mid of new Set([existingCashFlow, cashFlow].filter((row) => row.partnerType === 'M' && row.partnerId).map((row) => row.partnerId!))) {
        await this.payables!.assertCreditCoverage(tx, 'M', mid);
      }

      return { existingCashFlow, cashFlow };
    });

    if (userId && result.existingCashFlow) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });

      const changes = buildChanges(
        'cashflows',
        {
          amount: Number(result.existingCashFlow.amount),
          description: result.existingCashFlow.description,
          status: result.existingCashFlow.status,
        },
        {
          amount: Number(result.cashFlow.amount),
          description: result.cashFlow.description,
          status: result.cashFlow.status,
        },
      );

      await this.auditLogsService.create({
        actionType: 'PUT',
        actionCode: 'CASHFLOW_UPDATE',
        entityType: 'cashflows',
        entityId: id.toString(),
        entityCode: result.cashFlow.code,
        category: getCategoryFromActionCode('CASHFLOW_UPDATE'),
        severity: getSeverityFromActionCode('CASHFLOW_UPDATE'),
        snapshot: this.buildCashFlowSnapshot(result.cashFlow),
        changes: changes.length > 0 ? changes : null,
        message: renderAuditMessage('CASHFLOW_UPDATE', {
          flowType: result.cashFlow.isReceipt ? 'Thu' : 'Chi',
          cashflowCode: result.cashFlow.code,
        }),
        messageTemplate: 'CASHFLOW_UPDATE',
        userId,
        userName: user?.name || 'System',
        branchId: result.cashFlow.branchId,
      });
    }

    return {
      ...result.cashFlow,
      branchName: result.cashFlow.branch?.name,
      cashFlowGroupName: result.cashFlow.cashFlowGroup?.name,
      creatorName: result.cashFlow.creator?.name,
    };
  }

  async cancel(id: number, userId: number) {
    const result = await this.prisma.$transaction((tx) =>
      this.cancelInTransaction(tx, id),
    );
    await this.logCancellation(result, userId);
    return result.updated;
  }

  /**
   * Hủy cashflow trong transaction của caller.
   * Dùng cho các luồng cần hủy nhiều phiếu thu atomic (ví dụ tiền mặt kho).
   */
  async cancelInTransaction(tx: any, id: number) {
    const payableBatch = await tx.payablePaymentBatch.findUnique({ where: { cashFlowId: id } });
    if (payableBatch) {
      const batch = await this.payables!.cancelBatchTx(tx, payableBatch.id);
      const cashFlow = await tx.cashFlow.findUnique({ where: { id } });
      return { cashFlow, updated: cashFlow, payableBatch: batch };
    }
    const cashFlow = await tx.cashFlow.findUnique({
      where: { id },
      include: { branch: { select: { id: true, name: true } } },
    });

    if (!cashFlow) {
      throw new Error('Không tìm thấy phiếu thu/chi');
    }
    if (cashFlow.partnerId && (cashFlow.partnerType === 'S' || cashFlow.partnerType === 'M')) {
      await this.payables!.lock(tx, cashFlow.partnerType, cashFlow.partnerId);
    }

    await tx.$queryRaw`
        SELECT i.id
        FROM invoices i
        WHERE i.id IN (
          SELECT p."invoiceId"
          FROM invoice_payments p
          WHERE p."cashFlowId" = ${id} OR p.code LIKE ${cashFlow.code + '%'}
          UNION
          SELECT r."invoiceId"
          FROM return_orders r
          WHERE r."cashFlowId" = ${id} AND r."invoiceId" IS NOT NULL
        )
        ORDER BY i.id
        FOR UPDATE OF i
    `;

      // ── 1. Tìm các entity liên quan TRƯỚC khi hủy
      const linkedInvoicePayments = await tx.invoicePayment.findMany({
        where: {
          OR: [{ cashFlowId: id }, { code: { startsWith: cashFlow.code } }],
          status: { not: 2 },
        },
        select: { id: true, invoiceId: true },
      });

      const linkedOrderPayments = await tx.orderPayment.findMany({
        where: {
          code: { startsWith: cashFlow.code },
          status: { not: 2 },
        },
        select: { id: true, orderId: true, amount: true, paymentDate: true },
      });

      // Bản sao TTTU<mã HĐ>-n của các phiếu đơn này trên hóa đơn lập từ đơn:
      // hủy kèm, nếu không hóa đơn vẫn hiện "Khách đã trả" khoản đã hủy.
      const orderPaymentMirrors = await findInvoiceMirrorsOfOrderPayments(
        tx,
        linkedOrderPayments,
      );
      if (orderPaymentMirrors.length > 0) {
        const mirrorInvoiceIds = [
          ...new Set(orderPaymentMirrors.map((m) => m.invoiceId)),
        ].sort((a, b) => a - b);
        await tx.$queryRaw`
          SELECT id FROM invoices
          WHERE id IN (${Prisma.join(mirrorInvoiceIds)})
          ORDER BY id
          FOR UPDATE
        `;
        const linkedIds = new Set(linkedInvoicePayments.map((p) => p.id));
        for (const mirror of orderPaymentMirrors) {
          if (linkedIds.has(mirror.id)) continue;
          linkedInvoicePayments.push({
            id: mirror.id,
            invoiceId: mirror.invoiceId,
          });
        }
        const mirrorCashFlowIds = orderPaymentMirrors
          .map((m) => m.cashFlowId)
          .filter((v): v is number => v != null && v !== id);
        if (mirrorCashFlowIds.length > 0) {
          await tx.cashFlow.updateMany({
            where: { id: { in: mirrorCashFlowIds }, status: { not: 2 } },
            data: { status: 2, statusValue: 'Đã hủy' },
          });
        }
      }

      const linkedCtns = await tx.returnOrder.findMany({
        where: {
          cashFlowId: id,
          refundType: 'manual_offset',
          status: 4,
        },
        select: { id: true, invoiceId: true, customerId: true },
      });

      // [FIX-10] Tìm payments NCC liên quan: PCPN* (PurchaseOrderPayment)
      // và PCPDN* (OrderSupplierPayment) — ưu tiên match qua FK
      // `cashFlowId` (Wave 2), fallback theo `code`. Đối xứng pattern phía
      // bán đã có sẵn FK ở `InvoicePayment.cashFlowId`.
      const linkedPurchaseOrderPayments =
        await tx.purchaseOrderPayment.findMany({
          where: {
            OR: [{ cashFlowId: id }, { code: cashFlow.code }],
            status: { not: 2 },
          },
          select: { id: true, purchaseOrderId: true },
        });

      const linkedOrderSupplierPayments =
        await tx.orderSupplierPayment.findMany({
          where: {
            OR: [{ cashFlowId: id }, { code: cashFlow.code }],
            status: { not: 2 },
          },
          select: { id: true, orderSupplierId: true },
        });

      // ── 2. Hủy cashflow
      const updated = await tx.cashFlow.update({
        where: { id },
        data: { status: 2, statusValue: 'Đã hủy' },
      });

      // ── 3. Hủy invoicePayments liên quan
      if (linkedInvoicePayments.length > 0) {
        await tx.invoicePayment.updateMany({
          where: { id: { in: linkedInvoicePayments.map((p) => p.id) } },
          data: { status: 2, statusValue: 'Đã hủy' },
        });
      }

      // ── 4. Hủy orderPayments liên quan
      if (linkedOrderPayments.length > 0) {
        await tx.orderPayment.updateMany({
          where: { id: { in: linkedOrderPayments.map((p) => p.id) } },
          data: { status: 2, statusValue: 'Đã hủy' },
        });
      }

      // ── 5. Hủy CTN liên quan
      if (linkedCtns.length > 0) {
        await tx.returnOrder.updateMany({
          where: { id: { in: linkedCtns.map((c) => c.id) } },
          data: { status: 5, statusValue: 'Đã hủy' },
        });
      }

      // [FIX-10] Hủy PurchaseOrderPayment / OrderSupplierPayment liên quan
      if (linkedPurchaseOrderPayments.length > 0) {
        await tx.purchaseOrderPayment.updateMany({
          where: {
            id: { in: linkedPurchaseOrderPayments.map((p) => p.id) },
          },
          data: { status: 2, statusValue: 'Đã hủy' },
        });
      }
      if (linkedOrderSupplierPayments.length > 0) {
        await tx.orderSupplierPayment.updateMany({
          where: {
            id: { in: linkedOrderSupplierPayments.map((p) => p.id) },
          },
          data: { status: 2, statusValue: 'Đã hủy' },
        });
      }

      // ── 6. Recalc paidAmount/debtAmount/status cho từng invoice bị ảnh hưởng
      const affectedInvoiceIds = new Set<number>();
      linkedInvoicePayments.forEach((p) => {
        if (p.invoiceId) affectedInvoiceIds.add(p.invoiceId);
      });
      linkedCtns.forEach((c) => {
        if (c.invoiceId) affectedInvoiceIds.add(c.invoiceId);
      });

      for (const invId of affectedInvoiceIds) {
        await recalcInvoicePaidTotals(tx, invId);
      }

      // ── 7. Recalc paidAmount/debtAmount cho từng order bị ảnh hưởng
      const affectedOrderIds = new Set<number>();
      linkedOrderPayments.forEach((p) => {
        if (p.orderId) affectedOrderIds.add(p.orderId);
      });

      for (const orderId of affectedOrderIds) {
        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: { grandTotal: true },
        });
        if (!order) continue;

        const activeOrderPayments = await tx.orderPayment.findMany({
          where: { orderId, status: { not: 2 } },
          select: { amount: true },
        });
        const sumOrderPayments = activeOrderPayments.reduce(
          (sum: number, p: any) => sum + Number(p.amount),
          0,
        );

        await tx.order.update({
          where: { id: orderId },
          data: {
            paidAmount: sumOrderPayments,
            depositAmount: sumOrderPayments,
            debtAmount: Math.max(
              0,
              roundMoney(Number(order.grandTotal) - sumOrderPayments),
            ),
          },
        });
      }

      // ── 8. Recalc customer.totalDebt (giữ logic cũ)
      if (cashFlow.partnerType === 'C' && cashFlow.partnerId) {
        await this.recalcCustomerDebt(cashFlow.partnerId, tx);
      }

      // ── 9. Recalc thêm customer của CTN nếu khác partnerId
      const ctnCustomerIds = new Set<number>();
      linkedCtns.forEach((c) => {
        if (c.customerId && c.customerId !== cashFlow.partnerId) {
          ctnCustomerIds.add(c.customerId);
        }
      });
      for (const cid of ctnCustomerIds) {
        await this.recalcCustomerDebt(cid, tx);
      }

      // [FIX-10] Recalc PurchaseOrder.paidAmount/debtAmount cho từng PO bị ảnh hưởng
      const affectedPurchaseOrderIds = new Set<number>();
      linkedPurchaseOrderPayments.forEach((p) => {
        if (p.purchaseOrderId) affectedPurchaseOrderIds.add(p.purchaseOrderId);
      });

      for (const poId of affectedPurchaseOrderIds) {
        const po = await tx.purchaseOrder.findUnique({
          where: { id: poId },
          select: { total: true, discount: true },
        });
        if (!po) continue;

        const activePayments = await tx.purchaseOrderPayment.findMany({
          where: { purchaseOrderId: poId, status: { not: 2 } },
          select: { amount: true },
        });
        const sumPayments = activePayments.reduce(
          (sum: number, p: any) => sum + Number(p.amount),
          0,
        );

        const subTotal = Number(po.total) - Number(po.discount);
        await tx.purchaseOrder.update({
          where: { id: poId },
          data: {
            paidAmount: sumPayments,
            debtAmount: Math.max(0, subTotal - sumPayments),
          },
        });
      }

      // [FIX-10] Recalc OrderSupplier.paidAmount cho từng OS bị ảnh hưởng
      const affectedOrderSupplierIds = new Set<number>();
      linkedOrderSupplierPayments.forEach((p) => {
        if (p.orderSupplierId) affectedOrderSupplierIds.add(p.orderSupplierId);
      });

      for (const osId of affectedOrderSupplierIds) {
        const os = await tx.orderSupplier.findUnique({
          where: { id: osId },
          select: { subTotal: true },
        });
        if (!os) continue;

        const activePayments = await tx.orderSupplierPayment.findMany({
          where: { orderSupplierId: osId, status: { not: 2 } },
          select: { amount: true },
        });
        const sumPayments = activePayments.reduce(
          (sum: number, p: any) => sum + Number(p.amount),
          0,
        );

        await tx.orderSupplier.update({
          where: { id: osId },
          data: {
            paidAmount: sumPayments,
            supplierDebt: Number(os.subTotal) - sumPayments,
          },
        });
      }

      // [FIX-10] Recalc Supplier.debt
      if (cashFlow.partnerType === 'S' && cashFlow.partnerId) {
        await this.recalcSupplierDebt(cashFlow.partnerId, tx);
        await this.payables!.assertCreditCoverage(tx, 'S', cashFlow.partnerId);
      }
      if (cashFlow.partnerType === 'M' && cashFlow.partnerId) await this.payables!.assertCreditCoverage(tx, 'M', cashFlow.partnerId);

      // Recalc cho supplier của PO/OS bị ảnh hưởng (nếu khác partnerId)
      const affectedSupplierIds = new Set<number>();
      for (const poId of affectedPurchaseOrderIds) {
        const po = await tx.purchaseOrder.findUnique({
          where: { id: poId },
          select: { supplierId: true },
        });
        if (po?.supplierId && po.supplierId !== cashFlow.partnerId) {
          affectedSupplierIds.add(po.supplierId);
        }
      }
      for (const osId of affectedOrderSupplierIds) {
        const os = await tx.orderSupplier.findUnique({
          where: { id: osId },
          select: { supplierId: true },
        });
        if (os?.supplierId && os.supplierId !== cashFlow.partnerId) {
          affectedSupplierIds.add(os.supplierId);
        }
      }
      for (const sid of affectedSupplierIds) {
        await this.recalcSupplierDebt(sid, tx);
      }

    return { cashFlow, updated };
  }

  async logCancellation(
    result: { cashFlow: any; updated: any },
    userId: number,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, email: true },
    });

    await this.auditLogsService.create({
      actionType: 'DELETE',
      actionCode: 'CASHFLOW_DELETE',
      entityType: 'cashflows',
      entityId: String(result.cashFlow.id),
      entityCode: result.cashFlow.code,
      category: getCategoryFromActionCode('CASHFLOW_DELETE'),
      severity: getSeverityFromActionCode('CASHFLOW_DELETE'),
      snapshot: this.buildCashFlowSnapshot(result.cashFlow),
      message: renderAuditMessage('CASHFLOW_DELETE', {
        flowType: result.cashFlow.isReceipt ? 'Thu' : 'Chi',
        cashflowCode: result.cashFlow.code,
      }),
      messageTemplate: 'CASHFLOW_DELETE',
      userId,
      userName: user?.name || user?.email || 'System',
      branchId: result.cashFlow.branchId || undefined,
    });
  }

  async createPaymentFromInvoice(
    dto: CreatePaymentDto,
    userId: number,
  ): Promise<any> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${dto.invoiceId} FOR UPDATE`;
      const invoice = await tx.invoice.findUnique({
        where: { id: dto.invoiceId },
        include: {
          customer: {
            select: {
              id: true,
              name: true,
              contactNumber: true,
              addresses: {
                where: { isDefault: true },
                take: 1,
                select: { address: true },
              },
            },
          },
        },
      });

      if (!invoice) {
        throw new Error('Không tìm thấy hóa đơn');
      }

      if (!invoice.branchId) {
        throw new Error('Hóa đơn không có thông tin chi nhánh');
      }

      const existingPayments = await tx.invoicePayment.findMany({
        where: { invoiceId: dto.invoiceId },
      });
      const paymentSequence = existingPayments.length + 1;
      const cashFlowCode = `TT${invoice.code}-${paymentSequence}`;

      const cashFlow = await tx.cashFlow.create({
        data: {
          code: cashFlowCode,
          branchId: invoice.branchId,
          isReceipt: true,
          amount: dto.amount,
          transDate: new Date(),
          method: dto.method || 'cash',
          accountId: dto.accountId,
          partnerType: 'C',
          partnerId: invoice.customerId,
          partnerName: invoice.customer?.name,
          contactNumber: invoice.customer?.contactNumber,
          address: invoice.customer?.addresses?.[0]?.address || null,
          description: `Thu tiền hóa đơn ${invoice.code} - Lần ${paymentSequence}`,
          status: 0,
          statusValue: 'Đã thanh toán',
          createdBy: userId,
          usedForFinancialReporting: 1,
        },
        include: {
          branch: {
            select: {
              id: true,
              name: true,
            },
          },
          cashFlowGroup: {
            select: {
              id: true,
              name: true,
            },
          },
          account: {
            select: {
              id: true,
              bankName: true,
              accountNumber: true,
            },
          },
          creator: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });

      const invoicePayment = await tx.invoicePayment.create({
        data: {
          code: cashFlowCode,
          invoiceId: dto.invoiceId,
          amount: dto.amount,
          paymentDate: new Date(),
          paymentMethod: dto.method || 'cash',
          accountId: dto.accountId,
          cashFlowId: cashFlow.id,
          description: `Thu tiền hóa đơn ${invoice.code}`,
          status: 1,
        },
      });

      // Tổng invoicePayment còn active (loại đã hủy)
      const payments = await tx.invoicePayment.findMany({
        where: { invoiceId: dto.invoiceId, status: { not: 2 } },
      });
      const sumPayments = payments.reduce(
        (sum: number, p: any) => sum + Number(p.amount),
        0,
      );

      // Tổng CTN còn active (manual_offset, status=4) — tránh ghi đè mất phần CTN
      const ctns = await tx.returnOrder.findMany({
        where: {
          invoiceId: dto.invoiceId,
          refundType: 'manual_offset',
          status: 4,
        },
        select: { refundAmount: true },
      });
      const sumCtns = ctns.reduce(
        (sum: number, c: any) => sum + Number(c.refundAmount),
        0,
      );

      const paidAmount = roundMoney(sumPayments + sumCtns);

      const debtAmount = roundMoney(
        Number(invoice.grandTotal) - paidAmount,
      );
      const currentStatus = invoice.status;
      let invoiceStatus = currentStatus;

      if (debtAmount <= 0) {
        // Chỉ chuyển sang COMPLETED khi đã giao thành công (DELIVERED)
        if (currentStatus === INVOICE_STATUS.DELIVERED) {
          invoiceStatus = INVOICE_STATUS.COMPLETED;
        }
      } else {
        // Hoàn tác: COMPLETED → DELIVERED
        if (currentStatus === INVOICE_STATUS.COMPLETED) {
          invoiceStatus = INVOICE_STATUS.DELIVERED;
        }
      }

      await tx.invoice.update({
        where: { id: dto.invoiceId },
        data: {
          paidAmount,
          debtAmount,
          status: invoiceStatus,
          statusValue: getStatusLabel(invoiceStatus),
        },
      });

      if (invoice.customerId) {
        // Recalc đúng chủ hóa đơn (per-customer). Trả con → trừ con; trả cha → trừ cha.
        await this.recalcCustomerDebt(invoice.customerId, tx);
      }

      return {
        invoicePayment,
        cashFlow: {
          ...cashFlow,
          branchName: cashFlow.branch?.name,
          cashFlowGroupName: cashFlow.cashFlowGroup?.name,
          creatorName: cashFlow.creator?.name,
        },
      };
    });
  }

  async getRelatedInvoicePayments(cashFlowId: number): Promise<any> {
    const cashFlow = await this.prisma.cashFlow.findUnique({
      where: { id: cashFlowId },
    });

    if (!cashFlow) {
      throw new Error('Cash flow not found');
    }

    const [
      invoicePayments,
      orderPayments,
      debtOffsets,
      purchaseOrderPayments,
      orderSupplierPayments,
    ] = await Promise.all([
      this.prisma.invoicePayment.findMany({
        where: {
          OR: [
            { code: { startsWith: cashFlow.code } },
            { cashFlowId: cashFlowId },
          ],
        },
        include: {
          invoice: {
            select: {
              id: true,
              code: true,
              grandTotal: true,
              paidAmount: true,
              debtAmount: true,
              status: true,
            },
          },
        },
        orderBy: { paymentDate: 'desc' },
      }),
      this.prisma.orderPayment.findMany({
        where: { code: { startsWith: cashFlow.code } },
        include: {
          order: {
            select: {
              id: true,
              code: true,
              grandTotal: true,
              paidAmount: true,
              debtAmount: true,
              status: true,
              orderStatus: true,
            },
          },
        },
        orderBy: { paymentDate: 'desc' },
      }),
      this.prisma.returnOrder.findMany({
        where: {
          cashFlowId: cashFlowId,
          refundType: 'manual_offset',
        },
        select: {
          id: true,
          code: true,
          refundAmount: true,
          status: true,
          statusValue: true,
          refundConfirmedAt: true,
          invoice: {
            select: {
              id: true,
              code: true,
              grandTotal: true,
              paidAmount: true,
              debtAmount: true,
              status: true,
            },
          },
        },
        orderBy: { refundConfirmedAt: 'desc' },
      }),
      // Phiếu nhập hàng (PN) liên kết — đối xứng `invoicePayments` của KH.
      // Match qua FK `cashFlowId` (Wave 2) hoặc fallback `code` startsWith.
      this.prisma.purchaseOrderPayment.findMany({
        where: {
          OR: [
            { code: { startsWith: cashFlow.code } },
            { cashFlowId: cashFlowId },
          ],
        },
        include: {
          purchaseOrder: {
            select: {
              id: true,
              code: true,
              total: true,
              subTotal: true,
              paidAmount: true,
              debtAmount: true,
              status: true,
              statusValue: true,
              isDraft: true,
              supplier: {
                select: { id: true, code: true, name: true },
              },
            },
          },
        },
        orderBy: { paymentDate: 'desc' },
      }),
      // Phiếu đặt hàng nhập (PDN) liên kết — đối xứng `orderPayments` của KH.
      this.prisma.orderSupplierPayment.findMany({
        where: {
          OR: [
            { code: { startsWith: cashFlow.code } },
            { cashFlowId: cashFlowId },
          ],
        },
        include: {
          orderSupplier: {
            select: {
              id: true,
              code: true,
              total: true,
              subTotal: true,
              paidAmount: true,
              supplierDebt: true,
              status: true,
              statusValue: true,
              supplier: {
                select: { id: true, code: true, name: true },
              },
            },
          },
        },
        orderBy: { paymentDate: 'desc' },
      }),
    ]);

    const payableAllocations = await this.prisma.payableAllocation.findMany({
      where: { batch: { cashFlowId }, targetType: 'production' },
      include: { production: { select: { id: true, code: true, totalPayable: true, paidAmount: true, debtAmount: true } } },
    });
    return {
      payableAllocations,
      invoicePayments,
      orderPayments,
      debtOffsets,
      purchaseOrderPayments,
      orderSupplierPayments,
    };
  }

  async createStandaloneCashReceipt(params: {
    branchId: number;
    amount: number;
    transDate?: string;
    description?: string;
    userId: number;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const code = await this.generateManualCode(true, 'cash', tx);
      const cashFlow = await tx.cashFlow.create({
        data: {
          code,
          branchId: params.branchId,
          cashFlowGroupId: 1,
          isReceipt: true,
          amount: params.amount,
          transDate: params.transDate ? new Date(params.transDate) : new Date(),
          method: 'cash',
          usedForFinancialReporting: 1,
          description: params.description || 'Thu bán đồ kho',
          status: 0,
          statusValue: 'Đã thanh toán',
          createdBy: params.userId,
          collectorUserId: params.userId,
        },
      });
      return { cashFlow };
    }, CODE_LOCK_TX_OPTIONS);
  }

  private async generateManualCode(
    isReceipt: boolean,
    method: string,
    tx: any,
  ): Promise<string> {
    let prefix = '';

    if (isReceipt) {
      if (method === 'cash') {
        prefix = 'TT';
      } else if (method === 'transfer') {
        prefix = 'TT';
      } else if (method === 'ewallet') {
        prefix = 'TT';
      } else {
        prefix = 'TT';
      }
    } else {
      if (method === 'cash') {
        prefix = 'PCM';
      } else if (method === 'transfer') {
        prefix = 'PCNH';
      } else if (method === 'ewallet') {
        prefix = 'PCVDT';
      } else {
        prefix = 'PC';
      }
    }

    // Khóa chung mọi mã phiếu thu/chi (xem cash-flow-code.util) rồi lấy số
    // của phiếu mới tạo nhất + 1 — giữ cách đánh số cũ, nhưng bằng 1 truy vấn
    // thay vì tải mọi mã về JS.
    await lockCashFlowCodes(tx);
    const latest = await latestCashFlowCodeNumber(tx, prefix, isReceipt);
    return firstFreeCashFlowCode(
      tx,
      prefix,
      latest + 1,
      'Không thể tạo mã phiếu thu/chi duy nhất',
    );
  }

  async getOpeningBalance(filters: any) {
    const { startDate } = filters;

    if (!startDate) {
      return 0;
    }

    // Tôn trọng các filter (chi nhánh, phương thức, tài khoản, người tạo, ...)
    // nhưng KHÔNG dùng khoảng ngày của filter — tồn đầu kỳ là số dư TRƯỚC startDate.
    const where = await this.buildCashFlowExportWhere(
      filters as CashFlowQueryDto,
    );
    where.status = 0; // chỉ tính phiếu đã thanh toán
    where.transDate = { lt: new Date(startDate) };

    const grouped = await this.prisma.cashFlow.groupBy({
      by: ['isReceipt'],
      where,
      _sum: { amount: true },
    });

    let receipts = 0;
    let payments = 0;
    for (const g of grouped) {
      const amt = Number(g._sum.amount || 0);
      if (g.isReceipt) receipts = amt;
      else payments = amt;
    }

    return receipts - payments;
  }

  // Tổng thu / tổng chi trên TOÀN BỘ tập đã lọc (không phân trang).
  // Loại trừ phiếu đã hủy (status = 2) — khớp với cách FE tính trước đây.
  async getSummary(query: CashFlowQueryDto, currentUser?: any) {
    const where = await this.buildCashFlowExportWhere(query);
    where.status = { not: 2 };

    if (currentUser && !currentUser.canViewOtherStaffData) {
      where.createdBy = currentUser.id;
    }

    const grouped = await this.prisma.cashFlow.groupBy({
      by: ['isReceipt'],
      where,
      _sum: { amount: true },
    });

    let totalReceipt = 0;
    let totalPayment = 0;
    for (const g of grouped) {
      const amt = Number(g._sum.amount || 0);
      if (g.isReceipt) totalReceipt = amt;
      else totalPayment = amt;
    }

    return { totalReceipt, totalPayment };
  }

  async createCustomerPayment(dto: CreateCustomerPaymentDto, userId: number) {
    return this.prisma.$transaction(async (tx) => {
      // Khóa mã phiếu thu/chi TRƯỚC mọi khóa/ghi khác trong giao dịch này
      // (xem cash-flow-code.util) để không có 2 giao dịch chờ nhau.
      await lockCashFlowCodes(tx);
      const customer = await tx.customer.findUnique({
        where: { id: dto.customerId },
        select: {
          id: true,
          name: true,
          contactNumber: true,
          addresses: {
            where: { isDefault: true },
            take: 1,
            select: { address: true },
          },
          totalDebt: true,
        },
      });

      const childIds = await tx.customer.findMany({
        where: { parentId: dto.customerId },
        select: { id: true },
      });
      const allCustomerIds = [
        dto.customerId,
        ...childIds.map((c: any) => c.id),
      ];

      if (!customer) throw new Error('Không tìm thấy khách hàng');
      if (!dto.branchId) throw new Error('Vui lòng chọn chi nhánh');

      // Tiền gắn hóa đơn không được vượt số tiền thu: nếu không, hóa đơn ghi
      // đã thu nhiều hơn phiếu thu → nợ khách còn mà không hóa đơn nào chứa.
      const invoiceAllocTotal = dto.allocateToInvoices
        ? (dto.invoices || []).reduce(
            (sum, item) => sum + Number(item.amount),
            0,
          )
        : 0;
      if (
        Math.round(invoiceAllocTotal * 100) >
        Math.round(Number(dto.totalAmount) * 100)
      ) {
        throw new BadRequestException(
          `Tổng tiền gắn vào hóa đơn (${invoiceAllocTotal}) vượt số tiền thu (${dto.totalAmount})`,
        );
      }

      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true },
      });

      // ── 1. Xử lý invoice allocations — CHƯA tạo cashflow ──
      const invoicePayments: any[] = [];
      const amountPerCustomer = new Map<number, number>();
      const paymentIdsByCustomer = new Map<number, number[]>();
      const ctnIdsByCustomer = new Map<number, number[]>();

      const invoiceIds = [
        ...new Set([
          ...(dto.invoices || []).map((item) => item.invoiceId),
          ...(dto.debtOffsets || []).map((item) => item.invoiceId),
        ]),
      ].sort((a, b) => a - b);
      for (const invoiceId of invoiceIds) {
        await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${invoiceId} FOR UPDATE`;
      }

      if (dto.allocateToInvoices && dto.invoices && dto.invoices.length > 0) {
        for (const invoice of dto.invoices) {
          const invoiceData = await tx.invoice.findUnique({
            where: { id: invoice.invoiceId },
            include: { payments: true },
          });

          if (!invoiceData) {
            throw new Error(`Không tìm thấy hóa đơn ID ${invoice.invoiceId}`);
          }

          // ← SỬA: dùng allCustomerIds
          const belongsToCustomer = allCustomerIds.includes(
            invoiceData.customerId!,
          );
          if (!belongsToCustomer) {
            throw new Error(
              `Hóa đơn ${invoiceData.code} không thuộc về khách hàng này`,
            );
          }

          const currentDebt = Number(invoiceData.debtAmount);
          if (roundMoney(invoice.amount) > roundMoney(currentDebt)) {
            throw new Error(
              `Số tiền thanh toán ${invoice.amount} vượt quá công nợ ${currentDebt} của hóa đơn ${invoiceData.code}`,
            );
          }

          const existingPayments = await tx.invoicePayment.findMany({
            where: { invoiceId: invoice.invoiceId },
          });
          const paymentSequence = existingPayments.length + 1;
          const paymentCode = `TT${invoiceData.code}-${paymentSequence}`;

          const payment = await tx.invoicePayment.create({
            data: {
              code: paymentCode,
              invoiceId: invoice.invoiceId,
              amount: invoice.amount,
              paymentDate: dto.transDate ? new Date(dto.transDate) : new Date(),
              paymentMethod: dto.method,
              accountId: dto.accountId,
              description:
                dto.description ||
                `Thu tiền hóa đơn ${invoiceData.code} - Lần ${paymentSequence}`,
              status: 1,
              cashFlowId: null, // ← SỬA: gán sau khi tạo cashflow
            },
          });

          invoicePayments.push(payment);

          // ← THÊM: gom theo customer
          const invCustId = invoiceData.customerId!;
          amountPerCustomer.set(
            invCustId,
            roundMoney(
              (amountPerCustomer.get(invCustId) || 0) + invoice.amount,
            ),
          );
          const ids = paymentIdsByCustomer.get(invCustId) || [];
          ids.push(payment.id);
          paymentIdsByCustomer.set(invCustId, ids);

          // Update invoice (GIỮ NGUYÊN)
          const newPaidAmount = roundMoney(
            Number(invoiceData.paidAmount) + invoice.amount,
          );
          const newDebtAmount = Math.max(
            0,
            roundMoney(Number(invoiceData.debtAmount) - invoice.amount),
          );

          const currentInvStatus = invoiceData.status;
          let newInvStatus = currentInvStatus;

          if (newDebtAmount <= 0) {
            // Chỉ chuyển sang COMPLETED khi đã giao thành công (DELIVERED)
            if (currentInvStatus === INVOICE_STATUS.DELIVERED) {
              newInvStatus = INVOICE_STATUS.COMPLETED;
            }
          } else {
            // Hoàn tác: COMPLETED → DELIVERED
            if (currentInvStatus === INVOICE_STATUS.COMPLETED) {
              newInvStatus = INVOICE_STATUS.DELIVERED;
            }
          }

          await tx.invoice.update({
            where: { id: invoice.invoiceId },
            data: {
              paidAmount: newPaidAmount,
              debtAmount: newDebtAmount,
              status: newInvStatus,
              statusValue: getStatusLabel(newInvStatus),
            },
          });
        }
      }

      // ── 2. Xử lý debt offsets — GIỮ NGUYÊN logic, chỉ sửa belongsToCustomer + customerId trên CTN ──
      if (dto.debtOffsets && dto.debtOffsets.length > 0) {
        for (const debtOffset of dto.debtOffsets) {
          const invoiceData = await tx.invoice.findUnique({
            where: { id: debtOffset.invoiceId },
          });

          if (!invoiceData) {
            throw new Error(
              `Không tìm thấy hóa đơn ID ${debtOffset.invoiceId}`,
            );
          }

          // ← SỬA: dùng allCustomerIds
          const belongsToCustomer = allCustomerIds.includes(
            invoiceData.customerId!,
          );
          if (!belongsToCustomer) {
            throw new Error(`Hóa đơn không thuộc về khách hàng này`);
          }

          if (
            roundMoney(debtOffset.amount) >
            roundMoney(Number(invoiceData.debtAmount))
          ) {
            throw new Error(
              `Số tiền cấn trừ ${debtOffset.amount} vượt quá công nợ ${invoiceData.debtAmount} của hóa đơn ${invoiceData.code}`,
            );
          }

          const lastCtn = await tx.returnOrder.findFirst({
            where: { refundType: 'manual_offset' },
            orderBy: { id: 'desc' },
            select: { code: true },
          });
          let nextCtnNum = 1;
          if (lastCtn?.code?.startsWith('CTN')) {
            nextCtnNum = parseInt(lastCtn.code.slice(3)) + 1;
          }
          const ctnCode = `CTN${nextCtnNum.toString().padStart(6, '0')}`;

          const newPaidAmount = roundMoney(
            Number(invoiceData.paidAmount) + debtOffset.amount,
          );
          const newDebtAmount = Math.max(
            0,
            roundMoney(Number(invoiceData.debtAmount) - debtOffset.amount),
          );
          const currentInvStatus2 = invoiceData.status;
          let invoiceStatus = currentInvStatus2;

          if (newDebtAmount <= 0) {
            // Chỉ chuyển sang COMPLETED khi đã giao thành công (DELIVERED)
            if (currentInvStatus2 === INVOICE_STATUS.DELIVERED) {
              invoiceStatus = INVOICE_STATUS.COMPLETED;
            }
          } else {
            // Hoàn tác: COMPLETED → DELIVERED
            if (currentInvStatus2 === INVOICE_STATUS.COMPLETED) {
              invoiceStatus = INVOICE_STATUS.DELIVERED;
            }
          }

          await tx.invoice.update({
            where: { id: debtOffset.invoiceId },
            data: {
              paidAmount: newPaidAmount,
              debtAmount: newDebtAmount,
              status: invoiceStatus,
              statusValue: getStatusLabel(invoiceStatus),
            },
          });

          const createdCtn = await tx.returnOrder.create({
            data: {
              code: ctnCode,
              invoiceId: debtOffset.invoiceId,
              customerId: invoiceData.customerId!, // ← SỬA: dùng chủ hóa đơn, không phải dto.customerId
              parentCustomerId: dto.customerId,
              branchId: dto.branchId,
              status: 4,
              statusValue: 'Hoàn thành',
              totalReturnAmount: 0,
              refundAmount: debtOffset.amount,
              refundType: 'manual_offset',
              refundConfirmedBy: userId,
              refundConfirmedByName: user?.name || 'System',
              refundConfirmedAt: dto.transDate
                ? new Date(dto.transDate)
                : new Date(),
              customerDebtSnapshot: 0, // sẽ được cập nhật sau recalculate
              createdBy: userId,
              createdByName: user?.name || 'System',
            },
          });

          // ← THÊM: gom CTN id theo customer chủ hóa đơn để link sang cashflow sau
          const ctnCustId = invoiceData.customerId!;
          const existingCtnIds = ctnIdsByCustomer.get(ctnCustId) || [];
          existingCtnIds.push(createdCtn.id);
          ctnIdsByCustomer.set(ctnCustId, existingCtnIds);
        }

        // Consume overpaid invoices (GIỮ NGUYÊN logic)
        let creditToConsume = dto.debtOffsets.reduce(
          (sum: number, d: any) => sum + d.amount,
          0,
        );
        if (creditToConsume > 0) {
          const overpaidInvoices = await tx.invoice.findMany({
            where: {
              customerId: { in: allCustomerIds },
              debtAmount: { lt: 0 },
              status: { not: 2 },
            },
            select: { id: true, debtAmount: true, status: true },
            orderBy: { purchaseDate: 'asc' },
          });

          for (const inv of overpaidInvoices) {
            if (creditToConsume <= 0) break;
            const available = Math.abs(Number(inv.debtAmount));
            const consume = Math.min(available, creditToConsume);
            await tx.invoice.update({
              where: { id: inv.id },
              data: {
                debtAmount: roundMoney(Number(inv.debtAmount) + consume),
                status: 1,
                statusValue: 'Hoàn thành',
              },
            });
            creditToConsume = roundMoney(creditToConsume - consume);
          }
        }
      }

      // ── 3. Tạo cashflow(s) — TÁCH THEO CUSTOMER ──
      const cashFlows: any[] = [];

      if (dto.totalAmount > 0) {
        if (
          amountPerCustomer.size <= 1 &&
          (amountPerCustomer.size === 0 ||
            amountPerCustomer.has(dto.customerId))
        ) {
          // Case đơn giản: tất cả invoice thuộc 1 customer (hoặc không allocate) → 1 cashflow
          const code = await this.generateSafeCashFlowCode(true, tx);
          const cf = await tx.cashFlow.create({
            data: {
              code,
              branchId: dto.branchId,
              cashFlowGroupId: 1,
              isReceipt: true,
              amount: dto.totalAmount,
              transDate: dto.transDate ? new Date(dto.transDate) : new Date(),
              method: dto.method || 'cash',
              accountId: dto.accountId,
              partnerType: 'C',
              partnerId: dto.customerId,
              partnerName: customer.name,
              contactNumber: customer.contactNumber,
              address: customer.addresses?.[0]?.address || null,
              description: dto.description || 'Thu tiền khách hàng',
              status: 0,
              statusValue: 'Đã thanh toán',
              createdBy: userId,
              collectorUserId: dto.collectorUserId || userId,
              usedForFinancialReporting: 1,
              customerDebtSnapshot: 0,
              sepayReferenceCode: dto.sepayReferenceCode || null,
            },
          });
          cashFlows.push(cf);

          // Link tất cả invoice payments vào cashflow này
          const allPaymentIds = invoicePayments.map((p: any) => p.id);
          if (allPaymentIds.length > 0) {
            await tx.invoicePayment.updateMany({
              where: { id: { in: allPaymentIds } },
              data: { cashFlowId: cf.id },
            });
          }

          // ← THÊM: link tất cả CTN debt-offset vào cashflow này
          const allCtnIds: number[] = [];
          for (const ids of ctnIdsByCustomer.values()) {
            allCtnIds.push(...ids);
          }
          if (allCtnIds.length > 0) {
            await tx.returnOrder.updateMany({
              where: { id: { in: allCtnIds } },
              data: { cashFlowId: cf.id },
            });
          }
        } else {
          // Case mixed: invoice thuộc nhiều customer → tách cashflow per customer.
          // Phần tiền thu không gắn hóa đơn nào ghi vào phiếu thu của khách đứng
          // thu (khách cha); trước đây phần này bị bỏ mất.
          const allocated = [...amountPerCustomer.values()].reduce(
            (sum, amount) => sum + amount,
            0,
          );
          const unallocated = roundMoney(
            Number(dto.totalAmount) - allocated,
          );
          if (Math.round(unallocated * 100) > 0) {
            amountPerCustomer.set(
              dto.customerId,
              roundMoney(
                (amountPerCustomer.get(dto.customerId) || 0) + unallocated,
              ),
            );
          }
          for (const [custId, custAmount] of amountPerCustomer) {
            const custData =
              custId === dto.customerId
                ? customer
                : await tx.customer.findUnique({
                    where: { id: custId },
                    select: {
                      name: true,
                      contactNumber: true,
                      addresses: {
                        where: { isDefault: true },
                        take: 1,
                        select: { address: true },
                      },
                    },
                  });

            const code = await this.generateSafeCashFlowCode(true, tx);
            const cf = await tx.cashFlow.create({
              data: {
                code,
                branchId: dto.branchId,
                cashFlowGroupId: 1,
                isReceipt: true,
                amount: custAmount,
                transDate: dto.transDate ? new Date(dto.transDate) : new Date(),
                method: dto.method || 'cash',
                accountId: dto.accountId,
                partnerType: 'C',
                partnerId: custId, // ← partnerId = chủ hóa đơn
                partnerName: custData?.name || customer.name,
                contactNumber: custData?.contactNumber || null,
                address: (custData as any)?.addresses?.[0]?.address || null,
                description: dto.description || `Thu tiền khách hàng`,
                status: 0,
                statusValue: 'Đã thanh toán',
                createdBy: userId,
                collectorUserId: dto.collectorUserId || userId,
                usedForFinancialReporting: 1,
                customerDebtSnapshot: 0,
                sepayReferenceCode: dto.sepayReferenceCode || null,
              },
            });
            cashFlows.push(cf);

            // Link invoice payments of this customer to this cashflow
            const paymentIds = paymentIdsByCustomer.get(custId) || [];
            if (paymentIds.length > 0) {
              await tx.invoicePayment.updateMany({
                where: { id: { in: paymentIds } },
                data: { cashFlowId: cf.id },
              });
            }

            // ← THÊM: link CTN debt-offset của customer này vào cashflow của customer này
            const ctnIds = ctnIdsByCustomer.get(custId) || [];
            if (ctnIds.length > 0) {
              await tx.returnOrder.updateMany({
                where: { id: { in: ctnIds } },
                data: { cashFlowId: cf.id },
              });
            }
          }
        }
      }

      // ── 4. Recalculate debt cho tất cả customer bị ảnh hưởng ──
      const affectedCustomerIds = new Set<number>([dto.customerId]);
      for (const custId of amountPerCustomer.keys()) {
        affectedCustomerIds.add(custId);
      }
      if (dto.debtOffsets) {
        for (const offset of dto.debtOffsets) {
          const invData = await tx.invoice.findUnique({
            where: { id: offset.invoiceId },
            select: { customerId: true },
          });
          if (invData?.customerId) affectedCustomerIds.add(invData.customerId);
        }
      }

      for (const cid of affectedCustomerIds) {
        const newDebt = await this.recalcCustomerDebt(cid, tx);

        const cfForCust = cashFlows.find((cf: any) => cf.partnerId === cid);
        if (cfForCust) {
          await tx.cashFlow.update({
            where: { id: cfForCust.id },
            data: { customerDebtSnapshot: newDebt },
          });
        }
      }

      return {
        cashFlow: cashFlows[0] || null,
        invoicePayments,
      };
    }, CODE_LOCK_TX_OPTIONS);
  }

  /**
   * Trả tiền NCC bulk cho nhiều phiếu nhập (PN). Đối xứng
   * `createCustomerPayment`. Cụ thể đảo logic:
   *   - partnerType 'C' → 'S'
   *   - cashFlowGroupId 1 → 9 (chi NCC)
   *   - isReceipt true → false
   *   - Invoice → PurchaseOrder
   *   - InvoicePayment → PurchaseOrderPayment (PCPN)
   *   - allocateToInvoices → allocateToPurchaseOrders
   *   - debtOffsets cho NCC: tạo SupplierReturn `manual_offset` (chưa
   *     implement nhánh này — tương tự CTN của KH cần thêm logic riêng,
   *     hiện chỉ throw để FE biết)
   *
   * Đơn giản hóa so với KH: PurchaseOrder không có cha-con như Customer
   * (Customer có parentId), nên không cần split cashflow theo nhiều
   * partner — luôn 1 cashflow.
   */
  async createSupplierPayment(dto: CreateSupplierPaymentDto, userId: number) {
    if (dto.allocations !== undefined) {
      if (!dto.requestKey || !dto.branchId || !['cash', 'transfer'].includes(dto.method)) {
        throw new BadRequestException('Thiếu mã yêu cầu, chi nhánh hoặc phương thức thanh toán');
      }
      return this.payables!.pay('S', dto.supplierId, {
        ...dto, requestKey: dto.requestKey, branchId: dto.branchId, allocations: dto.allocations,
      }, userId);
    }
    return this.prisma.$transaction(async (tx) => {
      // Khóa mã phiếu thu/chi TRƯỚC mọi khóa/ghi khác trong giao dịch này
      // (xem cash-flow-code.util) để không có 2 giao dịch chờ nhau.
      await lockCashFlowCodes(tx);
      // Mã PCPN (generatePCPNCodeBulk) sinh sau khi khóa dòng NCC → lấy khóa
      // mã thanh toán NCC ngay đây, đúng thứ tự trong cash-flow-code.util.
      await lockSupplierPaymentCodes(tx);
      await tx.$queryRaw`SELECT id FROM suppliers WHERE id = ${dto.supplierId} FOR UPDATE`;
      if (dto.debtOffsets?.length) {
        const available = (await this.payables!.summary(tx, 'S', dto.supplierId)).availableCredit;
        if (dto.debtOffsets.reduce((sum, row) => sum + row.amount, 0) > available + 0.005) {
          throw new BadRequestException('Tiền cấn vượt ứng trước còn lại');
        }
      }
      const supplier = await tx.supplier.findUnique({
        where: { id: dto.supplierId },
        select: {
          id: true,
          name: true,
          contactNumber: true,
          address: true,
          debt: true,
        },
      });

      if (!supplier) throw new Error('Không tìm thấy nhà cung cấp');
      if (!dto.branchId) throw new Error('Vui lòng chọn chi nhánh');

      // ── 1. Allocate vào PurchaseOrder ──────────────────────────────────
      const createdPaymentIds: number[] = [];
      let allocatedTotal = 0;

      if (
        dto.allocateToPurchaseOrders &&
        dto.purchaseOrders &&
        dto.purchaseOrders.length > 0
      ) {
        for (const po of dto.purchaseOrders) {
          const poData = await tx.purchaseOrder.findUnique({
            where: { id: po.purchaseOrderId },
            include: {
              payments: { where: { status: { not: 2 } } },
              supplierReturns: {
                where: { status: 3, refundType: 'manual_offset' },
              },
            },
          });

          if (!poData) {
            throw new Error(
              `Không tìm thấy phiếu nhập ID ${po.purchaseOrderId}`,
            );
          }
          if (poData.supplierId !== dto.supplierId) {
            throw new Error(`Phiếu nhập ${poData.code} không thuộc về NCC này`);
          }

          const currentDebt = Number(poData.debtAmount);
          const isCNY = poData.currency === 'CNY';
          if (isCNY) {
            if (
              po.exchangeRate == null ||
              Number(po.exchangeRate) <= 0 ||
              po.foreignAmount == null ||
              Number(po.foreignAmount) <= 0
            ) {
              throw new Error(
                `Phiếu nhập ${poData.code} dùng CNY, vui lòng gửi đủ tỉ giá và số tiền CNY`,
              );
            }
            const convertedAmount = Math.round(
              Number(po.foreignAmount) * Number(po.exchangeRate),
            );
            if (convertedAmount !== po.amount) {
              throw new Error(
                `Số tiền quy đổi của phiếu nhập ${poData.code} không khớp`,
              );
            }
            const originalRate = Number(poData.exchangeRate) || 1;
            const foreignTotal = Number(poData.subTotal) / originalRate;
            const foreignPaid = poData.payments.reduce(
              (sum: number, payment: any) =>
                sum +
                (payment.foreignAmount != null
                  ? Number(payment.foreignAmount)
                  : Number(payment.amount) / originalRate),
              0,
            );
            const foreignOffset = poData.supplierReturns.reduce(
              (sum: number, offset: any) =>
                sum +
                (offset.refundedForeignAmount != null
                  ? Number(offset.refundedForeignAmount)
                  : Number(offset.refundedAmount) / originalRate),
              0,
            );
            const requestOffset = dto.debtOffsets?.find(
              (offset) => offset.purchaseOrderId === po.purchaseOrderId,
            );
            const requestForeignTotal =
              Number(po.foreignAmount) +
              Number(requestOffset?.foreignAmount || 0);
            const foreignDebt = Math.max(
              0,
              foreignTotal - foreignPaid - foreignOffset,
            );
            if (requestForeignTotal - foreignDebt > 0.001) {
              throw new Error(
                `Tổng thanh toán và cấn trừ ${requestForeignTotal} CNY vượt quá công nợ ${foreignDebt} CNY của phiếu nhập ${poData.code}`,
              );
            }
          } else if (po.exchangeRate != null || po.foreignAmount != null) {
            throw new Error(
              `Phiếu nhập ${poData.code} dùng VND, không được gửi số tiền CNY`,
            );
          }
          if (po.amount > currentDebt) {
            throw new Error(
              `Số tiền thanh toán ${po.amount} vượt quá công nợ ${currentDebt} của phiếu nhập ${poData.code}`,
            );
          }

          // Generate code PCPN — đối xứng `TT{invoiceCode}-N` của KH
          const paymentCode = await this.generatePCPNCodeBulk(tx);

          const payment = await tx.purchaseOrderPayment.create({
            data: {
              code: paymentCode,
              purchaseOrderId: po.purchaseOrderId,
              amount: po.amount,
              paymentDate: dto.transDate ? new Date(dto.transDate) : new Date(),
              paymentMethod: dto.method,
              accountId: dto.accountId,
              description:
                dto.description || `Chi tiền nhập hàng ${poData.code}`,
              status: 1,
              statusValue: 'Đã thanh toán',
              cashFlowId: null,
              exchangeRate:
                po.exchangeRate != null ? Number(po.exchangeRate) : null,
              foreignAmount:
                po.foreignAmount != null ? Number(po.foreignAmount) : null,
            },
          });

          createdPaymentIds.push(payment.id);
          allocatedTotal += po.amount;

          // Recompute paidAmount + debtAmount của PN
          const allActivePayments = await tx.purchaseOrderPayment.findMany({
            where: { purchaseOrderId: po.purchaseOrderId, status: { not: 2 } },
            select: { amount: true },
          });
          const newPaidAmount = allActivePayments.reduce(
            (s: number, p: any) => s + Number(p.amount),
            0,
          );
          const manualOffsets = await tx.supplierReturn.findMany({
            where: {
              purchaseOrderId: po.purchaseOrderId,
              status: 3,
              refundType: 'manual_offset',
            },
            select: { refundedAmount: true },
          });
          const totalManualOffset = manualOffsets.reduce(
            (sum: number, offset: any) => sum + Number(offset.refundedAmount),
            0,
          );
          const totalSettled = newPaidAmount + totalManualOffset;
          const newDebt = Number(poData.subTotal) - totalSettled;
          await tx.purchaseOrder.update({
            where: { id: po.purchaseOrderId },
            data: {
              paidAmount: totalSettled,
              debtAmount: newDebt,
              supplierDebt: newDebt,
            },
          });
        }
      }

      // Validate tổng allocate khớp với totalAmount nếu user dùng allocate
      if (
        dto.allocateToPurchaseOrders &&
        Math.abs(allocatedTotal - dto.totalAmount) > 0.01
      ) {
        // Cho phép NHỎ HƠN totalAmount (phần dư = "trả thừa" — thành credit
        // với NCC). Nếu LỚN HƠN thì lỗi rõ ràng.
        if (allocatedTotal > dto.totalAmount) {
          throw new Error(
            `Tổng phân bổ ${allocatedTotal} vượt quá số tiền thanh toán ${dto.totalAmount}`,
          );
        }
      }

      // ── 1b. Xử lý debtOffsets (cấn trừ tiền trả thừa) ──────────────────────
      // Đối xứng `createCustomerPayment` (debtOffsets): khi đã trả NCC dư, phần
      // dư được "cấn trừ" vào các PN còn nợ. Mỗi offset tạo 1 SupplierReturn
      // `manual_offset` (status=3 COMPLETED) để ghi vết — KHÔNG vào Formula B
      // (đã loại manual_offset ở SUPPLIER_DEBT_SR_WHERE), chỉ giảm
      // PurchaseOrder.debtAmount giống InvoicePayment giảm Invoice.debtAmount.
      const createdManualOffsetIds: number[] = [];
      if (dto.debtOffsets && dto.debtOffsets.length > 0) {
        const offsetUser = await tx.user.findUnique({
          where: { id: userId },
          select: { name: true },
        });

        for (const debtOffset of dto.debtOffsets) {
          const poData = await tx.purchaseOrder.findUnique({
            where: { id: debtOffset.purchaseOrderId },
            include: {
              payments: { where: { status: { not: 2 } } },
              supplierReturns: {
                where: { status: 3, refundType: 'manual_offset' },
              },
            },
          });

          if (!poData) {
            throw new Error(
              `Không tìm thấy phiếu nhập ID ${debtOffset.purchaseOrderId}`,
            );
          }
          if (poData.supplierId !== dto.supplierId) {
            throw new Error(`Phiếu nhập ${poData.code} không thuộc về NCC này`);
          }
          const isCNY = poData.currency === 'CNY';
          if (isCNY) {
            if (
              debtOffset.exchangeRate == null ||
              Number(debtOffset.exchangeRate) <= 0 ||
              debtOffset.foreignAmount == null ||
              Number(debtOffset.foreignAmount) <= 0
            ) {
              throw new Error(
                `Phiếu nhập ${poData.code} dùng CNY, vui lòng gửi đủ tỉ giá và số tiền cấn trừ CNY`,
              );
            }
            const convertedAmount = Math.round(
              Number(debtOffset.foreignAmount) *
                Number(debtOffset.exchangeRate),
            );
            if (convertedAmount !== debtOffset.amount) {
              throw new Error(
                `Số tiền cấn trừ quy đổi của phiếu nhập ${poData.code} không khớp`,
              );
            }
            const originalRate = Number(poData.exchangeRate) || 1;
            const foreignTotal = Number(poData.subTotal) / originalRate;
            const foreignPaid = poData.payments.reduce(
              (sum: number, payment: any) =>
                sum +
                (payment.foreignAmount != null
                  ? Number(payment.foreignAmount)
                  : Number(payment.amount) / originalRate),
              0,
            );
            const foreignOffset = poData.supplierReturns.reduce(
              (sum: number, offset: any) =>
                sum +
                (offset.refundedForeignAmount != null
                  ? Number(offset.refundedForeignAmount)
                  : Number(offset.refundedAmount) / originalRate),
              0,
            );
            const foreignDebt = Math.max(
              0,
              foreignTotal - foreignPaid - foreignOffset,
            );
            if (Number(debtOffset.foreignAmount) - foreignDebt > 0.001) {
              throw new Error(
                `Số tiền cấn trừ ${debtOffset.foreignAmount} CNY vượt quá công nợ ${foreignDebt} CNY của phiếu nhập ${poData.code}`,
              );
            }
          } else if (
            debtOffset.exchangeRate != null ||
            debtOffset.foreignAmount != null
          ) {
            throw new Error(
              `Phiếu nhập ${poData.code} dùng VND, không được gửi số tiền cấn trừ CNY`,
            );
          }
          if (debtOffset.amount > Number(poData.debtAmount)) {
            throw new Error(
              `Số tiền cấn trừ ${debtOffset.amount} vượt quá công nợ ${poData.debtAmount} của phiếu nhập ${poData.code}`,
            );
          }

          const newPaidAmount = Number(poData.paidAmount) + debtOffset.amount;
          const newDebtAmount = Math.max(
            0,
            Number(poData.debtAmount) - debtOffset.amount,
          );
          await tx.purchaseOrder.update({
            where: { id: debtOffset.purchaseOrderId },
            data: {
              paidAmount: newPaidAmount,
              debtAmount: newDebtAmount,
              supplierDebt: newDebtAmount,
            },
          });

          const ctnCode = await this.generateCTNCCCode(tx);
          const createdCtn = await tx.supplierReturn.create({
            data: {
              code: ctnCode,
              mode: 'by_purchase_order',
              purchaseOrderId: debtOffset.purchaseOrderId,
              supplierId: dto.supplierId,
              branchId: dto.branchId,
              status: 3, // COMPLETED
              statusValue: 'Hoàn thành',
              currency: isCNY ? 'CNY' : 'VND',
              exchangeRate: isCNY ? Number(debtOffset.exchangeRate) : 1,
              totalReturnAmount: 0,
              totalForeignReturnAmount: isCNY ? 0 : null,
              refundAmount: debtOffset.amount,
              refundForeignAmount: isCNY
                ? Number(debtOffset.foreignAmount)
                : null,
              refundType: 'manual_offset',
              refundedAmount: debtOffset.amount,
              refundedForeignAmount: isCNY
                ? Number(debtOffset.foreignAmount)
                : null,
              refundConfirmedBy: userId,
              refundConfirmedByName: offsetUser?.name || 'System',
              refundConfirmedAt: dto.transDate
                ? new Date(dto.transDate)
                : new Date(),
              createdBy: userId,
              createdByName: offsetUser?.name || 'System',
            },
          });
          createdManualOffsetIds.push(createdCtn.id);
        }

        // Consume PN bị trả thừa (debtAmount < 0): đối xứng `createCustomerPayment`
        // consume overpaid invoices. Đưa debtAmount âm về 0 bằng phần credit.
        let creditToConsume = dto.debtOffsets.reduce(
          (sum: number, d: any) => sum + d.amount,
          0,
        );
        if (creditToConsume > 0) {
          const overpaidPOs = await tx.purchaseOrder.findMany({
            where: {
              supplierId: dto.supplierId,
              debtAmount: { lt: 0 },
              ...SUPPLIER_DEBT_PO_WHERE,
            },
            select: { id: true, debtAmount: true },
            orderBy: { purchaseDate: 'asc' },
          });

          for (const po of overpaidPOs) {
            if (creditToConsume <= 0) break;
            const available = Math.abs(Number(po.debtAmount));
            const consume = Math.min(available, creditToConsume);
            await tx.purchaseOrder.update({
              where: { id: po.id },
              data: { debtAmount: Number(po.debtAmount) + consume },
            });
            creditToConsume = roundMoney(creditToConsume - consume);
          }
        }
      }

      // ── 2. Tạo CashFlow chi NCC ─────────────────────────────────────────
      let cashFlow: any = null;
      if (dto.totalAmount > 0) {
        const code = await this.generateSafeCashFlowCode(false, tx);

        // Snapshot tiền tệ: nếu có PO nào là ngoại tệ (foreignAmount != null)
        // → CashFlow được đánh dấu CNY với tổng foreignAmount. Rate lấy từ PO
        // đầu tiên có foreignAmount (giả định đồng nhất 1 phiếu chi).
        const foreignPOs =
          dto.purchaseOrders?.filter(
            (po) => po.foreignAmount != null && po.exchangeRate != null,
          ) || [];
        const isAnyForeign = foreignPOs.length > 0;
        const isAllForeign =
          isAnyForeign &&
          foreignPOs.length === (dto.purchaseOrders?.length || 0) &&
          Math.abs(allocatedTotal - dto.totalAmount) <= 0.01;
        const firstForeign = foreignPOs[0];
        const totalForeignAmount = foreignPOs.reduce(
          (s, po) => s + Number(po.foreignAmount || 0),
          0,
        );

        cashFlow = await tx.cashFlow.create({
          data: {
            code,
            branchId: dto.branchId,
            cashFlowGroupId: 9,
            isReceipt: false,
            amount: dto.totalAmount,
            currency: isAllForeign ? 'CNY' : 'VND',
            exchangeRate:
              isAllForeign && firstForeign
                ? Number(firstForeign.exchangeRate)
                : 1,
            foreignAmount: isAllForeign ? totalForeignAmount : null,
            transDate: dto.transDate ? new Date(dto.transDate) : new Date(),
            method: dto.method || 'cash',
            accountId: dto.accountId,
            partnerType: 'S',
            partnerId: dto.supplierId,
            partnerName: supplier.name,
            contactNumber: supplier.contactNumber,
            address: supplier.address,
            description: dto.description || 'Chi tiền nhà cung cấp',
            status: 0,
            statusValue: 'Đã thanh toán',
            createdBy: userId,
            collectorUserId: dto.collectorUserId || userId,
            usedForFinancialReporting: 1,
            supplierDebtSnapshot: null,
          },
        });

        // Link tất cả PurchaseOrderPayment vào cashflow vừa tạo
        if (createdPaymentIds.length > 0) {
          await tx.purchaseOrderPayment.updateMany({
            where: { id: { in: createdPaymentIds } },
            data: { cashFlowId: cashFlow.id },
          });
        }

        // Link các SupplierReturn manual_offset (CTNCC) vào cashflow — đối xứng
        // link CTN bên KH (cashflows.service.ts CTN→cashFlowId).
        if (createdManualOffsetIds.length > 0) {
          await tx.supplierReturn.updateMany({
            where: { id: { in: createdManualOffsetIds } },
            data: { cashFlowId: cashFlow.id },
          });
        }
      }

      // ── 3. Recalc Supplier.debt ─────────────────────────────────────────
      await this.recalcSupplierDebt(dto.supplierId, tx);

      // ── 4. Snapshot supplier debt vào cashflow ──────────────────────────
      if (cashFlow) {
        const updatedSupplier = await tx.supplier.findUnique({
          where: { id: dto.supplierId },
          select: { debt: true },
        });
        await tx.cashFlow.update({
          where: { id: cashFlow.id },
          data: {
            supplierDebtSnapshot: updatedSupplier
              ? Number(updatedSupplier.debt)
              : null,
          },
        });
      }

      // ── 5. Audit log ────────────────────────────────────────────────────
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true, branchId: true },
      });

      if (cashFlow) {
        await this.auditLogsService.create({
          actionType: 'POST',
          actionCode: 'CASHFLOW_CREATE',
          entityType: 'cashflows',
          entityId: cashFlow.id.toString(),
          entityCode: cashFlow.code,
          category: getCategoryFromActionCode('CASHFLOW_CREATE'),
          severity: getSeverityFromActionCode('CASHFLOW_CREATE'),
          snapshot: {
            code: cashFlow.code,
            amount: Number(cashFlow.amount),
            partnerType: 'S',
            supplierId: dto.supplierId,
            supplierName: supplier.name,
            allocatedPayments: createdPaymentIds.length,
          },
          message: renderAuditMessage('CASHFLOW_CREATE', {
            flowType: 'Chi',
            amount: Number(cashFlow.amount),
            description:
              cashFlow.description || `Chi tiền NCC ${supplier.name}`,
          }),
          messageTemplate: 'CASHFLOW_CREATE',
          userId,
          userName: user?.name || user?.email || 'System',
          branchId: dto.branchId || user?.branchId || undefined,
        });
      }

      return { cashFlow, paymentCount: createdPaymentIds.length };
    }, CODE_LOCK_TX_OPTIONS);
  }

  /**
   * Tạo mã PCPN###### unique cho bulk supplier payment.
   * Đối xứng `purchase-orders.service.ts:generatePCPNCode` nhưng inline ở
   * cashflows.service để tránh circular import.
   */
  private async generatePCPNCodeBulk(tx: any): Promise<string> {
    // Khóa chung mã thanh toán NCC (PCPN/PCPDN, xem cash-flow-code.util):
    // sinh mã lần lượt, khóa giữ tới commit/rollback.
    await lockSupplierPaymentCodes(tx);
    const prefix = 'PCPN';
    const regex = new RegExp(`^${prefix}\\d{6}$`);
    let attempts = 0;
    const maxAttempts = 10;

    while (attempts < maxAttempts) {
      const allPayments = await tx.purchaseOrderPayment.findMany({
        where: { code: { startsWith: prefix } },
        select: { code: true },
        orderBy: { id: 'desc' },
      });

      const validCodes = allPayments
        .map((p: any) => p.code)
        .filter((code: string) => regex.test(code))
        .sort((a: string, b: string) => {
          const numA = parseInt(a.replace(prefix, ''));
          const numB = parseInt(b.replace(prefix, ''));
          return numB - numA;
        });

      let nextNumber = 1;
      if (validCodes.length > 0) {
        const lastCode = validCodes[0];
        const match = lastCode.match(/\d+$/);
        if (match) {
          nextNumber = parseInt(match[0]) + 1;
        }
      }

      const code = `${prefix}${String(nextNumber).padStart(6, '0')}`;
      const exists = await tx.purchaseOrderPayment.findFirst({
        where: { code },
      });

      if (!exists) return code;
      attempts++;
    }

    throw new Error('Không thể tạo mã thanh toán PCPN duy nhất');
  }

  private recalcCustomerDebt(customerId: number, tx: any) {
    return recalcCustomerDebtUtil(tx, customerId);
  }

  private recalcSupplierDebt(supplierId: number, tx: any) {
    return recalcSupplierDebtUtil(tx, supplierId);
  }

  /**
   * Tạo mã CTNCC###### cho SupplierReturn `manual_offset` (cấn trừ tiền trả
   * thừa NCC). Đối xứng mã `CTN######` của ReturnOrder manual_offset bên KH,
   * dùng prefix riêng `CTNCC` để không đụng mã `THN######` của phiếu trả hàng
   * nhập thường.
   */
  private async generateCTNCCCode(tx: any): Promise<string> {
    const prefix = 'CTNCC';
    const last = await tx.supplierReturn.findFirst({
      where: { code: { startsWith: prefix } },
      orderBy: { id: 'desc' },
      select: { code: true },
    });
    let next = 1;
    if (last?.code?.startsWith(prefix)) {
      const parsed = parseInt(last.code.slice(prefix.length), 10);
      if (!isNaN(parsed)) next = parsed + 1;
    }
    return `${prefix}${next.toString().padStart(6, '0')}`;
  }

  private async generateSafeCashFlowCode(
    isReceipt: boolean,
    tx: any,
  ): Promise<string> {
    const prefix = isReceipt ? 'TT' : 'PC';
    // Khóa chung mọi mã phiếu thu/chi; số lớn nhất + 1 như trước.
    await lockCashFlowCodes(tx);
    const maxNumber = await maxCashFlowCodeNumber(tx, prefix, isReceipt);
    return firstFreeCashFlowCode(
      tx,
      prefix,
      maxNumber + 1,
      'Không thể tạo mã phiếu thu/chi duy nhất',
    );
  }

  private buildCashFlowSnapshot(cashFlow: any) {
    return {
      code: cashFlow.code,
      isReceipt: cashFlow.isReceipt,
      amount: Number(cashFlow.amount),
      transDate: cashFlow.transDate,
      method: cashFlow.method,
      status: cashFlow.status,
      statusValue: cashFlow.statusValue,
      description: cashFlow.description,
      partnerType: cashFlow.partnerType,
      partnerName: cashFlow.partnerName,
      branchName: cashFlow.branchName || cashFlow.branch?.name,
      cashFlowGroupName:
        cashFlow.cashFlowGroupName || cashFlow.cashFlowGroup?.name,
      creatorName: cashFlow.creatorName || cashFlow.creator?.name,
    };
  }

  private async buildCashFlowWhere(
    query: CashFlowQueryDto,
    currentUser?: any,
  ): Promise<any> {
    const where = await this.buildCashFlowExportWhere(query);

    if (currentUser && !currentUser.canViewOtherStaffData) {
      where.createdBy = currentUser.id;
    }

    if (query.ids && query.ids.length > 0) {
      where.id = { in: query.ids };
    }

    return where;
  }

  /**
   * Người nộp/nhận (các điều kiện nối bằng OR). Khách hàng theo luật tìm khách
   * chung, gồm cả tên chép sẵn trong phiếu; NCC, đối tác khác tìm chuỗi con.
   */
  private async partnerNameConditions(
    search: string,
  ): Promise<Prisma.CashFlowWhereInput[]> {
    const { customerIds, names } = await searchCustomersAndSavedNames(
      this.prisma,
      search,
      {
        table: 'cash_flows',
        column: 'partnerName',
        where: Prisma.sql`"partnerType" = 'C'`,
      },
    );
    const contains = { contains: search, mode: 'insensitive' as const };
    return [
      { partnerType: 'C', partnerId: { in: customerIds } },
      { partnerType: 'C', partnerName: { in: names } },
      { partnerType: { not: 'C' }, partnerName: contains },
      { partnerType: null, partnerName: contains },
    ];
  }

  /**
   * Id khách / NCC có ô "Thông tin xuất hóa đơn" không trống, hoặc — khi có
   * `search` — có trường trong ô chứa chuỗi tìm (không phân biệt hoa thường).
   * Không tìm thì lấy đủ, không giới hạn, để lọc "có / không có" luôn đúng.
   * Danh sách đó vào `IN (...)` nên phải dưới 32767 phần tử (2026-12 local:
   * khoảng 2.1 nghìn khách).
   */
  private async partnersWithInvoiceInfo(
    search?: string,
  ): Promise<{ customerIds: number[]; supplierIds: number[] }> {
    const pattern = search
      ? `%${search.replace(/[\\%_]/g, '\\$&')}%`
      : undefined;
    const test = (column: Prisma.Sql) =>
      pattern
        ? Prisma.sql`${column} ILIKE ${pattern}`
        : Prisma.sql`btrim(${column}) <> ''`;
    const limit = pattern
      ? Prisma.sql`LIMIT ${INVOICE_INFO_SEARCH_LIMIT}`
      : Prisma.empty;
    const [customers, suppliers] = await Promise.all([
      this.prisma.$queryRaw<{ id: number }[]>`
        SELECT id FROM customers WHERE ${invoiceInfoSql('customers', test)} ${limit}`,
      this.prisma.$queryRaw<{ id: number }[]>`
        SELECT id FROM suppliers WHERE ${invoiceInfoSql('suppliers', test)} ${limit}`,
    ]);
    return {
      customerIds: customers.map((r) => r.id),
      supplierIds: suppliers.map((r) => r.id),
    };
  }

  /** Phiếu có người nộp/nhận là một trong các khách / NCC đã cho (nối bằng OR). */
  private partnerIdConditions(ids: {
    customerIds: number[];
    supplierIds: number[];
  }): Prisma.CashFlowWhereInput[] {
    return [
      { partnerType: 'C', partnerId: { in: ids.customerIds } },
      { partnerType: 'S', partnerId: { in: ids.supplierIds } },
    ];
  }

  // ─── BUILD WHERE ─────────────────────────────────────────────────────────
  private async buildCashFlowExportWhere(
    query: CashFlowQueryDto,
  ): Promise<any> {
    const {
      branchIds,
      code,
      search,
      userIds,
      accountId,
      accountIds,
      partnerType,
      method,
      cashFlowGroupId,
      usedForFinancialReporting,
      partnerName,
      contactNumber,
      isReceipt,
      startDate,
      endDate,
      status,
      minAmount,
      maxAmount,
      hasInvoiceInfo,
    } = query;

    const where: any = {};

    if (userIds?.length) {
      where.createdBy = { in: userIds };
    }

    if (!code?.length && branchIds && branchIds.length > 0) {
      where.branchId = { in: branchIds };
    }

    if (code && code.length > 0) {
      where.code = { in: code };
    } else if (search) {
      const [partnerConditions, invoiceInfoMatches] = await Promise.all([
        this.partnerNameConditions(search),
        search.trim()
          ? this.partnersWithInvoiceInfo(search.trim())
          : { customerIds: [], supplierIds: [] },
      ]);
      where.AND = [
        { code: { not: { startsWith: 'TTTU' } } },
        { code: { not: { startsWith: 'PCTU' } } },
        {
          OR: [
            { code: { contains: search, mode: 'insensitive' } },
            {
              sepayReferenceCode: {
                contains: search,
                mode: 'insensitive',
              },
            },
            ...partnerConditions,
            // Thông tin xuất hóa đơn của người nộp/nhận (tên công ty, MST...).
            ...this.partnerIdConditions(invoiceInfoMatches),
          ],
        },
      ];
    } else {
      // Ẩn cashflow CLONE (TTTU*, PCTU*) khỏi export mặc định
      where.AND = [
        { code: { not: { startsWith: 'TTTU' } } },
        { code: { not: { startsWith: 'PCTU' } } },
      ];
    }

    if (accountIds && accountIds.length > 0)
      where.accountId = { in: accountIds };
    else if (accountId) where.accountId = accountId;
    if (partnerType && partnerType !== 'A') where.partnerType = partnerType;
    if (method && method.length > 0) where.method = { in: method };
    if (cashFlowGroupId && cashFlowGroupId.length > 0) {
      where.cashFlowGroupId = { in: cashFlowGroupId };
    }
    if (usedForFinancialReporting !== undefined) {
      where.usedForFinancialReporting = usedForFinancialReporting;
    }
    if (partnerName?.trim()) {
      where.OR = await this.partnerNameConditions(partnerName.trim());
    }
    if (contactNumber) {
      where.contactNumber = { contains: contactNumber };
    }
    if (isReceipt !== undefined) where.isReceipt = isReceipt;

    if (!code?.length && (startDate || endDate)) {
      where.transDate = {};
      if (startDate) where.transDate.gte = new Date(startDate);
      if (endDate) where.transDate.lte = new Date(endDate);
    }

    // Khoảng số tiền (VND, luôn dương; phiếu chi cũng lưu số dương).
    if (minAmount != null || maxAmount != null) {
      where.amount = {};
      if (minAmount != null) where.amount.gte = minAmount;
      if (maxAmount != null) where.amount.lte = maxAmount;
    }

    // Có / không có thông tin xuất hóa đơn. `String()` vì /opening-balance
    // nhận query thô (chuỗi "true" / "false"), không qua DTO.
    if (hasInvoiceInfo != null) {
      const withInfo = await this.partnersWithInvoiceInfo();
      where.AND = [
        ...(where.AND ?? []),
        String(hasInvoiceInfo) === 'true'
          ? { OR: this.partnerIdConditions(withInfo) }
          : {
              // Viết dạng khẳng định thay vì NOT(...): NOT gặp NULL (phiếu không
              // gắn đối tượng) cho ra NULL và làm rơi mất phiếu đó.
              OR: [
                { partnerType: null },
                { partnerType: { notIn: ['C', 'S'] } },
                { partnerId: null },
                {
                  partnerType: 'C',
                  partnerId: { notIn: withInfo.customerIds },
                },
                {
                  partnerType: 'S',
                  partnerId: { notIn: withInfo.supplierIds },
                },
              ],
            },
      ];
    }

    if (status !== undefined) where.status = status;

    return where;
  }

  // ─── EXPORT: Sổ quỹ tổng quan (1 dòng/phiếu) ────────────────────────────
  async exportOverview(
    query: CashFlowQueryDto,
    res: Response,
    currentUser: any,
  ): Promise<void> {
    const where = await this.buildCashFlowWhere(query, currentUser);
    const BATCH_SIZE = 500;

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('Sổ quỹ tổng quan');

    sheet.columns = [
      { header: 'STT', key: 'stt', width: 6 },
      { header: 'Chi nhánh', key: 'branchName', width: 18 },
      { header: 'Mã phiếu', key: 'code', width: 16 },
      { header: 'Mã phiếu liên quan', key: 'relatedCodes', width: 20 },
      { header: 'Thời gian GD', key: 'transDate', width: 18 },
      { header: 'Thời gian tạo', key: 'createdAt', width: 18 },
      { header: 'Loại', key: 'flowType', width: 10 },
      { header: 'Nhóm thu/chi', key: 'cashFlowGroupName', width: 20 },
      { header: 'Người nộp/nhận', key: 'partnerName', width: 22 },
      { header: 'Mã KH/NCC', key: 'partnerCode', width: 16 },
      { header: 'Thông tin xuất hóa đơn', key: 'invoiceInfo', width: 40 },
      { header: 'Số điện thoại', key: 'contactNumber', width: 14 },
      { header: 'Giá trị', key: 'amount', width: 16 },
      { header: 'Hình thức TT', key: 'method', width: 14 },
      { header: 'Tài khoản NH', key: 'bankAccount', width: 24 },
      { header: 'Ghi chú', key: 'description', width: 28 },
      { header: 'Trạng thái', key: 'statusValue', width: 16 },
      { header: 'Người tạo', key: 'creatorName', width: 18 },
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, size: 11 };
    headerRow.alignment = { horizontal: 'center', vertical: 'middle' };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD9E1F2' },
    };
    headerRow.commit();

    let stt = 0;
    let cursor = 0;

    while (true) {
      const batch = await this.prisma.cashFlow.findMany({
        where,
        skip: cursor,
        take: BATCH_SIZE,
        // Thêm id để thứ tự cố định giữa các lô (cùng thứ tự với danh sách):
        // nhiều phiếu trùng transDate, chỉ sắp theo transDate thì skip/take có
        // thể lặp phiếu này, sót phiếu kia.
        orderBy: [{ transDate: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          code: true,
          transDate: true,
          createdAt: true,
          isReceipt: true,
          amount: true,
          method: true,
          partnerName: true,
          contactNumber: true,
          partnerType: true,
          partnerId: true,
          description: true,
          statusValue: true,
          branch: { select: { name: true } },
          cashFlowGroup: { select: { name: true } },
          creator: { select: { name: true } },
          account: {
            select: { bankCode: true, accountNumber: true, bankName: true },
          },
        },
      });

      if (batch.length === 0) break;

      // Batch query mã KH (partnerType='C') / mã NCC (partnerType='S') cho lô này.
      const customerIds = [
        ...new Set(
          batch
            .filter((cf) => cf.partnerType === 'C' && cf.partnerId)
            .map((cf) => cf.partnerId as number),
        ),
      ];
      const supplierIds = [
        ...new Set(
          batch
            .filter((cf) => cf.partnerType === 'S' && cf.partnerId)
            .map((cf) => cf.partnerId as number),
        ),
      ];

      const [customers, suppliers, relatedCodesMap] = await Promise.all([
        customerIds.length
          ? this.prisma.customer.findMany({
              where: { id: { in: customerIds } },
              select: { id: true, code: true, ...CUSTOMER_INVOICE_INFO_SELECT },
            })
          : Promise.resolve([]),
        supplierIds.length
          ? this.prisma.supplier.findMany({
              where: { id: { in: supplierIds } },
              select: { id: true, code: true, ...SUPPLIER_INVOICE_INFO_SELECT },
            })
          : Promise.resolve([]),
        this.getRelatedCodesByCashFlow(batch),
      ]);

      const customerMap = new Map(customers.map((c) => [c.id, c] as const));
      const supplierMap = new Map(suppliers.map((s) => [s.id, s] as const));

      for (const cf of batch) {
        stt++;
        const customer =
          cf.partnerType === 'C' && cf.partnerId
            ? customerMap.get(cf.partnerId)
            : undefined;
        const supplier =
          cf.partnerType === 'S' && cf.partnerId
            ? supplierMap.get(cf.partnerId)
            : undefined;
        const partnerCode = customer?.code ?? supplier?.code ?? '';
        const row = sheet.addRow({
          stt,
          branchName: cf.branch?.name ?? '',
          code: cf.code,
          // Mỗi mã một dòng trong ô (xuống dòng + wrapText).
          relatedCodes: (relatedCodesMap.get(cf.id) ?? [])
            .map((r) => r.code)
            .join('\n'),
          transDate: new Date(cf.transDate),
          createdAt: new Date(cf.createdAt),
          flowType: cf.isReceipt ? 'Thu' : 'Chi',
          cashFlowGroupName: cf.cashFlowGroup?.name ?? '',
          partnerName: cf.partnerName ?? '',
          partnerCode,
          // Mỗi trường một dòng trong ô, giống cột trên bảng.
          invoiceInfo: invoiceInfoLines(
            cf.partnerType,
            customer,
            supplier,
          ).join('\n'),
          contactNumber: cf.contactNumber ?? '',
          amount: Number(cf.amount),
          method: cf.method ?? '',
          bankAccount: cf.account
            ? `${cf.account.bankCode} - ${cf.account.accountNumber}`
            : '',
          description: cf.description ?? '',
          statusValue: cf.statusValue ?? '',
          creatorName: cf.creator?.name ?? '',
        });
        for (const key of ['relatedCodes', 'invoiceInfo']) {
          row.getCell(key).alignment = { wrapText: true, vertical: 'top' };
        }
        row.commit();
      }

      cursor += batch.length;
      if (batch.length < BATCH_SIZE) break;
    }

    await workbook.commit();
  }
}
