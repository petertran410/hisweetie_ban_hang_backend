import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { createDocumentQrPayload } from '../common/document-qr.util';
import { salesEventQrAccount } from '../sales-events/sales-event-qr.util';
import { pickCustomerAddress } from '../common/address-resolver.util';
import { INVOICE_STATUS } from '../invoices/dto/invoice-status.constants';
import * as QRCode from 'qrcode';
import { USER_PUBLIC_SELECT } from '../common/user-select.util';
import {
  BuiltinPrintVariable,
  mapProductionExternal,
  PRODUCTION_EXTERNAL,
  PRODUCTION_EXTERNAL_DEFAULT_TEMPLATE,
  PRODUCTION_EXTERNAL_ITEM_KEYS,
  PRODUCTION_EXTERNAL_VARIABLES,
} from './production-external-print';
import {
  MANUFACTURER_STOCK,
  MANUFACTURER_STOCK_DEFAULT_TEMPLATE,
  MANUFACTURER_STOCK_ITEM_KEYS,
  MANUFACTURER_STOCK_VARIABLES,
  mapManufacturerStock,
} from './manufacturer-stock-print';
import { escapeHtml, TrustedHtml, trustedHtml } from './print-html.util';
import { CARRIER_BRIEF_SELECT } from '../carriers/delivery-choice';

/** Chành xe của chứng từ cho biến mẫu in (thêm SĐT, giờ chốt) */
const CARRIER_PRINT_SELECT = {
  ...CARRIER_BRIEF_SELECT,
  phone: true,
  cutoff: true,
} as const;

/**
 * Loại mẫu in có biến + mẫu mặc định dựng sẵn trong code (không cần seed): biến
 * gộp vào danh sách biến DB (DB cùng key được ưu tiên), mẫu mặc định tạo một lần
 * khi mở danh sách mẫu của loại đó mà chưa có mẫu nào.
 */
const BUILTIN_PRINT_TYPES: Record<
  string,
  {
    variables: BuiltinPrintVariable[];
    itemKeys: string[];
    defaultTemplate: { name: string; code: string; content: string };
  }
> = {
  [PRODUCTION_EXTERNAL]: {
    variables: PRODUCTION_EXTERNAL_VARIABLES,
    itemKeys: PRODUCTION_EXTERNAL_ITEM_KEYS,
    defaultTemplate: {
      name: 'Phiếu gửi sản xuất mặc định',
      code: 'GSX_DEFAULT',
      content: PRODUCTION_EXTERNAL_DEFAULT_TEMPLATE,
    },
  },
  [MANUFACTURER_STOCK]: {
    variables: MANUFACTURER_STOCK_VARIABLES,
    itemKeys: MANUFACTURER_STOCK_ITEM_KEYS,
    defaultTemplate: {
      name: 'Phiếu nguyên liệu NSX mặc định',
      code: 'GNL_DEFAULT',
      content: MANUFACTURER_STOCK_DEFAULT_TEMPLATE,
    },
  },
};

/**
 * Biến chành xe của chứng từ giao chành (rỗng khi giao trực tiếp / chứng từ cũ). Dong_Chanh_Xe = cả dòng
 * "Chành xe: tên · bến · địa chỉ nhận · SĐT" (kèm <br> đầu) để chèn sau địa chỉ mà không để nhãn trống.
 */
function carrierVars(doc: any) {
  const c = doc?.deliveryMode === 'carrier' ? doc.deliveryCarrier : null;
  const line = c
    ? [c.name, c.yard, c.pickupAddress, c.phone && `SĐT ${c.phone}`]
        .filter((p) => p?.trim())
        .join(' · ')
    : '';
  return {
    Ma_Chanh_Xe: c?.code || '',
    Ten_Chanh_Xe: c?.name || '',
    Ben_Bai_Chanh_Xe: c?.yard || '',
    Dia_Chi_Chanh_Xe: c?.pickupAddress || '',
    SDT_Chanh_Xe: c?.phone || '',
    Noi_Den_Chanh_Xe: c?.destinationArea || '',
    Gio_Chot_Chanh_Xe: c?.cutoff || '',
    Dong_Chanh_Xe: line
      ? trustedHtml(`<br><strong>Chành xe:</strong> ${escapeHtml(line)}`)
      : '',
  };
}

/** Hình thức giao trên phiếu in: giao chành (tên · bến · địa chỉ nhận) / giao trực tiếp (địa chỉ khách) */
function deliveryModeText(doc: any, delivery: any): string {
  const join = (...parts: (string | null | undefined)[]) =>
    parts.filter((p) => p?.trim()).join(' · ');
  if (doc?.deliveryMode === 'carrier') {
    const c = doc.deliveryCarrier;
    return c
      ? `Giao chành: ${join(c.name, c.yard, c.pickupAddress)}`
      : 'Giao chành';
  }
  if (doc?.deliveryMode === 'direct') {
    const address = [
      delivery?.address,
      delivery?.wardName,
      delivery?.locationName,
    ].filter((p) => p?.trim());
    return `Giao trực tiếp: ${address.join(', ')}`;
  }
  return '';
}

@Injectable()
export class PrintTemplatesService {
  constructor(private prisma: PrismaService) {}

  // ==================== TEMPLATE CRUD ====================

