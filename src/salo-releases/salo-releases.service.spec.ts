import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  SaloReleasesService,
  UploadedReleaseFile,
} from './salo-releases.service';
import {
  buildAppcast,
  parseReleaseDescriptor,
  RELEASE_FILE_RE,
  releaseLabel,
  SaloRelease,
  SaloReleaseNotice,
  saloReleaseEvent,
} from './salo-releases.util';

const SIG = 'A'.repeat(86) + '==';

function zipBuffer(size = 64): Buffer {
  const b = Buffer.alloc(size, 7);
  b.write('PK\x03\x04', 0, 'latin1');
  return b;
}

function dmgBuffer(size = 1024): Buffer {
  const b = Buffer.alloc(size, 1);
  b.write('koly', size - 512, 'ascii');
  return b;
}

/** Tên file như script: `Salo-1.4.1` (phiên bản gồm build); bản cũ `Salo-1.3-5`. */
function baseName(version: string, build: number): string {
  return version.split('.').length >= 3
    ? `Salo-${version}`
    : `Salo-${version}-${build}`;
}

function descriptor(
  version: string,
  build: number,
  zip: Buffer,
  dmg: Buffer,
  extra: object = {},
) {
  return {
    version,
    build,
    minimumSystemVersion: '26.0',
    hardwareRequirements: 'arm64',
    archive: {
      file: `${baseName(version, build)}.zip`,
      length: zip.length,
      edSignature: SIG,
    },
    dmg: { file: `${baseName(version, build)}.dmg`, length: dmg.length },
    ...extra,
  };
}

function files(
  version: string,
  build: number,
  opts: { zip?: Buffer; dmg?: Buffer; json?: object } = {},
) {
  const zip = opts.zip ?? zipBuffer();
  const dmg = opts.dmg ?? dmgBuffer();
  const json = Buffer.from(
    JSON.stringify(opts.json ?? descriptor(version, build, zip, dmg)),
  );
  const file = (originalname: string, buffer: Buffer): UploadedReleaseFile => ({
    originalname,
    size: buffer.length,
    buffer,
  });
  return [
    file('release.json', json),
    file(`${baseName(version, build)}.zip`, zip),
    file(`${baseName(version, build)}.dmg`, dmg),
  ];
}

describe('parseReleaseDescriptor', () => {
  const zip = zipBuffer();
  const dmg = dmgBuffer();

  it('đọc release.json của script phát hành', () => {
    const parsed = parseReleaseDescriptor(
      JSON.stringify(descriptor('1.2', 5, zip, dmg)),
    );
    expect(parsed).toEqual(descriptor('1.2', 5, zip, dmg));
  });

  it('đọc tên file kiểu mới: phiên bản gồm build (Salo-1.4.1)', () => {
    const parsed = parseReleaseDescriptor(
      JSON.stringify(descriptor('1.4.1', 1004001, zip, dmg)),
    );
    expect(parsed.archive.file).toBe('Salo-1.4.1.zip');
    expect(parsed.dmg.file).toBe('Salo-1.4.1.dmg');
  });

  it.each([
    ['không phải JSON', '{'],
    ['phiên bản sai', JSON.stringify(descriptor('1.x', 5, zip, dmg))],
    [
      'build không nguyên',
      JSON.stringify({ ...descriptor('1.2', 5, zip, dmg), build: 5.5 }),
    ],
    [
      'tên zip lệch',
      JSON.stringify({
        ...descriptor('1.2', 5, zip, dmg),
        archive: { file: 'x.zip', length: 1, edSignature: SIG },
      }),
    ],
    [
      'thiếu chữ ký',
      JSON.stringify({
        ...descriptor('1.2', 5, zip, dmg),
        archive: { file: 'Salo-1.2-5.zip', length: 1, edSignature: '' },
      }),
    ],
    [
      'tên dmg lệch',
      JSON.stringify({
        ...descriptor('1.2', 5, zip, dmg),
        dmg: { file: 'Salo.dmg', length: 1 },
      }),
    ],
    [
      'zip tên mới, dmg tên cũ',
      JSON.stringify({
        ...descriptor('1.4.1', 1004001, zip, dmg),
        dmg: { file: 'Salo-1.4.1-1004001.dmg', length: 1 },
      }),
    ],
    [
      'phần cứng lạ',
      JSON.stringify(
        descriptor('1.2', 5, zip, dmg, { hardwareRequirements: 'ppc' }),
      ),
    ],
  ])('từ chối khi %s', (_label, raw) => {
    expect(() => parseReleaseDescriptor(raw)).toThrow(BadRequestException);
  });
});

