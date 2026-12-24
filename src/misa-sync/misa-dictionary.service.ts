import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { MisaAuthService } from './misa-auth.service';
import {
  MisaGetDictionaryRequestDto,
  MisaGetDictionaryResponseDto,
  MisaInventoryItemDto,
  MisaStockDto,
  MisaAccountObjectDto,
  MisaOrganizationUnitDto,
  MisaUnitDto,
} from './dto';
import {
  getMisaCompany,
  isMisaCompanyConfigured,
  listMisaCompanies,
  MISA_1,
  MISA_2,
  type MisaCompanyId,
} from './misa-company';
import { MISA_PACKAGING_PRODUCT_CODES } from './misa-vat.util';

export interface MisaDictionaryCounts {
  inventoryItems: number;
  stocks: number;
  accountObjects: number;
  organizationUnits: number;
}

export interface MisaDictionarySyncResult extends MisaDictionaryCounts {
  /** Kết quả từng công ty; `error` có giá trị = công ty đó đồng bộ lỗi. */
  companies: ({
    id: MisaCompanyId;
    name: string;
    error: string | null;
  } & MisaDictionaryCounts)[];
}

@Injectable()
export class MisaDictionaryService {
  private readonly logger = new Logger(MisaDictionaryService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
    private readonly prisma: PrismaService,
    private readonly misaAuthService: MisaAuthService,
  ) {}

  /**
   * Truncate string để không vượt quá maxLength
   */
  private truncateString(
    value: string | null | undefined,
    maxLength: number,
  ): string | null {
    if (!value) return null;
    return value.length > maxLength ? value.substring(0, maxLength) : value;
  }

  /**
   * Sync tất cả danh mục của mọi công ty Misa đã cấu hình vào cache. Lần lượt từng công ty,
   * một công ty lỗi không làm dừng công ty kia. Mọi công ty đều lỗi thì ném lỗi.
   */
  async syncAllDictionaries(): Promise<MisaDictionarySyncResult> {
    const total: MisaDictionarySyncResult = {
      inventoryItems: 0,
      stocks: 0,
      accountObjects: 0,
      organizationUnits: 0,
      companies: [],
    };
    for (const { id, name } of listMisaCompanies(this.configService)) {
      let counts: MisaDictionaryCounts = {
        inventoryItems: 0,
        stocks: 0,
        accountObjects: 0,
        organizationUnits: 0,
      };
      let error: string | null = null;
      try {
        counts = await this.syncCompanyDictionaries(id);
      } catch (e: any) {
        error = e?.message || 'Lỗi không xác định';
        this.logger.error(`❌ Đồng bộ danh mục ${name} lỗi: ${error}`);
      }
      total.inventoryItems += counts.inventoryItems;
      total.stocks += counts.stocks;
      total.accountObjects += counts.accountObjects;
      total.organizationUnits += counts.organizationUnits;
      total.companies.push({ id, name, error, ...counts });
    }
    if (total.companies.every((c) => c.error)) {
      throw new Error(
        total.companies.map((c) => `${c.name}: ${c.error}`).join('; '),
      );
    }
    return total;
  }

  private async syncCompanyDictionaries(
    company: MisaCompanyId,
  ): Promise<MisaDictionaryCounts> {
    this.logger.log(
      `🔄 Starting full Misa dictionary sync (Misa ${company})...`,
    );

    const startedAt = new Date();
    const syncLog = await this.prisma.misaSyncLog.create({
      data: {
        syncType:
          company === MISA_1 ? 'FULL_DICTIONARY' : 'FULL_DICTIONARY_MISA2',
        dataType: 0,
        status: 'RUNNING',
        startedAt,
      },
    });

    try {
      const [inventoryItems, stocks, accountObjects, organizationUnits] =
        await Promise.all([
          this.syncInventoryItems(company),
          this.syncStocks(company),
          this.syncAccountObjects(company),
          // Cơ cấu tổ chức chưa có chỗ nào dùng, chỉ giữ của Misa 1.
          company === MISA_1 ? this.syncOrganizationUnits() : 0,
        ]);

      const result = {
        inventoryItems,
        stocks,
        accountObjects,
        organizationUnits,
      };

      await this.prisma.misaSyncLog.update({
        where: { id: syncLog.id },
        data: {
          status: 'COMPLETED',
          totalRecords:
            inventoryItems + stocks + accountObjects + organizationUnits,
          successCount:
            inventoryItems + stocks + accountObjects + organizationUnits,
          completedAt: new Date(),
        },
      });

      this.logger.log(
        `✅ Full dictionary sync completed: ${JSON.stringify(result)}`,
      );
      return result;
    } catch (error) {
      await this.prisma.misaSyncLog.update({
        where: { id: syncLog.id },
        data: {
          status: 'FAILED',
          errorMessage: error.message,
          completedAt: new Date(),
        },
      });
      throw error;
    }
  }

