import { BadRequestException } from '@nestjs/common';
import {
  CarrierGeocoder,
  geocodeQuery,
  pickLocation,
} from './carrier-geocoder';
import {
  branchRegion,
  CarriersService,
  nextCarrierCode,
} from './carriers.service';
import type { CarrierDto } from './dto/carrier.dto';

// Chi nhánh POS: 1 Kho Sài Gòn, 6 Kho Hà Nội, 3 Cửa hàng (không thuộc vùng nào)
const BRANCHES: Record<number, { code: string | null; name: string }> = {
  1: { code: 'KHO_SG', name: 'Kho Sài Gòn' },
  6: { code: 'KHO_HN_1', name: 'Kho Hà Nội' },
  3: { code: 'CUA_HANG_DIEP_TRA', name: 'Cửa Hàng Diệp Trà' },
};

const dto = (over: Partial<CarrierDto> = {}): CarrierDto => ({
  branchId: 1,
  type: 'xe_tai',
  destinationArea: 'Đắk Lắk',
  name: '  Chành xe Tiến Oanh ',
  pickupAddress: '266 Đồng Đen, P10, Tân Bình',
  phone: '1900 996603',
  ...over,
});

function make(
  opts: {
    codes?: string[];
    current?: object | null;
    coords?: object | null;
  } = {},
) {
  const prisma: any = {
    // Mã tự sinh chạy trong giao dịch có khóa: tx giả = chính prisma giả.
    $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(prisma)),
    $executeRaw: jest.fn().mockResolvedValue(0),
    carrier: {
      findMany: jest
        .fn()
        .mockResolvedValue((opts.codes ?? []).map((code) => ({ code }))),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(opts.current ?? null),
      create: jest
        .fn()
        .mockImplementation(({ data }: { data: object }) =>
          Promise.resolve(data),
        ),
      update: jest
        .fn()
        .mockImplementation(({ data }: { data: object }) =>
          Promise.resolve(data),
        ),
      count: jest.fn().mockResolvedValue(0),
    },
    branch: {
      findUnique: jest.fn(({ where }: { where: { id: number } }) =>
        Promise.resolve(BRANCHES[where.id] ?? null),
      ),
    },
  };
  const geocoder = {
    configured: true,
    geocode: jest
      .fn()
      .mockResolvedValue(
        opts.coords === undefined ? { lat: 10.8, lng: 106.65 } : opts.coords,
      ),
  };
  return {
    prisma,
    geocoder,
    svc: new CarriersService(prisma as any, geocoder as any),
  };
}

describe('nextCarrierCode', () => {
  it('CXSG / CXHN + 4 số theo vùng, số lớn nhất của vùng + 1; bỏ qua mã khác mẫu', () => {
    expect(nextCarrierCode([], 'SG')).toBe('CXSG0001');
    expect(nextCarrierCode([], 'HN')).toBe('CXHN0001');
    const codes = ['CXSG0009', 'CXSG0120', 'CXHN0092', 'CX0500', 'ABC'];
    expect(nextCarrierCode(codes, 'SG')).toBe('CXSG0121');
    expect(nextCarrierCode(codes, 'HN')).toBe('CXHN0093');
  });
});

describe('branchRegion', () => {
  it('vùng theo mã chi nhánh POS, rồi theo tên; không xác định → null', () => {
    expect(branchRegion({ code: 'KHO_SG', name: 'Kho Sài Gòn' })).toBe('SG');
    expect(branchRegion({ code: 'KHO_HN_1', name: 'Kho Hà Nội' })).toBe('HN');
    expect(branchRegion({ code: 'VP_HN', name: 'Văn phòng Hà Nội' })).toBe(
      'HN',
    );
    expect(branchRegion({ code: null, name: 'Kho Sài Gòn' })).toBe('SG');
    expect(
      branchRegion({ code: 'CUA_HANG_DIEP_TRA', name: 'Cửa Hàng Diệp Trà' }),
    ).toBeNull();
  });
});

describe('geocodeQuery', () => {
  it('thêm thành phố theo chi nhánh khi địa chỉ chưa ghi, luôn kèm Việt Nam', () => {
    expect(geocodeQuery('266  Đồng Đen, P10, Tân Bình', 'SG')).toBe(
      '266 Đồng Đen, P10, Tân Bình, TP Hồ Chí Minh, Việt Nam',
    );
    expect(geocodeQuery('Số 9 Hồng Hà, Hà Nội', 'HN')).toBe(
      'Số 9 Hồng Hà, Hà Nội, Việt Nam',
    );
  });
});

