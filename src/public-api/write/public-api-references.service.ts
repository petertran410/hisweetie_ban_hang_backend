import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CustomersService } from '../../customers/customers.service';
import { roundMoney } from '../../common/money.util';
import { PrismaService } from '../../prisma/prisma.service';
import { PublicApiClientContext } from '../core/public-api-context';
import {
  PublicApiException,
  badRequest,
  branchForbidden,
  businessRule,
} from '../core/public-api-errors';
import { PublicApiReadService } from '../read/public-api-read.service';
import { HttpStatus } from '@nestjs/common';
import { PublicSaleCustomerDto, PublicSaleLineDto } from './dto/public-sale.dto';

export interface ResolvedLine {
  productId: number;
  productCode: string;
  productName: string;
  quantity: number;
  price: number;
  discount: number;
  discountRatio: number;
  totalPrice: number;
  lineVatRate?: number;
  note?: string;
}

/** Chuẩn hóa SĐT Việt Nam về dạng 0xxxxxxxxx (bỏ ký tự lạ, +84/84 → 0). */
export function normalizeVnPhone(raw: string): string {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.startsWith('84') && digits.length >= 11) digits = `0${digits.slice(2)}`;
  return digits;
}

/** Thành tiền dòng hàng đúng công thức POS (OrdersService / màn bán hàng). */
export function lineTotal(line: {
  price: number;
  quantity: number;
  discount: number;
  discountRatio: number;
}) {
  return roundMoney(
    (line.price - line.discount) * line.quantity -
      (line.price * line.quantity * line.discountRatio) / 100,
  );
}

export const isUniqueViolation = (error: unknown, field?: string) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === 'P2002' &&
  (!field || JSON.stringify(error.meta?.target ?? '').includes(field));

/**
 * Đổi tham chiếu đối tác gửi (id hoặc mã, SĐT) sang id nội bộ POS và kiểm tra
 * phạm vi chi nhánh của client.
 */
@Injectable()
export class PublicApiReferenceService {
  private readonly logger = new Logger(PublicApiReferenceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly read: PublicApiReadService,
    private readonly customers: CustomersService,
  ) {}