  /**
   * Sync Inventory Items (data_type = 2)
   */
  async syncInventoryItems(company: MisaCompanyId = MISA_1): Promise<number> {
    this.logger.log('📦 Syncing inventory items...');
    let totalSynced = 0;
    let missingUnitCount = 0;
    let loggedItemKeys = false;
    let skip = 0;
    const take = 1000;

    // Danh mục vật tư (data_type = 2) có thể không trả unit_name → tra theo unit_id.
    const unitNameMap = await this.fetchUnitNameMap(company);

    while (true) {
      const items = await this.fetchDictionary<MisaInventoryItemDto>(
        2,
        skip,
        take,
        company,
      );

      if (!items || items.length === 0) {
        break;
      }

      if (!loggedItemKeys) {
        // Chỉ log tên trường (không log giá trị) để biết Misa đang trả những gì.
        this.logger.log(
          `ℹ️ Misa inventory item fields: ${Object.keys(items[0] ?? {}).join(',')}`,
        );
        loggedItemKeys = true;
      }

      for (const item of items) {
        if (!item.inventory_item_id || !item.inventory_item_code) {
          this.logger.warn(
            `⚠️ Skipping inventory item with missing id or code`,
          );
          continue;
        }

        try {
          const inventoryItemCode =
            this.truncateString(item.inventory_item_code, 100) || '';
          const inventoryItemName =
            this.truncateString(item.inventory_item_name, 255) || '';
          const unitId = item.unit_id || null;
          const unitName = this.truncateString(
            item.unit_name?.trim() ||
              (unitId ? unitNameMap.get(unitId.toLowerCase()) : undefined),
            100,
          );
          const inventoryAccount = this.truncateString(
            item.inventory_account,
            20,
          );
          const cogsAccount = this.truncateString(item.cogs_account, 20);
          const saleAccount = this.truncateString(item.sale_account, 20);
          const discountAccount = this.truncateString(
            item.discount_account,
            20,
          );

          await this.prisma.misaInventoryItem.upsert({
            where: {
              misaCompany_inventoryItemId: {
                misaCompany: company,
                inventoryItemId: item.inventory_item_id,
              },
            },
            update: {
              inventoryItemCode,
              inventoryItemName,
              inventoryItemType: item.inventory_item_type || 0,
              // Chỉ ghi khi có giá trị: response thiếu trường không được xóa ĐVT đã lưu.
              ...(unitId ? { unitId } : {}),
              ...(unitName ? { unitName } : {}),
              defaultStockId: item.default_stock_id || null,
              branchId: item.branch_id || null,
              unitPrice: item.unit_price ? Number(item.unit_price) : null,
              salePrice1: item.sale_price1 ? Number(item.sale_price1) : null,
              inactive: item.inactive || false,
              inventoryAccount,
              cogsAccount,
              saleAccount,
              discountAccount,
            },
            create: {
              misaCompany: company,
              inventoryItemId: item.inventory_item_id,
              inventoryItemCode,
              inventoryItemName,
              inventoryItemType: item.inventory_item_type || 0,
              unitId,
              unitName,
              defaultStockId: item.default_stock_id || null,
              branchId: item.branch_id || null,
              unitPrice: item.unit_price ? Number(item.unit_price) : null,
              salePrice1: item.sale_price1 ? Number(item.sale_price1) : null,
              inactive: item.inactive || false,
              inventoryAccount,
              cogsAccount,
              saleAccount,
              discountAccount,
            },
          });
          totalSynced++;
          if (!unitName) {
            missingUnitCount++;
          }
        } catch (error) {
          this.logger.warn(
            `⚠️ Failed to sync inventory item ${item.inventory_item_code}: ${error.message}`,
          );
        }
      }

      if (items.length < take) {
        break;
      }
      skip += take;
    }

    if (missingUnitCount > 0) {
      this.logger.warn(
        `⚠️ ${missingUnitCount} inventory items without unit name (unit_id missing or not in Misa unit dictionary)`,
      );
    }
    this.logger.log(`✅ Synced ${totalSynced} inventory items`);
    return totalSynced;
  }