describe('releaseLabel / RELEASE_FILE_RE', () => {
  it('phiên bản gồm build hiện nguyên, bản cũ kèm build', () => {
    expect(releaseLabel({ version: '1.4.1', build: 1004001 })).toBe('1.4.1');
    expect(releaseLabel({ version: '1.3', build: 5 })).toBe('1.3 (build 5)');
  });

  it('nhận tên file mới và cũ, từ chối tên lạ', () => {
    expect(RELEASE_FILE_RE.test('Salo-1.4.1.zip')).toBe(true);
    expect(RELEASE_FILE_RE.test('Salo-1.4.1.dmg')).toBe(true);
    expect(RELEASE_FILE_RE.test('Salo-1.3-5.zip')).toBe(true);
    expect(RELEASE_FILE_RE.test('Salo-1.4.1.zip/../x')).toBe(false);
    expect(RELEASE_FILE_RE.test('Salo-.zip')).toBe(false);
    expect(RELEASE_FILE_RE.test('releases.json')).toBe(false);
  });
});

describe('buildAppcast', () => {
  const release = (build: number, notes = ''): SaloRelease => ({
    version: `1.${build}`,
    build,
    minimumSystemVersion: '26.0',
    hardwareRequirements: 'arm64',
    archive: {
      file: `Salo-1.${build}-${build}.zip`,
      length: 100 + build,
      edSignature: SIG,
    },
    dmg: { file: `Salo-1.${build}-${build}.dmg`, length: 200 },
    notes,
    publishedAt: '2026-12-07T08:00:00.000Z',
    uploadedBy: null,
  });

  it('mới nhất trước, URL tương đối theo appcast, có chữ ký và yêu cầu hệ thống', () => {
    const xml = buildAppcast([release(1), release(3), release(2)]);
    expect(xml.indexOf('<sparkle:version>3</sparkle:version>')).toBeLessThan(
      xml.indexOf('<sparkle:version>2</sparkle:version>'),
    );
    expect(xml).toContain(
      `<enclosure url="files/Salo-1.3-3.zip" length="103" type="application/octet-stream" sparkle:edSignature="${SIG}"/>`,
    );
    expect(xml).toContain(
      '<sparkle:minimumSystemVersion>26.0</sparkle:minimumSystemVersion>',
    );
    expect(xml).toContain(
      '<sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>',
    );
    expect(xml).toContain('<pubDate>Mon, 07 Dec 2026 08:00:00 GMT</pubDate>');
  });

  it('ghi chú đi trong CDATA (markdown), kể cả khi chứa ]]> hay thẻ', () => {
    const xml = buildAppcast([release(1, '- Sửa <lỗi> ]]> & thêm')]);
    expect(xml).toContain(
      '<description sparkle:format="markdown"><![CDATA[- Sửa <lỗi> ]]]]><![CDATA[> & thêm]]></description>',
    );
  });

  it('không ghi chú thì không có description; giới hạn số bản', () => {
    const xml = buildAppcast([release(1), release(2), release(3)], 2);
    expect(xml).not.toContain('<description');
    expect(xml).not.toContain('<sparkle:version>1</sparkle:version>');
  });
});

