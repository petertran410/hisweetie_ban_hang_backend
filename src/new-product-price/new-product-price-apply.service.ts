import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { NewProductPriceTicket, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ProductsService } from '../products/products.service';
import { FactoryProductsService } from '../factory-products/factory-products.service';
import { LarkProductSyncService } from '../lark-sync/services/lark-product-sync.service';
import { loadUnitNameMap, resolveUnitFromMap } from '../common/unit.util';
import {
  BASE_PRICE_TARGET,
  COST_GROUP_FIELD,
  COST_GROUP_KEYS,
  COST_GROUP_LABELS,
  CostGroupKey,
  NPP_ACTION,
  NPP_EVENT,
  NPP_STAGE,
  PRICE_TARGET_FIELD,
  PRICE_TARGET_KEYS,
  PRICE_TARGET_LABELS,
} from './new-product-price.constants';
import { computeStatus, resolveAccess } from './new-product-price.rules';
import { toNum } from './new-product-price.calc';
import {
  DuplicateProduct,
  LinkField,
  buildLinkFields,
  findDuplicates,
  toGram,
} from './new-product-price-link';
import type { UpdateProductDto } from '../products/dto';
import type { PriceNoticeChange } from '../lark-sync/price-notice';
import type { NppApplyDto } from './dto';
import {
  NewProductPriceConfigService,
  NppConfig,
} from './new-product-price-config.service';
import { NewProductPriceNotifyService } from './new-product-price-notify.service';
import { NewProductPriceService, NppUser } from './new-product-price.service';