  /**
   * Tải danh mục Đơn vị tính (data_type = 4) thành map unit_id → unit_name.
   * Lỗi chỉ cảnh báo và trả map (có thể rỗng) để không làm hỏng lượt sync vật tư.
   */
  private async fetchUnitNameMap(
    company: MisaCompanyId,
  ): Promise<Map<string, string>> {
    const unitNameMap = new Map<string, string>();
    let skip = 0;
    const take = 1000;

    try {
      while (true) {
        const units = await this.fetchDictionary<MisaUnitDto>(
          4,
          skip,
          take,
          company,
        );

        if (!units || units.length === 0) {
          break;
        }

        for (const unit of units) {
          const unitName = unit.unit_name?.trim();
          if (unit.unit_id && unitName) {
            unitNameMap.set(unit.unit_id.toLowerCase(), unitName);
          }
        }

        if (units.length < take) {
          break;
        }
        skip += take;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `⚠️ Failed to load Misa units (data_type=4): ${message}`,
      );
    }

    this.logger.log(`📏 Loaded ${unitNameMap.size} Misa units`);
    return unitNameMap;
  }

  /**
   * Sync Stocks (data_type = 3)
   */
  async syncStocks(company: MisaCompanyId = MISA_1): Promise<number> {
    this.logger.log('🏪 Syncing stocks...');
    let totalSynced = 0;
    let skip = 0;
    const take = 1000;

    while (true) {
      const items = await this.fetchDictionary<MisaStockDto>(
        3,
        skip,
        take,
        company,
      );

      if (!items || items.length === 0) {
        break;
      }

      for (const item of items) {
        if (!item.stock_id || !item.stock_code) {
          this.logger.warn(`⚠️ Skipping stock with missing id or code`);
          continue;
        }

        try {
          const stockCode = this.truncateString(item.stock_code, 50) || '';
          const stockName = this.truncateString(item.stock_name, 255) || '';
          const inventoryAccount = this.truncateString(
            item.inventory_account,
            20,
          );

          await this.prisma.misaStock.upsert({
            where: {
              misaCompany_stockId: {
                misaCompany: company,
                stockId: item.stock_id,
              },
            },
            update: {
              stockCode,
              stockName,
              branchId: item.branch_id || null,
              inactive: item.inactive || false,
              inventoryAccount,
            },
            create: {
              misaCompany: company,
              stockId: item.stock_id,
              stockCode,
              stockName,
              branchId: item.branch_id || null,
              inactive: item.inactive || false,
              inventoryAccount,
            },
          });
          totalSynced++;
        } catch (error) {
          this.logger.warn(
            `⚠️ Failed to sync stock ${item.stock_code}: ${error.message}`,
          );
        }
      }

      if (items.length < take) {
        break;
      }
      skip += take;
    }

    this.logger.log(`✅ Synced ${totalSynced} stocks`);
    return totalSynced;
  }

  /**
   * Sync Tài khoản ngân hàng (data_type = 8) — dùng cho Sổ quỹ Misa (Thu tiền gửi)
   */
  async syncBankAccounts(): Promise<number> {
    let totalSynced = 0;
    let skip = 0;
    const take = 1000;
    while (true) {
      const items = await this.fetchDictionary<{
        bank_account_id?: string;
        bank_account_number?: string;
        bank_name?: string;
        bank_branch_name?: string;
        account_holder?: string;
        inactive?: boolean;
      }>(8, skip, take);
      if (!items || items.length === 0) break;
      for (const item of items) {
        if (!item.bank_account_id || !item.bank_account_number) continue;
        const data = {
          bankAccountNumber:
            this.truncateString(item.bank_account_number.trim(), 50) || '',
          bankName: this.truncateString(item.bank_name, 255),
          bankBranchName: this.truncateString(item.bank_branch_name, 255),
          accountHolder: this.truncateString(item.account_holder, 255),
          inactive: item.inactive || false,
        };
        await this.prisma.misaBankAccount.upsert({
          where: { bankAccountId: item.bank_account_id },
          update: data,
          create: { bankAccountId: item.bank_account_id, ...data },
        });
        totalSynced++;
      }
      if (items.length < take) break;
      skip += take;
    }
    this.logger.log(`✅ Synced ${totalSynced} bank accounts`);
    return totalSynced;
  }

