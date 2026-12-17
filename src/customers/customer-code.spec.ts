import { ConflictException } from '@nestjs/common';
import { CustomersService } from './customers.service';

const LOCK_SQL = "pg_advisory_xact_lock(hashtext('customers.generateCode'))";

const buildTx = (count: number, takenCodes: string[] = []) => {
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(0),
    customer: {
      count: jest.fn().mockResolvedValue(count),
      findUnique: jest.fn(({ where }: { where: { code: string } }) =>
        Promise.resolve(takenCodes.includes(where.code) ? { id: 1 } : null),
      ),
      create: jest.fn(({ data }: { data: { code: string } }) =>
        Promise.resolve({
          id: 99,
          code: data.code,
          name: 'Khách mới',
          phone: null,
          contactNumber: null,
          createdAt: new Date('2026-12-17T00:00:00Z'),
        }),
      ),
    },
  };
  return tx;
};

const buildService = (tx: ReturnType<typeof buildTx>) => {
  const prisma = {
    // Cố ý KHÔNG có customer.count ở đây: mã phải được sinh bằng tx.
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      Promise.resolve().then(() => callback(tx)),
    ),
    customerGroupDetail: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const service = new CustomersService(
    prisma as any,
    {} as any,
    { syncSingleAsync: jest.fn() } as any,
    { enqueueRegistration: jest.fn().mockResolvedValue(undefined) } as any,
    { createNewCustomerTaskAsync: jest.fn() } as any,
  );
  jest
    .spyOn(service as any, 'checkPhoneDuplicate')
    .mockResolvedValue(undefined);
  return { service, prisma };
};

const lockSqlOf = (tx: ReturnType<typeof buildTx>) =>
  (tx.$executeRaw.mock.calls[0][0] as string[]).join('?');

describe('CustomersService.generateCode', () => {
  const generate = (tx: ReturnType<typeof buildTx>): Promise<string> =>
    (buildService(tx).service as any).generateCode(tx);

  it('khóa rồi mới đếm, giữ cách đánh số KH + (số khách + 1)', async () => {
    const tx = buildTx(5031);

    await expect(generate(tx)).resolves.toBe('KH005032');

    expect(lockSqlOf(tx)).toContain(LOCK_SQL);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.customer.count.mock.invocationCallOrder[0],
    );
  });

  it('chưa có khách nào → KH000001', async () => {
    await expect(generate(buildTx(0))).resolves.toBe('KH000001');
  });

  it('số kế tiếp đã có người dùng → lấy số trống kế tiếp thay vì lỗi', async () => {
    const tx = buildTx(10, ['KH000011', 'KH000012']);

    await expect(generate(tx)).resolves.toBe('KH000013');
  });

  it('không tìm được số trống trong 50 số → báo lỗi rõ ràng', async () => {
    const taken = Array.from(
      { length: 50 },
      (_, i) => `KH${String(11 + i).padStart(6, '0')}`,
    );

    await expect(generate(buildTx(10, taken))).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe('CustomersService.create — mã tự sinh trong transaction', () => {
  it('không nhập mã → sinh mã có khóa bên trong transaction tạo khách', async () => {
    const tx = buildTx(41);
    const { service, prisma } = buildService(tx);

    const result = await service.create({ name: 'Khách mới' } as any);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(lockSqlOf(tx)).toContain(LOCK_SQL);
    expect(tx.customer.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ code: 'KH000042' }),
      }),
    );
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.customer.create.mock.invocationCallOrder[0],
    );
    expect(result.code).toBe('KH000042');
  });

  it('nhập mã tay → giữ nguyên mã, không khóa/đếm', async () => {
    const tx = buildTx(41);
    const { service } = buildService(tx);

    await service.create({ name: 'Khách mới', code: 'KHTAY01' } as any);

    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.customer.count).not.toHaveBeenCalled();
    expect(tx.customer.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ code: 'KHTAY01' }),
      }),
    );
  });
});

describe('CustomersService.importCreateCustomer — mã tự sinh trong transaction', () => {
  const importCreate = (
    service: CustomersService,
    code: string | undefined,
  ) =>
    (service as any).importCreateCustomer(
      code,
      { name: 'Khách import' },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
    );

  it('dòng không có mã → sinh mã có khóa trong transaction import', async () => {
    const tx = buildTx(7);
    const { service } = buildService(tx);

    await importCreate(service, undefined);

    expect(lockSqlOf(tx)).toContain(LOCK_SQL);
    expect(tx.customer.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ code: 'KH000008' }),
      }),
    );
  });

  it('dòng có mã → giữ nguyên mã', async () => {
    const tx = buildTx(7);
    const { service } = buildService(tx);

    await importCreate(service, 'KH123456');

    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.customer.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ code: 'KH123456' }),
      }),
    );
  });
});

describe('CustomersService.create — mã khách con trong transaction', () => {
  it('khóa theo khách cha rồi lấy số con lớn nhất + 1, đọc bằng tx', async () => {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      customer: {
        count: jest.fn(),
        findUnique: jest.fn().mockResolvedValue({ code: 'KH000005' }),
        findMany: jest
          .fn()
          .mockResolvedValue([{ code: 'KH000005.2' }, { code: 'KH000005.1' }]),
        create: jest.fn(({ data }: { data: { code: string } }) =>
          Promise.resolve({
            id: 100,
            code: data.code,
            name: 'Khách con',
            phone: null,
            contactNumber: null,
            createdAt: new Date('2026-12-17T00:00:00Z'),
          }),
        ),
      },
    };
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
        Promise.resolve().then(() => callback(tx)),
      ),
      // Kiểm tra khách cha (ngoài transaction, như cũ).
      customer: {
        findUnique: jest.fn().mockResolvedValue({ id: 5, parentId: null }),
      },
      customerGroupDetail: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new CustomersService(
      prisma as any,
      {} as any,
      { syncSingleAsync: jest.fn() } as any,
      { enqueueRegistration: jest.fn().mockResolvedValue(undefined) } as any,
      { createNewCustomerTaskAsync: jest.fn() } as any,
    );
    jest
      .spyOn(service as any, 'checkPhoneDuplicate')
      .mockResolvedValue(undefined);

    const result = await service.create({
      name: 'Khách con',
      parentId: 5,
    } as any);

    expect(result.code).toBe('KH000005.3');
    const [strings, ...params] = tx.$executeRaw.mock.calls[0];
    expect((strings as string[]).join('?')).toContain(
      'pg_advisory_xact_lock(hashtext(',
    );
    expect(params).toEqual(['customers.generateChildCode:5']);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.customer.findMany.mock.invocationCallOrder[0],
    );
    // Không đếm khách (mã KH… thường) khi tạo khách con.
    expect(tx.customer.count).not.toHaveBeenCalled();
    expect(tx.customer.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ code: 'KH000005.3' }),
      }),
    );
  });
});
