import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TiktokEventsOutboxService } from '../tiktok-events/tiktok-events-outbox.service';
import {
  CreateCustomerDto,
  UpdateCustomerDto,
  CustomerQueryDto,
  BulkCreateCustomerDto,
  BulkUpdateCustomerDto,
  ImportCustomersDto,
} from './dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  renderAuditMessage,
  getCategoryFromActionCode,
  getSeverityFromActionCode,
} from '../audit-logs/audit-templates';
import { buildChanges } from '../audit-logs/audit-diff.utils';
import { searchCustomerIds } from '../common/customer-search.util';
import { lockDocumentCode } from '../common/document-code-lock.util';
import { buildSaleCostLookup } from '../common/sale-unit-cost.util';
import { buildCustomerWhereForPriceBook } from '../price-books/price-book-customer-scope';
import { ImportBalanceAdjustmentsDto } from './dto/import-balance-adjustment.dto';
import { Response } from 'express';
import * as ExcelJS from 'exceljs';
import { LarkCustomerSyncService } from '../lark-sync/services/lark-customer-sync.service';
import { LarkCustomerNotificationService } from '../lark-sync/services/lark-customer-notification.service';
import { INVOICE_STATUS } from '../invoices/dto';
import {
  getOldestDebtDates,
  resolveDebtDays,
  sortDebtorIds,
  splitDebtDaysPage,
} from '../debt-tracking/debt-days.util';
import { MONEY_EPSILON } from '../debt-tracking/debt-tracking.constants';
import {
  CARRIER_BRIEF_SELECT,
  type CarrierLinkInput,
  normalizeCarrierLinks,
} from '../carriers/delivery-choice';