  /**
   * Sync Account Objects (data_type = 1)
   */
  async syncAccountObjects(company: MisaCompanyId = MISA_1): Promise<number> {
    this.logger.log('👥 Syncing account objects...');
    let totalSynced = 0;
    let skip = 0;
    const take = 1000;

    while (true) {
      const items = await this.fetchDictionary<MisaAccountObjectDto>(
        1,
        skip,
        take,
        company,
      );

      if (!items || items.length === 0) {
        break;
      }

      for (const item of items) {
        if (!item.account_object_id || !item.account_object_code) {
          this.logger.warn(
            `⚠️ Skipping account object with missing id or code`,
          );
          continue;
        }

        try {
          const accountObjectCode =
            this.truncateString(item.account_object_code, 50) || '';
          const accountObjectName =
            this.truncateString(item.account_object_name, 255) || '';
          const address = this.truncateString(item.address, 500);
          const companyTaxCode = this.truncateString(item.company_tax_code, 50);
          const payAccount = this.truncateString(item.pay_account, 20);
          const receiveAccount = this.truncateString(item.receive_account, 20);

          await this.prisma.misaAccountObject.upsert({
            where: {
              misaCompany_accountObjectId: {
                misaCompany: company,
                accountObjectId: item.account_object_id,
              },
            },
            update: {
              accountObjectCode,
              accountObjectName,
              accountObjectType: item.account_object_type || 0,
              address,
              companyTaxCode,
              branchId: item.branch_id || null,
              isCustomer: item.is_customer || false,
              isVendor: item.is_vendor || false,
              isEmployee: item.is_employee || false,
              inactive: item.inactive || false,
              payAccount,
              receiveAccount,
            },
            create: {
              misaCompany: company,
              accountObjectId: item.account_object_id,
              accountObjectCode,
              accountObjectName,
              accountObjectType: item.account_object_type || 0,
              address,
              companyTaxCode,
              branchId: item.branch_id || null,
              isCustomer: item.is_customer || false,
              isVendor: item.is_vendor || false,
              isEmployee: item.is_employee || false,
              inactive: item.inactive || false,
              payAccount,
              receiveAccount,
            },
          });
          totalSynced++;
        } catch (error) {
          this.logger.warn(
            `⚠️ Failed to sync account object ${item.account_object_code}: ${error.message}`,
          );
        }
      }

      if (items.length < take) {
        break;
      }
      skip += take;
    }

    this.logger.log(`✅ Synced ${totalSynced} account objects`);
    return totalSynced;
  }

  /**
   * Sync Organization Units (data_type = 6)
   */
  async syncOrganizationUnits(): Promise<number> {
    this.logger.log('🏢 Syncing organization units...');
    let totalSynced = 0;
    let skip = 0;
    const take = 1000;

    while (true) {
      const items = await this.fetchDictionary<MisaOrganizationUnitDto>(
        6,
        skip,
        take,
      );

      if (!items || items.length === 0) {
        break;
      }

      for (const item of items) {
        if (!item.organization_unit_id || !item.organization_unit_code) {
          this.logger.warn(
            `⚠️ Skipping organization unit with missing id or code`,
          );
          continue;
        }

        try {
          const organizationUnitCode =
            this.truncateString(item.organization_unit_code, 50) || '';
          const organizationUnitName =
            this.truncateString(item.organization_unit_name, 255) || '';

          await this.prisma.misaOrganizationUnit.upsert({
            where: { organizationUnitId: item.organization_unit_id },
            update: {
              organizationUnitCode,
              organizationUnitName,
              organizationUnitTypeId: item.organization_unit_type_id || 1,
              parentId: item.parent_id || null,
              branchId: item.branch_id || null,
            },
            create: {
              organizationUnitId: item.organization_unit_id,
              organizationUnitCode,
              organizationUnitName,
              organizationUnitTypeId: item.organization_unit_type_id || 1,
              parentId: item.parent_id || null,
              branchId: item.branch_id || null,
            },
          });
          totalSynced++;
        } catch (error) {
          this.logger.warn(
            `⚠️ Failed to sync organization unit ${item.organization_unit_code}: ${error.message}`,
          );
        }
      }

      if (items.length < take) {
        break;
      }
      skip += take;
    }

    this.logger.log(`✅ Synced ${totalSynced} organization units`);
    return totalSynced;
  }