describe('pickLocation', () => {
  const r = (lat: number, lng: number) => ({
    geometry: { location: { lat, lng } },
  });
  // "1610 Võ Văn Kiệt" không ghi quận: TrackAsia trả đường ở Bà Rịa (Tam Long) trước, Q.6 cũ sau
  const results = [r(10.515, 107.2061), r(10.7378, 106.6396)];

  it('ưu tiên kết quả trong nội thành cũ của chi nhánh (tên đường trùng ở Bà Rịa cũ)', () => {
    expect(pickLocation(results, 'SG', '1610 Võ Văn Kiệt')).toEqual({
      lat: 10.7378,
      lng: 106.6396,
    });
  });

  it('địa chỉ ghi rõ Bà Rịa / Vũng Tàu / Bình Dương → giữ kết quả đầu; không có kết quả trong nội thành → kết quả đầu', () => {
    expect(pickLocation(results, 'SG', '1610 Võ Văn Kiệt, Bà Rịa')).toEqual({
      lat: 10.515,
      lng: 107.2061,
    });
    expect(pickLocation([r(10.515, 107.2061)], 'SG', 'Phước Hải')).toEqual({
      lat: 10.515,
      lng: 107.2061,
    });
    expect(pickLocation([], 'SG', 'x')).toBeNull();
  });
});

describe('CarrierGeocoder: key chính lỗi → thử lại bằng public_key', () => {
  const env = process.env.NEXT_PUBLIC_TRACKASIA_API_KEY;
  const ok = {
    status: 'OK',
    results: [{ geometry: { location: { lat: 10.75, lng: 106.65 } } }],
  };
  const reply = (status: number, body: object = {}) =>
    Promise.resolve({
      ok: status === 200,
      status,
      json: () => Promise.resolve(body),
    });
  const keysUsed = (f: jest.Mock) =>
    f.mock.calls.map((c: [string]) => new URL(c[0]).searchParams.get('key'));
  let fetchMock: jest.Mock;
  beforeEach(() => {
    delete process.env.TRACKASIA_API_KEY;
    process.env.NEXT_PUBLIC_TRACKASIA_API_KEY = 'main-key';
    fetchMock = jest.fn();
    global.fetch = fetchMock;
  });
  afterAll(() => {
    process.env.NEXT_PUBLIC_TRACKASIA_API_KEY = env;
  });

  it('key chính OK → chỉ gọi 1 lần', async () => {
    fetchMock.mockReturnValue(reply(200, ok));
    expect(
      await new CarrierGeocoder().geocode('1408 Võ Văn Kiệt', 'SG'),
    ).toEqual({ lat: 10.75, lng: 106.65 });
    expect(keysUsed(fetchMock)).toEqual(['main-key']);
  });

  it('401 / hết quota / lỗi mạng → thử public_key', async () => {
    for (const fail of [
      reply(401),
      reply(429),
      Promise.reject(new Error('fetch failed')),
    ]) {
      fetchMock = jest
        .fn()
        .mockReturnValueOnce(fail)
        .mockReturnValueOnce(reply(200, ok));
      global.fetch = fetchMock;
      expect(
        await new CarrierGeocoder().geocode('1408 Võ Văn Kiệt', 'SG'),
      ).toEqual({ lat: 10.75, lng: 106.65 });
      expect(keysUsed(fetchMock)).toEqual(['main-key', 'public_key']);
    }
  });

  it('không tìm thấy địa chỉ → không thử lại; chưa cấu hình key → dùng public_key', async () => {
    fetchMock.mockReturnValue(
      reply(200, { status: 'ZERO_RESULTS', results: [] }),
    );
    expect(await new CarrierGeocoder().geocode('zzz', 'SG')).toBeNull();
    expect(keysUsed(fetchMock)).toEqual(['main-key']);
    delete process.env.NEXT_PUBLIC_TRACKASIA_API_KEY;
    fetchMock = jest.fn().mockReturnValue(reply(200, ok));
    global.fetch = fetchMock;
    await new CarrierGeocoder().geocode('1408 Võ Văn Kiệt', 'SG');
    expect(keysUsed(fetchMock)).toEqual(['public_key']);
  });
});