  async resolveBranch(
    input: { branchId?: number; branchCode?: string },
    client: PublicApiClientContext,
  ): Promise<number> {
    let branchId = input.branchId;
    if (!branchId && input.branchCode) {
      const branch = await this.prisma.branch.findFirst({
        where: { code: input.branchCode },
        select: { id: true },
      });
      if (!branch) {
        throw businessRule(`Không tìm thấy chi nhánh ${input.branchCode}`, {
          field: 'branchCode',
        });
      }
      branchId = branch.id;
    }
    if (!branchId) {
      if (client.allowedBranchIds.length === 1) return client.allowedBranchIds[0];
      throw badRequest('Cần branchId hoặc branchCode', { field: 'branchId' });
    }
    if (
      client.allowedBranchIds.length &&
      !client.allowedBranchIds.includes(branchId)
    ) {
      throw branchForbidden(branchId);
    }
    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
      select: { id: true, isActive: true },
    });
    if (!branch || !branch.isActive) {
      throw businessRule(`Chi nhánh ${branchId} không tồn tại hoặc đã ngừng`, {
        field: 'branchId',
      });
    }
    return branchId;
  }

  /** Khách theo id → mã → `customer` (tìm theo SĐT / tạo mới). */
  async resolveCustomer(
    input: {
      customerId?: number;
      customerCode?: string;
      customer?: PublicSaleCustomerDto;
    },
    context: { branchId: number; client: PublicApiClientContext },
  ): Promise<number | undefined> {
    if (input.customerId) {
      const found = await this.prisma.customer.findUnique({
        where: { id: input.customerId },
        select: { id: true, isActive: true, code: true },
      });
      if (!found) {
        throw businessRule(`Không tìm thấy khách hàng ${input.customerId}`, {
          field: 'customerId',
        });
      }
      this.assertActiveCustomer(found);
      return found.id;
    }
    if (input.customerCode) {
      const found = await this.prisma.customer.findFirst({
        where: { code: input.customerCode },
        select: { id: true, isActive: true, code: true },
      });
      if (!found) {
        throw businessRule(`Không tìm thấy khách hàng ${input.customerCode}`, {
          field: 'customerCode',
        });
      }
      this.assertActiveCustomer(found);
      return found.id;
    }
    if (input.customer) {
      return this.findOrCreateByPhone(input.customer, context);
    }
    return undefined;
  }

  private assertActiveCustomer(customer: { isActive: boolean; code: string | null }) {
    if (!customer.isActive) {
      throw new PublicApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'customer_inactive',
        `Khách hàng ${customer.code} đã ngừng hoạt động`,
        { codes: [customer.code] },
      );
    }
  }

  /**
   * Tìm khách theo SĐT đã chuẩn hóa (cả `contactNumber` lẫn `phone`).
   * 1 khách đang hoạt động → dùng; nhiều → ưu tiên tài khoản chính (mã không
   * có hậu tố `.n`); vẫn nhiều → `customer_ambiguous`. Chỉ có khách đã ngừng →
   * `customer_inactive` (POS không cho tạo khách trùng SĐT). Không có → tạo mới.
   */
  async findOrCreateByPhone(
    input: PublicSaleCustomerDto,
    context: { branchId: number; client: PublicApiClientContext },
  ): Promise<number> {
    const phone = normalizeVnPhone(input.phone);
    if (phone.length < 9 || phone.length > 11) {
      throw badRequest('Số điện thoại khách không hợp lệ', {
        field: 'customer.phone',
      });
    }

    const found = await this.findByPhone(phone);
    if (found) return found;

    try {
      const created = await this.createCustomerWithRetry({
        name: input.name.trim(),
        contactNumber: phone,
        email: input.email,
        branchId: context.branchId,
        addresses: input.address ? [{ ...input.address, isDefault: true }] : [],
      } as any, context.client.actingUserId);
      return created.id;
    } catch (error) {
      // Request song song cùng SĐT: bên kia vừa tạo xong → dùng lại khách đó.
      if (error instanceof ConflictException) {
        const again = await this.findByPhone(phone);
        if (again) return again;
      }
      throw error;
    }
  }

  private async findByPhone(phone: string): Promise<number | null> {
    const variants = [phone, phone.startsWith('0') ? `84${phone.slice(1)}` : phone];
    const rows = await this.prisma.$queryRaw<
      { id: number; code: string | null; isActive: boolean }[]
    >`
      SELECT id, code, "isActive"
      FROM customers
      WHERE regexp_replace(coalesce("contactNumber", ''), '[^0-9]', '', 'g') IN (${Prisma.join(variants)})
         OR regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') IN (${Prisma.join(variants)})
      ORDER BY id
      LIMIT 20
    `;
    if (!rows.length) return null;
    const active = rows.filter((row) => row.isActive);
    if (!active.length) {
      throw new PublicApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'customer_inactive',
        'Số điện thoại thuộc khách hàng đã ngừng hoạt động',
        { codes: rows.map((row) => row.code) },
      );
    }
    if (active.length === 1) return active[0].id;
    const mains = active.filter((row) => !String(row.code ?? '').includes('.'));
    if (mains.length === 1) return mains[0].id;
    throw new PublicApiException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'customer_ambiguous',
      'Nhiều khách hàng cùng số điện thoại, gửi customerCode để chọn',
      { codes: active.map((row) => row.code) },
    );
  }

  /**
   * Mã KH tự sinh bằng `count + 1` (không khóa) → 2 lệnh tạo song song có thể
   * trùng mã. Giao dịch đã rollback nên thử lại là an toàn.
   */
  async createCustomerWithRetry(dto: any, userId: number) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.customers.create(dto, userId);
      } catch (error) {
        if (!dto.code && isUniqueViolation(error, 'code') && attempt < 3) {
          this.logger.warn(`Trùng mã khách hàng tự sinh, thử lại lần ${attempt + 1}`);
          continue;
        }
        throw error;
      }
    }
  }

  /** Tra sản phẩm, điền giá theo bảng giá khi bỏ trống, tính thành tiền. */
  async resolveLines(
    items: PublicSaleLineDto[],
    context: {
      branchId: number;
      customerId?: number;
      priceBookId?: number;
      client: PublicApiClientContext;
    },
  ): Promise<ResolvedLine[]> {
    const ids = new Set<number>();
    const codes = new Set<string>();
    items.forEach((item, index) => {
      if (item.productId) ids.add(item.productId);
      else if (item.productCode) codes.add(item.productCode);
      else {
        throw badRequest(`Dòng ${index + 1}: cần productId hoặc productCode`, {
          field: `items[${index}]`,
        });
      }
    });

    const products = await this.prisma.product.findMany({
      where: {
        OR: [
          ...(ids.size ? [{ id: { in: [...ids] } }] : []),
          ...(codes.size ? [{ code: { in: [...codes] } }] : []),
        ],
      },
      select: { id: true, code: true, name: true, basePrice: true, isActive: true },
    });
    const byId = new Map(products.map((product) => [product.id, product]));
    const byCode = new Map(products.map((product) => [product.code, product]));

    const missing: string[] = [];
    const inactive: string[] = [];
    const resolved = items.map((item) => {
      const product = item.productId
        ? byId.get(item.productId)
        : byCode.get(item.productCode!);
      if (!product) missing.push(String(item.productId ?? item.productCode));
      else if (!product.isActive) inactive.push(product.code);
      return { item, product };
    });
    if (missing.length) {
      throw new PublicApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'product_not_found',
        `Không tìm thấy sản phẩm: ${missing.join(', ')}`,
        { products: missing },
      );
    }
    if (inactive.length) {
      throw new PublicApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'product_inactive',
        `Sản phẩm đã ngừng kinh doanh: ${inactive.join(', ')}`,
        { products: inactive },
      );
    }

    const needPrice = resolved
      .filter(({ item }) => item.price === undefined)
      .map(({ product }) => product!.id);
    const priceMap = await this.read.resolvePriceMap([...new Set(needPrice)], {
      branchId: context.branchId,
      customerId: context.customerId,
      priceBookId: context.priceBookId,
      userId: context.client.actingUserId,
    });

    return resolved.map(({ item, product }) => {
      const price =
        item.price ??
        priceMap.get(product!.id)?.price ??
        Number(product!.basePrice);
      const line = {
        price,
        quantity: item.quantity,
        discount: item.discount ?? 0,
        discountRatio: item.discountRatio ?? 0,
      };
      if (line.discount > price) {
        throw businessRule(`Giảm giá dòng ${product!.code} lớn hơn đơn giá`, {
          productCode: product!.code,
        });
      }
      return {
        productId: product!.id,
        productCode: product!.code,
        productName: product!.name,
        ...line,
        totalPrice: lineTotal(line),
        lineVatRate: item.lineVatRate,
        note: item.note,
      };
    });
  }

  /** Chuyển khoản phải có tài khoản ngân hàng tồn tại. */
  async assertPaymentAccounts(
    payments: { method: string; accountId?: number }[] | undefined,
  ) {
    const ids = new Set<number>();
    for (const [index, payment] of (payments ?? []).entries()) {
      if (payment.method === 'transfer') {
        if (!payment.accountId) {
          throw badRequest('Chuyển khoản cần accountId (GET /bank-accounts)', {
            field: `payments[${index}].accountId`,
          });
        }
        ids.add(payment.accountId);
      }
    }
    if (!ids.size) return;
    const found = await this.prisma.bankAccount.count({
      where: { id: { in: [...ids] } },
    });
    if (found !== ids.size) {
      throw businessRule('Tài khoản ngân hàng không tồn tại', {
        accountIds: [...ids],
      });
    }
  }
}