  /**
   * Gọi API get_dictionary từ Misa
   */
  private async fetchDictionary<T>(
    dataType: number,
    skip: number,
    take: number,
    company: MisaCompanyId = MISA_1,
  ): Promise<T[]> {
    const baseUrl =
      this.configService.get<string>('MISA_BASE_URL')?.replace(/\/+$/, '') ||
      'https://developer.misa.vn/apis';
    const { clientId } = getMisaCompany(this.configService, company);
    const accessToken = await this.misaAuthService.getAccessToken(company);

    if (!clientId) {
      throw new Error('Missing Misa configuration: MISA_CLIENT_ID');
    }

    const url = `${baseUrl}/amiskt/v1/get_dictionary`;

    const requestBody: MisaGetDictionaryRequestDto = {
      data_type: dataType,
      skip,
      take,
    };

    try {
      const response = await firstValueFrom(
        this.httpService.post<MisaGetDictionaryResponseDto<T>>(
          url,
          requestBody,
          {
            headers: {
              'Content-Type': 'application/json',
              ClientID: clientId,
              'X-MISA-AccessToken': accessToken,
            },
          },
        ),
      );

      const data = response.data;

      if (!data.Success) {
        throw new Error(
          `Misa get_dictionary failed: ${data.ErrorCode || 'UnknownError'} - ${data.ErrorMessage || 'Unknown error'}`,
        );
      }

      if (!data.Data) {
        this.logger.warn(`⚠️ No data returned for data_type=${dataType}`);
        return [];
      }

      const rawData = data.Data;
      this.logger.debug(
        `Misa get_dictionary response data_type=${dataType} ` +
          `dataKind=${Array.isArray(rawData) ? 'array' : typeof rawData} ` +
          `keys=${
            rawData && typeof rawData === 'object' && !Array.isArray(rawData)
              ? Object.keys(rawData).join(',')
              : ''
          }`,
      );
      const items = this.parseDictionaryData<T>(rawData, dataType);

      if (items.length > 0) {
        this.logger.log(
          `📥 Fetched ${items.length} items for data_type=${dataType} (skip=${skip})`,
        );
      }

      return items;
    } catch (error) {
      this.logger.error(
        `❌ Failed to fetch dictionary (type=${dataType}): ${error.message}`,
      );
      throw error;
    }
  }

  private parseDictionaryData<T>(rawData: unknown, dataType: number): T[] {
    if (Array.isArray(rawData)) {
      return rawData as T[];
    }

    if (typeof rawData === 'string') {
      try {
        return this.parseDictionaryData<T>(JSON.parse(rawData), dataType);
      } catch (error) {
        throw new Error(
          `Misa get_dictionary returned invalid JSON Data for data_type=${dataType}`,
        );
      }
    }

    if (rawData && typeof rawData === 'object') {
      const wrapper = rawData as Record<string, unknown>;
      const nestedKeys = ['data', 'Data', 'items', 'Items', 'result', 'Result'];

      for (const key of nestedKeys) {
        if (key in wrapper) {
          return this.parseDictionaryData<T>(wrapper[key], dataType);
        }
      }
    }

    throw new Error(
      `Misa get_dictionary returned invalid Data for data_type=${dataType}`,
    );
  }

  /**
   * Tìm inventory item theo misa_code từ cache
   */
  async findInventoryItemByCode(
    misaCode: string,
    company: MisaCompanyId,
  ): Promise<{
    inventoryItemId: string;
    inventoryItemCode: string;
    inventoryItemName: string;
    unitId: string | null;
    unitName: string | null;
    defaultStockId: string | null;
  } | null> {
    const item = await this.prisma.misaInventoryItem.findFirst({
      where: {
        misaCompany: company,
        inventoryItemCode: misaCode,
        inactive: false,
      },
      select: {
        inventoryItemId: true,
        inventoryItemCode: true,
        inventoryItemName: true,
        unitId: true,
        unitName: true,
        defaultStockId: true,
      },
    });

    return item;
  }