describe('SaloReleasesService', () => {
  let dir: string;
  let service: SaloReleasesService;
  const user = { id: 7, name: 'Admin' };

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'salo-releases-'));
    service = new SaloReleasesService(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('chưa có bản nào → danh sách rỗng, appcast không có item', async () => {
    expect(await service.list()).toEqual([]);
    expect(await service.appcast()).not.toContain('<item>');
  });

  it('phát hành: ghi zip + dmg + releases.json, appcast có bản mới', async () => {
    const release = await service.publish({
      files: files('1.0', 1),
      notes: ' Bản đầu ',
      user,
    });
    expect(release).toMatchObject({
      version: '1.0',
      build: 1,
      notes: 'Bản đầu',
      uploadedBy: { id: 7, name: 'Admin' },
    });
    expect((await fs.readdir(dir)).sort()).toEqual([
      'Salo-1.0-1.dmg',
      'Salo-1.0-1.zip',
      'releases.json',
    ]);
    expect(await service.appcast()).toContain('files/Salo-1.0-1.zip');
    expect(await service.filePath('Salo-1.0-1.dmg')).toBe(
      join(dir, 'Salo-1.0-1.dmg'),
    );
  });

  it('build phải lớn hơn bản mới nhất', async () => {
    await service.publish({ files: files('1.0', 2), user });
    await expect(
      service.publish({ files: files('1.1', 2), user }),
    ).rejects.toThrow(/phải mới hơn bản mới nhất/);
    await service.publish({ files: files('1.1', 3), user });
    expect((await service.list()).map((r) => r.build)).toEqual([3, 2]);
  });

  it('từ bản cũ (1.3 build 5) lên 1.4.1: Sparkle thấy 1004001 > 5, build đánh lại theo phiên bản', async () => {
    await service.publish({ files: files('1.3', 5), user });
    await service.publish({ files: files('1.4.1', 1004001), user });
    await service.publish({ files: files('1.4.2', 1004002), user });
    await expect(
      service.publish({ files: files('1.4.1', 1004001), user }),
    ).rejects.toThrow(
      'Bản 1.4.1 phải mới hơn bản mới nhất (1.4.2): tăng build hoặc phiên bản rồi build lại',
    );
    await service.publish({ files: files('1.5.1', 1005001), user });

    expect((await service.list()).map((r) => r.version)).toEqual([
      '1.5.1',
      '1.4.2',
      '1.4.1',
      '1.3',
    ]);
    const xml = await service.appcast();
    expect(xml.indexOf('<sparkle:version>1005001</sparkle:version>')).toBe(
      xml.indexOf('<sparkle:version>'),
    );
    expect(xml).toContain(
      '<sparkle:shortVersionString>1.5.1</sparkle:shortVersionString>',
    );
    expect(xml).toContain('files/Salo-1.5.1.zip');
    expect(await service.filePath('Salo-1.4.1.dmg')).toBe(
      join(dir, 'Salo-1.4.1.dmg'),
    );
    expect(await service.filePath('Salo-1.3-5.dmg')).toBe(
      join(dir, 'Salo-1.3-5.dmg'),
    );
  });

  it('từ chối thiếu file, sai dung lượng, sai định dạng', async () => {
    await expect(
      service.publish({ files: files('1.0', 1).slice(0, 2), user }),
    ).rejects.toThrow(/Cần đúng 3 file/);
    const short = files('1.0', 1);
    short[1] = {
      ...short[1],
      size: short[1].size - 1,
      buffer: short[1].buffer.subarray(1),
    };
    await expect(service.publish({ files: short, user })).rejects.toThrow(
      /không đủ dung lượng/,
    );
    const notZip = Buffer.alloc(64, 1);
    await expect(
      service.publish({ files: files('1.0', 1, { zip: notZip }), user }),
    ).rejects.toThrow(/không phải file zip/);
    const notDmg = Buffer.alloc(1024, 1);
    await expect(
      service.publish({ files: files('1.0', 1, { dmg: notDmg }), user }),
    ).rejects.toThrow(/không phải file dmg/);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('chỉ trả file app có tên hợp lệ', async () => {
    await service.publish({ files: files('1.0', 1), user });
    await expect(service.filePath('releases.json')).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.filePath('../releases.json')).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.filePath('Salo-9.9-9.zip')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('hai lần tải lên cùng lúc vẫn xếp hàng, bản sau thấy bản trước', async () => {
    const results = await Promise.allSettled([
      service.publish({ files: files('1.0', 1), user }),
      service.publish({ files: files('1.0', 1), user }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(await service.list()).toHaveLength(1);
  });
});

describe('SaloReleasesService – tải lên từng phần', () => {
  let dir: string;
  let service: SaloReleasesService;
  const user = { id: 7, name: 'Admin' };

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'salo-chunks-'));
    service = new SaloReleasesService(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  /** Gửi buffer theo từng đoạn `size` byte, như trang POS. */
  async function sendInChunks(name: string, data: Buffer, size: number) {
    for (let offset = 0; offset < data.length; offset += size) {
      await service.writeChunk(
        name,
        offset,
        data.subarray(offset, offset + size),
      );
    }
  }

  function release(version: string, build: number, zip: Buffer, dmg: Buffer) {
    return JSON.stringify(descriptor(version, build, zip, dmg));
  }

  it('ghép đủ các đoạn, hoàn tất thì chuyển file vào chỗ và dọn .incoming', async () => {
    const zip = zipBuffer(10_000);
    const dmg = dmgBuffer(7_000);
    await sendInChunks('Salo-1.0-1.zip', zip, 3_000);
    await sendInChunks('Salo-1.0-1.dmg', dmg, 4_096);

    const published = await service.publishUploaded({
      release: release('1.0', 1, zip, dmg),
      notes: 'Bản đầu',
      user,
    });
    expect(published).toMatchObject({
      version: '1.0',
      build: 1,
      notes: 'Bản đầu',
    });
    expect(await fs.readFile(join(dir, 'Salo-1.0-1.zip'))).toEqual(zip);
    expect(await fs.readFile(join(dir, 'Salo-1.0-1.dmg'))).toEqual(dmg);
    expect(await fs.readdir(join(dir, '.incoming'))).toEqual([]);
    expect(await service.appcast()).toContain('files/Salo-1.0-1.zip');
  });

  it('đoạn lệch vị trí → 409; offset 0 bắt đầu lại từ đầu', async () => {
    const zip = zipBuffer(6_000);
    await service.writeChunk('Salo-1.0-1.zip', 0, zip.subarray(0, 3_000));
    await expect(
      service.writeChunk('Salo-1.0-1.zip', 4_000, zip.subarray(3_000)),
    ).rejects.toThrow(ConflictException);
    // Trình duyệt tải lại file từ đầu: phần cũ bị ghi đè, không nối vào.
    await sendInChunks('Salo-1.0-1.zip', zip, 3_000);
    expect(await fs.readFile(join(dir, '.incoming', 'Salo-1.0-1.zip'))).toEqual(
      zip,
    );
  });

  it('gửi lại đoạn đã ghi (mất phản hồi) → không lỗi, không nối trùng, đi tiếp được', async () => {
    const zip = zipBuffer(9_000);
    const incoming = join(dir, '.incoming', 'Salo-1.0-1.zip');
    await service.writeChunk('Salo-1.0-1.zip', 0, zip.subarray(0, 3_000));
    await service.writeChunk(
      'Salo-1.0-1.zip',
      3_000,
      zip.subarray(3_000, 6_000),
    );
    // Trình duyệt không nhận được phản hồi của đoạn 3000 nên gửi lại đúng đoạn đó.
    await expect(
      service.writeChunk('Salo-1.0-1.zip', 3_000, zip.subarray(3_000, 6_000)),
    ).resolves.toEqual({ received: 6_000 });
    await service.writeChunk('Salo-1.0-1.zip', 6_000, zip.subarray(6_000));
    expect(await fs.readFile(incoming)).toEqual(zip);
    // Đoạn đầu gửi lại cũng vậy (offset 0 ghi lại đúng dữ liệu đó).
    await expect(
      service.writeChunk('Salo-1.0-1.zip', 0, zip.subarray(0, 3_000)),
    ).resolves.toEqual({ received: 3_000 });
  });

  it('đoạn chồng một phần lên phần đã có → chỉ ghi phần còn thiếu', async () => {
    const zip = zipBuffer(6_000);
    await service.writeChunk('Salo-1.0-1.zip', 0, zip.subarray(0, 4_000));
    await expect(
      service.writeChunk('Salo-1.0-1.zip', 3_000, zip.subarray(3_000)),
    ).resolves.toEqual({ received: 6_000 });
    expect(await fs.readFile(join(dir, '.incoming', 'Salo-1.0-1.zip'))).toEqual(
      zip,
    );
  });

  it('đã có nhiều hơn cả đoạn → 409', async () => {
    const zip = zipBuffer(6_000);
    await service.writeChunk('Salo-1.0-1.zip', 0, zip);
    await expect(
      service.writeChunk('Salo-1.0-1.zip', 1_000, zip.subarray(1_000, 2_000)),
    ).rejects.toThrow(ConflictException);
  });

  it('lần gửi lại tới cùng lúc với lần trước vẫn chỉ ghi một lần', async () => {
    const zip = zipBuffer(6_000);
    await service.writeChunk('Salo-1.0-1.zip', 0, zip.subarray(0, 3_000));
    const results = await Promise.all([
      service.writeChunk('Salo-1.0-1.zip', 3_000, zip.subarray(3_000)),
      service.writeChunk('Salo-1.0-1.zip', 3_000, zip.subarray(3_000)),
    ]);
    expect(results).toEqual([{ received: 6_000 }, { received: 6_000 }]);
    expect(await fs.readFile(join(dir, '.incoming', 'Salo-1.0-1.zip'))).toEqual(
      zip,
    );
  });

  it('từ chối tên lạ, đoạn rỗng hoặc quá lớn', async () => {
    await expect(
      service.writeChunk('../x.zip', 0, zipBuffer()),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.writeChunk('Salo-1.0-1.zip', 0, Buffer.alloc(0)),
    ).rejects.toThrow(/rỗng hoặc quá lớn/);
    await expect(
      service.writeChunk(
        'Salo-1.0-1.zip',
        0,
        Buffer.alloc(8 * 1024 * 1024 + 1),
      ),
    ).rejects.toThrow(/rỗng hoặc quá lớn/);
  });

  it('chưa nhận đủ hoặc sai định dạng thì không phát hành', async () => {
    const zip = zipBuffer(6_000);
    const dmg = dmgBuffer(4_000);
    await service.writeChunk('Salo-1.0-1.zip', 0, zip.subarray(0, 3_000));
    await sendInChunks('Salo-1.0-1.dmg', dmg, 4_000);
    await expect(
      service.publishUploaded({ release: release('1.0', 1, zip, dmg), user }),
    ).rejects.toThrow(/chưa nhận đủ \(3000\/6000 byte\)/);

    const notZip = Buffer.alloc(6_000, 1);
    await sendInChunks('Salo-1.0-1.zip', notZip, 3_000);
    await expect(
      service.publishUploaded({
        release: release('1.0', 1, notZip, dmg),
        user,
      }),
    ).rejects.toThrow(/không phải file zip/);
    expect(await service.list()).toEqual([]);
  });

  it('build vẫn phải lớn hơn bản mới nhất', async () => {
    const zip = zipBuffer();
    const dmg = dmgBuffer();
    await sendInChunks('Salo-1.2-3.zip', zip, 64);
    await sendInChunks('Salo-1.2-3.dmg', dmg, 512);
    await service.publishUploaded({
      release: release('1.2', 3, zip, dmg),
      user,
    });

    await sendInChunks('Salo-1.3-1.zip', zip, 64);
    await sendInChunks('Salo-1.3-1.dmg', dmg, 512);
    await expect(
      service.publishUploaded({ release: release('1.3', 1, zip, dmg), user }),
    ).rejects.toThrow(
      /Bản 1\.3 \(build 1\) phải mới hơn bản mới nhất \(1\.2 \(build 3\)\)/,
    );
  });

  it('tải từng đoạn với tên kiểu mới (Salo-1.4.1)', async () => {
    const zip = zipBuffer(5_000);
    const dmg = dmgBuffer(3_000);
    await sendInChunks('Salo-1.4.1.zip', zip, 2_000);
    await sendInChunks('Salo-1.4.1.dmg', dmg, 2_000);
    const published = await service.publishUploaded({
      release: release('1.4.1', 1004001, zip, dmg),
      user,
    });
    expect(published).toMatchObject({ version: '1.4.1', build: 1004001 });
    expect(await fs.readFile(join(dir, 'Salo-1.4.1.zip'))).toEqual(zip);
  });
});

describe('SaloReleasesService – báo bản mới cho Salo', () => {
  let dir: string;
  let service: SaloReleasesService;
  const user = { id: 7, name: 'Admin' };
  const stops: (() => void)[] = [];
  /** Chờ các promise đang chạy (đọc releases.json) xong. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  function watch() {
    const notices: SaloReleaseNotice[] = [];
    stops.push(service.watchLatest((notice) => notices.push(notice)));
    return notices;
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'salo-events-'));
    service = new SaloReleasesService(dir);
  });

  afterEach(async () => {
    stops.splice(0).forEach((stop) => stop());
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('mở kết nối là nhận ngay bản mới nhất (chưa có bản nào → build 0)', async () => {
    const empty = watch();
    await settle();
    expect(empty).toEqual([{ version: null, build: 0 }]);

    await service.publish({ files: files('1.4.1', 1004001), user });
    const late = watch();
    await settle();
    expect(late).toEqual([{ version: '1.4.1', build: 1004001 }]);
  });

  it('phát hành xong thì mọi Salo đang nghe nhận ngay, mỗi bản một lần', async () => {
    await service.publish({ files: files('1.4.1', 1004001), user });
    const a = watch();
    const b = watch();
    await settle();

    await service.publish({ files: files('1.4.2', 1004002), user });
    await service.announceIfNew(); // lần đọc định kỳ sau đó không báo lại
    const latest = { version: '1.4.2', build: 1004002 };
    expect(a).toEqual([{ version: '1.4.1', build: 1004001 }, latest]);
    expect(b).toEqual([{ version: '1.4.1', build: 1004001 }, latest]);
  });

  it('bản phát hành ở tiến trình khác (cùng thư mục) được thấy ở lần đọc lại', async () => {
    const other = new SaloReleasesService(dir);
    const notices = watch();
    await settle();
    await other.publish({ files: files('1.4.1', 1004001), user });
    expect(notices).toEqual([{ version: null, build: 0 }]);
    await service.announceIfNew();
    expect(notices.at(-1)).toEqual({ version: '1.4.1', build: 1004001 });
  });

  it('huỷ nghe thì thôi nhận và dừng đọc file', async () => {
    const notices: SaloReleaseNotice[] = [];
    const stop = service.watchLatest((notice) => notices.push(notice));
    await settle();
    stop();
    await service.publish({ files: files('1.4.1', 1004001), user });
    expect(notices).toEqual([{ version: null, build: 0 }]);
    expect(
      (service as unknown as { watchTimer: unknown }).watchTimer,
    ).toBeNull();
  });

  it('định dạng sự kiện SSE', () => {
    expect(saloReleaseEvent({ version: '1.4.2', build: 1004002 })).toBe(
      'data: {"type":"release","version":"1.4.2","build":1004002}\n\n',
    );
  });
});