export interface ApplyIssue {
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface ApplyPlan {
  product: {
    code: string | null;
    name: string;
    parentName: string | null;
    middleName: string | null;
    childName: string | null;
    tradeMarkId: number | null;
    tradeMarkName: string | null;
    unit: string | null;
    weight: number | null;
    basePrice: number | null;
    /** Định lượng đóng gói (1 thùng = n đơn vị) ← Quy cách đóng gói. */
    conversionValue: number | null;
    /** Được bán trực tiếp ← lựa chọn của Thu Mua (chưa chọn = không). */
    isDirectSale: boolean;
    misaCode: string | null;
    misaName: string | null;
    misaUnit: string | null;
    imageCount: number;
    documentCount: number;
  };
  costs: {
    group: CostGroupKey;
    label: string;
    cost: number | null;
    branches: { id: number; name: string }[];
  }[];
  /** Chi nhánh không thuộc nhóm nào → nhận giá vốn Hà Nội (lúc tạo sản phẩm). */
  otherBranchesCost: number | null;
  prices: {
    key: string;
    label: string;
    price: number;
    priceBookId: number | null;
    priceBookName: string;
  }[];
  /** Gắn nhà máy như trang Nhà máy (giá tham chiếu, tiền tệ, tỉ giá, MOQ). */
  factory: {
    id: number;
    name: string;
    code: string | null;
    supplierName: string | null;
    role: 'primary';
    referencePrice: number | null;
    currency: string;
    exchangeRate: number | null;
    moqValue: number | null;
    moqUnit: 'CARTON' | null;
  } | null;
}

export interface ApplyPreview {
  ok: boolean;
  issues: ApplyIssue[];
  plan: ApplyPlan;
  alreadyCreated: boolean;
  /** Sản phẩm nghi trùng (rỗng khi phiếu đã có sản phẩm). */
  duplicates: DuplicateProduct[];
  /** Sản phẩm đã có sẽ được cập nhật; null = tạo mới. */
  link: LinkInfo | null;
}

export interface LinkInfo {
  id: number;
  code: string;
  name: string;
  /** Mục phiếu khác sản phẩm — chỉ những mục này được phép ghi. */
  fields: LinkField[];
}

/** Sản phẩm đã có kèm số liệu cần để so sánh. */
const LINK_INCLUDE = {
  tradeMark: { select: { name: true } },
  images: { select: { image: true } },
  documents: { select: { url: true } },
  inventories: { select: { branchId: true, cost: true } },
  priceBookDetails: {
    where: { isActive: true },
    select: { priceBookId: true, price: true },
  },
  factory_products: {
    select: {
      id: true,
      factoryId: true,
      role: true,
      isActive: true,
      referencePrice: true,
      currency: true,
      exchangeRate: true,
      moqValue: true,
    },
  },
} satisfies Prisma.ProductInclude;
type LinkedProduct = Prisma.ProductGetPayload<{ include: typeof LINK_INCLUDE }>;

function factoryText(f: {
  name: string;
  referencePrice: number | null;
  currency: string;
  exchangeRate: number | null;
  moqValue: number | null;
}): string {
  const n = (v: number) =>
    v.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return [
    f.name,
    f.referencePrice !== null && `${n(f.referencePrice)} ${f.currency}`,
    f.exchangeRate !== null && `tỉ giá ${n(f.exchangeRate)}`,
    f.moqValue !== null && `MOQ ${n(f.moqValue)} thùng`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Thời gian coi một lần áp dụng dang dở là bỏ dở (cho phép người khác áp dụng lại). */
const CLAIM_TTL_MS = 5 * 60 * 1000;

interface Attachment {
  url: string;
  originalName?: string | null;
  mimetype?: string | null;
  size?: number | null;
  isPrimary?: boolean;
}

function asList(value: Prisma.JsonValue | null): Attachment[] {
  return Array.isArray(value)
    ? (value as unknown as Attachment[]).filter((a) => a?.url)
    : [];
}

/** "Áp dụng tạo sản phẩm mới" ở bước Phòng Dữ Liệu. */
@Injectable()
export class NewProductPriceApplyService {
  private readonly logger = new Logger(NewProductPriceApplyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly nppConfig: NewProductPriceConfigService,
    private readonly products: ProductsService,
    private readonly larkProductSync: LarkProductSyncService,
    private readonly notify: NewProductPriceNotifyService,
    private readonly service: NewProductPriceService,
    private readonly factoryProducts: FactoryProductsService,
  ) {}

  async preview(id: number, productCode?: string): Promise<ApplyPreview> {
    const [ticket, cfg] = await Promise.all([
      this.service.getTicketOrThrow(id),
      this.nppConfig.get(),
    ]);
    return this.buildPreview(ticket, cfg, productCode);
  }

  private async loadLinked(code: string): Promise<LinkedProduct | null> {
    return this.prisma.product.findFirst({
      where: { code: { equals: code.trim(), mode: 'insensitive' } },
      include: LINK_INCLUDE,
    });
  }

  async buildPreview(
    ticket: NewProductPriceTicket,
    cfg: NppConfig,
    productCode?: string,
  ): Promise<ApplyPreview> {
    const issues: ApplyIssue[] = [];
    const err = (field: string, message: string) =>
      issues.push({ field, message, severity: 'error' });
    const warn = (field: string, message: string) =>
      issues.push({ field, message, severity: 'warning' });
    const alreadyCreated = !!ticket.productId;
    // Chưa áp dụng mà có mã = sản phẩm đã được tạo trước → cập nhật, không tạo mới.
    const linkCode = alreadyCreated
      ? null
      : productCode?.trim() || ticket.productCode;
    const linked = linkCode ? await this.loadLinked(linkCode) : null;
    if (linkCode && !linked)
      err('productCode', `Không tìm thấy sản phẩm mã "${linkCode}"`);
    else if (linked && !linked.isActive)
      err('productCode', `Sản phẩm ${linked.code} đã ngừng kinh doanh`);
    // Cập nhật sản phẩm đã có: mục nào phiếu thiếu/không hợp lệ thì bỏ qua mục đó, không chặn.
    const invalid = new Set<string>();
    const need = (field: string, message: string) => {
      if (!linkCode) return err(field, message);
      invalid.add(field);
      warn(field, `${message} — giữ nguyên của sản phẩm`);
    };

    if (ticket.stage !== NPP_STAGE.DATA) {
      err('stage', 'Phiếu chưa tới bước Phòng Dữ Liệu');
    }
    if (!ticket.productName?.trim())
      need('productName', 'Chưa có tên hàng hóa');

    if (!alreadyCreated) {
      for (const [field, type, label, required] of [
        ['parentName', 'parent', 'Loại hàng', true],
        ['middleName', 'middle', 'Nguồn gốc hàng', false],
        ['childName', 'child', 'Danh mục hàng', true],
      ] as const) {
        const value = ticket[field];
        if (!value) {
          if (required) need(field, `Chưa chọn ${label}`);
          else warn(field, `Chưa chọn ${label}`);
          continue;
        }
        const found = await this.prisma.category.findFirst({
          where: { type, name: value },
          select: { id: true },
        });
        if (!found)
          need(field, `${label} "${value}" không có trong danh mục POS`);
      }

      if (!ticket.tradeMarkId) {
        need(
          'tradeMarkId',
          ticket.tradeMarkName
            ? `Thương hiệu "${ticket.tradeMarkName}" chưa có trong danh mục POS`
            : 'Chưa chọn Thương hiệu',
        );
      } else {
        const tm = await this.prisma.tradeMark.findUnique({
          where: { id: ticket.tradeMarkId },
          select: { id: true },
        });
        if (!tm) need('tradeMarkId', 'Thương hiệu không còn tồn tại');
      }

      if (!ticket.unit) {
        need('unit', 'Chưa chọn Đơn vị tính');
      } else {
        const resolved = resolveUnitFromMap(
          await loadUnitNameMap(this.prisma),
          ticket.unit,
        );
        if (resolved.unknown)
          need(
            'unit',
            `Đơn vị tính "${ticket.unit}" không có trong danh mục POS`,
          );
      }
    }

    // Giá vốn theo nhóm chi nhánh.
    const allBranches = await this.prisma.branch.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
    });
    const branchName = new Map(allBranches.map((b) => [b.id, b.name]));
    const costs: ApplyPlan['costs'] = COST_GROUP_KEYS.map((group) => {
      const cost = toNum(
        ticket[COST_GROUP_FIELD[group] as keyof NewProductPriceTicket] as any,
      );
      const branches = cfg.costBranches[group]
        .filter((bid) => branchName.has(bid))
        .map((bid) => ({ id: bid, name: branchName.get(bid)! }));
      if (cost === null)
        need(COST_GROUP_FIELD[group], `Chưa có ${COST_GROUP_LABELS[group]}`);
      else if (!branches.length && group !== 'HN') {
        // POS có thể không có chi nhánh tương ứng (vd chưa có cửa hàng Diệp Trà)
        // → không chặn; giá vốn chỉ lưu trên phiếu.
        warn(
          'costBranches',
          `Chưa có chi nhánh nhận ${COST_GROUP_LABELS[group]} — giá vốn này chỉ lưu trên phiếu (Cấu hình duyệt → Áp dụng giá & giá vốn)`,
        );
      }
      return { group, label: COST_GROUP_LABELS[group], cost, branches };
    });

    // Giá bán → bảng giá đích.
    const targetIds = PRICE_TARGET_KEYS.map((k) => cfg.priceTargets[k]).filter(
      (t): t is number => typeof t === 'number',
    );
    if (ticket.oemPriceBookId) targetIds.push(ticket.oemPriceBookId);
    const books = targetIds.length
      ? await this.prisma.priceBook.findMany({
          where: { id: { in: targetIds } },
          select: { id: true, name: true },
        })
      : [];
    const bookName = new Map(books.map((b) => [b.id, b.name]));

    const prices: ApplyPlan['prices'] = [];
    let basePrice: number | null = null;
    for (const key of PRICE_TARGET_KEYS) {
      const price = toNum(
        ticket[PRICE_TARGET_FIELD[key] as keyof NewProductPriceTicket] as any,
      );
      if (price === null || price <= 0) continue;
      const target = cfg.priceTargets[key];
      if (target === BASE_PRICE_TARGET) {
        basePrice = price;
        prices.push({
          key,
          label: PRICE_TARGET_LABELS[key],
          price,
          priceBookId: null,
          priceBookName: 'Bảng giá chung',
        });
      } else if (typeof target === 'number' && bookName.has(target)) {
        prices.push({
          key,
          label: PRICE_TARGET_LABELS[key],
          price,
          priceBookId: target,
          priceBookName: bookName.get(target)!,
        });
      } else {
        need(
          'priceTargets',
          `Chưa cấu hình bảng giá nhận "${PRICE_TARGET_LABELS[key]}"`,
        );
      }
    }
    const oemPrice = toNum(ticket.priceOem);
    if (oemPrice && oemPrice > 0) {
      if (ticket.oemPriceBookId && bookName.has(ticket.oemPriceBookId)) {
        prices.push({
          key: 'OEM',
          label: 'Giá OEM',
          price: oemPrice,
          priceBookId: ticket.oemPriceBookId,
          priceBookName: bookName.get(ticket.oemPriceBookId)!,
        });
      } else {
        warn(
          'oemPriceBookId',
          ticket.oemPriceBookName
            ? `Bảng giá OEM "${ticket.oemPriceBookName}" chưa có trên POS — bỏ qua Giá OEM`
            : 'Có Giá OEM nhưng chưa chọn Bảng giá OEM — bỏ qua',
        );
      }
    }
    if (basePrice === null && !alreadyCreated && !linkCode) {
      warn(
        'priceHnRetail',
        'Chưa có giá cho "Bảng giá chung" — giá bán chung sẽ là 0',
      );
    }

    // Mã Misa phải có trong danh mục vật tư Misa (giống "Liên kết Misa" ở form sản phẩm).
    let misaName: string | null = null;
    let misaUnit: string | null = null;
    if (ticket.misaCode) {
      const item = await this.prisma.misaInventoryItem.findFirst({
        where: { inventoryItemCode: ticket.misaCode, inactive: false },
        select: { inventoryItemName: true, unitName: true },
      });
      if (item) {
        misaName = item.inventoryItemName;
        misaUnit = item.unitName;
      } else {
        need(
          'misaCode',
          `Mã Misa "${ticket.misaCode}" không có trong danh mục Misa — chọn lại ở "Chuẩn hóa thông tin"`,
        );
      }
    }

    // Nhà máy: gắn với sản phẩm như trang Nhà máy; NCC đi theo nhà máy.
    let factory: ApplyPlan['factory'] = null;
    if (ticket.factoryId) {
      const f = await this.prisma.factory.findUnique({
        where: { id: ticket.factoryId },
        select: {
          id: true,
          name: true,
          code: true,
          currency: true,
          isActive: true,
          supplier: { select: { name: true } },
        },
      });
      if (!f?.isActive) {
        need('factoryId', 'Nhà máy đã chọn không còn hoạt động — chọn lại');
      } else {
        const currency = (f.currency || 'VND').toUpperCase();
        const exchangeRate =
          toNum(ticket.exchangeRate) ?? (currency === 'VND' ? 1 : null);
        const moqValue = toNum(ticket.moqCartons);
        factory = {
          id: f.id,
          name: f.name,
          code: f.code,
          supplierName: f.supplier?.name ?? ticket.supplierName ?? null,
          role: 'primary',
          referencePrice: toNum(ticket.goodsPrice),
          currency,
          exchangeRate,
          moqValue,
          moqUnit: moqValue !== null ? 'CARTON' : null,
        };
        if (currency !== 'VND' && exchangeRate === null) {
          warn(
            'exchangeRate',
            `Chưa có tỉ giá ${currency} — giá tham chiếu nhà máy chưa quy đổi được VND`,
          );
        }
      }
    } else if (ticket.supplierFactory) {
      warn(
        'factoryId',
        `Chưa chọn nhà máy (Lark ghi "${ticket.supplierFactory}") — sản phẩm sẽ không gắn nhà máy`,
      );
    } else if (ticket.supplierId) {
      warn(
        'factoryId',
        'Đã chọn NCC nhưng chưa chọn nhà máy — sản phẩm chỉ gắn được với nhà máy, NCC chỉ lưu trên phiếu',
      );
    }

    // Sản phẩm nghi trùng: người dùng quyết định cập nhật hay vẫn tạo mới.
    const duplicates =
      alreadyCreated || linkCode
        ? []
        : findDuplicates(
            ticket,
            await this.prisma.product.findMany({
              where: { isActive: true },
              select: {
                id: true,
                code: true,
                name: true,
                unit: true,
                misa_code: true,
                tradeMarkId: true,
              },
            }),
          );

    const images = asList(ticket.images);
    const documents = asList(ticket.documents);
    const packing = toNum(ticket.packingSpec);
    let link: LinkInfo | null = null;
    if (linked) {
      if (linked.type === 1 || linked.type === 4)
        warn(
          'productCode',
          `${linked.code} là combo / hàng sản xuất — giá vốn có thể được tính lại từ thành phần`,
        );
      const others = await this.prisma.newProductPriceTicket.findMany({
        where: { productId: linked.id, id: { not: ticket.id } },
        select: { code: true },
        take: 3,
      });
      if (others.length)
        warn(
          'productCode',
          `Sản phẩm ${linked.code} đã gắn với phiếu ${others.map((o) => o.code).join(', ')}`,
        );
      const value = <T>(field: string, v: T): T | null =>
        invalid.has(field) ? null : v;
      const fpNow =
        factory &&
        linked.factory_products.find((x) => x.factoryId === factory.id);
      const bookPrice = new Map(
        linked.priceBookDetails.map((d) => [d.priceBookId, toNum(d.price)]),
      );
      link = {
        id: linked.id,
        code: linked.code,
        name: linked.name,
        fields: buildLinkFields({
          ticket: {
            name: value('productName', ticket.productName?.trim()),
            description: ticket.description?.trim() || null,
            parentName: value('parentName', ticket.parentName),
            middleName: value('middleName', ticket.middleName),
            childName: value('childName', ticket.childName),
            tradeMarkId: value('tradeMarkId', ticket.tradeMarkId),
            tradeMarkName: ticket.tradeMarkName,
            unit: value('unit', ticket.unit),
            weightGram: toNum(ticket.netWeightGram),
            conversionValue: packing && packing > 0 ? packing : null,
            isDirectSale: ticket.isDirectSale,
            misaCode: value('misaCode', ticket.misaCode),
            factory: factory && { id: factory.id, text: factoryText(factory) },
            images: images.map((x) => x.url),
            documents: documents.map((x) => x.url),
            costs: costs.flatMap((c) =>
              c.cost === null
                ? []
                : [
                    {
                      ...c,
                      cost: c.cost,
                      branchIds: c.branches.map((b) => b.id),
                    },
                  ],
            ),
            prices,
          },
          product: {
            name: linked.name,
            description: linked.description,
            parentName: linked.parentName,
            middleName: linked.middleName,
            childName: linked.childName,
            tradeMarkId: linked.tradeMarkId,
            tradeMarkName: linked.tradeMark?.name ?? null,
            unit: linked.unit,
            weightGram: toGram(toNum(linked.weight), linked.weightUnit),
            conversionValue: toNum(linked.conversionValue),
            isDirectSale: linked.isDirectSale,
            misaCode: linked.misa_code || null,
            factoryText:
              fpNow && factory
                ? factoryText({
                    name: factory.name,
                    referencePrice: toNum(fpNow.referencePrice),
                    currency: fpNow.currency || 'VND',
                    exchangeRate: toNum(fpNow.exchangeRate),
                    moqValue: toNum(fpNow.moqValue),
                  })
                : null,
            images: linked.images.map((x) => x.image),
            documents: linked.documents.map((x) => x.url),
            costs: Object.fromEntries(
              linked.inventories.map((x) => [x.branchId, toNum(x.cost)]),
            ),
            prices: Object.fromEntries(
              prices.map((x) => [
                x.key,
                x.priceBookId === null
                  ? toNum(linked.basePrice)
                  : (bookPrice.get(x.priceBookId) ?? null),
              ]),
            ),
          },
        }),
      };
    }
    return {
      ok: !issues.some((i) => i.severity === 'error'),
      issues,
      alreadyCreated,
      duplicates,
      link,
      plan: {
        product: {
          code: ticket.productCode,
          name: ticket.productName,
          parentName: ticket.parentName,
          middleName: ticket.middleName,
          childName: ticket.childName,
          tradeMarkId: ticket.tradeMarkId,
          tradeMarkName: ticket.tradeMarkName,
          unit: ticket.unit,
          weight: toNum(ticket.netWeightGram),
          basePrice,
          conversionValue: packing && packing > 0 ? packing : null,
          isDirectSale: ticket.isDirectSale === true,
          misaCode: ticket.misaCode,
          misaName,
          misaUnit,
          imageCount: images.length,
          documentCount: documents.length,
        },
        costs,
        otherBranchesCost: toNum(ticket.cogsHn),
        prices,
        factory,
      },
    };
  }

  async apply(id: number, user: NppUser, dto: NppApplyDto = {}) {
    const [ticket, cfg] = await Promise.all([
      this.service.getTicketOrThrow(id),
      this.nppConfig.get(),
    ]);
    const access = resolveAccess(
      ticket as any,
      this.service.actorOf(user),
      cfg.approvers,
    );
    if (!access.actions.includes(NPP_ACTION.APPLY)) {
      throw new ForbiddenException(
        'Bạn không có quyền áp dụng tạo sản phẩm cho phiếu này',
      );
    }
    if (dto.createNew && (dto.productCode?.trim() || ticket.productCode)) {
      throw new BadRequestException(
        'Phiếu đã khai mã sản phẩm có sẵn — xóa mã ở "Chuẩn hóa thông tin" nếu muốn tạo mới',
      );
    }
    const preview = await this.buildPreview(ticket, cfg, dto.productCode);
    if (!preview.ok) {
      const errors = preview.issues
        .filter((i) => i.severity === 'error')
        .map((i) => i.message);
      throw new BadRequestException(`Chưa thể áp dụng: ${errors.join('; ')}`);
    }

    const blocking = preview.duplicates.filter((d) => d.blocking);
    if (blocking.length) {
      const codes = blocking.map((d) => d.code).join(', ');
      if (!dto.createNew) {
        throw new BadRequestException(
          `Nghi trùng với sản phẩm ${codes} — chọn cập nhật sản phẩm đó hoặc xác nhận vẫn tạo mới`,
        );
      }
      const seen = new Set(dto.seenDuplicateIds ?? []);
      if (blocking.some((d) => !seen.has(d.id))) {
        throw new ConflictException(
          `Vừa có thêm sản phẩm nghi trùng (${codes}), vui lòng xem lại`,
        );
      }
    }
    if (preview.link) return this.applyToExisting(ticket, preview, user, dto);

    let productId = ticket.productId;
    let productCode = ticket.productCode;

    // Bước 1 — tạo sản phẩm (chỉ khi chưa tạo; lần áp dụng lại bỏ qua bước này).
    if (!productId) {
      await this.claim(id, user);

      try {
        const images = asList(ticket.images);
        const primary = images.find((i) => i.isPrimary) ?? images[0];
        const created: any = await this.products.create(
          {
            code: '',
            name: ticket.productName.trim(),
            description: ticket.description ?? undefined,
            parentName: ticket.parentName ?? undefined,
            middleName: ticket.middleName ?? undefined,
            childName: ticket.childName ?? undefined,
            tradeMarkId: ticket.tradeMarkId ?? undefined,
            unit: ticket.unit ?? undefined,
            weight: toNum(ticket.netWeightGram) ?? undefined,
            weightUnit: 'g',
            ...(preview.plan.product.conversionValue
              ? { conversionValue: preview.plan.product.conversionValue }
              : {}),
            type: 2,
            isDirectSale: preview.plan.product.isDirectSale,
            basePrice: preview.plan.product.basePrice ?? 0,
            purchasePrice: toNum(ticket.cogsHn) ?? 0,
            costScope: 'all',
            imageUrls: images.map((i) => i.url),
            primaryImageUrl: primary?.url,
            documents: asList(ticket.documents).map((d) => ({
              url: d.url,
              originalName: d.originalName ?? undefined,
              mimetype: d.mimetype ?? undefined,
              size: d.size ?? undefined,
            })),
          } as any,
          user.id,
        );
        productId = created.id as number;
        productCode = created.code as string;
      } catch (error) {
        await this.releaseClaim(id, user);
        throw error;
      }

      // Lưu ngay để lần áp dụng lại (nếu bước 2 lỗi) không tạo sản phẩm trùng.
      await this.prisma.newProductPriceTicket.update({
        where: { id },
        data: {
          productId,
          productCode,
          applyResult: {
            product: {
              id: productId,
              code: productCode,
              createdAt: new Date().toISOString(),
            },
          },
        },
      });
    }

    // Bước 1b — gắn nhà máy (giống trang Nhà máy: giá tham chiếu, tiền tệ, tỉ giá, MOQ,
    // lịch sử giá). Đã gắn rồi (áp dụng lại) thì bỏ qua.
    const fp = preview.plan.factory;
    let factoryLink: Record<string, unknown> | null = null;
    if (fp) {
      const existing = await this.prisma.factory_products.findUnique({
        where: {
          factoryId_productId: { factoryId: fp.id, productId },
        },
        select: { id: true },
      });
      if (!existing) {
        await this.factoryProducts.create(
          {
            factoryId: fp.id,
            productId,
            role: fp.role,
            priority: 0,
            referencePrice: fp.referencePrice,
            currency: fp.currency,
            exchangeRate: fp.exchangeRate,
            moq: fp.moqValue,
            moqValue: fp.moqValue,
            moqUnit: fp.moqUnit,
            moqBasis: fp.moqUnit ? 'QUANTITY' : null,
            reason: `Áp dụng từ phiếu bảng giá SP mới ${ticket.code}`,
          },
          user.id,
          user.name ?? null,
        );
      }
      factoryLink = {
        factoryId: fp.id,
        factoryName: fp.name,
        referencePrice: fp.referencePrice,
        currency: fp.currency,
        exchangeRate: fp.exchangeRate,
        moqValue: fp.moqValue,
        moqUnit: fp.moqUnit,
        alreadyLinked: !!existing,
      };
    }

    // Bước 2 — giá vốn theo chi nhánh, mã Misa, giá bán vào các bảng giá, đóng phiếu.
    const now = new Date();
    const costResults: {
      group: string;
      branchIds: number[];
      cost: number;
      updated: number;
    }[] = [];
    await this.prisma.$transaction(async (tx) => {
      for (const c of preview.plan.costs) {
        if (c.cost === null || !c.branches.length) continue;
        const res = await tx.inventory.updateMany({
          where: {
            productId: productId!,
            branchId: { in: c.branches.map((b) => b.id) },
          },
          data: { cost: c.cost },
        });
        costResults.push({
          group: c.group,
          branchIds: c.branches.map((b) => b.id),
          cost: c.cost,
          updated: res.count,
        });
      }

      const productData: Prisma.ProductUpdateInput = {};
      if (ticket.misaCode) {
        // ProductsService.create không lưu misa_* → ghi ở đây (đủ mã, tên, đơn vị Misa)
        productData.misa_code = ticket.misaCode;
        productData.misa_name = preview.plan.product.misaName ?? '';
        productData.misa_unit = preview.plan.product.misaUnit ?? '';
      }
      if (preview.plan.product.basePrice !== null)
        productData.basePrice = preview.plan.product.basePrice;
      if (Object.keys(productData).length) {
        await tx.product.update({
          where: { id: productId! },
          data: productData,
        });
      }

      for (const p of preview.plan.prices) {
        if (!p.priceBookId) continue;
        await tx.priceBookDetail.upsert({
          where: {
            priceBookId_productId: {
              priceBookId: p.priceBookId,
              productId: productId!,
            },
          },
          create: {
            priceBookId: p.priceBookId,
            productId: productId!,
            price: p.price,
          },
          update: { price: p.price, isActive: true },
        });
      }

      const applyResult = {
        product: { id: productId, code: productCode },
        costs: costResults,
        prices: preview.plan.prices,
        misaCode: ticket.misaCode,
        factory: factoryLink,
        appliedAt: now,
      };
      const res = await tx.newProductPriceTicket.updateMany({
        where: { id, stage: NPP_STAGE.DATA },
        data: {
          stage: NPP_STAGE.DONE,
          status: computeStatus({ ...ticket, stage: NPP_STAGE.DONE } as any),
          stageEnteredAt: now,
          doneAt: now,
          applyResult: applyResult as any,
          appliedAt: now,
          appliedById: user.id,
          appliedByName: user.name ?? null,
          updatedById: user.id,
          updatedByName: user.name ?? null,
        },
      });
      if (res.count !== 1)
        throw new ConflictException('Phiếu đã được cập nhật, vui lòng tải lại');
      await tx.newProductPriceEvent.create({
        data: {
          ticketId: id,
          type: NPP_EVENT.APPLIED,
          fromStage: NPP_STAGE.DATA,
          toStage: NPP_STAGE.DONE,
          content: `Tạo sản phẩm ${productCode}`,
          data: applyResult as any,
          actorId: user.id,
          actorName: user.name ?? null,
        },
      });
    });

    // Giá vốn/giá bán đổi sau lúc tạo → đồng bộ lại sang Lark Base sản phẩm.
    this.larkProductSync.enqueueSync(productId!);
    this.service.audit(
      ticket,
      user,
      'new_product_price.apply',
      `Áp dụng tạo sản phẩm ${productCode} từ phiếu ${ticket.code}`,
    );
    // Tin cho người theo dõi giá Shopee: giá vốn từng nhóm, giá lẻ HCM, giá Shopee (luôn có dòng).
    const priceOf = (key: string) =>
      preview.plan.prices.find((p) => p.key === key);
    const sgRetail = priceOf('SG_RETAIL');
    const shopee = priceOf('SHOPEE');
    this.notify.sendProductCreated(id, { actorId: user.id }, [
      ...preview.plan.costs
        .filter((c) => c.cost !== null && c.branches.length)
        .map((c) => ({ targetName: c.label, before: null, after: c.cost })),
      ...(sgRetail
        ? [
            {
              targetName: sgRetail.priceBookName,
              before: null,
              after: sgRetail.price,
            },
          ]
        : []),
      shopee
        ? {
            targetName: shopee.priceBookName,
            before: null,
            after: shopee.price,
          }
        : {
            targetName: 'Giá Shopee',
            before: null,
            after: null,
            unchanged: true,
          },
    ]);
    return this.service.findOne(id, user);
  }

  /** Giành phiếu để áp dụng (chống 2 người bấm cùng lúc; tự hết hạn sau CLAIM_TTL_MS). */
  private async claim(id: number, user: NppUser) {
    const now = new Date();
    const claim = await this.prisma.newProductPriceTicket.updateMany({
      where: {
        id,
        stage: NPP_STAGE.DATA,
        productId: null,
        OR: [
          { appliedById: null },
          { appliedAt: { lt: new Date(now.getTime() - CLAIM_TTL_MS) } },
        ],
      },
      data: {
        appliedById: user.id,
        appliedByName: user.name ?? null,
        appliedAt: now,
      },
    });
    if (claim.count !== 1) {
      throw new ConflictException(
        'Phiếu đang được áp dụng, vui lòng đợi rồi tải lại',
      );
    }
  }

  private async releaseClaim(id: number, user: NppUser) {
    await this.prisma.newProductPriceTicket.updateMany({
      where: { id, productId: null, appliedById: user.id },
      data: { appliedById: null, appliedByName: null, appliedAt: null },
    });
  }

  /**
   * Áp dụng phiếu vào sản phẩm ĐÃ CÓ: chỉ ghi các mục được tick trong `link.fields`.
   * Mã hàng, tồn kho và mọi trường phiếu không có đều giữ nguyên. Phiếu chỉ được gắn sản phẩm
   * ở transaction cuối, nên lỗi giữa chừng thì bấm lại được.
   */
  private async applyToExisting(
    ticket: NewProductPriceTicket,
    preview: ApplyPreview,
    user: NppUser,
    dto: NppApplyDto,
  ) {
    const { plan } = preview;
    const link = preview.link!;
    if (!dto.fields) {
      throw new BadRequestException(
        'Vui lòng xem bảng so sánh và chọn các mục cần cập nhật',
      );
    }
    const picked = link.fields.filter((f) => dto.fields!.includes(f.key));
    const on = new Set(picked.map((f) => f.key));
    const costs = plan.costs.filter((c) => on.has(`cost:${c.group}`));
    const prices = plan.prices.filter((x) => on.has(`price:${x.key}`));
    const productId = link.id;
    const before = (await this.loadLinked(link.code))!;
    const costBefore = new Map(
      before.inventories.map((x) => [x.branchId, toNum(x.cost)]),
    );
    const bookBefore = new Map(
      before.priceBookDetails.map((d) => [d.priceBookId, toNum(d.price)]),
    );

    await this.claim(ticket.id, user);
    const now = new Date();
    try {
      const info: UpdateProductDto = {};
      if (on.has('name')) info.name = ticket.productName.trim();
      if (on.has('description')) info.description = ticket.description!.trim();
      if (on.has('parentName')) info.parentName = ticket.parentName!;
      if (on.has('middleName')) info.middleName = ticket.middleName!;
      if (on.has('childName')) info.childName = ticket.childName!;
      if (on.has('tradeMarkId')) info.tradeMarkId = ticket.tradeMarkId!;
      if (on.has('unit')) info.unit = ticket.unit!;
      if (on.has('weight')) {
        info.weight = toNum(ticket.netWeightGram)!;
        info.weightUnit = 'g';
      }
      if (on.has('conversionValue'))
        info.conversionValue = plan.product.conversionValue!;
      if (on.has('isDirectSale')) info.isDirectSale = ticket.isDirectSale!;
      if (Object.keys(info).length) {
        // Không đổi tên thì giữ nguyên tên đầy đủ đang có
        if (!info.name && before.fullName) info.fullName = before.fullName;
        await this.products.update(productId, info, user.id);
      }

      if (on.has('factory') && plan.factory) {
        const fp = plan.factory;
        const existing = before.factory_products.find(
          (x) => x.factoryId === fp.id,
        );
        const values = {
          referencePrice: fp.referencePrice ?? undefined,
          currency: fp.currency,
          exchangeRate: fp.exchangeRate ?? undefined,
          ...(fp.moqValue !== null
            ? {
                moq: fp.moqValue,
                moqValue: fp.moqValue,
                moqUnit: 'CARTON' as const,
                moqBasis: 'QUANTITY' as const,
              }
            : {}),
          reason: `Áp dụng từ phiếu bảng giá SP mới ${ticket.code}`,
        };
        if (existing) {
          await this.factoryProducts.update(
            existing.id,
            values,
            user.id,
            user.name ?? null,
          );
        } else {
          const hasPrimary = before.factory_products.some(
            (x) => x.isActive && x.role !== 'backup',
          );
          await this.factoryProducts.create(
            {
              ...values,
              factoryId: fp.id,
              productId,
              role: hasPrimary ? 'backup' : 'primary',
              priority: 0,
            },
            user.id,
            user.name ?? null,
          );
        }
      }

      await this.prisma.$transaction(async (tx) => {
        for (const c of costs) {
          for (const b of c.branches) {
            await tx.inventory.upsert({
              where: { productId_branchId: { productId, branchId: b.id } },
              update: { cost: c.cost! },
              create: {
                productId,
                productCode: link.code,
                productName: info.name ?? link.name,
                branchId: b.id,
                branchName: b.name,
                cost: c.cost!,
              },
            });
          }
        }

        const data: Prisma.ProductUpdateInput = {};
        if (on.has('misa')) {
          data.misa_code = ticket.misaCode!;
          data.misa_name = plan.product.misaName ?? '';
          data.misa_unit = plan.product.misaUnit ?? '';
        }
        const base = prices.find((x) => x.priceBookId === null);
        if (base) data.basePrice = base.price;
        if (Object.keys(data).length)
          await tx.product.update({ where: { id: productId }, data });

        for (const x of prices) {
          if (!x.priceBookId) continue;
          await tx.priceBookDetail.upsert({
            where: {
              priceBookId_productId: { priceBookId: x.priceBookId, productId },
            },
            create: { priceBookId: x.priceBookId, productId, price: x.price },
            update: { price: x.price, isActive: true },
          });
        }

        // Ảnh / tài liệu: chỉ thêm cái chưa có, không xóa cái đang có.
        if (on.has('images')) {
          const have = new Set(before.images.map((x) => x.image));
          const add = asList(ticket.images).filter((x) => !have.has(x.url));
          const main = add.findIndex((x) => x.isPrimary);
          await tx.productImage.createMany({
            data: add.map((x, i) => ({
              productId,
              image: x.url,
              isPrimary: !have.size && i === Math.max(main, 0),
            })),
          });
        }
        if (on.has('documents')) {
          const have = new Set(before.documents.map((x) => x.url));
          await tx.productDocument.createMany({
            data: asList(ticket.documents)
              .filter((x) => !have.has(x.url))
              .map((x) => ({
                productId,
                url: x.url,
                originalName: x.originalName ?? null,
                mimetype: x.mimetype ?? null,
                size: x.size ?? null,
              })),
          });
        }

        const applyResult = {
          mode: 'link',
          product: { id: productId, code: link.code },
          fields: picked.map((f) => ({
            key: f.key,
            label: f.label,
            format: f.format,
            from: f.current,
            to: f.next,
          })),
          appliedAt: now,
        };
        const res = await tx.newProductPriceTicket.updateMany({
          where: { id: ticket.id, stage: NPP_STAGE.DATA, productId: null },
          data: {
            productId,
            productCode: link.code,
            stage: NPP_STAGE.DONE,
            status: computeStatus({ ...ticket, stage: NPP_STAGE.DONE } as any),
            stageEnteredAt: now,
            doneAt: now,
            applyResult: applyResult as any,
            appliedAt: now,
            appliedById: user.id,
            appliedByName: user.name ?? null,
            updatedById: user.id,
            updatedByName: user.name ?? null,
          },
        });
        if (res.count !== 1)
          throw new ConflictException(
            'Phiếu đã được cập nhật, vui lòng tải lại',
          );
        await tx.newProductPriceEvent.create({
          data: {
            ticketId: ticket.id,
            type: NPP_EVENT.APPLIED,
            fromStage: NPP_STAGE.DATA,
            toStage: NPP_STAGE.DONE,
            content: `Cập nhật sản phẩm đã có ${link.code}`,
            data: applyResult as any,
            actorId: user.id,
            actorName: user.name ?? null,
          },
        });
      });
    } catch (error) {
      await this.releaseClaim(ticket.id, user);
      throw error;
    }

    this.larkProductSync.enqueueSync(productId);
    this.service.audit(
      ticket,
      user,
      'new_product_price.apply',
      `Áp dụng phiếu ${ticket.code} vào sản phẩm đã có ${link.code}${picked.length ? `: ${picked.map((f) => f.label).join(', ')}` : ''}`,
    );

    // Tin cho người theo dõi giá Shopee: chỉ giá đã ghi, luôn kèm giá Shopee.
    const bookNow = (x: { priceBookId: number | null }) =>
      x.priceBookId === null
        ? toNum(before.basePrice)
        : (bookBefore.get(x.priceBookId) ?? null);
    const changes: PriceNoticeChange[] = costs.flatMap((c) =>
      c.branches
        .filter((b) => costBefore.get(b.id) !== c.cost)
        .map((b) => ({
          targetName: `Giá vốn ${b.name}`,
          before: costBefore.get(b.id) ?? null,
          after: c.cost,
        })),
    );
    const sgRetail = prices.find((x) => x.key === 'SG_RETAIL');
    if (sgRetail)
      changes.push({
        targetName: sgRetail.priceBookName,
        before: bookNow(sgRetail),
        after: sgRetail.price,
      });
    const shopee = prices.find((x) => x.key === 'SHOPEE');
    if (shopee) {
      changes.push({
        targetName: shopee.priceBookName,
        before: bookNow(shopee),
        after: shopee.price,
      });
    } else {
      const target = (await this.nppConfig.get()).priceTargets.SHOPEE;
      const current =
        typeof target === 'number' ? (bookBefore.get(target) ?? null) : null;
      changes.push({
        targetName: 'Giá Shopee',
        before: current,
        after: current,
        unchanged: true,
      });
    }
    this.notify.sendProductCreated(
      ticket.id,
      { actorId: user.id, updatedFields: picked.map((f) => f.label) },
      changes,
    );
    return this.service.findOne(ticket.id, user);
  }
}