  /**
   * Tìm stock theo tên gần giống (fuzzy match) với branchName từ KiotViet
   */
  async findStockByNameFuzzy(branchName: string): Promise<{
    stockId: string;
    stockCode: string;
    stockName: string;
  } | null> {
    const normalizedBranchName = this.normalizeString(branchName);

    const stocks = await this.prisma.misaStock.findMany({
      where: { misaCompany: MISA_1, inactive: false },
      select: {
        stockId: true,
        stockCode: true,
        stockName: true,
      },
    });

    let bestMatch: (typeof stocks)[0] | null = null;
    let bestScore = 0;

    for (const stock of stocks) {
      const normalizedStockName = this.normalizeString(stock.stockName);
      const score = this.calculateSimilarity(
        normalizedBranchName,
        normalizedStockName,
      );

      if (score > bestScore && score >= 0.3) {
        bestScore = score;
        bestMatch = stock;
      }
    }

    if (bestMatch) {
      this.logger.log(
        `✅ Matched branch "${branchName}" to stock "${bestMatch.stockName}" (score: ${bestScore.toFixed(2)})`,
      );
    }

    return bestMatch;
  }

  /**
   * Lấy kho mặc định
   */
  async getDefaultStock(): Promise<{
    stockId: string;
    stockCode: string;
    stockName: string;
  } | null> {
    let stock = await this.prisma.misaStock.findFirst({
      where: { misaCompany: MISA_1, isDefault: true, inactive: false },
      select: {
        stockId: true,
        stockCode: true,
        stockName: true,
      },
    });

    if (!stock) {
      stock = await this.prisma.misaStock.findFirst({
        where: {
          misaCompany: MISA_1,
          stockName: { contains: 'Hà Nội', mode: 'insensitive' },
          inactive: false,
        },
        select: {
          stockId: true,
          stockCode: true,
          stockName: true,
        },
      });
    }

    if (!stock) {
      stock = await this.prisma.misaStock.findFirst({
        where: { misaCompany: MISA_1, inactive: false },
        select: {
          stockId: true,
          stockCode: true,
          stockName: true,
        },
      });
    }

    return stock;
  }

  /**
   * Tìm account object (khách hàng) theo tên gần giống
   */
  async findAccountObjectByNameFuzzy(
    customerName: string,
    company: MisaCompanyId,
  ): Promise<{
    accountObjectId: string;
    accountObjectCode: string;
    accountObjectName: string;
    address: string | null;
    companyTaxCode: string | null;
    receiveAccount: string | null;
  } | null> {
    const normalizedCustomerName = this.normalizeString(customerName);

    const accountObjects = await this.prisma.misaAccountObject.findMany({
      where: {
        misaCompany: company,
        isCustomer: true,
        inactive: false,
      },
      select: {
        accountObjectId: true,
        accountObjectCode: true,
        accountObjectName: true,
        address: true,
        companyTaxCode: true,
        receiveAccount: true,
      },
    });

    let bestMatch: (typeof accountObjects)[0] | null = null;
    let bestScore = 0;

    for (const ao of accountObjects) {
      const normalizedName = this.normalizeString(ao.accountObjectName);
      const score = this.calculateSimilarity(
        normalizedCustomerName,
        normalizedName,
      );

      if (score > bestScore && score >= 0.5) {
        bestScore = score;
        bestMatch = ao;
      }
    }

    if (bestMatch) {
      this.logger.log(
        `✅ Matched customer "${customerName}" to account object "${bestMatch.accountObjectName}" (score: ${bestScore.toFixed(2)})`,
      );
    }

    return bestMatch;
  }

