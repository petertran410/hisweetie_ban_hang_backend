import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  CommitSalo2FileInput,
  Salo2ReleasesService,
} from './salo2-releases.service';
import {
  SALO2_FILE_RE,
  Salo2Release,
  buildSalo2Manifest,
  compareSalo2Versions,
  isSalo2Version,
  sortReleases,
  withoutSignatures,
} from './salo2-releases.util';

const SIG = 'A'.repeat(86) + '==';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const user = { id: 7, name: 'Diệp', email: 'd@x.vn' };

describe('compareSalo2Versions / isSalo2Version', () => {
  it('so theo số, không theo chữ', () => {
    expect(compareSalo2Versions('1.0.10', '1.0.9')).toBeGreaterThan(0);
    expect(compareSalo2Versions('1.2.0', '1.10.0')).toBeLessThan(0);
    expect(compareSalo2Versions('2.0.0', '1.99.99')).toBeGreaterThan(0);
    expect(compareSalo2Versions('1.0.2', '1.0.2')).toBe(0);
  });

  it('bản -pre đứng trước bản chính, so định danh theo semver', () => {
    expect(compareSalo2Versions('1.0.0-rc.1', '1.0.0')).toBeLessThan(0);
    expect(compareSalo2Versions('1.0.0', '1.0.0-rc.1')).toBeGreaterThan(0);
    expect(compareSalo2Versions('1.0.0-rc.2', '1.0.0-rc.10')).toBeLessThan(0);
    expect(compareSalo2Versions('1.0.0-alpha', '1.0.0-beta')).toBeLessThan(0);
    expect(compareSalo2Versions('1.0.0-1', '1.0.0-alpha')).toBeLessThan(0);
    expect(compareSalo2Versions('1.0.0-alpha', '1.0.0-alpha.1')).toBeLessThan(
      0,
    );
    expect(compareSalo2Versions('1.0.1-rc.1', '1.0.0')).toBeGreaterThan(0);
  });

  it('nhận semver, từ chối kiểu lạ / có thể thành đường dẫn', () => {
    for (const v of ['1.0.2', '0.0.1', '1.1.0-rc.1', '10.20.30-beta-2']) {
      expect(isSalo2Version(v)).toBe(true);
    }
    for (const v of [
      '1.0',
      'v1.0.2',
      '01.0.2',
      '1.0.2+build.5',
      '1.0.2-',
      '1.0.2-rc..1',
      '1.0.2-01',
      '..',
      '1.0.2/../x',
      '1.0.2_x',
      '',
      '1.0.' + '9'.repeat(70),
    ]) {
      expect(isSalo2Version(v)).toBe(false);
    }
  });

  it('sortReleases: mới nhất trước', () => {
    const r = (version: string) => ({ version }) as Salo2Release;
    expect(
      sortReleases([r('1.0.2'), r('1.0.10'), r('1.0.10-rc.1')]).map(
        (x) => x.version,
      ),
    ).toEqual(['1.0.10', '1.0.10-rc.1', '1.0.2']);
  });

  it('SALO2_FILE_RE: tên đóng gói của Salo2, chặn đường dẫn', () => {
    for (const n of [
      'Salo2-macos-arm64.app.tar.gz',
      'salo2-windows-x64.zip',
      'Salo2-macos-x64.dmg',
      'Salo2-Setup-x64.exe',
      'Salo2-linux-x86_64.AppImage',
    ]) {
      expect(SALO2_FILE_RE.test(n)).toBe(true);
    }
    for (const n of [
      '.hidden.zip',
      '../x.zip',
      'a/b.zip',
      'a\\b.zip',
      'x.tar',
      'x.json',
      'x.appimage',
      '',
    ]) {
      expect(SALO2_FILE_RE.test(n)).toBe(false);
    }
  });
});

