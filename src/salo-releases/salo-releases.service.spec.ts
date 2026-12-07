import { BadRequestException, NotFoundException } from '@nestjs/common';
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
  SaloRelease,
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
      file: `Salo-${version}-${build}.zip`,
      length: zip.length,
      edSignature: SIG,
    },
    dmg: { file: `Salo-${version}-${build}.dmg`, length: dmg.length },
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
    file(`Salo-${version}-${build}.zip`, zip),
    file(`Salo-${version}-${build}.dmg`, dmg),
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
      'phần cứng lạ',
      JSON.stringify(
        descriptor('1.2', 5, zip, dmg, { hardwareRequirements: 'ppc' }),
      ),
    ],
  ])('từ chối khi %s', (_label, raw) => {
    expect(() => parseReleaseDescriptor(raw)).toThrow(BadRequestException);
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
    ).rejects.toThrow(/phải lớn hơn bản mới nhất/);
    await service.publish({ files: files('1.1', 3), user });
    expect((await service.list()).map((r) => r.build)).toEqual([3, 2]);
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
