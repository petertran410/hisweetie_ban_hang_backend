import { of } from 'rxjs';
import { MisaDictionaryService } from './misa-dictionary.service';

describe('MisaDictionaryService OpenAPI dictionary flow', () => {
  it('syncs stock data returned as an array and preserves isDefault', async () => {
    const post = jest.fn().mockReturnValue(
      of({
        data: {
          Success: true,
          Data: [
            {
              dictionary_type: 3,
              stock_id: 'stock-1',
              stock_code: 'KHO1',
              stock_name: 'Kho 1',
              branch_id: 'misa-branch-1',
              inactive: false,
              inventory_account: '1561',
            },
          ],
        },
      }),
    );
    const upsert = jest.fn().mockResolvedValue({});
    const config = {
      get: jest.fn((key: string) =>
        key === 'MISA_BASE_URL'
          ? 'https://developer.misa.vn/apis'
          : key === 'MISA_CLIENT_ID'
            ? 'client-id'
            : undefined,
      ),
    };
    const prisma = {
      misaStock: { upsert },
    };
    const auth = {
      getAccessToken: jest.fn().mockResolvedValue('access-token'),
    };

    const service = new MisaDictionaryService(
      config as any,
      { post } as any,
      prisma as any,
      auth as any,
    );

    await expect(service.syncStocks()).resolves.toBe(1);

    expect(post).toHaveBeenCalledWith(
      'https://developer.misa.vn/apis/amiskt/v1/get_dictionary',
      {
        data_type: 3,
        skip: 0,
        take: 1000,
      },
      {
        headers: {
          'Content-Type': 'application/json',
          ClientID: 'client-id',
          'X-MISA-AccessToken': 'access-token',
        },
      },
    );
    expect(upsert).toHaveBeenCalledWith({
      where: {
        misaCompany_stockId: { misaCompany: 1, stockId: 'stock-1' },
      },
      update: {
        stockCode: 'KHO1',
        stockName: 'Kho 1',
        branchId: 'misa-branch-1',
        inactive: false,
        inventoryAccount: '1561',
      },
      create: {
        misaCompany: 1,
        stockId: 'stock-1',
        stockCode: 'KHO1',
        stockName: 'Kho 1',
        branchId: 'misa-branch-1',
        inactive: false,
        inventoryAccount: '1561',
      },
    });
    expect(upsert.mock.calls[0][0].update).not.toHaveProperty('isDefault');
    expect(upsert.mock.calls[0][0].create).not.toHaveProperty('isDefault');
  });

  it.each([
    [
      'JSON string',
      JSON.stringify([
        {
          dictionary_type: 3,
          stock_id: 'stock-string',
          stock_code: 'KHO-STRING',
          stock_name: 'Kho string',
        },
      ]),
    ],
    [
      'wrapper object',
      {
        items: [
          {
            dictionary_type: 3,
            stock_id: 'stock-wrapper',
            stock_code: 'KHO-WRAPPER',
            stock_name: 'Kho wrapper',
          },
        ],
      },
    ],
  ])('normalizes dictionary Data from %s', async (_label, data) => {
    const post = jest.fn().mockReturnValue(
      of({
        data: {
          Success: true,
          Data: data as any,
        },
      }),
    );
    const upsert = jest.fn().mockResolvedValue({});
    const config = {
      get: jest.fn((key: string) =>
        key === 'MISA_BASE_URL'
          ? 'https://developer.misa.vn/apis'
          : key === 'MISA_CLIENT_ID'
            ? 'client-id'
            : undefined,
      ),
    };
    const service = new MisaDictionaryService(
      config as any,
      { post } as any,
      { misaStock: { upsert } } as any,
      { getAccessToken: jest.fn().mockResolvedValue('access-token') } as any,
    );

    await expect(service.syncStocks()).resolves.toBe(1);
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});

describe('MisaDictionaryService inventory item unit names', () => {
  const config = {
    get: jest.fn((key: string) =>
      key === 'MISA_BASE_URL'
        ? 'https://developer.misa.vn/apis'
        : key === 'MISA_CLIENT_ID'
          ? 'client-id'
          : undefined,
    ),
  };

  /**
   * Mock get_dictionary theo data_type: 2 = vật tư, 4 = đơn vị tính.
   * `units` = Error → data_type 4 trả Success=false.
   */
  const buildService = (items: unknown[], units: unknown[] | Error) => {
    const post = jest.fn((_url: string, body: { data_type: number }) => {
      if (body.data_type === 4) {
        return of({
          data:
            units instanceof Error
              ? { Success: false, ErrorMessage: units.message }
              : { Success: true, Data: units },
        });
      }
      return of({ data: { Success: true, Data: items } });
    });
    const upsert = jest.fn().mockResolvedValue({});
    const service = new MisaDictionaryService(
      config as any,
      { post } as any,
      { misaInventoryItem: { upsert } } as any,
      { getAccessToken: jest.fn().mockResolvedValue('access-token') } as any,
    );
    return { service, post, upsert };
  };

  const baseItem = {
    dictionary_type: 2,
    inventory_item_id: 'item-1',
    inventory_item_code: 'VT01',
    inventory_item_name: 'Vật tư 1',
    inventory_item_type: 0,
  };

  it('resolves unit name from the unit dictionary when unit_name is missing', async () => {
    const { service, post, upsert } = buildService(
      [{ ...baseItem, unit_id: 'UNIT-1' }],
      [{ unit_id: 'unit-1', unit_name: ' Hộp ' }],
    );

    await expect(service.syncInventoryItems()).resolves.toBe(1);

    expect(post.mock.calls.map((call) => call[1].data_type)).toEqual([4, 2]);
    const args = upsert.mock.calls[0][0];
    expect(args.update).toMatchObject({ unitId: 'UNIT-1', unitName: 'Hộp' });
    expect(args.create).toMatchObject({ unitId: 'UNIT-1', unitName: 'Hộp' });
  });

  it('prefers unit_name returned on the inventory item', async () => {
    const { service, upsert } = buildService(
      [{ ...baseItem, unit_id: 'unit-1', unit_name: 'Cái' }],
      [{ unit_id: 'unit-1', unit_name: 'Hộp' }],
    );

    await service.syncInventoryItems();

    expect(upsert.mock.calls[0][0].update.unitName).toBe('Cái');
  });

  it('does not overwrite stored unit fields when no unit can be resolved', async () => {
    const { service, upsert } = buildService([{ ...baseItem }], []);

    await expect(service.syncInventoryItems()).resolves.toBe(1);

    const args = upsert.mock.calls[0][0];
    expect(args.update).not.toHaveProperty('unitName');
    expect(args.update).not.toHaveProperty('unitId');
    expect(args.create.unitName).toBeNull();
    expect(args.create.unitId).toBeNull();
  });

  it('still syncs inventory items when the unit dictionary fails', async () => {
    const { service, upsert } = buildService(
      [{ ...baseItem, unit_id: 'unit-1' }],
      new Error('Unit API down'),
    );

    await expect(service.syncInventoryItems()).resolves.toBe(1);

    const args = upsert.mock.calls[0][0];
    expect(args.update).toMatchObject({ unitId: 'unit-1' });
    expect(args.update).not.toHaveProperty('unitName');
  });

  describe('2 công ty Misa', () => {
    const ENV: Record<string, string> = {
      MISA_CLIENT_ID: 'client-id',
      MISA_ORG_COMPANY_CODE: 'company-code',
      MISA2_CLIENT_ID: 'client-id-2',
      MISA2_ACCESS_CODE: 'code-2',
      MISA2_BRANCH_ID: 'branch-2',
    };
    const setup = (env = ENV, failCompany?: number) => {
      // Token mang số công ty để biết request gọi vào Misa nào.
      const post = jest.fn((_url: string, body: any, opts: any) => {
        const company = Number(opts.headers['X-MISA-AccessToken'].slice(-1));
        if (company === failCompany) throw new Error('Misa không trả lời');
        const data =
          body.data_type === 2
            ? [
                {
                  inventory_item_id: 'same-guid',
                  inventory_item_code: `VT${company}`,
                  inventory_item_name: `Hàng ${company}`,
                },
              ]
            : [];
        return of({ data: { Success: true, Data: data } });
      });
      const upsert = jest.fn().mockResolvedValue({});
      const findMany = jest.fn().mockResolvedValue([]);
      const productFindMany = jest.fn().mockResolvedValue([
        { id: 7, code: 'SP900' },
        { id: 8, code: 'TX' },
      ]);
      const service = new MisaDictionaryService(
        { get: (key: string) => env[key] } as any,
        { post } as any,
        {
          misaSyncLog: {
            create: jest.fn().mockResolvedValue({ id: 1 }),
            update: jest.fn().mockResolvedValue({}),
          },
          misaInventoryItem: { upsert, findMany },
          product: { findMany: productFindMany },
        } as any,
        {
          getAccessToken: jest.fn(async (company = 1) => `token-${company}`),
        } as any,
      );
      for (const level of ['log', 'warn', 'error', 'debug'])
        jest
          .spyOn((service as any).logger, level as any)
          .mockImplementation(() => {});
      return { service, post, upsert, findMany, productFindMany };
    };

    it('đồng bộ cả 2 công ty, trùng ID Misa vẫn là 2 dòng riêng', async () => {
      const { service, post, upsert } = setup();
      const result = await service.syncAllDictionaries();
      const sent = post.mock.calls.map(([, , { headers }]) =>
        [headers.ClientID, headers['X-MISA-AccessToken']].join(' + '),
      );
      expect(new Set(sent)).toEqual(
        new Set(['client-id + token-1', 'client-id-2 + token-2']),
      );
      expect(result.inventoryItems).toBe(2);
      expect(result.companies).toMatchObject([
        { id: 1, name: 'Misa Hisweetie', error: null, inventoryItems: 1 },
        { id: 2, name: 'Misa Hương Vị', error: null, inventoryItems: 1 },
      ]);
      expect(
        upsert.mock.calls.map(([arg]) => [
          arg.where.misaCompany_inventoryItemId,
          arg.create.inventoryItemCode,
        ]),
      ).toEqual([
        [{ misaCompany: 1, inventoryItemId: 'same-guid' }, 'VT1'],
        [{ misaCompany: 2, inventoryItemId: 'same-guid' }, 'VT2'],
      ]);
    });

    it('Misa 2 lỗi thì Misa 1 vẫn đồng bộ xong', async () => {
      const { service } = setup(ENV, 2);
      const result = await service.syncAllDictionaries();
      expect(result.companies[0]).toMatchObject({ error: null });
      expect(result.companies[1].error).toContain('Misa không trả lời');
    });

    it('mọi công ty đều lỗi thì báo lỗi như trước', async () => {
      const { MISA2_ACCESS_CODE: _code, ...onlyMisa1 } = ENV;
      const { service } = setup(onlyMisa1, 1);
      await expect(service.syncAllDictionaries()).rejects.toThrow(
        'Misa không trả lời',
      );
    });

    it('tìm mã hàng chỉ trong Misa đã chọn, không truyền thì là Misa 1', async () => {
      const { service, findMany } = setup();
      await service.findInventoryItems('trà', 20, 2);
      await service.findInventoryItems('trà');
      expect(findMany.mock.calls[0][0].where.misaCompany).toBe(2);
      expect(findMany.mock.calls[1][0].where.misaCompany).toBe(1);
    });

    it('danh sách sản phẩm Misa 2 tách riêng thùng xốp; chưa cấu hình thì rỗng', async () => {
      const on = setup();
      await expect(on.service.findProductCompanies()).resolves.toEqual({
        misa2ProductIds: [7],
        neutralProductIds: [8],
      });
      const { MISA2_BRANCH_ID: _branch, ...notReady } = ENV;
      const off = setup(notReady);
      await expect(off.service.findProductCompanies()).resolves.toEqual({
        misa2ProductIds: [],
        neutralProductIds: [],
      });
      expect(off.productFindMany).not.toHaveBeenCalled();
      expect(off.service.findCompanies()).toEqual([
        { id: 1, name: 'Misa Hisweetie' },
      ]);
    });
  });
});