describe('buildSalo2Manifest', () => {
  const release: Salo2Release = {
    version: '1.0.2',
    notes: '- Sửa lỗi',
    publishedAt: '2026-12-14T00:00:00.000Z',
    uploadedBy: null,
    files: [
      {
        name: 'Salo2-macos-arm64.app.tar.gz',
        size: 123,
        sha256: 'a'.repeat(64),
        platform: 'macos-aarch64-tar',
        installer: null,
        sig: SIG,
      },
      {
        name: 'salo2-windows-x64.zip',
        size: 456,
        sha256: 'b'.repeat(64),
        platform: 'windows-x86_64-zip',
        installer: null,
        sig: null,
      },
      {
        name: 'Salo2-macos-arm64.dmg',
        size: 789,
        sha256: 'c'.repeat(64),
        platform: null,
        installer: 'macos-arm64-dmg',
        sig: null,
      },
    ],
  };

  it('url tương đối dưới files/, chỉ file có platform, không sig thì bỏ trường', () => {
    expect(buildSalo2Manifest(release)).toEqual({
      version: '1.0.2',
      notes: '- Sửa lỗi',
      pub_date: '2026-12-14T00:00:00.000Z',
      release_url: '',
      platforms: {
        'macos-aarch64-tar': {
          url: '1.0.2/Salo2-macos-arm64.app.tar.gz',
          sha256: 'a'.repeat(64),
          sig: SIG,
          size: 123,
        },
        'windows-x86_64-zip': {
          url: '1.0.2/salo2-windows-x64.zip',
          sha256: 'b'.repeat(64),
          size: 456,
        },
      },
    });
    const json = JSON.stringify(buildSalo2Manifest(release));
    expect(json).not.toContain('dmg');
    expect(json).not.toContain('null');
  });

  it('withoutSignatures bỏ sig của mọi file', () => {
    const out = withoutSignatures(release);
    expect(out.files).toHaveLength(3);
    for (const f of out.files) expect(f).not.toHaveProperty('sig');
    expect(out.files[0]).toMatchObject({ name: release.files[0].name });
  });
});