  /**
   * Chuẩn hóa string để so sánh
   */
  private normalizeString(str: string): string {
    return str
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/[^a-z0-9\s]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Tính độ tương đồng giữa 2 string (Jaccard similarity)
   */
  private calculateSimilarity(str1: string, str2: string): number {
    const words1 = new Set(str1.split(' ').filter((w) => w.length > 0));
    const words2 = new Set(str2.split(' ').filter((w) => w.length > 0));

    const intersection = new Set([...words1].filter((w) => words2.has(w)));
    const union = new Set([...words1, ...words2]);

    if (union.size === 0) return 0;
    return intersection.size / union.size;
  }

  /**
   * Danh sách nhân viên phụ trách (Misa account object với isEmployee = true).
   * Dùng cho dropdown filter "Nhân viên phụ trách" ở trang hóa đơn VAT.
   */
  async findEmployees(): Promise<{ id: string; code: string; name: string }[]> {
    const employees = await this.prisma.misaAccountObject.findMany({
      where: { misaCompany: MISA_1, isEmployee: true, inactive: false },
      select: {
        accountObjectId: true,
        accountObjectCode: true,
        accountObjectName: true,
      },
      orderBy: { accountObjectName: 'asc' },
    });

    return employees.map((e) => ({
      id: e.accountObjectId,
      code: e.accountObjectCode,
      name: e.accountObjectName,
    }));
  }

  /**
   * Nhân viên theo mã trong danh mục của 1 công ty. Khách hàng trên POS lưu ID nhân viên của
   * Misa 1, nên đẩy vào công ty khác phải tra lại theo mã.
   */
  async findEmployeeByCode(
    code: string,
    company: MisaCompanyId,
  ): Promise<{ id: string; code: string; name: string } | null> {
    const employee = await this.prisma.misaAccountObject.findFirst({
      where: {
        misaCompany: company,
        accountObjectCode: code,
        isEmployee: true,
        inactive: false,
      },
      select: {
        accountObjectId: true,
        accountObjectCode: true,
        accountObjectName: true,
      },
    });
    return employee
      ? {
          id: employee.accountObjectId,
          code: employee.accountObjectCode,
          name: employee.accountObjectName,
        }
      : null;
  }

  /** Các Misa đã cấu hình, cho ô chọn Misa ở form sản phẩm và bộ lọc. */
  findCompanies(): { id: MisaCompanyId; name: string }[] {
    return listMisaCompanies(this.configService).map(({ id, name }) => ({
      id,
      name,
    }));
  }

  /**
   * Sản phẩm nào thuộc Misa 2, để màn hình bán hàng / chuyển hàng cảnh báo khi chọn lẫn.
   * Sản phẩm không có trong cả 2 danh sách = Misa 1. Chưa cấu hình Misa 2 → rỗng.
   */
  async findProductCompanies(): Promise<{
    misa2ProductIds: number[];
    neutralProductIds: number[];
  }> {
    if (!isMisaCompanyConfigured(this.configService, MISA_2)) {
      return { misa2ProductIds: [], neutralProductIds: [] };
    }
    const products = await this.prisma.product.findMany({
      where: {
        OR: [
          { misa_company: MISA_2 },
          { code: { in: MISA_PACKAGING_PRODUCT_CODES } },
        ],
      },
      select: { id: true, code: true },
    });
    const isNeutral = (code: string) =>
      MISA_PACKAGING_PRODUCT_CODES.includes(code);
    return {
      misa2ProductIds: products
        .filter((p) => !isNeutral(p.code))
        .map((p) => p.id),
      neutralProductIds: products
        .filter((p) => isNeutral(p.code))
        .map((p) => p.id),
    };
  }

  /**
   * Tìm kiếm vật tư hàng hóa Misa (để liên kết với sản phẩm trên UI).
   * Lọc theo mã/tên gần giống, chỉ lấy item đang hoạt động.
   */
  async findInventoryItems(
    search?: string,
    limit = 50,
    company: MisaCompanyId = MISA_1,
  ): Promise<
    { id: string; code: string; name: string; unitName: string | null }[]
  > {
    const keyword = search?.trim();

    const items = await this.prisma.misaInventoryItem.findMany({
      where: {
        misaCompany: company,
        inactive: false,
        ...(keyword
          ? {
              OR: [
                {
                  inventoryItemCode: { contains: keyword, mode: 'insensitive' },
                },
                {
                  inventoryItemName: { contains: keyword, mode: 'insensitive' },
                },
              ],
            }
          : {}),
      },
      select: {
        inventoryItemId: true,
        inventoryItemCode: true,
        inventoryItemName: true,
        unitName: true,
      },
      orderBy: { inventoryItemCode: 'asc' },
      take: Math.min(Math.max(limit, 1), 100),
    });

    return items.map((i) => ({
      id: i.inventoryItemId,
      code: i.inventoryItemCode,
      name: i.inventoryItemName,
      unitName: i.unitName,
    }));
  }
}