  async findAll(
    params: { templateFor?: string; isActive?: boolean },
    userId?: number,
  ) {
    if (
      params.templateFor &&
      BUILTIN_PRINT_TYPES[params.templateFor] &&
      userId
    ) {
      await this.ensureBuiltinDefault(params.templateFor, userId);
    }
    return this.prisma.printTemplate.findMany({
      where: {
        ...(params.templateFor && { templateFor: params.templateFor }),
        ...(params.isActive !== undefined && { isActive: params.isActive }),
      },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
  }

  /**
   * Loại mẫu dựng sẵn (phiếu gửi sản xuất, phiếu nguyên liệu NSX) chưa có mẫu nào
   * → tạo mẫu mặc định (không có biến tiền) một lần, để in được ngay mà không cần
   * chạy seed. Đã có mẫu thì không đụng.
   */
  private async ensureBuiltinDefault(templateFor: string, userId: number) {
    const builtin = BUILTIN_PRINT_TYPES[templateFor];
    const count = await this.prisma.printTemplate.count({
      where: { templateFor },
    });
    if (count) return;
    await this.prisma.printTemplate.createMany({
      data: [
        {
          name: builtin.defaultTemplate.name,
          code: builtin.defaultTemplate.code,
          templateFor,
          content: builtin.defaultTemplate.content,
          isActive: true,
          isDefault: true,
          paperSize: 'A5',
          orientation: 'portrait',
          createdBy: userId,
        },
      ],
      skipDuplicates: true,
    });
  }

  async findOne(id: number) {
    const template = await this.prisma.printTemplate.findUnique({
      where: { id },
    });
    if (!template) throw new NotFoundException('Template not found');
    return template;
  }

  async findByCode(code: string) {
    const template = await this.prisma.printTemplate.findFirst({
      where: { code },
    });
    if (!template) throw new NotFoundException('Template not found');
    return template;
  }

  async create(data: any) {
    if (data.isDefault) {
      await this.prisma.printTemplate.updateMany({
        where: { templateFor: data.templateFor, isDefault: true },
        data: { isDefault: false },
      });
    }
    return this.prisma.printTemplate.create({ data });
  }

  async update(id: number, data: any) {
    const template = await this.prisma.printTemplate.findUnique({
      where: { id },
    });
    if (!template) throw new NotFoundException('Template not found');

    if (data.isDefault) {
      await this.prisma.printTemplate.updateMany({
        where: {
          templateFor: template.templateFor,
          isDefault: true,
          id: { not: id },
        },
        data: { isDefault: false },
      });
    }
    return this.prisma.printTemplate.update({ where: { id }, data });
  }

  async delete(id: number) {
    const template = await this.prisma.printTemplate.findUnique({
      where: { id },
    });
    if (!template) throw new NotFoundException('Template not found');
    if (template.isDefault)
      throw new BadRequestException('Cannot delete default template');
    await this.prisma.printTemplate.delete({ where: { id } });
    return { message: 'Template deleted successfully' };
  }

  // ==================== VARIABLES ====================

  async getVariables(templateFor: string) {
    const variables = await this.prisma.printTemplateVariable.findMany({
      where: { templateFor, isActive: true },
      orderBy: [{ group: 'asc' }, { sortOrder: 'asc' }],
    });
    // Biến dựng sẵn trong code — biến cùng key trong DB được ưu tiên.
    const builtin = BUILTIN_PRINT_TYPES[templateFor];
    if (builtin) {
      const keys = new Set(variables.map((v) => v.key));
      for (const v of builtin.variables) {
        if (keys.has(v.key)) continue;
        variables.push({
          id: 0,
          templateFor,
          key: v.key,
          label: v.label,
          group: v.group,
          dataType: 'string',
          description: v.description ?? null,
          isActive: true,
          sortOrder: v.sortOrder,
          isItemVariable: v.isItemVariable,
        } as (typeof variables)[number]);
      }
    }

    return variables.reduce(
      (acc, v) => {
        if (!acc[v.group]) acc[v.group] = [];
        acc[v.group].push({
          id: v.id,
          key: v.key,
          label: v.label,
          group: v.group,
          dataType: v.dataType,
          description: v.description,
          isItemVariable: v.isItemVariable,
        });
        return acc;
      },
      {} as Record<string, any[]>,
    );
  }

  async getAllVariables(templateFor?: string) {
    return this.prisma.printTemplateVariable.findMany({
      where: templateFor ? { templateFor } : {},
      orderBy: [{ templateFor: 'asc' }, { group: 'asc' }, { sortOrder: 'asc' }],
    });
  }

  async createVariable(data: any) {
    return this.prisma.printTemplateVariable.create({ data });
  }

  async updateVariable(id: number, data: any) {
    return this.prisma.printTemplateVariable.update({ where: { id }, data });
  }

  async deleteVariable(id: number) {
    return this.prisma.printTemplateVariable.delete({ where: { id } });
  }

  // ==================== REPLACE ENGINE ====================

  async replaceVariables(
    content: string,
    data: Record<string, any>,
    templateFor: string,
  ): Promise<string> {
    const items = data.items || [];
    let result = content;

    const itemKeys = await this.getItemVariableKeys(templateFor);

    if (itemKeys.size > 0 && items.length > 0) {
      result = this.replaceItemVariables(result, items, itemKeys);
    }

    for (const [key, value] of Object.entries(data)) {
      if (key !== 'items' && !Array.isArray(value)) {
        const regex = new RegExp(`{${key}}`, 'g');
        const replacement = this.formatVariableValue(key, value);
        result = result.replace(regex, () => replacement);
      }
    }

    return result;
  }

  private async getItemVariableKeys(templateFor: string): Promise<Set<string>> {
    const vars = await this.prisma.printTemplateVariable.findMany({
      where: { templateFor, isItemVariable: true, isActive: true },
      select: { key: true },
    });
    const keys = new Set(vars.map((v) => v.key));
    for (const key of BUILTIN_PRINT_TYPES[templateFor]?.itemKeys ?? [])
      keys.add(key);
    return keys;
  }

  private replaceItemVariables(
    content: string,
    items: any[],
    itemKeys: Set<string>,
  ): string {
    const trRegex = /<tr[^>]*>[\s\S]*?<\/tr>/gi;
    const rows = content.match(trRegex) || [];

    for (const row of rows) {
      const hasItemVar = Array.from(itemKeys).some((k) =>
        row.includes(`{${k}}`),
      );
      if (!hasItemVar) continue;

      const clonedRows = items
        .map((item) => {
          let itemRow = row;
          for (const key of itemKeys) {
            const value = item[key] ?? '';
            const replacement = this.formatVariableValue(key, value);
            itemRow = itemRow.replace(
              new RegExp(`{${key}}`, 'g'),
              () => replacement,
            );
          }
          return itemRow;
        })
        .join('');

      // Hàm thay thế: chuỗi thường sẽ diễn giải `$&`, `$'`… có trong tên hàng.
      content = content.replace(row, () => clonedRows);
    }

    return content;
  }

  /**
   * Mọi giá trị đều được escape; chỉ HTML do service tự dựng (TrustedHtml) giữ
   * nguyên. Ghi chú giữ xuống dòng bằng <br />.
   */
  private formatVariableValue(key: string, value: any): string {
    if (value instanceof TrustedHtml) return value.html;
    const escaped = escapeHtml(value?.toString() || '');
    if (!key.startsWith('Ghi_Chu')) return escaped;

    return escaped.replace(/\r\n|\r|\n/g, '<br />');
  }

  // ==================== DISPATCHER ====================

  async renderPreview(
    templateId: number,
    entityId: number,
    entityType?: string,
    hidePriceFor: string[] = [],
  ) {
    const template = await this.prisma.printTemplate.findUnique({
      where: { id: templateId },
    });
    if (!template) throw new NotFoundException('Template not found');

    const resolvedType = entityType ?? template.templateFor;
    const data = await this.loadEntityData(resolvedType, entityId);
    if (hidePriceFor.includes(resolvedType)) {
      this.blankPriceVars(data, resolvedType);
    }

    // ← Dùng template.templateFor (ví dụ 'delivery') thay vì resolvedType ('invoice_delivery')
    // để getItemVariableKeys query đúng bảng variables
    const content = await this.replaceVariables(
      template.content,
      data,
      template.templateFor,
    );

    return { content, data };
  }

  /** Biến giá của từng loại phiếu — để trống khi user thiếu quyền xem giá. */
  private static readonly PRICE_VARS: Record<
    string,
    { header: string[]; item: string[] }
  > = {
    transfer: {
      header: ['Tong_Tien_Chuyen', 'Tong_Tien_Nhan'],
      item: [
        'Don_Gia',
        'Don_Gia_Sau_Chiet_Khau',
        'Thanh_Tien',
        'Thanh_Tien_Nhan',
      ],
    },
    internal_use: {
      header: ['Tong_Gia_Tri', 'Tong_Gia_Tri_Bang_Chu'],
      item: ['Gia_Von', 'Gia_Tri_Xuat', 'Thanh_Tien'],
    },
  };

  private blankPriceVars(data: any, entityType: string) {
    const vars = PrintTemplatesService.PRICE_VARS[entityType];
    if (!vars || !data) return;
    for (const k of vars.header) data[k] = '';
    for (const item of data.items || []) {
      for (const k of vars.item) item[k] = '';
    }
  }

  private async loadEntityData(
    templateFor: string,
    entityId: number,
  ): Promise<any> {
    switch (templateFor) {
      case 'invoice':
        return await this.mapInvoice(await this.loadInvoice(entityId));
      case 'order':
        return this.mapOrder(await this.loadOrder(entityId));
      case 'consignment':
        return await this.mapConsignment(await this.loadConsignment(entityId));
      case 'consignment_return':
        return this.mapConsignmentReturn(
          await this.loadConsignmentReturn(entityId),
        );
      case 'order_supplier':
        return this.mapOrderSupplier(await this.loadOrderSupplier(entityId));
      case 'purchase_order':
        return this.mapPurchaseOrder(await this.loadPurchaseOrder(entityId));
      case 'return_order':
        return this.mapReturnOrder(await this.loadReturnOrder(entityId));
      case 'supplier_return':
        return this.mapSupplierReturn(await this.loadSupplierReturn(entityId));
      case 'transfer':
        return this.mapTransfer(await this.loadTransfer(entityId));
      case 'internal_use':
        return this.mapInternalUse(await this.loadInternalUse(entityId));
      case 'cash_flow_receipt':
      case 'cash_flow_payment':
        return this.mapCashFlow(await this.loadCashFlow(entityId));
      case 'order_delivery':
        return this.mapOrder(await this.loadOrder(entityId));
      case 'invoice_delivery': {
        const inv = await this.loadInvoice(entityId);
        return {
          ...(await this.mapInvoice(inv)),
          Ma_Don_Hang: inv.code || '',
        };
      }
      case 'warehouse_export':
        return await this.mapWarehouseExport(
          await this.loadInvoiceForWarehouseExport(entityId),
        );
      case PRODUCTION_EXTERNAL:
        return mapProductionExternal(
          await this.loadProductionExternal(entityId),
        );
      case MANUFACTURER_STOCK:
        return mapManufacturerStock(await this.loadManufacturerStock(entityId));
      default:
        throw new BadRequestException(
          `Unsupported templateFor: ${templateFor}`,
        );
    }
  }

  // ==================== LOADERS ====================

  /** Phiếu gửi sản xuất (NSX). Không lấy trường tiền nào vào dữ liệu in. */
  private async loadProductionExternal(id: number) {
    const entity = await this.prisma.production.findUnique({
      where: { id },
      include: {
        components: {
          orderBy: { id: 'asc' },
          include: { componentProduct: { select: { unit: true } } },
        },
        manufacturerMaterials: { orderBy: { id: 'asc' } },
        manufacturer: true,
        sourceBranch: true,
        destinationBranch: true,
        creator: { select: { name: true } },
      },
    });
    if (!entity?.manufacturerId)
      throw new NotFoundException('Không tìm thấy phiếu gửi sản xuất');
    return entity;
  }

  /** Phiếu nguyên liệu tại NSX. Không lấy giá vốn / giá trị vào dữ liệu in. */
  private async loadManufacturerStock(id: number) {
    const entity = await this.prisma.manufacturerStockSlip.findUnique({
      where: { id },
      include: {
        lines: {
          orderBy: { id: 'asc' },
          include: { product: { select: { unit: true } } },
        },
        manufacturer: true,
        branch: true,
      },
    });
    if (!entity)
      throw new NotFoundException('Không tìm thấy phiếu nguyên liệu NSX');
    return entity;
  }

  private async loadInvoice(id: number) {
    const entity = await this.prisma.invoice.findUnique({
      where: { id },
      include: {
        deliveryCarrier: { select: CARRIER_PRINT_SELECT },
        customer: {
          include: {
            // Toàn bộ địa chỉ: dò đúng địa chỉ giao hàng (địa chỉ cũ) — default vẫn đứng đầu.
            addresses: {
              orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
            },
          },
        },
        soldBy: {
          select: {
            ...USER_PUBLIC_SELECT,
            bankAccountMapping: {
              include: { bankAccount: true },
            },
          },
        },
        // Bán hàng sự kiện: QR dùng TK cố định của sự kiện
        salesEvent: {
          select: {
            bankAccount: true,
            qrBankCode: true,
            qrBankName: true,
            qrAccountNumber: true,
            qrAccountHolder: true,
          },
        },
        creator: { select: USER_PUBLIC_SELECT },
        branch: true,
        delivery: true,
        details: {
          include: {
            product: true,
            promotion: { select: { code: true, name: true } },
          },
        },
      },
    });
    if (!entity) throw new NotFoundException('Invoice not found');
    return entity;
  }

  // Phiếu xuất kho in theo hóa đơn thực tế: cần thêm mã đơn hàng để đối chiếu
  // (hóa đơn gộp lấy mã đơn của các hóa đơn nguồn).
  private async loadInvoiceForWarehouseExport(id: number) {
    const entity = await this.prisma.invoice.findUnique({
      where: { id },
      include: {
        customer: {
          include: {
            // Toàn bộ địa chỉ: dò đúng địa chỉ giao hàng (địa chỉ cũ) — default vẫn đứng đầu.
            addresses: {
              orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
            },
          },
        },
        soldBy: { select: USER_PUBLIC_SELECT },
        creator: { select: USER_PUBLIC_SELECT },
        branch: true,
        delivery: true,
        order: { select: { id: true, code: true } },
        mergeTargets: {
          include: { sources: { select: { sourceOrderCode: true } } },
        },
        details: {
          include: {
            product: true,
            promotion: { select: { code: true, name: true } },
          },
        },
      },
    });
    if (!entity) throw new NotFoundException('Invoice not found');
    if (entity.status === INVOICE_STATUS.CANCELLED) {
      throw new BadRequestException(
        'Hóa đơn đã hủy, không thể in phiếu xuất kho',
      );
    }
    return entity;
  }

  private async loadOrder(id: number) {
    const entity = await this.prisma.order.findUnique({
      where: { id },
      include: {
        deliveryCarrier: { select: CARRIER_PRINT_SELECT },
        customer: {
          include: {
            // Toàn bộ địa chỉ: dò đúng địa chỉ giao hàng (địa chỉ cũ) — default vẫn đứng đầu.
            addresses: {
              orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
            },
          },
        },
        soldBy: {
          select: {
            ...USER_PUBLIC_SELECT,
            bankAccountMapping: {
              include: { bankAccount: true },
            },
          },
        },
        // Bán hàng sự kiện: QR dùng TK cố định của sự kiện
        salesEvent: {
          select: {
            bankAccount: true,
            qrBankCode: true,
            qrBankName: true,
            qrAccountNumber: true,
            qrAccountHolder: true,
          },
        },
        creator: { select: USER_PUBLIC_SELECT },
        branch: true,
        delivery: true,
        items: {
          include: {
            product: true,
            promotion: { select: { code: true, name: true } },
          },
        },
      },
    });
    if (!entity) throw new NotFoundException('Order not found');
    return entity;
  }

  private async loadConsignment(id: number) {
    const entity = await this.prisma.consignment.findUnique({
      where: { id },
      include: {
        deliveryCarrier: { select: CARRIER_PRINT_SELECT },
        customer: {
          include: {
            // Toàn bộ địa chỉ: dò đúng địa chỉ giao hàng (địa chỉ cũ) — default vẫn đứng đầu.
            addresses: {
              orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
            },
          },
        },
        soldBy: {
          select: {
            ...USER_PUBLIC_SELECT,
            bankAccountMapping: {
              include: { bankAccount: true },
            },
          },
        },
        creator: { select: USER_PUBLIC_SELECT },
        branch: true,
        delivery: true,
        items: { include: { product: true } },
      },
    });
    if (!entity) throw new NotFoundException('Consignment not found');
    return entity;
  }

  private async loadConsignmentReturn(id: number) {
    const entity = await this.prisma.consignmentReturn.findUnique({
      where: { id },
      include: {
        branch: true,
        customer: {
          include: {
            // Toàn bộ địa chỉ: dò đúng địa chỉ giao hàng (địa chỉ cũ) — default vẫn đứng đầu.
            addresses: {
              orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
            },
          },
        },
        consignment: {
          include: { creator: { select: USER_PUBLIC_SELECT }, delivery: true },
        },
        details: { include: { product: true } },
      },
    });
    if (!entity) throw new NotFoundException('ConsignmentReturn not found');
    return entity;
  }

  private async loadOrderSupplier(id: number) {
    const entity = await this.prisma.orderSupplier.findUnique({
      where: { id },
      include: {
        supplier: true,
        user: { select: USER_PUBLIC_SELECT },
        creator: { select: USER_PUBLIC_SELECT },
        branch: true,
        items: { include: { product: true } },
      },
    });
    if (!entity) throw new NotFoundException('OrderSupplier not found');
    return entity;
  }

  private async loadPurchaseOrder(id: number) {
    const entity = await this.prisma.purchaseOrder.findUnique({
      where: { id },
      include: {
        supplier: true,
        purchaseBy: { select: USER_PUBLIC_SELECT },
        creator: { select: USER_PUBLIC_SELECT },
        branch: true,
        items: { include: { product: true } },
      },
    });
    if (!entity) throw new NotFoundException('PurchaseOrder not found');
    return entity;
  }

  private async loadReturnOrder(id: number) {
    const entity = await this.prisma.returnOrder.findUnique({
      where: { id },
      include: {
        customer: {
          include: {
            // Toàn bộ địa chỉ: dò đúng địa chỉ giao hàng (địa chỉ cũ) — default vẫn đứng đầu.
            addresses: {
              orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
            },
          },
        },
        creator: { select: USER_PUBLIC_SELECT },
        branch: true,
        invoice: true,
        details: { include: { product: true } },
      },
    });
    if (!entity) throw new NotFoundException('ReturnOrder not found');
    return entity;
  }

  private async loadSupplierReturn(id: number) {
    const entity = await this.prisma.supplierReturn.findUnique({
      where: { id },
      include: {
        supplier: true,
        branch: true,
        creator: { select: USER_PUBLIC_SELECT },
        purchaseOrder: true,
        details: { include: { product: true } },
      },
    });
    if (!entity) throw new NotFoundException('SupplierReturn not found');
    return entity;
  }

  private async loadTransfer(id: number) {
    const entity = await this.prisma.transfer.findUnique({
      where: { id },
      include: {
        fromBranch: true,
        toBranch: true,
        creator: { select: USER_PUBLIC_SELECT },
        details: { include: { product: true } },
      },
    });
    if (!entity) throw new NotFoundException('Transfer not found');
    return entity;
  }

  private async loadInternalUse(id: number) {
    const entity = await this.prisma.internalUse.findUnique({
      where: { id },
      include: {
        branch: true,
        creator: { select: USER_PUBLIC_SELECT },
        user: { select: USER_PUBLIC_SELECT },
        purpose: true,
        details: { include: { product: true } },
      },
    });
    if (!entity) throw new NotFoundException('InternalUse not found');
    return entity;
  }

  private async loadCashFlow(id: number) {
    const entity = await this.prisma.cashFlow.findUnique({
      where: { id },
      include: { branch: true },
    });
    if (!entity) throw new NotFoundException('CashFlow not found');
    return entity;
  }

  // ==================== MAPPERS ====================

  private storeVars(branch: any) {
    return {
      Ten_Cua_Hang: branch?.name || '',
      Dia_Chi_Cua_Hang: branch?.address || '',
      So_Dien_Thoai_Cua_Hang: branch?.contactNumber || '',
      Chi_Nhanh_Ban_Hang: branch?.name || '',
    };
  }

  private dateVars(date: Date | null | undefined) {
    if (!date) return { Ngay: '', Thang: '', Nam: '' };
    const d = new Date(date);
    return {
      Ngay: d.toLocaleDateString('vi-VN'),
      Thang: (d.getMonth() + 1).toString(),
      Nam: d.getFullYear().toString(),
    };
  }

  private customerVars(customer: any, delivery?: any) {
    // Ưu tiên lấy địa chỉ từ delivery (snapshot tại thời điểm tạo)
    // Fallback lấy từ default address của customer
    const defaultAddr = customer?.addresses?.find((a: any) => a.isDefault);

    return {
      Ma_Khach_Hang: customer?.code || '',
      Khach_Hang: customer?.name || 'Khách lẻ',
      So_Dien_Thoai: customer?.contactNumber || '',
      Dia_Chi_Khach_Hang: delivery?.address || defaultAddr?.address || '',
      Ghi_Chu_Khach_Hang: customer?.comments || '',
      Phuong_Xa_Khach_Hang:
        delivery?.wardName ||
        defaultAddr?.newWardName ||
        defaultAddr?.wardName ||
        '',
      Khu_Vuc_Khach_Hang_QH_TP:
        delivery?.locationName ||
        defaultAddr?.newCityName ||
        defaultAddr?.cityName ||
        '',
      // Địa chỉ cũ (3 cấp) — để shipper đối chiếu với địa chỉ cũ khi cần.
      // Lấy từ snapshot delivery (ưu tiên), fallback default address của khách.
      Phuong_Xa_Cu_Khach_Hang:
        delivery?.oldWardName || defaultAddr?.wardName || '',
      Quan_Huyen_Cu_Khach_Hang:
        delivery?.oldDistrictName || defaultAddr?.districtName || '',
      Tinh_Thanh_Cu_Khach_Hang:
        delivery?.oldCityName || defaultAddr?.cityName || '',
    };
  }

  /**
   * Địa chỉ cũ (trước sáp nhập): "Phường/Xã, Quận/Huyện, Tỉnh/TP". Chỉ coi là
   * có khi đủ cả 3 cấp — giống màn Khách hàng (chọn đủ Tỉnh / Quận / Phường).
   * Ưu tiên địa chỉ hiện tại của khách khớp với địa chỉ giao hàng (sửa địa chỉ
   * khách → bản in cập nhật theo); không đủ 3 cấp mới dùng snapshot old* lưu
   * trên phiếu lúc tạo đơn.
   */
  private oldDeliveryAddress(delivery: any, addresses: any[]): string {
    const full = (parts: (string | null | undefined)[]) => {
      const t = parts.map((v) => (v || '').trim());
      return t.every(Boolean) ? t.join(', ') : '';
    };
    const addr = pickCustomerAddress(addresses, delivery);
    return (
      full([addr?.wardName, addr?.districtName, addr?.cityName]) ||
      full([
        delivery?.oldWardName,
        delivery?.oldDistrictName,
        delivery?.oldCityName,
      ])
    );
  }

  /**
   * `doc` = đơn / hoá đơn có lựa chọn giao (deliveryMode + deliveryCarrier) → biến Hinh_Thuc_Giao_Hang
   * ("Giao chành: tên · bến · địa chỉ" / "Giao trực tiếp: địa chỉ khách"; chứng từ cũ = rỗng)
   */
  private deliveryVars(delivery: any, customer?: any, doc?: any) {
    const weight = delivery?.weight ? Number(delivery.weight) : 0;
    const unit = delivery?.weightUnit || 'g';
    const formatted = weight
      ? `${new Intl.NumberFormat('en-US').format(weight)} ${unit}`
      : '';

    // Fallback lấy từ default address của customer khi delivery snapshot trống
    const defaultAddr = customer?.addresses?.find((a: any) => a.isDefault);
    const oldAddress = this.oldDeliveryAddress(
      delivery,
      customer?.addresses ?? [],
    );

    return {
      Nguoi_Nhan: delivery?.receiver || customer?.name || '',
      Dien_Thoai_Nhan: delivery?.contactNumber || customer?.contactNumber || '',
      Dia_Chi_Giao_Hang: delivery?.address || defaultAddr?.address || '',
      Phuong_Xa_Giao_Hang:
        delivery?.wardName ||
        defaultAddr?.newWardName ||
        defaultAddr?.wardName ||
        '',
      Khu_Vuc_Giao_Hang:
        delivery?.locationName ||
        defaultAddr?.newCityName ||
        defaultAddr?.cityName ||
        '',
      // Địa chỉ cũ (3 cấp) — để shipper đối chiếu với địa chỉ cũ khi cần.
      Phuong_Xa_Cu_Giao_Hang:
        delivery?.oldWardName || defaultAddr?.wardName || '',
      Quan_Huyen_Cu_Giao_Hang:
        delivery?.oldDistrictName || defaultAddr?.districtName || '',
      Tinh_Thanh_Cu_Giao_Hang:
        delivery?.oldCityName || defaultAddr?.cityName || '',
      // Địa chỉ hành chính cũ (trước sáp nhập) — rỗng khi không có / trùng mới.
      Dia_Chi_Cu_Giao_Hang: oldAddress,
      Dong_Dia_Chi_Cu_Giao_Hang: oldAddress
        ? trustedHtml(`<br>(Địa chỉ cũ: ${escapeHtml(oldAddress)})`)
        : '',
      Ghi_Chu_Giao_Hang: delivery?.noteForDriver || '',
      Hinh_Thuc_Giao_Hang: deliveryModeText(doc, delivery),
      ...carrierVars(doc),
      Trang_Thai_Giao_Hang: delivery?.statusValue || '',
      Khoi_Luong: formatted,
    };
  }

  private staffVars(soldBy: any, creator: any) {
    return {
      Nhan_Vien_Ban_Hang: soldBy?.name || creator?.name || '',
      Nguoi_Lap: creator?.name || '',
      Dien_Thoai_Nguoi_Ban: soldBy?.phone || creator?.phone || '',
    };
  }

  /**
   * Mẫu "qr_only" của VietQR: chỉ mã QR, không logo VietQR / napas / ngân hàng, không chữ.
   * Tên chủ TK, số TK, ngân hàng đặt trong mẫu in bằng {Chu_Tai_Khoan_QR}, {So_Tai_Khoan_QR},
   * {Ten_Ngan_Hang_QR}. addInfo vẫn nằm trong mã QR để SePay tự khớp chứng từ.
   */
  private generateVietQRUrl(
    bank: any,
    amount: number,
    addInfo: string,
    includeZeroAmount = false,
  ): string {
    const params = new URLSearchParams();
    if (amount > 0 || includeZeroAmount) {
      params.append('amount', String(amount));
    }
    if (addInfo) params.append('addInfo', addInfo);
    if (bank.accountHolder) params.append('accountName', bank.accountHolder);
    return `https://img.vietqr.io/image/${encodeURIComponent(
      bank.bankCode,
    )}-${encodeURIComponent(bank.accountNumber)}-qr_only.png?${params.toString()}`;
  }

  private qrVars(
    soldBy: any,
    amount: any,
    addInfo: string,
    includeZeroAmount = false,
    /** TK cố định (vd sự kiện bán hàng) — ưu tiên hơn TK của người bán */
    overrideBank?: any,
  ) {
    const bank = overrideBank || soldBy?.bankAccountMapping?.bankAccount;
    if (!bank) {
      return {
        Ma_QR_Code: '',
        Ten_Ngan_Hang_QR: '',
        So_Tai_Khoan_QR: '',
        Chu_Tai_Khoan_QR: '',
      };
    }

    const amt = Math.round(Number(amount || 0));
    const url = this.generateVietQRUrl(bank, amt, addInfo, includeZeroAmount);

    return {
      // Ảnh "qr_only" vuông → chỉnh cỡ bằng width, height:auto giữ tỉ lệ
      Ma_QR_Code: trustedHtml(
        `<img src="${escapeHtml(url)}" alt="QR thanh toan" style="width:150px;height:150px;" />`,
      ),
      // Tên viết tắt (VCB, MB…), không in tên đầy đủ của ngân hàng
      Ten_Ngan_Hang_QR: bank.bankCode || bank.bankName || '',
      So_Tai_Khoan_QR: bank.accountNumber || '',
      Chu_Tai_Khoan_QR: bank.accountHolder || '',
    };
  }

  private async documentQrVars(kind: 'invoice' | 'consignment', code: string) {
    if (!code) return { Ma_QR_Chung_Tu: '' };
    const dataUrl = await QRCode.toDataURL(
      createDocumentQrPayload(kind, code),
      {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 180,
      },
    );
    return {
      Ma_QR_Chung_Tu: trustedHtml(
        `<img src="${dataUrl}" alt="QR chung tu" style="width:120px;height:120px;" />`,
      ),
    };
  }

  private supplierVars(supplier: any) {
    return {
      Ma_Nha_Cung_Cap: supplier?.code || '',
      Ten_Nha_Cung_Cap: supplier?.name || '',
      So_Dien_Thoai_NCC: supplier?.contactNumber || '',
      Dia_Chi_NCC: supplier?.address || '',
    };
  }

  private money(value: any): string {
    return new Intl.NumberFormat('en-US').format(Number(value || 0));
  }

  private shippingFeeVars(shippingFeeValue: any) {
    const shippingFee = Number(shippingFeeValue ?? 0);

    return {
      Phi_Giao_Hang: this.money(shippingFee),
      Dong_Phi_Giao_Hang:
        shippingFee > 0
          ? trustedHtml(`<div>Phí giao hàng: ${this.money(shippingFee)}</div>`)
          : '',
      Style_Dong_Phi_Giao_Hang: shippingFee > 0 ? '' : 'display:none;',
    };
  }

  private async mapInvoice(inv: any) {
    return {
      ...this.storeVars(inv.branch),
      ...this.dateVars(inv.purchaseDate),
      ...this.customerVars(inv.customer, inv.delivery),
      ...this.staffVars(inv.soldBy, inv.creator),
      ...this.deliveryVars(inv.delivery, inv.customer, inv),
      ...this.shippingFeeVars(inv.shippingFee),
      ...this.qrVars(
        inv.soldBy,
        Math.max(0, Number(inv.debtAmount || 0)),
        inv.code,
        true,
        salesEventQrAccount(inv.salesEvent),
      ),
      ...(await this.documentQrVars('invoice', inv.code)),
      Ma_Hoa_Don: inv.code || '',
      Ghi_Chu: inv.description || '',
      Tong_Tien_Hang: this.money(inv.totalAmount),
      Giam_Gia: this.money(inv.discount),
      Chiet_Khau_Hoa_Don: this.money(inv.discount),
      Tong_Can_Thanh_Toan: this.money(inv.grandTotal),
      Da_Thanh_Toan: this.money(inv.paidAmount),
      Con_Lai: this.money(Math.max(0, Number(inv.debtAmount || 0))),
      Tong_Can_Thanh_Toan_Bang_Chu: this.numberToWords(
        Number(inv.grandTotal || 0),
      ),
      items: (inv.details || []).map((i: any) => this.mapItem(i)),
    };
  }

  // Phiếu xuất kho: số liệu lấy hoàn toàn từ chi tiết hóa đơn (không lấy từ
  // đơn đặt hàng) và không kèm biến tiền.
  private async mapWarehouseExport(inv: any) {
    const exportDate = inv.deliveredAt || inv.purchaseDate;
    const details: any[] = inv.details || [];
    const orderCodes = inv.order?.code
      ? [inv.order.code]
      : Array.from(
          new Set<string>(
            (inv.mergeTargets || [])
              .flatMap((m: any) => m.sources || [])
              .map((s: any) => s.sourceOrderCode)
              .filter(Boolean),
          ),
        );
    const totalQuantity = details.reduce(
      (sum, d) => sum + Number(d.quantity || 0),
      0,
    );

    return {
      ...this.storeVars(inv.branch),
      ...this.dateVars(exportDate),
      ...this.customerVars(inv.customer, inv.delivery),
      ...this.staffVars(inv.soldBy, inv.creator),
      ...this.deliveryVars(inv.delivery, inv.customer),
      ...(await this.documentQrVars('invoice', inv.code)),
      So_Phieu_Xuat_Kho: inv.code ? `PXK-${inv.code}` : '',
      Ma_Hoa_Don: inv.code || '',
      Ma_Don_Hang: orderCodes.join(', '),
      Ngay_Xuat_Kho: exportDate
        ? new Date(exportDate).toLocaleDateString('vi-VN')
        : '',
      Ngay_Hoa_Don: inv.purchaseDate
        ? new Date(inv.purchaseDate).toLocaleDateString('vi-VN')
        : '',
      Kho_Xuat: inv.branch?.name || '',
      Ghi_Chu: inv.description || '',
      Tong_So_Luong: Number(totalQuantity.toFixed(3)),
      Tong_So_Mat_Hang: details.length,
      items: details.map((i: any, index: number) => {
        const item = this.mapItem(i);
        return {
          STT: index + 1,
          Ma_Hang: item.Ma_Hang,
          Ten_Hang_Hoa: item.Ten_Hang_Hoa,
          Don_Vi_Tinh: item.Don_Vi_Tinh,
          So_Luong: item.So_Luong,
          Ghi_Chu_Hang_Hoa: item.Ghi_Chu_Hang_Hoa,
          NSX: item.NSX,
        };
      }),
    };
  }

  private mapOrder(o: any) {
    return {
      ...this.storeVars(o.branch),
      ...this.dateVars(o.orderDate),
      ...this.customerVars(o.customer, o.delivery),
      ...this.staffVars(o.soldBy, o.creator),
      ...this.deliveryVars(o.delivery, o.customer, o),
      ...this.shippingFeeVars(o.shippingFee),
      ...this.qrVars(
        o.soldBy,
        Math.max(0, Number(o.debtAmount || 0)),
        o.code,
        true,
        salesEventQrAccount(o.salesEvent),
      ),
      Ma_Don_Hang: o.code || '',
      Ghi_Chu: o.description || '',
      Tong_Tien_Hang: this.money(o.totalAmount),
      Giam_Gia: this.money(o.discount),
      Tong_Can_Thanh_Toan: this.money(o.grandTotal),
      Da_Thanh_Toan: this.money(o.paidAmount),
      Con_Lai: this.money(o.debtAmount),
      Tong_Can_Thanh_Toan_Bang_Chu: this.numberToWords(
        Number(o.grandTotal || 0),
      ),
      items: (o.items || []).map((i: any) => this.mapItem(i)),
    };
  }

  private async mapConsignment(c: any) {
    return {
      ...this.storeVars(c.branch),
      ...this.dateVars(c.consignDate),
      ...this.customerVars(c.customer, c.delivery),
      ...this.staffVars(c.soldBy, c.creator),
      ...this.deliveryVars(c.delivery, c.customer, c),
      ...this.shippingFeeVars(c.shippingFee),
      ...this.qrVars(c.soldBy, c.grandTotal, c.code),
      ...(await this.documentQrVars('consignment', c.code)),
      Ma_Ky_Gui: c.code || '',
      Ma_Don_Hang: c.code || '',
      Ghi_Chu: c.description || '',
      Tong_Tien_Hang: this.money(c.totalAmount),
      Giam_Gia: this.money(c.discount),
      Tong_Can_Thanh_Toan: this.money(c.grandTotal),
      Tong_Can_Thanh_Toan_Bang_Chu: this.numberToWords(
        Number(c.grandTotal || 0),
      ),
      items: (c.items || []).map((i: any) => this.mapItem(i, false)),
    };
  }

  private mapConsignmentReturn(r: any) {
    const c = r.consignment;
    return {
      ...this.storeVars(r.branch),
      ...this.dateVars(r.createdAt),
      ...this.customerVars(r.customer, c?.delivery),
      ...this.deliveryVars(c?.delivery, r.customer),
      Ma_Hoan_Ky_Gui: r.code || '',
      Ma_Ky_Gui: r.consignmentCode || c?.code || '',
      Nguoi_Lap: c?.creator?.name || '',
      Nhan_Vien_Ban_Hang: c?.creator?.name || '',
      Ghi_Chu: r.note || '',
      Tong_SL_Hoan: Number(r.totalReturnQuantity || 0),
      items: (r.details || []).map((d: any) => ({
        Ma_Hang: d.productCode || d.product?.code || '',
        Ten_Hang_Hoa: d.productName || d.product?.name || '',
        SL_Hoan: Number(d.returnQuantity || 0),
        Hang_Tot: Number(d.goodQuantity || 0),
        Loai_B: Number(d.damagedQuantity || 0),
        Can_Date: Number(d.nearExpiryQuantity || 0),
        Ghi_Chu_Hang_Hoa: d.note || '',
      })),
    };
  }

  private mapOrderSupplier(os: any) {
    return {
      ...this.storeVars(os.branch),
      ...this.dateVars(os.orderDate),
      ...this.supplierVars(os.supplier),
      Ma_Dat_Hang_Nhap: os.code || '',
      Nhan_Vien_Ban_Hang: os.user?.name || os.creator?.name || '',
      Nguoi_Lap: os.creator?.name || '',
      Ghi_Chu: os.description || '',
      Tong_Tien_Hang: this.money(os.subTotal),
      Chiet_Khau_Hoa_Don: this.money(os.discount),
      Tong_Can_Thanh_Toan: this.money(os.totalAmt),
      Da_Thanh_Toan: this.money(os.paidAmount),
      Con_Lai: this.money(
        Number(os.totalAmt || 0) - Number(os.paidAmount || 0),
      ),
      Tong_Can_Thanh_Toan_Bang_Chu: this.numberToWords(
        Number(os.totalAmt || 0),
      ),
      items: (os.items || []).map((i: any) => this.mapItem(i)),
    };
  }

  private mapPurchaseOrder(po: any) {
    return {
      ...this.storeVars(po.branch),
      ...this.dateVars(po.purchaseDate),
      ...this.supplierVars(po.supplier),
      Ma_Nhap_Hang: po.code || '',
      Nhan_Vien_Ban_Hang: po.purchaseBy?.name || po.creator?.name || '',
      Nguoi_Lap: po.creator?.name || '',
      Ghi_Chu: po.description || '',
      Tong_Tien_Hang: this.money(po.subTotal),
      Chiet_Khau_Hoa_Don: this.money(po.discount),
      Tong_Can_Thanh_Toan: this.money(po.total),
      Da_Thanh_Toan: this.money(po.paidAmount),
      Con_Lai: this.money(Number(po.total || 0) - Number(po.paidAmount || 0)),
      Tong_Can_Thanh_Toan_Bang_Chu: this.numberToWords(Number(po.total || 0)),
      items: (po.items || []).map((i: any) => this.mapItemPurchaseOrder(i)),
    };
  }

  private mapReturnOrder(ro: any) {
    return {
      ...this.storeVars(ro.branch),
      ...this.dateVars(ro.createdAt),
      ...this.customerVars(ro.customer, null),
      Ma_Tra_Hang: ro.code || '',
      Ma_Don_Hang_Goc: ro.invoice?.code || '',
      Nhan_Vien_Ban_Hang: ro.creator?.name || '',
      Nguoi_Lap: ro.creator?.name || '',
      Ghi_Chu: ro.note || '',
      Tong_Tien_Tra: this.money(ro.refundAmount || ro.totalReturnAmount),
      Da_Hoan_Tra: this.money(ro.refundedAmount),
      items: (ro.details || []).map((d: any) => ({
        Ma_Hang: d.productCode || '',
        Ten_Hang_Hoa: d.productName || '',
        Don_Vi_Tinh: '',
        So_Luong: Number(d.requestQuantity),
        Don_Gia: this.money(d.returnPrice),
        Don_Gia_Sau_Chiet_Khau: this.money(d.returnPrice),
        Ghi_Chu_Hang_Hoa: d.note || '',
        Thanh_Tien: this.money(d.totalAmount),
      })),
    };
  }

  // Mapper phiếu trả hàng nhập (supplier_return): trả hàng cho nhà cung cấp.
  // - Dùng supplierVars (NCC) thay cho customerVars.
  // - Ma_Nhap_Hang_Goc = mã phiếu nhập gốc (nếu trả theo phiếu nhập).
  // - So_Luong = requestQuantity; Don_Gia = returnPrice; Thanh_Tien = totalAmount.
  private mapSupplierReturn(sr: any) {
    const totalReturn = Number(sr.totalReturnAmount || 0);
    return {
      ...this.storeVars(sr.branch),
      ...this.dateVars(sr.createdAt),
      ...this.supplierVars(sr.supplier),
      Ma_Tra_Hang_Nhap: sr.code || '',
      Ma_Nhap_Hang_Goc: sr.purchaseOrder?.code || '',
      Nhan_Vien_Ban_Hang: sr.creator?.name || sr.createdByName || '',
      Nguoi_Lap: sr.creator?.name || sr.createdByName || '',
      Ghi_Chu: sr.note || '',
      Tong_Tien_Tra: this.money(totalReturn),
      Tien_Hoan: this.money(sr.refundAmount),
      Da_Hoan_Tra: this.money(sr.refundedAmount),
      Tong_Tien_Tra_Bang_Chu: this.numberToWords(totalReturn),
      items: (sr.details || []).map((d: any) => ({
        Ma_Hang: d.productCode || d.product?.code || '',
        Ten_Hang_Hoa: d.productName || d.product?.name || '',
        Don_Vi_Tinh: d.product?.unit || '',
        So_Luong: Number(d.requestQuantity || 0),
        Don_Gia: this.money(d.returnPrice),
        Ghi_Chu_Hang_Hoa: d.note || '',
        Thanh_Tien: this.money(d.totalAmount),
      })),
    };
  }

  private mapTransfer(t: any) {
    const receivedDate = this.dateVars(t.receivedDate);
    return {
      Ten_Cua_Hang: t.fromBranch?.name || '',
      Dia_Chi_Cua_Hang: t.fromBranch?.address || '',
      So_Dien_Thoai_Cua_Hang: t.fromBranch?.contactNumber || '',
      ...this.dateVars(t.transferredDate || t.createdAt),
      // Ngày nhận (chi nhánh đích) — tách riêng để không đè ngày chuyển
      Ngay_Nhan: receivedDate.Ngay,
      Thang_Nhan: receivedDate.Thang,
      Nam_Nhan: receivedDate.Nam,
      Ma_Chuyen_Hang: t.code || '',
      Chi_Nhanh_Nguon: t.fromBranchName || t.fromBranch?.name || '',
      Chi_Nhanh_Dich: t.toBranchName || t.toBranch?.name || '',
      Nhan_Vien_Ban_Hang: t.creator?.name || '',
      Nguoi_Lap: t.createdByName || t.creator?.name || '',
      // Ghi_Chu giữ nguyên = ghi chú bên chuyển (backward-compat)
      Ghi_Chu: t.noteBySource || '',
      Ghi_Chu_Chuyen: t.noteBySource || '',
      Ghi_Chu_Nhan: t.noteByDestination || '',
      Tong_Tien_Chuyen: this.money(t.totalTransfer),
      Tong_Tien_Nhan: this.money(t.totalReceive),
      items: (t.details || []).map((d: any) => ({
        Ma_Hang: d.productCode || '',
        Ten_Hang_Hoa: d.productName || '',
        Don_Vi_Tinh: '',
        So_Luong: Number(d.sendQuantity),
        So_Luong_Nhan: Number(d.receivedQuantity),
        Don_Gia: this.money(d.sendPrice),
        Don_Gia_Sau_Chiet_Khau: this.money(d.sendPrice),
        Ghi_Chu_Hang_Hoa: '',
        Thanh_Tien: this.money(d.totalTransfer),
        Thanh_Tien_Nhan: this.money(d.totalReceive),
      })),
    };
  }

  private mapInternalUse(iu: any) {
    const totalValue = Number(iu.totalValue || 0);
    return {
      ...this.storeVars(iu.branch),
      ...this.dateVars(iu.transDate || iu.createdAt),
      Ma_Xuat_Dung_Noi_Bo: iu.code || '',
      Chi_Nhanh: iu.branchName || iu.branch?.name || '',
      Muc_Dich_Su_Dung: iu.purpose?.name || '',
      Nguoi_Su_Dung: iu.userName || iu.user?.name || '',
      Nhan_Vien_Ban_Hang: iu.creator?.name || '',
      Nguoi_Lap: iu.createdByName || iu.creator?.name || '',
      Ghi_Chu: iu.description || '',
      Tong_Gia_Tri: this.money(totalValue),
      Tong_Gia_Tri_Bang_Chu: this.numberToWords(totalValue),
      items: (iu.details || []).map((d: any) => ({
        Ma_Hang: d.productCode || d.product?.code || '',
        Ten_Hang_Hoa: this.internalUseProductName(d),
        Don_Vi_Tinh: d.unit || d.product?.unit || '',
        So_Luong: Number(d.quantity),
        Gia_Von: this.money(d.cost),
        Gia_Tri_Xuat: this.money(d.value),
        Thanh_Tien: this.money(d.value),
      })),
    };
  }

  private internalUseProductName(item: any): string | TrustedHtml {
    const baseName = escapeHtml(item.productName || item.product?.name || '');
    const conditionType = item.conditionType || 'normal';
    if (conditionType === 'damaged') {
      return trustedHtml(
        `${baseName} <span style="font-size:7pt;font-weight:bold;font-style:italic">(Bục rách)</span>`,
      );
    }
    if (conditionType !== 'near_expiry') return trustedHtml(baseName);

    let monthYear = '';
    if (item.soldExpiryDate) {
      const parsed = new Date(item.soldExpiryDate);
      if (!Number.isNaN(parsed.getTime())) {
        monthYear = `${String(parsed.getUTCMonth() + 1).padStart(2, '0')}/${parsed.getUTCFullYear()}`;
      }
    }
    const label = monthYear
      ? `(Cận date ${monthYear})`
      : '(Cận date - Chưa xác định NSX)';
    return trustedHtml(
      `${baseName} <span style="font-size:7pt;font-weight:bold;font-style:italic">${label}</span>`,
    );
  }

  private mapCashFlow(cf: any) {
    const codeKey = cf.isReceipt ? 'Ma_Phieu_Thu' : 'Ma_Phieu_Chi';
    const partnerKey = cf.isReceipt ? 'Nguoi_Nop' : 'Nguoi_Nhan';
    const addrKey = cf.isReceipt ? 'Dia_Chi_Nguoi_Nop' : 'Dia_Chi_Nguoi_Nhan';
    const reasonKey = cf.isReceipt ? 'Ly_Do_Thu' : 'Ly_Do_Chi';

    return {
      ...this.storeVars(cf.branch),
      ...this.dateVars(cf.transDate),
      [codeKey]: cf.code || '',
      [partnerKey]: cf.partnerName || '',
      [addrKey]: cf.address || '',
      Nhan_Vien_Ban_Hang: '',
      Nguoi_Lap: '',
      [reasonKey]: cf.description || '',
      So_Tien: this.money(cf.amount),
      So_Tien_Bang_Chu: this.numberToWords(Number(cf.amount || 0)),
    };
  }

  private mapItem(item: any, includeManufactureDate = true) {
    const price = Number(item.price || 0);
    const discount = Number(item.discount || 0);
    const discountRatio = Number(item.discountRatio || 0);
    const priceAfterDiscount =
      item.appliedPrice != null
        ? Number(item.appliedPrice)
        : price - discount - (price * discountRatio) / 100;

    // Phân loại dòng theo KM:
    // - gift/discounted_buy → hàng thưởng (reward)
    // - normal/promo_discount + có promotionId → hàng thuộc CT khuyến mãi (dòng X)
    // - còn lại → hàng bán thường
    const lineType = item.lineType || 'normal';
    const isReward =
      item.isGift || lineType === 'gift' || lineType === 'discounted_buy';
    const isPromoBuy =
      !isReward &&
      (lineType === 'normal' || lineType === 'promo_discount') &&
      item.promotionId != null;

    let loaiDongKM = '';
    if (lineType === 'gift' || item.isGift) loaiDongKM = 'Quà tặng';
    else if (lineType === 'discounted_buy') loaiDongKM = 'Mua kèm KM';
    else if (isPromoBuy) loaiDongKM = 'Hàng KM';

    const baseName = item.productName || item.product?.name || '';
    const conditionType = item.conditionType || 'normal';
    let conditionSuffix = '';
    if (conditionType === 'damaged') {
      conditionSuffix =
        ' <span style="font-size:7pt;font-weight:bold;font-style:italic">(Bục rách)</span>';
    } else if (conditionType === 'near_expiry') {
      let expiryMonth = '';
      if (item.soldExpiryDate) {
        const isoMatch = String(item.soldExpiryDate).match(/^(\d{4})-(\d{2})/);
        if (isoMatch) {
          expiryMonth = `${isoMatch[2]}/${isoMatch[1]}`;
        } else {
          const expiryDate = new Date(item.soldExpiryDate);
          if (!Number.isNaN(expiryDate.getTime())) {
            expiryMonth = `${String(expiryDate.getUTCMonth() + 1).padStart(
              2,
              '0',
            )}/${expiryDate.getUTCFullYear()}`;
          }
        }
      }
      const nearExpiryLabel = expiryMonth
        ? `(Cận date ${expiryMonth})`
        : '(Cận date)';
      conditionSuffix = ` <span style="font-size:7pt;font-weight:bold;font-style:italic">${nearExpiryLabel}</span>`;
    }
    // Nhãn chèn mặc định vào tên hàng (hiện ngay trên template cũ, chỉ chữ).
    const promotionLabel =
      lineType === 'gift' || item.isGift
        ? '(Quà KM)'
        : lineType === 'discounted_buy'
          ? '(Mua kèm KM)'
          : isPromoBuy
            ? '(KM)'
            : '';
    const nameSuffix = promotionLabel
      ? ` <span style="font-size:7pt;font-weight:bold;font-style:italic">${promotionLabel}</span>`
      : '';

    return {
      Ma_Hang: item.productCode || item.product?.code || '',
      // Nhãn (Bục rách)/(Cận date)/(KM) là HTML hằng; tên hàng phải escape.
      Ten_Hang_Hoa: trustedHtml(
        escapeHtml(baseName) + conditionSuffix + nameSuffix,
      ),
      Don_Vi_Tinh: item.product?.unit || '',
      So_Luong: Number(item.quantity),
      Don_Gia: this.money(item.price),
      Chiet_Khau_Phan_Tram: discountRatio ? String(discountRatio) : '',
      Chiet_Khau_Tien: discount ? this.money(discount) : '',
      Giam_Gia_Don_Gia: this.money(item.discount),
      Don_Gia_Sau_Chiet_Khau: this.money(priceAfterDiscount),
      Ghi_Chu_Hang_Hoa: item.note || item.description || '',
      Thanh_Tien: this.money(item.totalPrice || item.subTotal),
      ...(includeManufactureDate
        ? {
            NSX: item.manufactureDate
              ? new Date(item.manufactureDate).toLocaleDateString('vi-VN')
              : '',
          }
        : {}),
      // Biến KM (item-variable) — người dùng có thể chèn vào template để tạo cột riêng.
      Loai_Dong_KM: loaiDongKM,
      La_Hang_KM: isReward || isPromoBuy ? '1' : '',
      Ma_KM: item.promotion?.code || '',
      Ten_KM: item.promotion?.name || '',
    };
  }

  // Mapper riêng cho phiếu nhập hàng (purchase_order):
  // - Bỏ Giam_Gia_Don_Gia (trùng ý nghĩa với Don_Gia_Sau_Chiet_Khau)
  // - Bỏ Loai_Dong_KM / La_Hang_KM / Ma_KM / Ten_KM (phiếu nhập không cần KM)
  // - Bổ sung Chiet_Khau_Phan_Tram + Chiet_Khau_Tien
  private mapItemPurchaseOrder(item: any) {
    const price = Number(item.price || 0);
    const discount = Number(item.discount || 0);
    const discountRatio = Number(item.discountRatio || 0);
    const priceAfterDiscount =
      item.appliedPrice != null
        ? Number(item.appliedPrice)
        : price - discount - (price * discountRatio) / 100;

    return {
      Ma_Hang: item.productCode || item.product?.code || '',
      Ten_Hang_Hoa: item.productName || item.product?.name || '',
      Don_Vi_Tinh: item.product?.unit || '',
      So_Luong: Number(item.quantity),
      Don_Gia: this.money(price),
      Chiet_Khau_Phan_Tram: discountRatio ? String(discountRatio) : '',
      Chiet_Khau_Tien: discount ? this.money(discount) : '',
      Don_Gia_Sau_Chiet_Khau: this.money(priceAfterDiscount),
      Ghi_Chu_Hang_Hoa: item.note || item.description || '',
      Thanh_Tien: this.money(item.totalPrice || item.subTotal),
      NSX: item.manufactureDate
        ? new Date(item.manufactureDate).toLocaleDateString('vi-VN')
        : '',
    };
  }

  // ==================== NUMBER TO WORDS ====================

  private numberToWords(num: number): string {
    if (num === 0) return 'Không đồng';
    const ones = [
      '',
      'một',
      'hai',
      'ba',
      'bốn',
      'năm',
      'sáu',
      'bảy',
      'tám',
      'chín',
    ];
    const tens = [
      '',
      'mười',
      'hai mươi',
      'ba mươi',
      'bốn mươi',
      'năm mươi',
      'sáu mươi',
      'bảy mươi',
      'tám mươi',
      'chín mươi',
    ];

    const convert = (n: number): string => {
      if (n < 10) return ones[n];
      if (n < 100) {
        const ten = Math.floor(n / 10);
        const one = n % 10;
        return tens[ten] + (one ? ' ' + ones[one] : '');
      }
      if (n < 1000) {
        const hundred = Math.floor(n / 100);
        const rest = n % 100;
        return ones[hundred] + ' trăm' + (rest ? ' ' + convert(rest) : '');
      }
      if (n < 1000000) {
        const thousand = Math.floor(n / 1000);
        const rest = n % 1000;
        return convert(thousand) + ' nghìn' + (rest ? ' ' + convert(rest) : '');
      }
      if (n < 1000000000) {
        const million = Math.floor(n / 1000000);
        const rest = n % 1000000;
        return convert(million) + ' triệu' + (rest ? ' ' + convert(rest) : '');
      }
      const billion = Math.floor(n / 1000000000);
      const rest = n % 1000000000;
      return convert(billion) + ' tỷ' + (rest ? ' ' + convert(rest) : '');
    };

    const words = convert(Math.floor(num)) + ' đồng';
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
}