describe('Salo2ReleasesService', () => {
  let dir: string;
  let service: Salo2ReleasesService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'salo2-releases-'));
    service = new Salo2ReleasesService(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const incomingPath = (version: string, name: string) =>
    join(dir, '.incoming', `${version}__${name}`);

  /** Tải cả file lên theo từng đoạn `size` byte. */
  async function upload(version: string, name: string, data: Buffer, size = 7) {
    let received = 0;
    for (let offset = 0; offset < data.length; offset += size) {
      ({ received } = await service.writeChunk(
        version,
        name,
        offset,
        data.subarray(offset, offset + size),
      ));
    }
    return received;
  }

  const TAR = 'Salo2-macos-arm64.app.tar.gz';
  const ZIP = 'salo2-windows-x64.zip';
  const DMG = 'Salo2-macos-arm64.dmg';

  /** Tải lên 3 file (2 gói cập nhật + 1 bộ cài) và trả danh sách `files` cho commit. */
  async function stage(
    version: string,
    extra: Partial<CommitSalo2FileInput> = {},
  ) {
    const tar = Buffer.from(`tar of ${version} `.repeat(5));
    const zip = Buffer.from(`zip of ${version} `.repeat(3));
    const dmg = Buffer.from(`dmg of ${version}`);
    await upload(version, TAR, tar);
    await upload(version, ZIP, zip);
    await upload(version, DMG, dmg);
    const files: CommitSalo2FileInput[] = [
      {
        name: TAR,
        platform: 'macos-aarch64-tar',
        installer: null,
        sha256: sha(tar).toUpperCase(),
        sig: SIG,
        ...extra,
      },
      { name: ZIP, platform: 'windows-x86_64-zip', installer: null },
      {
        name: DMG,
        platform: null,
        installer: 'macos-arm64-dmg',
        size: dmg.length,
      },
    ];
    return { files, tar, zip, dmg };
  }

  describe('writeChunk', () => {
    it('ghép đủ các đoạn theo thứ tự', async () => {
      const data = Buffer.from('0123456789abcdefghij');
      expect(await upload('1.0.0', TAR, data)).toBe(20);
      expect(await fs.readFile(incomingPath('1.0.0', TAR))).toEqual(data);
    });

    it('gửi lại đoạn đã có (phản hồi bị mất) chỉ ghi phần thiếu', async () => {
      const data = Buffer.from('0123456789');
      await service.writeChunk('1.0.0', TAR, 0, data.subarray(0, 6));
      // Gửi lại đoạn 4..10 trong khi đã có 6 byte: chỉ nối 6..10.
      expect(
        await service.writeChunk('1.0.0', TAR, 4, data.subarray(4, 10)),
      ).toEqual({ received: 10 });
      // Gửi lại đoạn đã có trọn vẹn: không đổi gì.
      expect(
        await service.writeChunk('1.0.0', TAR, 2, data.subarray(2, 5)),
      ).toEqual({ received: 10 });
      expect(await fs.readFile(incomingPath('1.0.0', TAR))).toEqual(data);
    });

    it('thiếu phần trước đoạn → 409; offset 0 bắt đầu lại', async () => {
      await service.writeChunk('1.0.0', TAR, 0, Buffer.from('abc'));
      await expect(
        service.writeChunk('1.0.0', TAR, 5, Buffer.from('xyz')),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        service.writeChunk('1.0.0', ZIP, 1, Buffer.from('x')),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(
        await service.writeChunk('1.0.0', TAR, 0, Buffer.from('Z')),
      ).toEqual({ received: 1 });
      expect(await fs.readFile(incomingPath('1.0.0', TAR), 'utf8')).toBe('Z');
    });

    it('các đoạn gửi cùng lúc ghi lần lượt, không nối trùng', async () => {
      const data = Buffer.from('abcdefghijkl');
      await service.writeChunk('1.0.0', TAR, 0, data.subarray(0, 4));
      const results = await Promise.all([
        service.writeChunk('1.0.0', TAR, 4, data.subarray(4, 8)),
        service.writeChunk('1.0.0', TAR, 4, data.subarray(4, 8)),
        service.writeChunk('1.0.0', TAR, 8, data.subarray(8, 12)),
      ]);
      expect(results.map((r) => r.received)).toEqual([8, 8, 12]);
      expect(await fs.readFile(incomingPath('1.0.0', TAR))).toEqual(data);
    });

    it('từ chối phiên bản / tên / vị trí / đoạn rỗng', async () => {
      const one = Buffer.from('x');
      for (const call of [
        () => service.writeChunk('1.0', TAR, 0, one),
        () => service.writeChunk('../1.0.0', TAR, 0, one),
        () => service.writeChunk('1.0.0', '../evil.zip', 0, one),
        () => service.writeChunk('1.0.0', 'x.json', 0, one),
        () => service.writeChunk('1.0.0', TAR, -1, one),
        () => service.writeChunk('1.0.0', TAR, 1.5, one),
        () => service.writeChunk('1.0.0', TAR, 0, Buffer.alloc(0)),
        () => service.writeChunk('1.0.0', TAR, 300 * 1024 * 1024, one),
      ]) {
        await expect(call()).rejects.toBeInstanceOf(BadRequestException);
      }
      await expect(fs.readdir(join(dir, '.incoming'))).rejects.toThrow();
    });
  });

  describe('commit', () => {
    it('chuyển file vào <phiên bản>/, tự tính size + sha256, ghi releases.json, dọn .incoming', async () => {
      const { files, tar, zip, dmg } = await stage('1.0.2');
      const release = await service.commit(
        { version: '1.0.2', notes: '  - Mới  ', files },
        user,
      );
      expect(release).toMatchObject({
        version: '1.0.2',
        notes: '- Mới',
        uploadedBy: { id: 7, name: 'Diệp' },
      });
      expect(release.files).toEqual([
        {
          name: TAR,
          size: tar.length,
          sha256: sha(tar),
          platform: 'macos-aarch64-tar',
          installer: null,
          sig: SIG,
        },
        {
          name: ZIP,
          size: zip.length,
          sha256: sha(zip),
          platform: 'windows-x86_64-zip',
          installer: null,
          sig: null,
        },
        {
          name: DMG,
          size: dmg.length,
          sha256: sha(dmg),
          platform: null,
          installer: 'macos-arm64-dmg',
          sig: null,
        },
      ]);
      expect(await fs.readFile(join(dir, '1.0.2', TAR))).toEqual(tar);
      expect(await fs.readFile(join(dir, '1.0.2', DMG))).toEqual(dmg);
      expect(await fs.readdir(join(dir, '.incoming'))).toEqual([]);
      expect(await service.list()).toEqual([release]);
      // Không còn thư mục tạm / file tạm.
      expect((await fs.readdir(dir)).sort()).toEqual(
        ['.incoming', '1.0.2', 'releases.json'].sort(),
      );

      const manifest = await service.latestManifest();
      expect(Object.keys(manifest.platforms).sort()).toEqual([
        'macos-aarch64-tar',
        'windows-x86_64-zip',
      ]);
      expect(manifest.platforms['macos-aarch64-tar'].url).toBe(`1.0.2/${TAR}`);
    });

    it('phiên bản phải mới hơn bản mới nhất (409), kể cả -pre của cùng bản', async () => {
      await service.commit(
        { version: '1.0.2', files: (await stage('1.0.2')).files },
        user,
      );
      for (const version of ['1.0.2', '1.0.1', '1.0.2-rc.1']) {
        const { files } = await stage(version);
        await expect(
          service.commit({ version, files }, user),
        ).rejects.toBeInstanceOf(ConflictException);
        // File tải lên vẫn còn nguyên để sửa phiên bản hay gửi lại.
        expect(await fs.readFile(incomingPath(version, TAR))).toBeTruthy();
      }
      const { files } = await stage('1.0.10');
      await service.commit({ version: '1.0.10', files }, null);
      const list = await service.list();
      expect(list.map((r) => r.version)).toEqual(['1.0.10', '1.0.2']);
      expect(list[0].uploadedBy).toBeNull();
    });

    it('từ chối danh sách file sai (400), không đụng tới .incoming', async () => {
      const { files } = await stage('1.0.0');
      const bad: CommitSalo2FileInput[][] = [
        [],
        Array.from({ length: 13 }, (_, i) => ({
          name: `f${i}.zip`,
          installer: 'macos-arm64-dmg',
        })),
        // Nền tảng lạ.
        [{ ...files[0], platform: 'macos-arm64-tar' }],
        // Bộ cài lạ.
        [{ ...files[2], installer: 'linux-deb' }],
        // Cả hai vai trò / không vai trò nào.
        [{ ...files[0], installer: 'macos-arm64-dmg' }],
        [{ ...files[0], platform: null }],
        // Trùng nền tảng.
        [files[0], { ...files[1], platform: 'macos-aarch64-tar' }],
        // Trùng bộ cài.
        [
          files[2],
          { ...files[1], platform: null, installer: 'macos-arm64-dmg' },
        ],
        // Trùng tên.
        [files[0], { ...files[0], platform: 'macos-x86_64-tar' }],
        // Tên lạ / thoát thư mục.
        [{ ...files[0], name: '../x.zip' }],
        // sha256 / chữ ký sai định dạng.
        [{ ...files[0], sha256: 'xyz' }],
        [{ ...files[0], sig: 'abc' }],
      ];
      for (const list of bad) {
        await expect(
          service.commit({ version: '1.0.0', files: list }, user),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      await expect(
        service.commit({ version: '1.0', files }, user),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.commit(
          { version: '1.0.0', notes: 'x'.repeat(5001), files },
          user,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect((await fs.readdir(join(dir, '.incoming'))).length).toBe(3);
      expect(await service.list()).toEqual([]);
      // Bộ đúng vẫn đăng được sau đó.
      await service.commit({ version: '1.0.0', files }, user);
    });

    it('thiếu file / chưa nhận đủ → 400, các file khác còn nguyên', async () => {
      const { files } = await stage('1.0.0');
      await expect(
        service.commit(
          {
            version: '1.0.0',
            files: [
              ...files,
              { name: 'Salo2-Setup-x64.exe', installer: 'windows-x64-setup' },
            ],
          },
          user,
        ),
      ).rejects.toThrow(/Salo2-Setup-x64\.exe chưa được tải lên/);
      await expect(
        service.commit(
          { version: '1.0.0', files: [{ ...files[2], size: 999 }] },
          user,
        ),
      ).rejects.toThrow(/chưa nhận đủ/);
      expect((await fs.readdir(join(dir, '.incoming'))).length).toBe(3);
      expect(await fs.readdir(dir)).not.toContain('1.0.0');
    });

    it('sha256 không khớp → 400, trả file về .incoming, không ghi danh sách', async () => {
      const { files } = await stage('1.0.0');
      const wrong = [
        files[1],
        files[2],
        { ...files[0], sha256: 'f'.repeat(64) },
      ];
      await expect(
        service.commit({ version: '1.0.0', files: wrong }, user),
      ).rejects.toThrow(/SHA-256 không khớp/);
      expect((await fs.readdir(join(dir, '.incoming'))).sort()).toEqual(
        [TAR, ZIP, DMG].map((n) => `1.0.0__${n}`).sort(),
      );
      expect(await service.list()).toEqual([]);
      expect(
        (await fs.readdir(dir)).filter((n) => n.startsWith('.staging')),
      ).toEqual([]);
    });

    it('hai lần đăng cùng lúc xếp hàng: bản sau thấy bản trước', async () => {
      const a = await stage('1.0.0');
      const b = await stage('1.0.1');
      const results = await Promise.allSettled([
        service.commit({ version: '1.0.1', files: b.files }, user),
        service.commit({ version: '1.0.0', files: a.files }, user),
      ]);
      expect(results[0].status).toBe('fulfilled');
      expect(results[1].status).toBe('rejected');
      expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(
        ConflictException,
      );
    });

    it('dọn phần tải dở bỏ quá 1 ngày, giữ phần mới', async () => {
      await service.writeChunk('0.9.0', TAR, 0, Buffer.from('old'));
      await service.writeChunk('0.9.1', TAR, 0, Buffer.from('fresh'));
      const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
      await fs.utimes(incomingPath('0.9.0', TAR), old, old);
      const { files } = await stage('1.0.0');
      await service.commit({ version: '1.0.0', files }, user);
      expect(await fs.readdir(join(dir, '.incoming'))).toEqual([
        `0.9.1__${TAR}`,
      ]);
    });
  });

  describe('đọc / tải / gỡ', () => {
    it('chưa có bản nào: danh sách rỗng, latest.json → 404 đúng câu Salo2 hiển thị', async () => {
      expect(await service.list()).toEqual([]);
      await expect(service.latestManifest()).rejects.toThrow(
        new NotFoundException('POS chưa có bản phát hành Salo2 nào.'),
      );
    });

    it('fileRelativePath: chỉ file có thật với phiên bản + tên hợp lệ', async () => {
      const { files } = await stage('1.0.0');
      await service.commit({ version: '1.0.0', files }, user);
      await fs.writeFile(join(dir, 'secret.zip'), 'x');
      expect(await service.fileRelativePath('1.0.0', TAR)).toBe(`1.0.0/${TAR}`);
      for (const [v, n] of [
        ['1.0.0', 'nope.zip'],
        ['1.0.1', TAR],
        ['..', 'secret.zip'],
        ['1.0.0', '../secret.zip'],
        ['1.0.0', '..%2Fsecret.zip'],
        ['.incoming', `1.0.0__${TAR}`],
        ['1.0.0/..', 'secret.zip'],
        ['1.0.0', 'releases.json'],
      ]) {
        await expect(service.fileRelativePath(v, n)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      }
      // Thư mục (không phải file) cũng 404.
      await fs.mkdir(join(dir, '1.0.0', 'dir.zip'));
      await expect(
        service.fileRelativePath('1.0.0', 'dir.zip'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('gỡ bản: xoá khỏi danh sách và xoá thư mục; latest.json về bản trước', async () => {
      await service.commit(
        { version: '1.0.0', files: (await stage('1.0.0')).files },
        user,
      );
      await service.commit(
        { version: '1.1.0', files: (await stage('1.1.0')).files },
        user,
      );
      expect((await service.latestManifest()).version).toBe('1.1.0');

      expect(await service.remove('1.1.0')).toEqual({ version: '1.1.0' });
      expect((await service.list()).map((r) => r.version)).toEqual(['1.0.0']);
      await expect(fs.access(join(dir, '1.1.0'))).rejects.toThrow();
      expect((await service.latestManifest()).version).toBe('1.0.0');

      for (const v of ['1.1.0', '9.9.9', '..', 'x']) {
        await expect(service.remove(v)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      }
      // Gỡ xong thì đăng lại được đúng phiên bản đó.
      await service.commit(
        { version: '1.1.0', files: (await stage('1.1.0')).files },
        user,
      );
      expect((await service.list()).map((r) => r.version)).toEqual([
        '1.1.0',
        '1.0.0',
      ]);
    });
  });
});


describe('salo2FilesBase / salo2ReleasePage (URL tuyệt đối cho Salo2 1.0.1)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const util = require('./salo2-releases.util') as typeof import('./salo2-releases.util');

  it('theo Host của request: https, dev localhost thì http; env ghi đè; Host lạ → tương đối', () => {
    expect(util.salo2FilesBase('backendpos.hisweetievietnam.com', '')).toBe(
      'https://backendpos.hisweetievietnam.com/api/salo2-releases/files/',
    );
    expect(util.salo2FilesBase('localhost:3001', '')).toBe('http://localhost:3001/api/salo2-releases/files/');
    expect(util.salo2FilesBase('x', 'https://pos.example/api/')).toBe('https://pos.example/api/salo2-releases/files/');
    expect(util.salo2FilesBase('evil.com/../x', '')).toBe('');
    expect(util.salo2FilesBase(undefined, '')).toBe('');
  });

  it('manifest: url tuyệt đối khi có gốc, release_url là trang web POS', () => {
    const m = util.buildSalo2Manifest(
      {
        version: '1.0.2',
        notes: '',
        publishedAt: '2026-12-14T00:00:00.000Z',
        uploadedBy: null,
        files: [
          { name: 'Salo2-macos-arm64.app.tar.gz', size: 1, sha256: 'a'.repeat(64), platform: 'macos-aarch64-tar', installer: null, sig: null },
        ],
      },
      'https://pos.example/api/salo2-releases/files/',
      util.salo2ReleasePage('https://pos.example/'),
    );
    expect(m.platforms['macos-aarch64-tar'].url).toBe(
      'https://pos.example/api/salo2-releases/files/1.0.2/Salo2-macos-arm64.app.tar.gz',
    );
    expect(m.release_url).toBe('https://pos.example/cai-dat/ung-dung-salo');
    expect(util.salo2ReleasePage('')).toBe('');
  });
});