describe('CarriersService', () => {
  it('thêm: mã để trống → tự sinh; chuẩn hoá khoảng trắng; lưu toạ độ từ địa chỉ nhận hàng', async () => {
    const { prisma, geocoder, svc } = make({ codes: ['CXSG0007'] });
    const saved = (await svc.create(dto(), 3)) as Record<string, unknown>;
    expect(saved).toMatchObject({
      code: 'CXSG0008',
      name: 'Chành xe Tiến Oanh',
      latitude: 10.8,
      longitude: 106.65,
      createdBy: 3,
    });
    expect(geocoder.geocode).toHaveBeenCalledWith(
      '266 Đồng Đen, P10, Tân Bình',
      'SG',
    );
    expect(prisma.carrier.create).toHaveBeenCalledTimes(1);
  });

  it('thêm: mã tự sinh tính trong giao dịch có khóa theo vùng; mã nhập tay không khóa', async () => {
    const { prisma, svc } = make({ codes: ['CXSG0007'] });
    await svc.create(dto(), 3);
    const lock = prisma.$executeRaw.mock.calls[0];
    expect((lock[0] as string[]).join('?')).toContain('pg_advisory_xact_lock(hashtext(');
    expect(lock.slice(1)).toEqual(['carriers.generateCode:CXSG']);
    expect(prisma.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.carrier.findMany.mock.invocationCallOrder[0],
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 30000,
      maxWait: 10000,
    });

    const manual = make();
    await manual.svc.create(dto({ code: 'CX-TAY' }));
    expect(manual.prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('thêm: chi nhánh Kho Hà Nội → mã CXHN, toạ độ tìm trong Hà Nội; chi nhánh ngoài SG/HN → báo lỗi', async () => {
    const hn = make({ codes: ['CXHN0092'] });
    expect(await hn.svc.create(dto({ branchId: 6 }))).toMatchObject({
      code: 'CXHN0093',
      branchId: 6,
    });
    expect(hn.geocoder.geocode).toHaveBeenCalledWith(
      '266 Đồng Đen, P10, Tân Bình',
      'HN',
    );
    await expect(make().svc.create(dto({ branchId: 3 }))).rejects.toThrow(
      'không thuộc Sài Gòn / Hà Nội',
    );
    await expect(make().svc.create(dto({ branchId: 99 }))).rejects.toThrow(
      'không tồn tại',
    );
  });

  it('thêm: mã nhập tay viết hoa; trùng mã → báo lỗi; thiếu trường bắt buộc (chỉ khoảng trắng) → báo lỗi', async () => {
    const a = make();
    await a.svc.create(dto({ code: ' cx-hn01 ' }));
    expect(
      (a.prisma.carrier.create.mock.calls[0] as [{ data: { code: string } }])[0]
        .data.code,
    ).toBe('CX-HN01');
    const b = make();
    b.prisma.carrier.findFirst.mockResolvedValue({ id: 1 });
    await expect(b.svc.create(dto({ code: 'CX0001' }))).rejects.toThrow(
      'đã tồn tại',
    );
    await expect(
      make().svc.create(dto({ phone: '   ' })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('chưa cấu hình key / không tìm thấy địa chỉ → vẫn lưu, toạ độ trống', async () => {
    const { svc } = make({ coords: null });
    expect(await svc.create(dto())).toMatchObject({
      latitude: null,
      longitude: null,
    });
  });

  it('sửa: chỉ lấy lại toạ độ khi đổi địa chỉ / chi nhánh hoặc chưa có toạ độ', async () => {
    const current = {
      id: 5,
      code: 'CXSG0005',
      branchId: 1,
      pickupAddress: '266 Đồng Đen, P10, Tân Bình',
      latitude: 10.8,
    };
    const same = make({ current });
    await same.svc.update(5, dto({ note: 'Gọi trước khi giao' }), 2);
    expect(same.geocoder.geocode).not.toHaveBeenCalled();
    const moved = make({ current });
    await moved.svc.update(
      5,
      dto({ pickupAddress: '1408 Võ Văn Kiệt, Q6' }),
      2,
    );
    expect(moved.geocoder.geocode).toHaveBeenCalledTimes(1);
    const switched = make({ current });
    await switched.svc.update(5, dto({ branchId: 6 }), 2);
    expect(switched.geocoder.geocode).toHaveBeenCalledWith(
      '266 Đồng Đen, P10, Tân Bình',
      'HN',
    );
    const imported = make({ current: { ...current, latitude: null } });
    await imported.svc.update(5, dto(), 2);
    expect(imported.geocoder.geocode).toHaveBeenCalledTimes(1);
  });
});