/** Gộp `groupId` (cũ, 1 nhóm) và `groupIds` (nhiều nhóm) thành danh sách id duy nhất. */
function resolveGroupIds(groupId?: number, groupIds?: number[]): number[] {
  const ids = [...(groupIds ?? []), ...(groupId ? [groupId] : [])];
  return [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
}

/** Chặn gắn khách vào nhóm khách hàng đã hủy. */
async function assertActiveGroups(
  tx: Pick<PrismaService, 'customerGroup'>,
  groupIds: number[],
) {
  if (groupIds.length === 0) return;
  const cancelled = await tx.customerGroup.findMany({
    where: { id: { in: groupIds }, isActive: false },
    select: { name: true },
  });
  if (cancelled.length > 0) {
    throw new BadRequestException(
      `Nhóm khách hàng đã hủy: ${cancelled.map((g) => `"${g.name}"`).join(', ')}`,
    );
  }
}

/**
 * Ghi danh sách chành của khách (thay toàn bộ): chành phải tồn tại, đúng 1 chành mặc định.
 * `links` không gửi = không đổi.
 */
async function saveCarrierLinks(
  tx: Pick<PrismaService, 'carrier' | 'customerCarrier'>,
  customerId: number,
  links: CarrierLinkInput[] | undefined,
) {
  if (links === undefined) return;
  const rows = normalizeCarrierLinks(links);
  if (rows.length) {
    const found = await tx.carrier.count({
      where: { id: { in: rows.map((r) => r.carrierId) } },
    });
    if (found !== rows.length)
      throw new BadRequestException('Chành xe không tồn tại');
  }
  await tx.customerCarrier.deleteMany({ where: { customerId } });
  if (rows.length)
    await tx.customerCarrier.createMany({
      data: rows.map((r) => ({ customerId, ...r })),
    });
}

/** Đổi số nhà / phường → toạ độ cũ không còn đúng, xoá để lập chuyến geocode lại (plan Tracking §1). */
const ADDRESS_LOCATION_FIELDS = [
  'address',
  'wardCode',
  'wardName',
  'newWardCode',
  'newWardName',
] as const;
const CLEARED_GEOCODE = {
  latitude: null,
  longitude: null,
  geocodePrecision: null,
  geocodeProvider: null,
  geocodedAt: null,
};
function addressLocationChanged(
  before: Partial<Record<(typeof ADDRESS_LOCATION_FIELDS)[number], unknown>>,
  after: Partial<Record<(typeof ADDRESS_LOCATION_FIELDS)[number], unknown>>,
) {
  const norm = (v: unknown) => String(v ?? '').trim();
  return ADDRESS_LOCATION_FIELDS.some(
    (f) => after[f] !== undefined && norm(after[f]) !== norm(before[f]),
  );
}

@Injectable()
export class CustomersService {
  constructor(
    private prisma: PrismaService,
    private auditLogsService: AuditLogsService,
    private larkCustomerSync: LarkCustomerSyncService,
    private tiktokOutbox: TiktokEventsOutboxService,
    private larkCustomerNotification: LarkCustomerNotificationService,
  ) {}

  async exportCustomers(
    query: CustomerQueryDto,
    userId: number | undefined,
    res: Response,
  ): Promise<void> {
    const {
      code,
      name,
      contactNumber,
      lastModifiedFrom,
      orderBy = 'createdAt',
      orderDirection = 'desc',
      birthDate,
      groupId,
      groupIds,
      customerType,
      gender,
      branchId,
      createdBy,
      createdDateFrom,
      createdDateTo,
      birthdayFrom,
      birthdayTo,
      lastTransactionFrom,
      lastTransactionTo,
      totalPurchasedFrom,
      totalPurchasedTo,
      debtFrom,
      debtTo,
      pointFrom,
      pointTo,
      isActive,
      includeInactive,
    } = query;

    // ── where building (giữ nguyên logic) ────────────────────────────────────
    const where: any = {};

    if (isActive !== undefined) {
      where.isActive = isActive;
    } else if (!includeInactive) {
      where.isActive = true;
    }

    if (code) where.code = { contains: code, mode: 'insensitive' };
    if (name) {
      const matchedIds = await searchCustomerIds(this.prisma, name);
      where.id = { in: matchedIds.length > 0 ? matchedIds : [-1] };
    }

    if (contactNumber) {
      where.OR = [
        { contactNumber: { contains: contactNumber } },
        { phone: { contains: contactNumber } },
      ];
    }

    if (lastModifiedFrom) {
      where.updatedAt = { gte: new Date(lastModifiedFrom) };
    }

    if (birthDate) {
      const d = new Date(birthDate);
      where.birthDate = {
        gte: new Date(d.getFullYear(), d.getMonth(), d.getDate()),
        lt: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1),
      };
    }

    const groupIdList = resolveGroupIds(groupId, groupIds);
    if (groupIdList.length > 0) {
      where.customerGroupDetails = {
        some: { customerGroupId: { in: groupIdList } },
      };
    }

    if (customerType && customerType !== 'all') {
      where.type = customerType === 'individual' ? 0 : 1;
    }
    if (gender && gender !== 'all') {
      where.gender = gender === 'male' ? true : false;
    }
    if (branchId !== undefined) where.branchId = branchId;
    if (createdBy !== undefined) where.createdBy = createdBy;

    if (createdDateFrom || createdDateTo) {
      where.createdAt = {};
      if (createdDateFrom) where.createdAt.gte = new Date(createdDateFrom);
      if (createdDateTo) {
        const d = new Date(createdDateTo);
        d.setHours(23, 59, 59, 999);
        where.createdAt.lte = d;
      }
    }

    if (lastTransactionFrom || lastTransactionTo) {
      const invoiceWhere: any = {};
      if (lastTransactionFrom) invoiceWhere.gte = new Date(lastTransactionFrom);
      if (lastTransactionTo) {
        const d = new Date(lastTransactionTo);
        d.setHours(23, 59, 59, 999);
        invoiceWhere.lte = d;
      }
      where.invoices = { some: { purchaseDate: invoiceWhere } };
    }

    if (birthdayFrom || birthdayTo) {
      where.birthDate = {};
      if (birthdayFrom) {
        const d = new Date(birthdayFrom);
        where.birthDate.gte = new Date(1900, d.getMonth(), d.getDate());
      }
      if (birthdayTo) {
        const d = new Date(birthdayTo);
        where.birthDate.lte = new Date(2100, d.getMonth(), d.getDate());
      }
    }

    if (totalPurchasedFrom !== undefined || totalPurchasedTo !== undefined) {
      where.totalPurchased = {};
      if (totalPurchasedFrom !== undefined)
        where.totalPurchased.gte = totalPurchasedFrom;
      if (totalPurchasedTo !== undefined)
        where.totalPurchased.lte = totalPurchasedTo;
    }
    if (debtFrom !== undefined || debtTo !== undefined) {
      where.totalDebt = {};
      if (debtFrom !== undefined) where.totalDebt.gte = debtFrom;
      if (debtTo !== undefined) where.totalDebt.lte = debtTo;
    }
    if (pointFrom !== undefined || pointTo !== undefined) {
      where.totalPoint = {};
      if (pointFrom !== undefined) where.totalPoint.gte = pointFrom;
      if (pointTo !== undefined) where.totalPoint.lte = pointTo;
    }
    // ── kết thúc where building ──────────────────────────────────────────────

    const customerCount = await this.prisma.customer.count({ where });

    if (customerCount === 0) {
      res.end();
      return;
    }

    const now = new Date();

    // groupBy dùng relation filter → Prisma sinh subquery, không dùng IN list bind vars
    const lastTxRows = await this.prisma.invoice.groupBy({
      by: ['customerId'],
      where: {
        customer: where,
        status: { not: 2 },
      },
      _max: { purchaseDate: true },
    });

    const lastTxMap = new Map(
      lastTxRows.map((r) => [r.customerId, r._max.purchaseDate]),
    );

    // ── Stream Excel ─────────────────────────────────────────────────────────
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('Khách hàng');

    sheet.columns = [
      { header: 'Mã khách hàng', key: 'code', width: 18 },
      { header: 'Tên khách hàng', key: 'name', width: 28 },
      { header: 'Điện thoại', key: 'contactNumber', width: 16 },
      { header: 'Email', key: 'email', width: 24 },
      { header: 'Loại khách hàng', key: 'customerType', width: 16 },
      { header: 'Trạng thái', key: 'isActive', width: 18 },
      { header: 'Số CMND/CCCD', key: 'invoiceCccdCmnd', width: 18 },
      { header: 'Công ty', key: 'organization', width: 24 },
      { header: 'Mã số thuế', key: 'taxCode', width: 16 },
      { header: 'Nhóm khách hàng', key: 'groups', width: 22 },
      { header: 'Ghi chú', key: 'comments', width: 24 },
      { header: 'Địa chỉ', key: 'address', width: 30 },
      { header: 'Khu vực', key: 'locationName', width: 18 },
      { header: 'Phường/Xã', key: 'wardName', width: 18 },
      { header: 'Thành phố', key: 'cityName', width: 18 },
      { header: 'Phường/Xã (cũ)', key: 'oldWardName', width: 18 },
      { header: 'Quận/Huyện (cũ)', key: 'oldDistrictName', width: 18 },
      { header: 'Thành phố (cũ)', key: 'oldCityName', width: 18 },
      { header: 'Chi nhánh', key: 'branchName', width: 18 },
      { header: 'Nợ cần thu', key: 'totalDebt', width: 16 },
      { header: 'Tổng bán', key: 'totalPurchased', width: 16 },
      { header: 'Tổng bán trừ trả hàng', key: 'totalRevenue', width: 22 },
      {
        header: 'Ngày giao dịch cuối',
        key: 'lastTransactionDate',
        width: 22,
        style: { numFmt: 'hh:mm:ss d/m/yyyy' },
      },
      { header: 'Số ngày nợ', key: 'debtDays', width: 14 },
      { header: 'Ngày tạo', key: 'createdAt', width: 14 },
      { header: 'Người tạo', key: 'createdByName', width: 20 },
      { header: 'Nhân viên phụ trách', key: 'misaEmployeeName', width: 22 },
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

    // ── Pass 2: Stream theo batch — không load toàn bộ vào RAM ───────────────
    const BATCH_SIZE = 500;
    let cursor = 0;

    while (true) {
      const batch = await this.prisma.customer.findMany({
        where,
        skip: cursor,
        take: BATCH_SIZE,
        orderBy: { [orderBy]: orderDirection },
        include: {
          branch: { select: { id: true, name: true } },
          addresses: { where: { isDefault: true }, take: 1 },
          customerGroupDetails: {
            include: { customerGroup: { select: { id: true, name: true } } },
          },
          creator: { select: { id: true, name: true } },
        },
      });

      if (batch.length === 0) break;

      const oldestDebtDates = await getOldestDebtDates(
        this.prisma,
        batch.map((c) => c.id),
      );

      for (const c of batch) {
        const addr = c.addresses?.[0];
        const groups =
          c.customerGroupDetails?.map((d) => d.customerGroup.name).join('|') ??
          '';

        const lastTxDate = lastTxMap.get(c.id) ?? null;
        const debtDays =
          resolveDebtDays(
            Number(c.totalDebt),
            oldestDebtDates.get(c.id),
            now,
          ) ?? '';

        const row = sheet.addRow({
          code: c.code ?? '',
          name: c.name,
          contactNumber: c.contactNumber ?? '',
          email: c.email ?? '',
          customerType: c.type === 0 ? 'Cá nhân' : 'Công ty',
          isActive: c.isActive ? 'Đang hoạt động' : 'Ngừng hoạt động',
          invoiceCccdCmnd: c.invoiceCccdCmnd ?? '',
          organization: c.organization ?? '',
          taxCode: c.taxCode ?? '',
          groups,
          comments: c.comments ?? '',
          address: addr?.address ?? '',
          locationName: addr?.locationName ?? '',
          // Ưu tiên địa chỉ mới (2 cấp), fallback cũ — nhất quán với phần còn lại của hệ thống.
          wardName: addr?.newWardName ?? addr?.wardName ?? '',
          cityName: addr?.newCityName ?? addr?.cityName ?? '',
          // Cột địa chỉ cũ (3 cấp) riêng biệt để đối chiếu.
          oldWardName: addr?.wardName ?? '',
          oldDistrictName: addr?.districtName ?? '',
          oldCityName: addr?.cityName ?? '',
          branchName: c.branch?.name ?? '',
          totalDebt: Number(c.totalDebt),
          totalPurchased: Number(c.totalPurchased),
          totalRevenue: Number(c.totalRevenue),
          lastTransactionDate: lastTxDate
            ? new Date(
                Math.floor(lastTxDate.getTime() / 1000) * 1000 + 7 * 3600000,
              )
            : null,
          debtDays,
          createdAt: new Date(c.createdAt).toLocaleDateString('vi-VN'),
          createdByName: c.creator?.name ?? '',
          misaEmployeeName: c.misaEmployeeName ?? '',
        });
        row.commit();
      }

      cursor += batch.length;
      if (batch.length < BATCH_SIZE) break;
    }

    await workbook.commit();
  }

  /**
   * Tách logic build `where` để dùng chung giữa findAll và getTotals.
   * Async vì có raw SQL query phục vụ tìm kiếm `name` (unaccent + multi-token).
   * Mọi filter thay đổi đều áp lên cả 2 endpoint.
   */
  private async buildCustomerListWhere(
    query: CustomerQueryDto,
  ): Promise<Prisma.CustomerWhereInput> {
    const {
      code,
      name,
      contactNumber,
      lastModifiedFrom,
      birthDate,
      groupId,
      groupIds,
      customerType,
      gender,
      branchId,
      createdBy,
      createdDateFrom,
      createdDateTo,
      birthdayFrom,
      birthdayTo,
      lastTransactionFrom,
      lastTransactionTo,
      totalPurchasedFrom,
      totalPurchasedTo,
      debtFrom,
      debtTo,
      pointFrom,
      pointTo,
      isActive,
      includeInactive,
    } = query;

    const where: any = {};

    if (isActive !== undefined) {
      where.isActive = isActive;
    } else if (!includeInactive) {
      where.isActive = true;
    }
    // includeInactive=true && isActive undefined → không filter, lấy cả 2 trạng thái

    if (code) {
      where.code = { contains: code, mode: 'insensitive' };
    }

    if (name) {
      const matchedIds = await searchCustomerIds(this.prisma, name);
      where.id = { in: matchedIds.length > 0 ? matchedIds : [-1] };
    }

    if (contactNumber) {
      where.OR = [
        { contactNumber: { contains: contactNumber } },
        { phone: { contains: contactNumber } },
      ];
    }

    if (lastModifiedFrom) {
      where.updatedAt = { gte: new Date(lastModifiedFrom) };
    }

    if (birthDate) {
      const birthDateObj = new Date(birthDate);
      where.birthDate = {
        gte: new Date(
          birthDateObj.getFullYear(),
          birthDateObj.getMonth(),
          birthDateObj.getDate(),
        ),
        lt: new Date(
          birthDateObj.getFullYear(),
          birthDateObj.getMonth(),
          birthDateObj.getDate() + 1,
        ),
      };
    }

    const groupIdList = resolveGroupIds(groupId, groupIds);
    if (groupIdList.length > 0) {
      where.customerGroupDetails = {
        some: { customerGroupId: { in: groupIdList } },
      };
    }

    if (customerType && customerType !== 'all') {
      where.type = customerType === 'individual' ? 0 : 1;
    }

    if (gender && gender !== 'all') {
      where.gender = gender === 'male' ? true : false;
    }

    if (branchId !== undefined) {
      where.branchId = branchId;
    }

    if (createdBy !== undefined) {
      where.createdBy = createdBy;
    }

    if (createdDateFrom || createdDateTo) {
      where.createdAt = {};
      if (createdDateFrom) {
        where.createdAt.gte = new Date(createdDateFrom);
      }
      if (createdDateTo) {
        const endDate = new Date(createdDateTo);
        endDate.setHours(23, 59, 59, 999);
        where.createdAt.lte = endDate;
      }
    }

    if (lastTransactionFrom || lastTransactionTo) {
      const invoiceWhere: any = {};
      if (lastTransactionFrom) {
        invoiceWhere.gte = new Date(lastTransactionFrom);
      }
      if (lastTransactionTo) {
        const endDate = new Date(lastTransactionTo);
        endDate.setHours(23, 59, 59, 999);
        invoiceWhere.lte = endDate;
      }
      where.invoices = {
        some: { purchaseDate: invoiceWhere },
      };
    }

    if (birthdayFrom || birthdayTo) {
      where.birthDate = {};
      if (birthdayFrom) {
        const startDate = new Date(birthdayFrom);
        where.birthDate.gte = new Date(
          1900,
          startDate.getMonth(),
          startDate.getDate(),
        );
      }
      if (birthdayTo) {
        const endDate = new Date(birthdayTo);
        where.birthDate.lte = new Date(
          2100,
          endDate.getMonth(),
          endDate.getDate(),
        );
      }
    }

    if (totalPurchasedFrom !== undefined || totalPurchasedTo !== undefined) {
      where.totalPurchased = {};
      if (totalPurchasedFrom !== undefined) {
        where.totalPurchased.gte = totalPurchasedFrom;
      }
      if (totalPurchasedTo !== undefined) {
        where.totalPurchased.lte = totalPurchasedTo;
      }
    }

    if (debtFrom !== undefined || debtTo !== undefined) {
      where.totalDebt = {};
      if (debtFrom !== undefined) {
        where.totalDebt.gte = debtFrom;
      }
      if (debtTo !== undefined) {
        where.totalDebt.lte = debtTo;
      }
    }

    if (pointFrom !== undefined || pointTo !== undefined) {
      where.totalPoint = {};
      if (pointFrom !== undefined) {
        where.totalPoint.gte = pointFrom;
      }
      if (pointTo !== undefined) {
        where.totalPoint.lte = pointTo;
      }
    }

    return where;
  }

  /**
   * Tổng các cột tiền của TOÀN BỘ khách hàng match filter (không phân trang).
   * Dùng cho hàng "tổng" hiển thị ngay dưới header bảng khách hàng.
   * 3 trường totalDebt/totalPurchased/totalRevenue đã được lưu sẵn trên
   * `customers` (cập nhật khi tạo/sửa/xóa invoice/payment) → aggregate sum
   * trực tiếp là chính xác.
   */
  async getTotals(query: CustomerQueryDto) {
    const where = await this.buildCustomerListWhere(query);

    const agg = await this.prisma.customer.aggregate({
      where,
      _sum: {
        totalDebt: true,
        totalPurchased: true,
        totalRevenue: true,
      },
      _count: { _all: true },
    });

    return {
      count: agg._count._all,
      totalDebt: Number(agg._sum.totalDebt || 0),
      totalPurchased: Number(agg._sum.totalPurchased || 0),
      totalRevenue: Number(agg._sum.totalRevenue || 0),
    };
  }

  async findAll(query: CustomerQueryDto, userId?: number) {
    const {
      pageSize = 20,
      currentItem = 0,
      orderBy = 'createdAt',
      orderDirection = 'desc',
      includeRemoveIds = false,
      includeTotal = false,
      includeCustomerGroup = false,
      includeCustomerSocial = false,
    } = query;

    const where = await this.buildCustomerListWhere(query);

    // Hai cột này tính từ hóa đơn, không phải cột trong DB nên không orderBy được.
    const pageParams = [where, orderDirection, currentItem, pageSize] as const;
    const sortedPage =
      orderBy === 'debtDays'
        ? await this.findDebtDaysPage(...pageParams)
        : orderBy === 'lastTransactionDate'
          ? await this.findLastTransactionPage(...pageParams)
          : null;

    const pageArgs: Pick<
      Prisma.CustomerFindManyArgs,
      'where' | 'skip' | 'take' | 'orderBy'
    > = sortedPage
      ? { where: { id: { in: sortedPage.ids } } }
      : {
          where,
          skip: currentItem,
          take: pageSize,
          orderBy: { [orderBy]: orderDirection },
        };

    const [data, total] = await Promise.all([
      this.prisma.customer.findMany({
        ...pageArgs,
        include: {
          customerType: true,
          branch: true,
          addresses: {
            where: { isDefault: true },
            take: 1,
          },
          ...(includeCustomerGroup
            ? {
                customerGroupDetails: {
                  include: {
                    customerGroup: { select: { id: true, name: true } },
                  },
                },
              }
            : {}),
        },
      }),
      sortedPage ? sortedPage.total : this.prisma.customer.count({ where }),
    ]);

    if (sortedPage) {
      const position = new Map(sortedPage.ids.map((id, i) => [id, i]));
      data.sort((a, b) => position.get(a.id)! - position.get(b.id)!);
    }

    const ids = data.map((c) => c.id);
    const [oldestDebtDates, lastTransactionDates] = await Promise.all([
      getOldestDebtDates(this.prisma, ids),
      this.getLastTransactionDates(ids),
    ]);

    return {
      data: data.map((c) => ({
        ...c,
        debtDays: resolveDebtDays(
          Number(c.totalDebt),
          oldestDebtDates.get(c.id),
        ),
        lastTransactionDate: lastTransactionDates.get(c.id) ?? null,
      })),
      total,
      pageSize,
      currentItem,
    };
  }

  /**
   * Id khách của một trang khi sắp theo "Số ngày nợ", trên TOÀN BỘ khách khớp bộ lọc. Chỉ khách đang nợ mới phải tính mốc; khách không nợ đều là 0 ngày nên
   * để DB phân trang, mới tạo trước.
   */
  private async findDebtDaysPage(
    where: Prisma.CustomerWhereInput,
    direction: 'asc' | 'desc',
    skip: number,
    take: number,
  ): Promise<{ ids: number[]; total: number }> {
    // Dùng AND vì `where` có thể đã lọc theo totalDebt.
    const nonDebtorWhere = {
      AND: [where, { totalDebt: { lte: MONEY_EPSILON } }],
    };
    const [debtors, nonDebtorCount] = await Promise.all([
      this.prisma.customer.findMany({
        where: { AND: [where, { totalDebt: { gt: MONEY_EPSILON } }] },
        select: { id: true },
      }),
      this.prisma.customer.count({ where: nonDebtorWhere }),
    ]);

    const debtorIds = debtors.map((c) => c.id);
    const page = splitDebtDaysPage(
      sortDebtorIds(
        debtorIds,
        await getOldestDebtDates(this.prisma, debtorIds),
      ),
      nonDebtorCount,
      direction,
      skip,
      take,
    );

    const nonDebtors =
      page.nonDebtors.take > 0
        ? await this.prisma.customer.findMany({
            where: nonDebtorWhere,
            ...page.nonDebtors,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { id: true },
          })
        : [];
    const nonDebtorIds = nonDebtors.map((c) => c.id);

    return {
      ids:
        direction === 'desc'
          ? [...page.debtorIds, ...nonDebtorIds]
          : [...nonDebtorIds, ...page.debtorIds],
      total: debtors.length + nonDebtorCount,
    };
  }

  /**
   * customerId → ngày hóa đơn gần nhất chưa hủy, cùng cách tính với cột "Ngày
   * giao dịch cuối" trong file Excel. Khách chưa có hóa đơn thì không có trong Map.
   */
  private async getLastTransactionDates(
    customerIds: number[],
  ): Promise<Map<number | null, Date | null>> {
    const rows = await this.prisma.invoice.groupBy({
      by: ['customerId'],
      where: {
        customerId: { in: customerIds },
        status: { not: INVOICE_STATUS.CANCELLED },
      },
      _max: { purchaseDate: true },
    });
    return new Map(rows.map((r) => [r.customerId, r._max.purchaseDate]));
  }

  /**
   * Id khách của một trang khi sắp theo ngày giao dịch gần nhất, trên toàn bộ
   * khách khớp bộ lọc. Khách chưa có hóa đơn luôn ở cuối, mới tạo trước.
   */
  private async findLastTransactionPage(
    where: Prisma.CustomerWhereInput,
    direction: 'asc' | 'desc',
    skip: number,
    take: number,
  ): Promise<{ ids: number[]; total: number }> {
    const activeInvoice: Prisma.InvoiceWhereInput = {
      status: { not: INVOICE_STATUS.CANCELLED },
    };
    const [rows, withInvoiceCount, total] = await Promise.all([
      this.prisma.invoice.groupBy({
        by: ['customerId'],
        // Loại hóa đơn khách vãng lai: `customer: {}` (không lọc gì) vẫn giữ
        // chúng thành một nhóm null, chiếm mất một chỗ trong trang.
        where: { ...activeInvoice, customerId: { not: null }, customer: where },
        _max: { purchaseDate: true },
        orderBy: [
          { _max: { purchaseDate: direction } },
          { customerId: direction },
        ],
        skip,
        take,
      }),
      this.prisma.customer.count({
        where: { AND: [where, { invoices: { some: activeInvoice } }] },
      }),
      this.prisma.customer.count({ where }),
    ]);

    const ids = rows
      .map((r) => r.customerId)
      .filter((id): id is number => id !== null);

    if (ids.length < take) {
      const rest = await this.prisma.customer.findMany({
        where: { AND: [where, { invoices: { none: activeInvoice } }] },
        skip: Math.max(0, skip - withInvoiceCount),
        take: take - ids.length,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      ids.push(...rest.map((c) => c.id));
    }

    return { ids, total };
  }

  /** Chành xe khách gắn: mặc định ★ trước, rồi theo thứ tự gắn */
  async getCarriers(id: number) {
    const links = await this.prisma.customerCarrier.findMany({
      where: { customerId: id },
      orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
      select: { isDefault: true, carrier: { select: CARRIER_BRIEF_SELECT } },
    });
    return links.map((l) => ({ ...l.carrier, isDefault: l.isDefault }));
  }

  async findOne(id: number) {
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      include: {
        customerType: true,
        branch: true,
        parent: {
          select: { id: true, code: true, name: true },
        },
        children: {
          select: {
            id: true,
            code: true,
            name: true,
            contactNumber: true,
            totalDebt: true,
            isActive: true,
          },
          orderBy: { code: 'asc' },
        },
        addresses: {
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
        },
        carrierLinks: {
          orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
          select: {
            isDefault: true,
            carrier: { select: CARRIER_BRIEF_SELECT },
          },
        },
        customerGroupDetails: {
          include: {
            customerGroup: { select: { id: true, name: true } },
          },
        },
        debtPolicy: {
          select: {
            debtForm: true,
            debtRuleType: true,
            requireFullPaymentForInvoice: true,
            creditLimit: true,
            termDays: true,
            paymentScheduleDays: true,
          },
        },
        orders: {
          select: { id: true, grandTotal: true, debtAmount: true },
        },
        invoices: {
          select: { id: true, grandTotal: true },
        },
      },
    });

    if (!customer) {
      throw new NotFoundException(`Customer with id ${id} not found`);
    }

    const groups = customer.customerGroupDetails
      .map((detail) => detail.customerGroup.name)
      .join(', ');

    return {
      ...customer,
      groups,
      debt: customer.totalDebt,
      totalInvoiced: customer.totalInvoiced,
      totalPoint: customer.totalPoint,
      totalRevenue: customer.totalRevenue,
      rewardPoint: customer.rewardPoint,
      customerGroupDetails: customer.customerGroupDetails.map((detail) => ({
        id: detail.id,
        customerId: detail.customerId,
        groupId: detail.customerGroupId,
        customerGroup: detail.customerGroup,
      })),
    };
  }

  async findByCode(code: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { code },
      include: {
        customerType: true,
        branch: true,
        addresses: {
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
        },
        customerGroupDetails: {
          include: {
            customerGroup: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!customer) {
      throw new NotFoundException(`Customer with code ${code} not found`);
    }

    const groups = customer.customerGroupDetails
      .map((detail) => detail.customerGroup.name)
      .join(', ');

    return {
      ...customer,
      groups,
      customerGroupDetails: customer.customerGroupDetails.map((detail) => ({
        id: detail.id,
        customerId: detail.customerId,
        groupId: detail.customerGroupId,
        customerGroup: detail.customerGroup,
      })),
    };
  }

  async searchCustomers(
    search?: string,
    priceBookScope?: {
      priceBookId: number;
      branchId?: number;
      userId?: number;
    },
  ) {
    const where: any = { isActive: true };

    if (search) {
      const matchedIds = await searchCustomerIds(this.prisma, search);
      if (matchedIds.length === 0) return { data: [] };
      where.id = { in: matchedIds };
    }

    // POS: chỉ ra khách dùng được với bảng giá đang chọn (0 = Bảng giá chung).
    if (priceBookScope) {
      where.AND = [
        await buildCustomerWhereForPriceBook(
          this.prisma,
          priceBookScope.priceBookId,
          {
            branchId: priceBookScope.branchId,
            userId: priceBookScope.userId,
          },
        ),
      ];
    }

    const data = await this.prisma.customer.findMany({
      where,
      select: {
        id: true,
        code: true,
        name: true,
        contactNumber: true,
        phone: true,
        email: true,
        totalDebt: true,
        debtPolicy: {
          select: {
            debtForm: true,
            hasCreditLimit: true,
            hasTermDays: true,
            isActive: true,
            requireFullPaymentForInvoice: true,
          },
        },
        parentId: true,
        parent: {
          select: { code: true, name: true },
        },
        addresses: {
          select: {
            id: true,
            label: true,
            receiver: true,
            contactNumber: true,
            address: true,
            cityCode: true,
            cityName: true,
            districtCode: true,
            districtName: true,
            wardCode: true,
            wardName: true,
            newCityCode: true,
            newCityName: true,
            newWardCode: true,
            newWardName: true,
            locationName: true,
            isDefault: true,
          },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
        },
      },
      orderBy: { name: 'asc' },
      take: 50,
    });

    return { data };
  }

  async create(dto: CreateCustomerDto, userId?: number) {
    if (
      dto.salePicId !== undefined &&
      (!Number.isInteger(dto.salePicId) || dto.salePicId <= 0)
    ) {
      throw new BadRequestException('Sale PIC không hợp lệ');
    }
    await this.checkPhoneDuplicate(dto.contactNumber, dto.phone);
    if (dto.duplicateFromId) {
      await this.checkDuplicateNameAndCode(dto.name, dto.code);
    }

    // Không nhập mã → mã tự sinh (KH… hoặc mã khách con KH….N) được lấy trong
    // transaction bên dưới, dưới khóa của generateCode / generateChildCode.
    const code: string | undefined = dto.code || undefined;

    if (dto.parentId) {
      const parentCustomer = await this.prisma.customer.findUnique({
        where: { id: dto.parentId },
        select: { id: true, parentId: true },
      });
      if (!parentCustomer) {
        throw new BadRequestException('Khách hàng cha không tồn tại');
      }
      if (parentCustomer.parentId) {
        throw new BadRequestException('Không hỗ trợ tạo khách hàng quá 1 cấp');
      }
    }

    const {
      groupIds,
      birthDate,
      addresses,
      salePicId,
      carriers,
      duplicateFromId: _duplicateFromId,
      ...customerData
    } = dto;

    const normalizedAddresses = this.normalizeAddresses(addresses);

    const customer = await this.prisma.$transaction(async (tx) => {
      const finalCode =
        code ??
        (dto.parentId
          ? await this.generateChildCode(tx, dto.parentId)
          : await this.generateCode(tx));

      if (salePicId !== undefined) {
        const salePic = await tx.user.findFirst({
          where: { id: salePicId, isActive: true },
          select: { id: true },
        });
        if (!salePic) {
          throw new BadRequestException(
            'Sale PIC không tồn tại hoặc đã ngừng hoạt động',
          );
        }
      }

      const newCustomer = await tx.customer.create({
        data: {
          ...customerData,
          code: finalCode,
          birthDate: birthDate ? new Date(birthDate) : undefined,
          addresses: {
            create: normalizedAddresses.map(({ id: _, ...a }) => a),
          },
          debtPolicy: {
            create: {
              debtForm: 'PREPAID',
              hasCreditLimit: false,
              hasTermDays: false,
              creditLimit: null,
              termDays: null,
              paymentFrequency: null,
              requireFullPaymentForInvoice: true,
              salePicId: salePicId ?? null,
              isActive: true,
              createdBy: userId ?? null,
              updatedBy: userId ?? null,
            },
          },
        },
        include: {
          customerType: true,
          branch: true,
          addresses: true,
          debtPolicy: true,
        },
      });
      await saveCarrierLinks(tx, newCustomer.id, carriers);

      if (groupIds && groupIds.length > 0) {
        await assertActiveGroups(tx, groupIds);
        const customerGroups = await tx.customerGroup.findMany({
          where: { id: { in: groupIds } },
          select: { id: true, name: true },
        });

        await tx.customerGroupDetail.createMany({
          data: groupIds.map((groupId) => ({
            customerId: newCustomer.id,
            customerGroupId: groupId,
          })),
        });

        const groupsString = customerGroups.map((g) => g.name).join('|');
        await tx.customer.update({
          where: { id: newCustomer.id },
          data: { groups: groupsString },
        });
      }

      await this.tiktokOutbox.enqueueRegistration(tx, {
        id: newCustomer.id,
        phone: newCustomer.phone,
        contactNumber: newCustomer.contactNumber,
        createdAt: newCustomer.createdAt,
      });

      return newCustomer;
    });

    const customerGroupDetails = await this.prisma.customerGroupDetail.findMany(
      {
        where: { customerId: customer.id },
        include: {
          customerGroup: { select: { id: true, name: true } },
        },
      },
    );

    const groupsString = customerGroupDetails
      .map((d) => d.customerGroup.name)
      .join(', ');

    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true, branchId: true },
      });

      await this.auditLogsService.create({
        actionType: 'POST',
        actionCode: 'CUSTOMER_CREATE',
        entityType: 'customers',
        entityId: customer.id.toString(),
        entityCode: customer.code || '',
        category: getCategoryFromActionCode('CUSTOMER_CREATE'),
        severity: getSeverityFromActionCode('CUSTOMER_CREATE'),
        snapshot: this.buildCustomerSnapshot(customer, groupsString),
        message: renderAuditMessage('CUSTOMER_CREATE', {
          customerName: customer.name,
          customerCode: customer.code,
          contactNumber: customer.contactNumber || 'N/A',
        }),
        messageTemplate: 'CUSTOMER_CREATE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: user?.branchId || undefined,
      });
    }

    // Đẩy khách hàng mới lên Lark (fire-and-forget, chỉ KH đang hoạt động)
    this.larkCustomerSync.syncSingleAsync(customer.id);
    // Tạo task Lark cho người được chọn ở /cai-dat/thong-bao-lark (fire-and-forget)
    this.larkCustomerNotification.createNewCustomerTaskAsync(
      customer.id,
      userId,
    );

    return {
      ...customer,
      customerGroupDetails: customerGroupDetails.map((detail) => ({
        id: detail.id,
        customerId: detail.customerId,
        groupId: detail.customerGroupId,
        customerGroup: detail.customerGroup,
      })),
    };
  }

  async update(id: number, dto: UpdateCustomerDto, userId?: number) {
    await this.checkPhoneDuplicate(dto.contactNumber, dto.phone, id);

    const {
      groupIds,
      birthDate,
      addresses,
      salePicId,
      carriers,
      ...customerData
    } = dto;

    const existingCustomer = await this.prisma.customer.findUnique({
      where: { id },
      include: { customerType: true, branch: true },
    });

    if (!existingCustomer) {
      throw new NotFoundException(`Customer with id ${id} not found`);
    }

    const customer = await this.prisma.$transaction(async (tx) => {
      await saveCarrierLinks(tx, id, carriers);
      const updatedCustomer = await tx.customer.update({
        where: { id },
        data: {
          ...customerData,
          birthDate: birthDate ? new Date(birthDate) : undefined,
        },
        include: {
          customerType: true,
          branch: true,
        },
      });

      if (salePicId !== undefined) {
        const salePic = await tx.user.findFirst({
          where: { id: salePicId, isActive: true },
          select: { id: true },
        });
        if (!salePic) {
          throw new BadRequestException(
            'Sale PIC không tồn tại hoặc đã ngừng hoạt động',
          );
        }
        // Khách đã tồn tại mà chưa có policy là khách cũ (mọi đường tạo khách
        // mới đều tạo policy). Chỉ lưu Sale PIC, để quy tắc ở "Chưa thiết
        // lập" — không tự áp "Không công nợ".
        await tx.customerDebtPolicy.upsert({
          where: { customerId: id },
          create: {
            customerId: id,
            salePicId,
            debtForm: null,
            hasCreditLimit: false,
            hasTermDays: false,
            requireFullPaymentForInvoice: false,
            isActive: true,
            createdBy: userId ?? null,
            updatedBy: userId ?? null,
          },
          update: { salePicId, updatedBy: userId ?? null },
        });
      }

      if (groupIds !== undefined) {
        await tx.customerGroupDetail.deleteMany({
          where: { customerId: id },
        });

        if (groupIds.length > 0) {
          await assertActiveGroups(tx, groupIds);
          const customerGroups = await tx.customerGroup.findMany({
            where: { id: { in: groupIds } },
            select: { id: true, name: true },
          });

          await tx.customerGroupDetail.createMany({
            data: groupIds.map((groupId) => ({
              customerId: id,
              customerGroupId: groupId,
            })),
          });

          const groupsString = customerGroups.map((g) => g.name).join('|');
          await tx.customer.update({
            where: { id },
            data: { groups: groupsString },
          });
        } else {
          await tx.customer.update({
            where: { id },
            data: { groups: null },
          });
        }
      }

      if (addresses !== undefined) {
        if (addresses.length === 0) {
          throw new BadRequestException(
            'Khách hàng phải có ít nhất 1 địa chỉ giao hàng',
          );
        }

        const normalized = this.normalizeAddresses(addresses);

        const existingAddresses = await tx.customerAddress.findMany({
          where: { customerId: id },
          select: {
            id: true,
            address: true,
            wardCode: true,
            wardName: true,
            newWardCode: true,
            newWardName: true,
          },
        });
        const existingIds = new Set(existingAddresses.map((a) => a.id));
        const existingById = new Map(existingAddresses.map((a) => [a.id, a]));
        const incomingIds = new Set(
          normalized.filter((a) => a.id).map((a) => a.id as number),
        );

        const toDelete = [...existingIds].filter(
          (eid) => !incomingIds.has(eid),
        );
        if (toDelete.length > 0) {
          await tx.customerAddress.deleteMany({
            where: { id: { in: toDelete } },
          });
        }

        for (const addr of normalized) {
          const { id: addrId, ...addrData } = addr;
          if (addrId && existingIds.has(addrId)) {
            const moved = addressLocationChanged(
              existingById.get(addrId)!,
              addrData,
            );
            await tx.customerAddress.update({
              where: { id: addrId },
              data: moved ? { ...addrData, ...CLEARED_GEOCODE } : addrData,
            });
          } else {
            await tx.customerAddress.create({
              data: { ...addrData, customerId: id },
            });
          }
        }
      }

      return updatedCustomer;
    });

    if (userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true, branchId: true },
      });

      const changes = buildChanges(
        'customers',
        {
          name: existingCustomer.name,
          contactNumber: existingCustomer.contactNumber,
          email: existingCustomer.email,
          taxCode: existingCustomer.taxCode,
          isActive: existingCustomer.isActive,
        },
        {
          name: customer.name,
          contactNumber: customer.contactNumber,
          email: customer.email,
          taxCode: customer.taxCode,
          isActive: customer.isActive,
        },
      );

      const groupDetails = await this.prisma.customerGroupDetail.findMany({
        where: { customerId: id },
        include: { customerGroup: { select: { name: true } } },
      });
      const groupsString = groupDetails
        .map((d) => d.customerGroup.name)
        .join(', ');

      await this.auditLogsService.create({
        actionType: 'PUT',
        actionCode: 'CUSTOMER_UPDATE',
        entityType: 'customers',
        entityId: id.toString(),
        entityCode: customer.code || '',
        category: getCategoryFromActionCode('CUSTOMER_UPDATE'),
        severity: getSeverityFromActionCode('CUSTOMER_UPDATE'),
        snapshot: this.buildCustomerSnapshot(customer, groupsString),
        changes: changes.length > 0 ? changes : null,
        message: renderAuditMessage('CUSTOMER_UPDATE', {
          customerName: customer.name,
          customerCode: customer.code,
        }),
        messageTemplate: 'CUSTOMER_UPDATE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: user?.branchId || undefined,
      });
    }

    const customerGroupDetails = await this.prisma.customerGroupDetail.findMany(
      {
        where: { customerId: customer.id },
        include: {
          customerGroup: { select: { id: true, name: true } },
        },
      },
    );

    // Đẩy thay đổi khách hàng lên Lark (fire-and-forget, chỉ KH đang hoạt động)
    this.larkCustomerSync.syncSingleAsync(customer.id);

    // Đổi mã số thuế (kể cả thêm mới / xoá trắng) → nhắn riêng người được chọn ở /cai-dat/thong-bao-lark
    const normTaxCode = (v: string | null | undefined) => (v ?? '').trim();
    if (
      normTaxCode(existingCustomer.taxCode) !== normTaxCode(customer.taxCode)
    ) {
      this.larkCustomerNotification.notifyTaxCodeChangedAsync({
        customerId: customer.id,
        oldTaxCode: existingCustomer.taxCode,
        newTaxCode: customer.taxCode,
        actorUserId: userId,
      });
    }

    return {
      ...customer,
      customerGroupDetails: customerGroupDetails.map((detail) => ({
        id: detail.id,
        customerId: detail.customerId,
        groupId: detail.customerGroupId,
        customerGroup: detail.customerGroup,
      })),
    };
  }

  /** Chỉ sửa ghi chú (PATCH /customers/:id/comments). Chuỗi trống = xóa ghi chú. */
  async updateComments(id: number, comments: string, userId?: number) {
    const existing = await this.prisma.customer.findUnique({
      where: { id },
      select: { id: true, comments: true },
    });
    if (!existing) {
      throw new NotFoundException(`Customer with id ${id} not found`);
    }

    const nextComments = comments.trim() || null;
    const customer = await this.prisma.customer.update({
      where: { id },
      data: { comments: nextComments },
      include: { customerType: true, branch: true },
    });

    const changes = buildChanges(
      'customers',
      { comments: existing.comments || null },
      { comments: nextComments },
    );
    if (userId && changes.length > 0) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true, branchId: true },
      });
      await this.auditLogsService.create({
        actionType: 'PATCH',
        actionCode: 'CUSTOMER_UPDATE',
        entityType: 'customers',
        entityId: id.toString(),
        entityCode: customer.code || '',
        category: getCategoryFromActionCode('CUSTOMER_UPDATE'),
        severity: getSeverityFromActionCode('CUSTOMER_UPDATE'),
        snapshot: this.buildCustomerSnapshot(customer),
        changes,
        message: renderAuditMessage('CUSTOMER_UPDATE', {
          customerName: customer.name,
          customerCode: customer.code,
        }),
        messageTemplate: 'CUSTOMER_UPDATE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: user?.branchId || undefined,
      });
    }

    return { id: customer.id, comments: customer.comments };
  }

  /** Ngừng hoạt động / kích hoạt (PATCH /customers/:id/status). Không xóa dữ liệu. */
  async updateStatus(id: number, isActive: boolean, userId?: number) {
    const existing = await this.prisma.customer.findUnique({
      where: { id },
      select: { id: true, isActive: true },
    });
    if (!existing) {
      throw new NotFoundException(`Customer with id ${id} not found`);
    }

    const customer = await this.prisma.customer.update({
      where: { id },
      data: { isActive },
      include: { customerType: true, branch: true },
    });

    const changes = buildChanges(
      'customers',
      { isActive: existing.isActive },
      { isActive },
    );
    if (userId && changes.length > 0) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true, branchId: true },
      });
      await this.auditLogsService.create({
        actionType: 'PATCH',
        actionCode: 'CUSTOMER_UPDATE',
        entityType: 'customers',
        entityId: id.toString(),
        entityCode: customer.code || '',
        category: getCategoryFromActionCode('CUSTOMER_UPDATE'),
        severity: getSeverityFromActionCode('CUSTOMER_UPDATE'),
        snapshot: this.buildCustomerSnapshot(customer),
        changes,
        message: renderAuditMessage('CUSTOMER_UPDATE', {
          customerName: customer.name,
          customerCode: customer.code,
        }),
        messageTemplate: 'CUSTOMER_UPDATE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: user?.branchId || undefined,
      });
    }

    return { id: customer.id, isActive: customer.isActive };
  }

  async remove(id: number, userId?: number) {
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      include: { customerType: true, branch: true },
    });

    await this.prisma.customer.update({
      where: { id },
      data: { isActive: false },
    });

    if (userId && customer) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true, branchId: true },
      });

      await this.auditLogsService.create({
        actionType: 'DELETE',
        actionCode: 'CUSTOMER_DELETE',
        entityType: 'customers',
        entityId: id.toString(),
        entityCode: customer.code || '',
        category: getCategoryFromActionCode('CUSTOMER_DELETE'),
        severity: getSeverityFromActionCode('CUSTOMER_DELETE'),
        snapshot: this.buildCustomerSnapshot(customer),
        message: renderAuditMessage('CUSTOMER_DELETE', {
          customerName: customer.name,
          customerCode: customer.code,
        }),
        messageTemplate: 'CUSTOMER_DELETE',
        userId,
        userName: user?.name || user?.email || 'System',
        branchId: user?.branchId || undefined,
      });
    }

    return { message: 'Xóa dữ liệu thành công' };
  }

  async bulkCreate(dto: BulkCreateCustomerDto) {
    const results: any[] = [];

    for (const customerDto of dto.listCustomers) {
      try {
        const customer = await this.create(customerDto);
        results.push(customer);
      } catch (error) {
        console.error(`Error creating customer: ${error.message}`);
      }
    }

    return {
      message: 'Thêm mới danh sách khách hàng thành công',
      data: results,
    };
  }

  async bulkUpdate(dto: BulkUpdateCustomerDto) {
    const results: any[] = [];

    for (const customerDto of dto.listCustomers) {
      const { id, ...updateData } = customerDto as any;
      try {
        const customer = await this.update(id, updateData);
        results.push(customer);
      } catch (error) {
        console.error(`Error updating customer ${id}: ${error.message}`);
      }
    }

    return {
      message: 'Cập nhật danh sách khách hàng thành công',
      data: results,
    };
  }

  /**
   * Mã KH tự sinh = KH + (số khách hiện có + 1), 6 số. Phải gọi TRONG
   * $transaction tạo khách.
   *
   * Khóa advisory theo transaction (giống orders.generateCode): 2 lần tạo khách
   * cùng lúc không cùng đếm ra 1 số (code @unique → lần sau lỗi 409). Khóa giữ
   * tới commit nên lần sau đếm SAU khi lần trước đã ghi xong.
   * Nếu số đó đã có khách dùng (mã nhập tay/import trùng số) thì lấy số kế tiếp
   * còn trống thay vì lỗi — cách đánh số vẫn là "số khách + 1".
   */
  private async generateCode(tx: Prisma.TransactionClient): Promise<string> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('customers.generateCode'))`;
    const count = await tx.customer.count();
    for (let n = count + 1; n <= count + 50; n++) {
      const code = `KH${String(n).padStart(6, '0')}`;
      const taken = await tx.customer.findUnique({
        where: { code },
        select: { id: true },
      });
      if (!taken) return code;
    }
    throw new ConflictException(
      'Không tạo được mã khách hàng mới, vui lòng nhập mã thủ công',
    );
  }

  async getDebtTimeline(customerId: number, includeChildren = false) {
    const timeline: any[] = [];

    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, totalDebt: true },
    });

    if (!customer) {
      throw new NotFoundException('Không tìm thấy khách hàng');
    }

    let allCustomerIds = [customerId];
    if (includeChildren) {
      const children = await this.prisma.customer.findMany({
        where: { parentId: customerId },
        select: { id: true },
      });
      allCustomerIds = [customerId, ...children.map((c) => c.id)];
    }

    const invoiceCustomerIds = allCustomerIds;

    const invoices = await this.prisma.invoice.findMany({
      where: {
        customerId: { in: invoiceCustomerIds },
        status: { notIn: [2] },
      },
      select: {
        id: true,
        code: true,
        purchaseDate: true,
        grandTotal: true,
        createdAt: true,
        branchId: true,
        soldById: true,
        customerId: true,
        branch: { select: { id: true, name: true } },
        soldBy: { select: { id: true, name: true } },
        customer: { select: { id: true, code: true, name: true } },
      },
      orderBy: { purchaseDate: 'desc' },
    });

    for (const inv of invoices) {
      timeline.push({
        type: 'invoice',
        id: inv.id,
        code: inv.code,
        date: inv.purchaseDate,
        createdAt: inv.createdAt,
        amount: Number(inv.grandTotal),
        method: null,
        description: 'Bán hàng',
        debtSnapshot: 0,
        status: 1,
        statusValue: 'Hoàn thành',
        branch: inv.branch,
        user: inv.soldBy,
        customerName: inv.customer?.name || null,
        customerCode: inv.customer?.code || null,
      });
    }

    const cashFlowPartnerIds = allCustomerIds;

    const cashFlows = await this.prisma.cashFlow.findMany({
      where: {
        partnerType: 'C',
        partnerId: { in: cashFlowPartnerIds },
        status: { not: 2 },
        NOT: [{ code: { startsWith: 'TTTUHD' } }],
      },
      select: {
        id: true,
        code: true,
        isReceipt: true,
        amount: true,
        transDate: true,
        method: true,
        description: true,
        createdAt: true,
        branchId: true,
        createdBy: true,
        partnerId: true,
        partnerName: true,
        branch: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true } },
      },
      orderBy: { transDate: 'desc' },
    });

    const partnerIds = [
      ...new Set(cashFlows.map((cf) => cf.partnerId).filter(Boolean)),
    ] as number[];
    const partnerCustomers =
      partnerIds.length > 0
        ? await this.prisma.customer.findMany({
            where: { id: { in: partnerIds } },
            select: { id: true, code: true },
          })
        : [];
    const partnerCodeMap = new Map(partnerCustomers.map((c) => [c.id, c.code]));

    for (const cf of cashFlows) {
      timeline.push({
        type: cf.isReceipt ? 'payment' : 'expense', // THÊM: phân biệt payment vs expense
        id: cf.id,
        code: cf.code,
        date: cf.transDate,
        createdAt: cf.createdAt,
        amount: Number(cf.amount),
        method: cf.method,
        description:
          cf.description ||
          (cf.isReceipt ? 'Thu tiền khách hàng' : 'Chi hoàn tiền trả hàng'),
        debtSnapshot: 0,
        status: 0,
        statusValue: cf.isReceipt ? 'Đã thanh toán' : 'Đã chi',
        branch: cf.branch,
        user: cf.creator,
        customerName: cf.partnerName || null,
        customerCode: cf.partnerId
          ? partnerCodeMap.get(cf.partnerId) || null
          : null,
      });
    }

    const returnOrderCustomerIds = allCustomerIds;

    // THÊM: Lấy ReturnOrder với refundType = 'cash_refund' để hiển thị trong timeline
    const returnOrdersCashRefund = await this.prisma.returnOrder.findMany({
      where: {
        customerId: { in: returnOrderCustomerIds },
        status: 4,
        refundType: 'cash_refund',
      },
      select: {
        id: true,
        code: true,
        refundAmount: true,
        refundedAmount: true,
        customerDebtSnapshot: true,
        refundConfirmedAt: true,
        createdAt: true,
        branchId: true,
        customerId: true,
        branch: { select: { id: true, name: true } },
        customer: { select: { id: true, code: true, name: true } },
      },
      orderBy: { refundConfirmedAt: 'desc' },
    });

    for (const ro of returnOrdersCashRefund) {
      timeline.push({
        type: 'return_order',
        id: ro.id,
        code: ro.code,
        date: ro.refundConfirmedAt || ro.createdAt,
        createdAt: ro.createdAt,
        amount: Number(ro.refundAmount),
        method: null,
        description: `Trả hàng ${ro.code}`,
        debtSnapshot: 0,
        status: 4,
        statusValue: 'Trả hàng',
        branch: ro.branch,
        user: null,
        customerName: ro.customer?.name || null,
        customerCode: ro.customer?.code || null,
      });
    }

    // ✅ Query DUY NHẤT cho tất cả ReturnOrder
    const allReturnOrders = await this.prisma.returnOrder.findMany({
      // where: {
      //   customerId: { in: returnOrderCustomerIds },
      //   code: { startsWith: 'TH' },
      //   status: { in: [1, 2, 3, 4, 5] },
      //   NOT: {
      //     AND: [{ status: 4 }, { refundType: 'cash_refund' }],
      //   },
      // },
      where: {
        customerId: { in: returnOrderCustomerIds },
        code: { startsWith: 'TH' },
        status: { in: [1, 2, 3, 4] },
        NOT: { AND: [{ status: 4 }, { refundType: 'cash_refund' }] },
      },
      select: {
        id: true,
        code: true,
        status: true,
        refundAmount: true,
        refundType: true,
        customerDebtSnapshot: true,
        confirmedAt: true,
        refundConfirmedAt: true,
        createdAt: true,
        branchId: true,
        customerId: true,
        branch: { select: { id: true, name: true } },
        customer: { select: { id: true, code: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    for (const ro of allReturnOrders) {
      const displayDate =
        ro.refundConfirmedAt || ro.confirmedAt || ro.createdAt;

      timeline.push({
        type: 'return_order',
        id: ro.id,
        code: ro.code,
        date: displayDate,
        createdAt: ro.createdAt,
        amount: Number(ro.refundAmount),
        method: null,
        description: `Trả hàng ${ro.code}`,
        debtSnapshot: 0,
        status: ro.status,
        statusValue: 'Trả hàng',
        branch: ro.branch,
        user: null,
        customerName: ro.customer?.name || null,
        customerCode: ro.customer?.code || null,
      });
    }

    // Tính lại debtSnapshot theo zigzag
    const calcOrder: Record<string, number> = {
      invoice: 0,
      expense: 1,
      return_order: 2,
      payment: 3,
    };

    // Sort tăng dần (cũ → mới) để cộng dồn dư nợ.
    // Khóa tie-break phải DUY NHẤT để thứ tự xác định khi nhiều bản ghi
    // trùng cùng một mốc thời gian (vd 2 phiếu thu cùng giây):
    // date → type (calcOrder) → createdAt → id.
    timeline.sort((a, b) => {
      const timeDiff = new Date(a.date).getTime() - new Date(b.date).getTime();
      if (timeDiff !== 0) return timeDiff;
      const typeDiff = (calcOrder[a.type] ?? 3) - (calcOrder[b.type] ?? 3);
      if (typeDiff !== 0) return typeDiff;
      const createdDiff =
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (createdDiff !== 0) return createdDiff;
      return (a.id ?? 0) - (b.id ?? 0);
    });

    let runningDebt = 0;
    for (const item of timeline) {
      if (item.type === 'invoice') {
        runningDebt += item.amount;
      } else if (item.type === 'return_order') {
        runningDebt -= item.amount;
      } else if (item.type === 'expense') {
        runningDebt += item.amount;
      } else {
        // payment: trừ đi
        runningDebt -= item.amount;
      }
      item.debtSnapshot = runningDebt;
    }

    // Hiển thị mới → cũ. Phải là NGHỊCH ĐẢO chính xác của thứ tự cộng dồn ở
    // trên thì cột "Dư nợ" mới đơn điệu (không zigzag). Đảo ngược mảng đã sort
    // đảm bảo điều đó kể cả khi trùng thời gian/loại.
    timeline.reverse();

    return { data: timeline };
  }

  private buildCustomerSnapshot(customer: any, groups?: string) {
    return {
      code: customer.code,
      name: customer.name,
      contactNumber: customer.contactNumber,
      email: customer.email,
      taxCode: customer.taxCode,
      birthDate: customer.birthDate,
      isActive: customer.isActive,
      groups: groups || customer.groups,
      totalPurchased: customer.totalPurchased
        ? Number(customer.totalPurchased)
        : 0,
      totalDebt: customer.totalDebt ? Number(customer.totalDebt) : 0,
      customerType: customer.customerType
        ? { name: customer.customerType.name }
        : null,
      branch: customer.branch ? { name: customer.branch.name } : null,
    };
  }

  private normalizeAddresses(addresses: any[]) {
    if (!addresses || addresses.length === 0) return [];

    let lastDefaultIdx = -1;
    addresses.forEach((a, i) => {
      if (a.isDefault === true) lastDefaultIdx = i;
    });

    if (lastDefaultIdx === -1) lastDefaultIdx = 0;

    return addresses.map((a, i) => ({
      ...a,
      isDefault: i === lastDefaultIdx,
    }));
  }

  async importCustomers(dto: ImportCustomersDto, userId?: number) {
    const { rows, updateDebt = false } = dto;

    const results = {
      created: 0,
      updated: 0,
      errors: [] as { row: number; name: string; message: string }[],
    };

    // 1. Pre-load customer groups đang dùng để map tên → id (bỏ nhóm đã hủy)
    const allGroups = await this.prisma.customerGroup.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
    });
    const groupNameMap = new Map(
      allGroups.map((g) => [g.name.trim().toLowerCase(), g.id]),
    );

    // 1b. Pre-load tất cả branches để map tên → id       ← THÊM BLOCK NÀY
    const allBranches = await this.prisma.branch.findMany({
      select: { id: true, name: true },
    });
    const branchNameMap = new Map(
      allBranches.map((b) => [b.name.trim().toLowerCase(), b.id]),
    );

    // 2. Pre-load tất cả existing codes để batch lookup
    const incomingCodes = rows
      .map((r) => r.code?.trim())
      .filter((c): c is string => !!c);

    const existingCustomers =
      incomingCodes.length > 0
        ? await this.prisma.customer.findMany({
            where: { code: { in: incomingCodes } },
            select: { id: true, code: true },
          })
        : [];

    const existingCodeMap = new Map(
      existingCustomers.map((c) => [c.code!, c.id]),
    );

    // 3. Lấy user info cho audit log
    const user = userId
      ? await this.prisma.user.findUnique({
          where: { id: userId },
          select: { name: true, email: true, branchId: true },
        })
      : null;

    // 4. Xử lý từng row
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowIndex = i + 2; // +2 vì Excel row 1 = header, data bắt đầu từ row 2

      try {
        // Validate name bắt buộc
        if (!row.name?.trim()) {
          results.errors.push({
            row: rowIndex,
            name: '',
            message: 'Tên khách hàng không được để trống',
          });
          continue;
        }

        // Validate contactNumber bắt buộc              ← THÊM ĐOẠN NÀY
        if (!row.contactNumber?.trim()) {
          results.errors.push({
            row: rowIndex,
            name: row.name.trim(),
            message: 'Số điện thoại không được để trống',
          });
          continue;
        }

        // Parse gender
        const gender =
          row.gender?.trim().toLowerCase() === 'nam'
            ? true
            : row.gender?.trim().toLowerCase() === 'nữ'
              ? false
              : undefined;

        // Parse birthDate
        let birthDate: Date | undefined;
        if (row.birthDate?.trim()) {
          const parsed = this.parseImportDate(row.birthDate.trim());
          if (parsed) birthDate = parsed;
        }

        // Parse createdAt                               ← THÊM
        let createdAt: Date | undefined;
        if (row.createdAt?.trim()) {
          const parsed = this.parseImportDateTime(row.createdAt.trim());
          if (parsed) createdAt = parsed;
        }

        // Parse group names → groupIds (tạo mới nếu chưa tồn tại)
        const groupIds: number[] = [];
        if (row.groups?.trim()) {
          const groupNames = row.groups.split('|').map((g) => g.trim());
          for (const gName of groupNames) {
            if (!gName) continue;
            let gId = groupNameMap.get(gName.toLowerCase());
            if (!gId) {
              const newGroup = await this.prisma.customerGroup.create({
                data: { name: gName, createdBy: userId || undefined },
              });
              gId = newGroup.id;
              groupNameMap.set(gName.toLowerCase(), gId);
            }
            groupIds.push(gId);
          }
        }

        // Parse branch name → branchId                    ← THÊM ĐOẠN NÀY
        let branchId: number | undefined;
        if (row.branchName?.trim()) {
          branchId = branchNameMap.get(row.branchName.trim().toLowerCase());
        }

        // Parse totalDebt
        const debtValue =
          updateDebt && row.totalDebt != null
            ? Number(row.totalDebt)
            : undefined;

        const totalPurchasedValue =
          updateDebt && row.totalPurchased != null
            ? Number(row.totalPurchased)
            : undefined;
        const totalRevenueValue =
          updateDebt && row.totalRevenue != null
            ? Number(row.totalRevenue)
            : undefined;

        const code = row.code?.trim() || undefined;
        const existingId = code ? existingCodeMap.get(code) : undefined;

        if (existingId) {
          // ── UPDATE ──
          await this.importUpdateCustomer(
            existingId,
            row,
            gender,
            birthDate,
            groupIds,
            debtValue,
            totalPurchasedValue,
            totalRevenueValue,
            branchId,
          );
          results.updated++;

          if (userId && user) {
            await this.auditLogsService.create({
              actionType: 'PUT',
              actionCode: 'CUSTOMER_UPDATE',
              entityType: 'customers',
              entityId: existingId.toString(),
              entityCode: code || '',
              category: getCategoryFromActionCode('CUSTOMER_UPDATE'),
              severity: getSeverityFromActionCode('CUSTOMER_UPDATE'),
              snapshot: { importRow: rowIndex },
              message: renderAuditMessage('CUSTOMER_UPDATE', {
                customerName: row.name.trim(),
                customerCode: code,
              }),
              messageTemplate: 'CUSTOMER_UPDATE',
              userId,
              userName: user.name || user.email || 'System',
              branchId: user.branchId || undefined,
            });
          }
        } else {
          // ── CREATE ──
          // Không có mã → importCreateCustomer tự sinh KH… trong transaction.
          const newCustomer = await this.importCreateCustomer(
            code,
            row,
            gender,
            birthDate,
            groupIds,
            debtValue,
            totalPurchasedValue,
            totalRevenueValue,
            branchId,
            createdAt,
          );
          results.created++;

          // Cập nhật map để tránh trùng code trong cùng batch
          if (newCustomer.code) {
            existingCodeMap.set(newCustomer.code, newCustomer.id);
          }

          if (userId && user) {
            await this.auditLogsService.create({
              actionType: 'POST',
              actionCode: 'CUSTOMER_CREATE',
              entityType: 'customers',
              entityId: newCustomer.id.toString(),
              entityCode: newCustomer.code || '',
              category: getCategoryFromActionCode('CUSTOMER_CREATE'),
              severity: getSeverityFromActionCode('CUSTOMER_CREATE'),
              snapshot: { importRow: rowIndex },
              message: renderAuditMessage('CUSTOMER_CREATE', {
                customerName: row.name.trim(),
                customerCode: newCustomer.code,
                contactNumber: row.contactNumber || 'N/A',
              }),
              messageTemplate: 'CUSTOMER_CREATE',
              userId,
              userName: user.name || user.email || 'System',
              branchId: user.branchId || undefined,
            });
          }
        }
      } catch (error) {
        results.errors.push({
          row: rowIndex,
          name: row.name || '',
          message: error.message || 'Lỗi không xác định',
        });
      }
    }

    return {
      message: `Import hoàn tất: ${results.created} tạo mới, ${results.updated} cập nhật, ${results.errors.length} lỗi`,
      ...results,
    };
  }

  // ── Private helpers cho import ──

  private async importCreateCustomer(
    code: string | undefined,
    row: any,
    gender: boolean | undefined,
    birthDate: Date | undefined,
    groupIds: number[],
    debtValue: number | undefined,
    totalPurchasedValue: number | undefined,
    totalRevenueValue: number | undefined,
    branchId?: number,
    createdAt?: Date,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const finalCode = code || (await this.generateCode(tx));
      const customer = await tx.customer.create({
        data: {
          code: finalCode,
          name: row.name.trim(),
          contactNumber: row.contactNumber?.trim() || undefined,
          phone: row.phone?.trim() || undefined,
          email: row.email?.trim() || undefined,
          gender,
          birthDate,
          organization: row.organization?.trim() || undefined,
          taxCode: row.taxCode?.trim() || undefined,
          comments: row.comments?.trim() || undefined,
          type: row.organization?.trim() ? 1 : 0,
          branchId: branchId || undefined,
          invoiceCccdCmnd: row.cccd?.trim() || undefined,
          ...(debtValue !== undefined ? { totalDebt: debtValue } : {}),
          ...(totalPurchasedValue !== undefined
            ? { totalPurchased: totalPurchasedValue }
            : {}),
          ...(totalRevenueValue !== undefined
            ? { totalRevenue: totalRevenueValue }
            : {}),
          ...(createdAt ? { createdAt } : {}),
          addresses: {
            create: [
              {
                address: row.address?.trim() || undefined,
                locationName: row.locationName?.trim() || undefined,
                wardName: row.wardName?.trim() || undefined,
                receiver: row.name.trim(),
                contactNumber: row.contactNumber?.trim() || undefined,
                isDefault: true,
              },
            ],
          },
          debtPolicy: {
            create: {
              debtForm: 'PREPAID',
              hasCreditLimit: false,
              hasTermDays: false,
              creditLimit: null,
              termDays: null,
              paymentFrequency: null,
              requireFullPaymentForInvoice: true,
              isActive: true,
            },
          },
        },
      });

      if (groupIds.length > 0) {
        await tx.customerGroupDetail.createMany({
          data: groupIds.map((gId) => ({
            customerId: customer.id,
            customerGroupId: gId,
          })),
        });

        const groups = await tx.customerGroup.findMany({
          where: { id: { in: groupIds } },
          select: { name: true },
        });

        await tx.customer.update({
          where: { id: customer.id },
          data: { groups: groups.map((g) => g.name).join('|') },
        });
      }

      return customer;
    });
  }

  private async importUpdateCustomer(
    id: number,
    row: any,
    gender: boolean | undefined,
    birthDate: Date | undefined,
    groupIds: number[],
    debtValue: number | undefined,
    totalPurchasedValue: number | undefined,
    totalRevenueValue: number | undefined,
    branchId?: number,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Build update data — chỉ update field có giá trị, không ghi đè field cũ bằng null
      const updateData: any = {};
      if (row.name?.trim()) updateData.name = row.name.trim();
      if (row.contactNumber?.trim())
        updateData.contactNumber = row.contactNumber.trim();
      if (row.phone?.trim()) updateData.phone = row.phone.trim();
      if (row.email?.trim()) updateData.email = row.email.trim();
      if (gender !== undefined) updateData.gender = gender;
      if (birthDate) updateData.birthDate = birthDate;
      if (row.organization?.trim())
        updateData.organization = row.organization.trim();
      if (row.taxCode?.trim()) updateData.taxCode = row.taxCode.trim();
      if (row.comments?.trim()) updateData.comments = row.comments.trim();
      if (debtValue !== undefined) updateData.totalDebt = debtValue;
      if (totalPurchasedValue !== undefined)
        updateData.totalPurchased = totalPurchasedValue;
      if (totalRevenueValue !== undefined)
        updateData.totalRevenue = totalRevenueValue;
      if (branchId) updateData.branchId = branchId;
      if (row.cccd?.trim()) updateData.invoiceCccdCmnd = row.cccd.trim();

      await tx.customer.update({
        where: { id },
        data: updateData,
      });

      // Update address — chỉ cập nhật địa chỉ default nếu có data mới
      const hasAddressData =
        row.address?.trim() || row.locationName?.trim() || row.wardName?.trim();
      if (hasAddressData) {
        const defaultAddr = await tx.customerAddress.findFirst({
          where: { customerId: id, isDefault: true },
        });

        const addrData: any = {};
        if (row.address?.trim()) addrData.address = row.address.trim();
        if (row.locationName?.trim())
          addrData.locationName = row.locationName.trim();
        if (row.wardName?.trim()) addrData.wardName = row.wardName.trim();
        if (row.contactNumber?.trim())
          addrData.contactNumber = row.contactNumber.trim();

        if (defaultAddr) {
          if (addressLocationChanged(defaultAddr, addrData))
            Object.assign(addrData, CLEARED_GEOCODE);
          await tx.customerAddress.update({
            where: { id: defaultAddr.id },
            data: addrData,
          });
        } else {
          await tx.customerAddress.create({
            data: {
              customerId: id,
              ...addrData,
              receiver: row.name?.trim(),
              isDefault: true,
            },
          });
        }
      }

      // Update groups — replace toàn bộ nếu có data nhóm
      if (groupIds.length > 0) {
        await tx.customerGroupDetail.deleteMany({
          where: { customerId: id },
        });

        await tx.customerGroupDetail.createMany({
          data: groupIds.map((gId) => ({
            customerId: id,
            customerGroupId: gId,
          })),
        });

        const groups = await tx.customerGroup.findMany({
          where: { id: { in: groupIds } },
          select: { name: true },
        });

        await tx.customer.update({
          where: { id },
          data: { groups: groups.map((g) => g.name).join('|') },
        });
      }
    });
  }

  private parseImportDate(value: string): Date | null {
    // Hỗ trợ: dd/MM/yyyy, dd-MM-yyyy, yyyy-MM-dd
    const ddmmyyyy = value.match(/^(\d{1,2})[/\-](\d{1,2})[/\-](\d{4})$/);
    if (ddmmyyyy) {
      const [, d, m, y] = ddmmyyyy;
      const date = new Date(+y, +m - 1, +d);
      if (!isNaN(date.getTime())) return date;
    }

    const iso = value.match(/^(\d{4})[/\-](\d{1,2})[/\-](\d{1,2})$/);
    if (iso) {
      const [, y, m, d] = iso;
      const date = new Date(+y, +m - 1, +d);
      if (!isNaN(date.getTime())) return date;
    }

    // Fallback: Excel serial number (nếu xlsx parse ra number dạng string)
    const num = Number(value);
    if (!isNaN(num) && num > 30000 && num < 60000) {
      const date = new Date((num - 25569) * 86400000);
      if (!isNaN(date.getTime())) return date;
    }

    return null;
  }

  private parseImportDateTime(value: string): Date | null {
    // Format: "23/4/2026 11:53:56" hoặc "23/04/2026 11:53:56"
    const match = value.match(
      /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})$/,
    );
    if (match) {
      const [, d, m, y, hh, mm, ss] = match;
      const date = new Date(+y, +m - 1, +d, +hh, +mm, +ss);
      if (!isNaN(date.getTime())) return date;
    }

    // Fallback: chỉ có ngày, không có giờ → dùng parseImportDate
    return this.parseImportDate(value);
  }

  /**
   * Mã khách con = mã cha + "." + (số con lớn nhất + 1). Phải gọi TRONG
   * $transaction tạo khách: khóa theo từng khách cha (giữ tới commit) để 2
   * người tạo khách con của cùng 1 khách cùng lúc không ra trùng mã.
   */
  private async generateChildCode(
    tx: Prisma.TransactionClient,
    parentId: number,
  ): Promise<string> {
    await lockDocumentCode(tx, `customers.generateChildCode:${parentId}`);
    const parent = await tx.customer.findUnique({
      where: { id: parentId },
      select: { code: true },
    });

    if (!parent?.code) {
      throw new BadRequestException('Khách hàng cha không có mã');
    }

    // Tìm code con lớn nhất hiện tại: KH000001.1, KH000001.2...
    const existingChildren = await tx.customer.findMany({
      where: { parentId },
      select: { code: true },
      orderBy: { code: 'desc' },
    });

    let nextSeq = 1;
    for (const child of existingChildren) {
      if (!child.code) continue;
      const match = child.code.match(/\.(\d+)$/);
      if (match) {
        nextSeq = Math.max(nextSeq, parseInt(match[1]) + 1);
      }
    }

    return `${parent.code}.${nextSeq}`;
  }

  async importBalanceAdjustments(dto: ImportBalanceAdjustmentsDto) {
    const results = {
      created: 0,
      skipped: 0,
      errors: [] as { row: number; code: string; message: string }[],
    };

    for (let i = 0; i < dto.rows.length; i++) {
      const row = dto.rows[i];
      try {
        // 1. Tìm customer bằng contactNumber
        const customer = await this.prisma.customer.findFirst({
          where: {
            OR: [
              { contactNumber: row.contactNumber },
              { phone: row.contactNumber },
            ],
          },
          select: { id: true, name: true, contactNumber: true },
        });

        if (!customer) {
          results.errors.push({
            row: i + 1,
            code: row.code,
            message: `Không tìm thấy khách hàng với SĐT ${row.contactNumber}`,
          });
          continue;
        }

        // 2. Parse transDate trước để dùng chung cho cả create lẫn update
        const isReceipt = row.amount < 0;
        const absAmount = Math.abs(row.amount);

        let transDate = new Date();
        if (row.transDate) {
          const match = row.transDate.match(
            /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/,
          );
          if (match) {
            const [, d, m, y, hh = '0', mm = '0', ss = '0'] = match;
            const parsed = new Date(+y, +m - 1, +d, +hh, +mm, +ss);
            if (!isNaN(parsed.getTime())) transDate = parsed;
          } else {
            // Excel serial number (vd: "45824") — xlsx parse ngày thành số
            const serial = Number(row.transDate);
            if (!isNaN(serial) && serial > 30000 && serial < 60000) {
              const parsed = new Date(Math.round((serial - 25569) * 86400000));
              if (!isNaN(parsed.getTime())) transDate = parsed;
            } else {
              const parsed = new Date(row.transDate);
              if (!isNaN(parsed.getTime())) transDate = parsed;
            }
          }
        }

        // 3. Upsert CashFlow theo code
        await this.prisma.cashFlow.upsert({
          where: { code: row.code },
          update: {
            isReceipt,
            amount: absAmount,
            transDate,
            partnerId: customer.id,
            partnerName: customer.name,
            contactNumber: customer.contactNumber,
          },
          create: {
            code: row.code,
            branchId: 1,
            isReceipt,
            amount: absAmount,
            transDate,
            method: null,
            partnerType: 'C',
            partnerId: customer.id,
            partnerName: customer.name,
            contactNumber: customer.contactNumber,
            description: `Cân bằng nợ ${row.code}`,
            status: 0,
            statusValue: isReceipt ? 'Đã thanh toán' : 'Đã chi',
            createdBy: 1,
            usedForFinancialReporting: 1,
            customerDebtSnapshot: 0,
          },
        });

        results.created++;
      } catch (error: any) {
        results.errors.push({
          row: i + 1,
          code: row.code,
          message: error.message,
        });
      }
    }

    return {
      message: `Import ${results.created} phiếu cân bằng nợ, bỏ qua ${results.skipped} trùng`,
      ...results,
    };
  }

  /** Nhân bản khách: tên (không phân biệt hoa thường, bỏ khoảng trắng 2 đầu) và mã không được trùng khách nào. */
  private async checkDuplicateNameAndCode(
    name: string,
    code?: string,
  ): Promise<void> {
    const trimmedName = name?.trim();
    if (!trimmedName)
      throw new BadRequestException('Vui lòng nhập tên khách hàng');
    const sameName = await this.prisma.customer.findFirst({
      where: { name: { equals: trimmedName, mode: 'insensitive' } },
      select: { code: true, name: true },
    });
    if (sameName) {
      throw new ConflictException(
        `Tên khách hàng "${trimmedName}" đã có (${sameName.code ?? 'chưa có mã'}) — vui lòng đổi tên`,
      );
    }
    const trimmedCode = code?.trim();
    if (trimmedCode) {
      const sameCode = await this.prisma.customer.findFirst({
        where: { code: { equals: trimmedCode, mode: 'insensitive' } },
        select: { name: true },
      });
      if (sameCode) {
        throw new ConflictException(
          `Mã khách hàng "${trimmedCode}" đã dùng cho "${sameCode.name}" — vui lòng đổi mã`,
        );
      }
    }
  }

  private async checkPhoneDuplicate(
    contactNumber?: string,
    phone?: string,
    excludeId?: number,
  ): Promise<void> {
    const numbers = [contactNumber, phone].filter(Boolean) as string[];
    if (numbers.length === 0) return;

    const where: any = {
      OR: numbers.flatMap((num) => [{ contactNumber: num }, { phone: num }]),
    };

    if (excludeId) {
      where.id = { not: excludeId };
    }

    const existing = await this.prisma.customer.findFirst({
      where,
      select: { id: true, name: true, contactNumber: true, phone: true },
    });

    if (!existing) return;

    const matched =
      numbers.find(
        (num) => num === existing.contactNumber || num === existing.phone,
      ) || '';

    throw new ConflictException(
      `Số điện thoại "${matched}" đã được sử dụng bởi khách hàng "${existing.name}"`,
    );
  }

  // ── Export lịch sử giao dịch (debt timeline) ────────────────────────────────
  async exportDebtTimeline(
    customerId: number,
    includeChildren: boolean,
    res: Response,
  ): Promise<void> {
    const { data: timeline } = await this.getDebtTimeline(
      customerId,
      includeChildren,
    );

    const pad = (n: number) => String(n).padStart(2, '0');
    const fmtDate = (d: any) => {
      if (!d) return '';
      const dt = new Date(d);
      return `${pad(dt.getDate())}/${pad(dt.getMonth() + 1)}/${dt.getFullYear()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    };

    const TYPE_LABEL: Record<string, string> = {
      invoice: 'Hóa đơn',
      payment: 'Thu tiền',
      expense: 'Hoàn tiền',
      return_order: 'Trả hàng',
      debt_offset: 'Cấn trừ nợ',
    };

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('Lịch sử thanh toán');

    sheet.columns = [
      { header: 'STT', key: 'stt', width: 6 },
      { header: 'Mã giao dịch', key: 'code', width: 18 },
      { header: 'Thời gian', key: 'date', width: 20 },
      { header: 'Loại giao dịch', key: 'type', width: 18 },
      { header: 'Mã khách hàng', key: 'customerCode', width: 14 },
      { header: 'Khách hàng', key: 'customerName', width: 24 },
      { header: 'Chi nhánh', key: 'branch', width: 20 },
      { header: 'Người thực hiện', key: 'user', width: 18 },
      { header: 'Giá trị', key: 'amount', width: 16 },
      { header: 'Dư nợ khách hàng', key: 'debtSnapshot', width: 18 },
      { header: 'Trạng thái', key: 'statusValue', width: 14 },
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, size: 11 };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD9E1F2' },
    };
    headerRow.alignment = { horizontal: 'center', vertical: 'middle' };
    headerRow.commit();

    // Timeline đang sort giảm dần → export giảm dần, STT ngược
    timeline.forEach((item, idx) => {
      sheet
        .addRow({
          stt: idx + 1,
          code: item.code,
          date: fmtDate(item.date),
          type: item.code?.startsWith('CB')
            ? 'Cân bằng'
            : (TYPE_LABEL[item.type] ?? item.type),
          customerCode: item.customerCode ?? '',
          customerName: item.customerName ?? '',
          branch: item.branch?.name ?? '',
          user: item.user?.name ?? '',
          amount: Number(item.amount),
          debtSnapshot: Number(item.debtSnapshot),
          statusValue: item.statusValue ?? '',
        })
        .commit();
    });

    await workbook.commit();
  }

  // ── Export công nợ chi tiết (hóa đơn còn nợ) ────────────────────────────────
  async exportCustomerDebt(
    customerId: number,
    options: {
      fromDate?: string;
      toDate?: string;
      branchId?: number;
      includeDetails?: boolean;
      showUnit?: boolean;
      showQty?: boolean;
      showPrice?: boolean;
      showDiscount?: boolean;
      showTotal?: boolean;
      showNote?: boolean;
      /** Controller chỉ bật khi user có products:view_cost_price. */
      showCost?: boolean;
    },
    res: Response,
  ): Promise<void> {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: {
        id: true,
        code: true,
        name: true,
        contactNumber: true,
        totalDebt: true,
      },
    });
    if (!customer) throw new NotFoundException('Không tìm thấy khách hàng');

    const branch = options.branchId
      ? await this.prisma.branch.findUnique({
          where: { id: options.branchId },
          select: { name: true, address: true, contactNumber: true },
        })
      : null;

    // ── 1. Lấy timeline + parse date filter ──────────────────────────────
    const { data: rawTimeline } = await this.getDebtTimeline(customerId, false);

    const fromDate = options.fromDate ? new Date(options.fromDate) : null;
    const toDate = options.toDate ? new Date(options.toDate) : null;
    if (toDate) toDate.setHours(23, 59, 59, 999);

    let timeline = [...rawTimeline]; // desc (mới → cũ) từ getDebtTimeline
    if (fromDate) {
      timeline = timeline.filter((i) => new Date(i.date) >= fromDate);
    }
    if (toDate) {
      timeline = timeline.filter((i) => new Date(i.date) <= toDate);
    }

    // Loại return_order status 1 (REQUEST) và 3 (IN_PROGRESS) vì Formula A
    // chỉ count status 2 (STOCK_RECEIVED) và 4 (COMPLETED)
    const isFormulaA = (item: any): boolean => {
      if (item.type === 'return_order') {
        return item.status === 2 || item.status === 4;
      }
      return true;
    };

    const isItemDebit = (item: any): boolean =>
      item.type === 'invoice' || item.type === 'expense';

    const sumNet = (items: any[]) => {
      let debit = 0;
      let credit = 0;
      for (const item of items) {
        if (!isFormulaA(item)) continue;
        const amt = Number(item.amount);
        if (isItemDebit(item)) debit += amt;
        else credit += amt;
      }
      return { debit, credit, net: debit - credit };
    };

    // ── 3. Nợ đầu kỳ / Nợ cuối kỳ — lấy từ debtSnapshot của timeline ─────
    // rawTimeline đang sort desc (mới → cũ), .find() trả về giao dịch GẦN NHẤT thỏa điều kiện

    // Nợ đầu kỳ = debtSnapshot của giao dịch gần nhất TRƯỚC fromDate
    // - Có fromDate: tìm item gần nhất với date < fromDate
    // - Không có fromDate (full export): = 0 (không có gì trước thời điểm bắt đầu của timeline)
    let noDauKy = 0;
    if (fromDate) {
      const beforeItem = rawTimeline.find((i) => new Date(i.date) < fromDate);
      if (beforeItem) {
        noDauKy = Number(beforeItem.debtSnapshot ?? 0);
      }
    }

    // Nợ cuối kỳ:
    // - Có toDate: debtSnapshot của giao dịch gần nhất ≤ toDate (= nếu range rỗng thì = noDauKy)
    // - Không có toDate: dùng customer.totalDebt (= thời điểm hiện tại)
    let noCuoiKy: number;
    if (toDate) {
      const lastInRange = rawTimeline.find((i) => new Date(i.date) <= toDate);
      noCuoiKy = lastInRange ? Number(lastInRange.debtSnapshot ?? 0) : noDauKy;
    } else {
      noCuoiKy = Number(customer.totalDebt ?? 0);
    }

    // ── 4. Phát sinh trong kỳ ────────────────────────────────────────────
    // Tổng debit/credit từ timeline (đã lọc theo Formula A để khớp với totals)
    let totalDebit = 0;
    let totalCredit = 0;
    for (const item of timeline) {
      if (!isFormulaA(item)) continue;
      const amt = Number(item.amount);
      if (isItemDebit(item)) totalDebit += amt;
      else totalCredit += amt;
    }

    // ── 3. Batch fetch InvoiceDetail + ReturnOrderDetail ────────────────────
    const invoiceIds = timeline
      .filter((i) => i.type === 'invoice')
      .map((i) => i.id as number);
    const returnOrderIds = timeline
      .filter((i) => i.type === 'return_order')
      .map((i) => i.id as number);

    const [invoiceDetails, returnOrderDetails, invoiceHeaderRows] =
      await Promise.all([
        invoiceIds.length > 0
          ? this.prisma.invoiceDetail.findMany({
              where: { invoiceId: { in: invoiceIds } },
              select: {
                invoiceId: true,
                productId: true,
                productCode: true,
                productName: true,
                quantity: true,
                price: true,
                discount: true,
                totalPrice: true,
                note: true,
                product: { select: { unit: true } },
              },
              orderBy: { id: 'asc' },
            })
          : Promise.resolve([]),
        returnOrderIds.length > 0
          ? this.prisma.returnOrderDetail.findMany({
              where: { returnOrderId: { in: returnOrderIds } },
              select: {
                returnOrderId: true,
                productId: true,
                invoiceId: true,
                invoice: { select: { branchId: true } },
                productCode: true,
                productName: true,
                confirmedQuantity: true,
                returnPrice: true,
                totalAmount: true,
                note: true,
                product: { select: { unit: true } },
              },
              orderBy: { id: 'asc' },
            })
          : Promise.resolve([]),
        invoiceIds.length > 0 // ← THÊM
          ? this.prisma.invoice.findMany({
              where: { id: { in: invoiceIds } },
              select: {
                id: true,
                branchId: true,
                discount: true,
                discountRatio: true,
                totalAmount: true,
              },
            })
          : Promise.resolve([]),
      ]);

    // Giá vốn lúc bán, cùng cách tính với file "Xuất chi tiết" hóa đơn. Hàng trả
    // lấy giá vốn của hóa đơn gốc.
    const showCost = !!options.includeDetails && !!options.showCost;
    const invBranch = new Map<number, number | null>();
    for (const inv of invoiceHeaderRows) invBranch.set(inv.id, inv.branchId);
    const invCostLine = (d: { invoiceId: number; productId: number | null }) => ({
      invoiceId: d.invoiceId,
      productId: d.productId,
      branchId: invBranch.get(d.invoiceId) ?? null,
    });
    const returnCostLine = (d: {
      invoiceId: number | null;
      productId: number;
      invoice: { branchId: number | null } | null;
    }) => ({
      invoiceId: d.invoiceId,
      productId: d.productId,
      branchId: d.invoice?.branchId ?? null,
    });
    const costOf = showCost
      ? await buildSaleCostLookup(this.prisma, [
          ...invoiceDetails.map(invCostLine),
          ...returnOrderDetails.map(returnCostLine),
        ])
      : null;

    // Build Maps để O(1) lookup
    const invDetailMap = new Map<number, any[]>();
    for (const d of invoiceDetails) {
      if (!invDetailMap.has(d.invoiceId)) invDetailMap.set(d.invoiceId, []);
      invDetailMap.get(d.invoiceId)!.push(d);
    }

    const roDetailMap = new Map<number, any[]>();
    for (const d of returnOrderDetails) {
      if (!roDetailMap.has(d.returnOrderId))
        roDetailMap.set(d.returnOrderId, []);
      roDetailMap.get(d.returnOrderId)!.push(d);
    }

    // ← THÊM: Map invoice-level discount
    const invDiscountMap = new Map<
      number,
      { discount: number; discountRatio: number; totalAmount: number }
    >();
    for (const inv of invoiceHeaderRows) {
      invDiscountMap.set(inv.id, {
        discount: Number(inv.discount),
        discountRatio: Number(inv.discountRatio),
        totalAmount: Number(inv.totalAmount),
      });
    }

    // ── 4. Helper format ─────────────────────────────────────────────────────
    const pad = (n: number) => String(n).padStart(2, '0');
    const fmtDate = (d: any) => {
      if (!d) return '';
      const dt = new Date(d);
      return `${pad(dt.getDate())}/${pad(dt.getMonth() + 1)}/${dt.getFullYear()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    };

    const TYPE_LABEL: Record<string, string> = {
      invoice: 'Bán hàng',
      payment: 'Thanh toán',
      expense: 'Hoàn tiền',
      return_order: 'Trả hàng',
      debt_offset: 'Cấn trừ nợ',
    };

    // ── 5. Build workbook (non-streaming) ────────────────────────────────────
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Công nợ chi tiết');

    // Column widths (A=STT, B=Thời gian, C=Mã, D=Diễn giải, E=DVT, F=SL,
    //               G=Đơn giá, H=Giảm giá, I=VAT, J=Giá bán/trả,
    //               K=Thành tiền, L=Ghi nợ, M=Ghi có)
    const COL_WIDTHS = [6, 20, 16, 36, 8, 10, 14, 12, 8, 14, 14, 16, 16];
    COL_WIDTHS.forEach((w, i) => {
      sheet.getColumn(i + 1).width = w;
    });
    // N = Giá vốn: cột cuối, chỉ có khi được chọn và có quyền
    const COST_COL = 14;
    if (showCost) sheet.getColumn(COST_COL).width = 14;

    // ── Header rows ──────────────────────────────────────────────────────────
    // Row 1: Brand name
    const r1 = sheet.addRow(['Diệp Trà']);
    r1.getCell(1).font = { bold: true, size: 13 };

    // Row 2: Chi nhánh
    const r2 = sheet.addRow(['Chi nhánh', branch?.name ?? '']);
    r2.getCell(1).font = { bold: true };

    // Row 3: Địa chỉ
    const r3 = sheet.addRow(['Địa chỉ', branch?.address ?? '']);
    r3.getCell(1).font = { bold: true };

    // Row 4: Điện thoại
    const r4 = sheet.addRow(['Điện thoại', branch?.contactNumber ?? '']);
    r4.getCell(1).font = { bold: true };

    // Row 5: Title merged A:M
    const titleRow = sheet.addRow([]);
    sheet.mergeCells(`A${titleRow.number}:M${titleRow.number}`);
    titleRow.getCell(1).value = 'Công nợ chi tiết khách hàng';
    titleRow.getCell(1).font = { bold: true, size: 14 };
    titleRow.getCell(1).alignment = {
      horizontal: 'center',
      vertical: 'middle',
    };

    // Row 6 (nếu có lọc ngày): date range merged
    const hasDateFilter = fromDate || toDate;
    if (hasDateFilter) {
      const fmtDay = (d: Date) =>
        `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
      const fromStr = fromDate ? fmtDay(fromDate) : '...';
      const toStr = toDate ? fmtDay(toDate) : '...';
      const dateRow = sheet.addRow([]);
      sheet.mergeCells(`A${dateRow.number}:M${dateRow.number}`);
      dateRow.getCell(1).value = `Từ ngày ${fromStr} đến ngày ${toStr}`;
      dateRow.getCell(1).alignment = {
        horizontal: 'center',
        vertical: 'middle',
      };
    }

    sheet.addRow([]);

    // Row 6: Customer info + summary
    const r6 = sheet.addRow([
      'Khách hàng',
      customer.name,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      'Nợ đầu kỳ',
      noDauKy,
    ]);
    r6.getCell(1).font = { bold: true };
    r6.getCell(12).font = { bold: true };

    const r7 = sheet.addRow([
      'Mã KH',
      customer.code ?? '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      'Phát sinh trong kỳ',
      totalDebit,
      totalCredit,
    ]);
    r7.getCell(1).font = { bold: true };
    r7.getCell(12).font = { bold: true };

    const r8 = sheet.addRow([
      'Điện thoại',
      customer.contactNumber ?? '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      'Nợ cuối kỳ',
      noCuoiKy,
    ]);
    r8.getCell(1).font = { bold: true };
    r8.getCell(12).font = { bold: true };

    sheet.addRow([]);

    // ── Column header row ────────────────────────────────────────────────────
    const HEADER_FILL: ExcelJS.Fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD9E1F2' },
    };
    const hRow = sheet.addRow([
      '',
      'Thời gian',
      'Mã',
      'Diễn giải',
      'DVT',
      'SL',
      'Đơn giá',
      'Giảm giá',
      'VAT',
      'Giá bán/trả',
      'Thành tiền',
      'Ghi nợ',
      'Ghi có',
      ...(showCost ? ['Giá vốn'] : []),
    ]);
    hRow.eachCell((cell) => {
      cell.font = { bold: true };
      cell.fill = HEADER_FILL;
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = {
        top: { style: 'thin' },
        bottom: { style: 'thin' },
        left: { style: 'thin' },
        right: { style: 'thin' },
      };
    });

    // ── Data rows ────────────────────────────────────────────────────────────
    let stt = 0;
    const numFmt = '#,##0';

    for (const item of timeline) {
      const formulaA = isFormulaA(item);
      const debitItem = isItemDebit(item);
      const debit = formulaA && debitItem ? Number(item.amount) : null;
      const credit = formulaA && !debitItem ? Number(item.amount) : null;

      stt++;

      // Main transaction row
      const mainRow = sheet.addRow([
        stt,
        fmtDate(item.date),
        item.code,
        item.code?.startsWith('CB')
          ? 'Cân bằng'
          : (TYPE_LABEL[item.type] ?? item.type),
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        debit ?? '',
        credit ?? '',
      ]);
      mainRow.getCell(1).alignment = { horizontal: 'center' };
      mainRow.getCell(12).numFmt = numFmt;
      mainRow.getCell(13).numFmt = numFmt;
      if (debitItem) {
        mainRow.getCell(12).font = { color: { argb: 'FFCC0000' } };
      } else {
        mainRow.getCell(13).font = { color: { argb: 'FF006600' } };
      }

      if (options.includeDetails && item.type === 'invoice') {
        const details = invDetailMap.get(item.id as number) ?? [];
        for (const d of details) {
          const unitPrice = Number(d.price);
          const discountPerUnit = Number(d.discount);
          const salePrice = unitPrice - discountPerUnit;
          const qty = Number(d.quantity);

          const subRow = sheet.addRow([
            '',
            '',
            d.productCode,
            d.productName + (d.note ? ` (${d.note})` : ''),
            options.showUnit ? (d.product?.unit ?? '') : '',
            options.showQty ? qty : '',
            options.showPrice ? unitPrice : '',
            options.showDiscount ? discountPerUnit : '',
            0, // VAT
            options.showTotal ? salePrice : '',
            options.showTotal ? Number(d.totalPrice) : '',
            '',
            '',
          ]);

          subRow.font = { color: { argb: 'FF444444' } };
          subRow.getCell(7).numFmt = numFmt;
          subRow.getCell(8).numFmt = numFmt;
          subRow.getCell(10).numFmt = numFmt;
          subRow.getCell(11).numFmt = numFmt;
          if (costOf) {
            const costCell = subRow.getCell(COST_COL);
            costCell.value = costOf(invCostLine(d)) ?? '';
            costCell.numFmt = numFmt;
          }
        }

        const invDisc = invDiscountMap.get(item.id as number);
        if (invDisc) {
          // Chiết khấu theo %
          const totalDiscAmt =
            (invDisc.discountRatio > 0
              ? (invDisc.totalAmount * invDisc.discountRatio) / 100
              : 0) + invDisc.discount;

          if (totalDiscAmt > 0) {
            const discLabel =
              invDisc.discountRatio > 0
                ? `Chiết khấu(${invDisc.discountRatio}%)`
                : 'Chiết khấu';

            const discRow = sheet.addRow([
              '',
              '',
              '',
              discLabel,
              '',
              '',
              '',
              '',
              '',
              '',
              totalDiscAmt,
              '',
              '',
            ]);
            discRow.font = { italic: true, color: { argb: 'FF666666' } };
            discRow.getCell(11).numFmt = numFmt;
          }
        }
      }

      // Sub-rows: Return order details
      if (options.includeDetails && item.type === 'return_order') {
        const details = roDetailMap.get(item.id as number) ?? [];
        for (const d of details) {
          const returnPrice = Number(d.returnPrice);
          const qty = Number(d.confirmedQuantity);

          const subRow = sheet.addRow([
            '',
            '',
            d.productCode,
            d.productName + (d.note ? ` (${d.note})` : ''),
            options.showUnit ? (d.product?.unit ?? '') : '',
            options.showQty ? qty : '',
            options.showPrice ? returnPrice : '',
            options.showDiscount ? 0 : '',
            0, // VAT
            options.showTotal ? returnPrice : '',
            options.showTotal ? Number(d.totalAmount) : '',
            '',
            '',
          ]);

          subRow.font = { color: { argb: 'FF444444' } };
          subRow.getCell(7).numFmt = numFmt;
          subRow.getCell(10).numFmt = numFmt;
          subRow.getCell(11).numFmt = numFmt;
          if (costOf) {
            const costCell = subRow.getCell(COST_COL);
            costCell.value = costOf(returnCostLine(d)) ?? '';
            costCell.numFmt = numFmt;
          }
        }
      }
    }

    // ── Tổng cộng ────────────────────────────────────────────────────────────
    const totalRow = sheet.addRow([
      '',
      'Tổng cộng',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      totalDebit,
      totalCredit,
    ]);
    totalRow.getCell(2).font = { bold: true };
    totalRow.getCell(12).font = { bold: true };
    totalRow.getCell(13).font = { bold: true };
    totalRow.getCell(12).numFmt = numFmt;
    totalRow.getCell(13).numFmt = numFmt;

    // ── Stream ra response ───────────────────────────────────────────────────
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    await workbook.xlsx.write(res);
    res.end();
  }

  /**
   * Sale PIC của khách (lưu ở chính sách công nợ). POS gọi ngay lúc bấm tạo
   * đơn/hóa đơn để chặn khách chưa gắn Sale PIC — chỉ cần quyền xem khách,
   * không cần quyền công nợ như /debt-tracking/policy/:id.
   */
  async getSalePic(customerId: number) {
    const policy = await this.prisma.customerDebtPolicy.findUnique({
      where: { customerId },
      select: { salePicId: true },
    });
    return { salePicId: policy?.salePicId ?? null };
  }

  async getDebtPolicySummary(customerId: number) {
    const policy = await this.prisma.customerDebtPolicy.findUnique({
      where: { customerId },
      select: {
        debtForm: true,
        debtRuleType: true,
        requireFullPaymentForInvoice: true,
        creditLimit: true,
        termDays: true,
        paymentScheduleDays: true,
      },
    });
    return { policy };
  }

  async getShippingFeeHistory(customerId: number) {
    const invoices = await this.prisma.invoice.findMany({
      where: {
        customerId,
        status: { not: INVOICE_STATUS.CANCELLED },
      },
      select: {
        code: true,
        purchaseDate: true,
        shippingFee: true,
        details: {
          where: { productCode: 'SHIP' },
          select: { totalPrice: true },
        },
      },
      orderBy: { purchaseDate: 'desc' },
      take: 20,
    });

    return invoices
      .map((inv) => {
        const fee = Number(inv.shippingFee);
        if (fee > 0) {
          return {
            code: inv.code,
            date: inv.purchaseDate.toISOString(),
            amount: fee,
            source: 'field' as const,
          };
        }
        const shipTotal = inv.details.reduce(
          (sum, d) => sum + Number(d.totalPrice),
          0,
        );
        if (shipTotal > 0) {
          return {
            code: inv.code,
            date: inv.purchaseDate.toISOString(),
            amount: shipTotal,
            source: 'item' as const,
          };
        }
        return null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .slice(0, 5);
  }
}
