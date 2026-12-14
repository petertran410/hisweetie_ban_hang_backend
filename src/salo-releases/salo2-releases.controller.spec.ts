import {
  ExecutionContext,
  ForbiddenException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request = require('supertest');
import { IS_PUBLIC_KEY } from '../auth/decorators/public.decorator';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import {
  Salo2ReleaseTokenGuard,
  isValidSalo2ReleaseToken,
} from './salo2-release-token.guard';
import { Salo2ReleasesController } from './salo2-releases.controller';
import {
  SALO2_RELEASES_DIR,
  Salo2ReleasesService,
} from './salo2-releases.service';

const TOKEN = 'ci-secret-token-0123456789';
const HEADER = 'X-Salo2-Release-Token';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
/** Đọc thân phản hồi nhị phân thành Buffer. */
const binary = (res: any, cb: (err: Error | null, body: Buffer) => void) => {
  const parts: Buffer[] = [];
  res.on('data', (c: Buffer) => parts.push(c));
  res.on('end', () => cb(null, Buffer.concat(parts)));
};

function contextWith(headers: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers }) }),
  } as unknown as ExecutionContext;
}

describe('Salo2ReleaseTokenGuard', () => {
  const guard = new Salo2ReleaseTokenGuard();
  const saved = process.env.SALO2_RELEASE_TOKEN;
  afterEach(() => {
    if (saved === undefined) delete process.env.SALO2_RELEASE_TOKEN;
    else process.env.SALO2_RELEASE_TOKEN = saved;
  });

  it('khoá đúng → cho qua', () => {
    process.env.SALO2_RELEASE_TOKEN = TOKEN;
    expect(
      guard.canActivate(contextWith({ 'x-salo2-release-token': TOKEN })),
    ).toBe(true);
  });

  it('khoá sai / thiếu / khác độ dài / dạng mảng → 403', () => {
    process.env.SALO2_RELEASE_TOKEN = TOKEN;
    for (const value of [
      undefined,
      '',
      'wrong',
      TOKEN + 'x',
      TOKEN.slice(0, -1) + 'X',
      [TOKEN],
    ]) {
      expect(() =>
        guard.canActivate(contextWith({ 'x-salo2-release-token': value })),
      ).toThrow(ForbiddenException);
    }
  });

  it('env chưa đặt / rỗng → đường CI tắt (403) dù gửi gì', () => {
    for (const env of [undefined, '', '   ']) {
      if (env === undefined) delete process.env.SALO2_RELEASE_TOKEN;
      else process.env.SALO2_RELEASE_TOKEN = env;
      for (const value of [undefined, '', env]) {
        expect(() =>
          guard.canActivate(contextWith({ 'x-salo2-release-token': value })),
        ).toThrow(/Chưa bật đăng bản Salo2 từ CI/);
      }
    }
  });

  it('isValidSalo2ReleaseToken', () => {
    expect(isValidSalo2ReleaseToken(TOKEN, TOKEN)).toBe(true);
    expect(isValidSalo2ReleaseToken(TOKEN, undefined)).toBe(false);
    expect(isValidSalo2ReleaseToken('', '')).toBe(false);
    expect(isValidSalo2ReleaseToken('ầ', 'aa')).toBe(false);
  });
});

describe('Salo2ReleasesController (metadata quyền)', () => {
  const reflector = new Reflector();
  const proto = Salo2ReleasesController.prototype;
  const meta = (key: string, handler: keyof Salo2ReleasesController) =>
    reflector.get(key, proto[handler] as (...args: unknown[]) => unknown);

  it('đọc / tải = salo:update; đăng / gỡ = salo:manage', () => {
    for (const h of ['list', 'latest', 'file'] as const) {
      expect(meta(PERMISSIONS_KEY, h)).toEqual(['salo:update']);
      expect(meta(IS_PUBLIC_KEY, h)).toBeUndefined();
    }
    for (const h of ['chunk', 'commit', 'remove'] as const) {
      expect(meta(PERMISSIONS_KEY, h)).toEqual(['salo:manage']);
      expect(meta(IS_PUBLIC_KEY, h)).toBeUndefined();
    }
  });

  it('đường CI: @Public + guard khoá riêng', () => {
    for (const h of ['ciChunk', 'ciCommit'] as const) {
      expect(meta(IS_PUBLIC_KEY, h)).toBe(true);
      expect(meta('__guards__', h)).toEqual([Salo2ReleaseTokenGuard]);
    }
  });
});

describe('Salo2ReleasesController (HTTP)', () => {
  let app: INestApplication;
  let dir: string;
  const saved = process.env.SALO2_RELEASE_TOKEN;
  const user = { id: 3, name: 'Quản lý' };

  beforeAll(async () => {
    process.env.SALO2_RELEASE_TOKEN = TOKEN;
    dir = await fs.mkdtemp(join(tmpdir(), 'salo2-http-'));
    const module = await Test.createTestingModule({
      controllers: [Salo2ReleasesController],
      providers: [
        Salo2ReleasesService,
        Salo2ReleaseTokenGuard,
        { provide: SALO2_RELEASES_DIR, useValue: dir },
      ],
    }).compile();
    app = module.createNestApplication();
    // JwtAuthGuard thật nằm ở AppModule; ở đây chỉ gắn người dùng cho route thường.
    app.use((req: any, _res: unknown, next: () => void) => {
      if (!req.path.includes('/ci/')) req.user = user;
      next();
    });
    // Giống main.ts.
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
    if (saved === undefined) delete process.env.SALO2_RELEASE_TOKEN;
    else process.env.SALO2_RELEASE_TOKEN = saved;
  });

  const http = () => request(app.getHttpServer());
  const TAR = 'Salo2-macos-x64.app.tar.gz';
  const EXE = 'Salo2-Setup-x64.exe';

  it('latest.json khi chưa có bản → 404 kèm câu Salo2 hiển thị', async () => {
    const res = await http().get('/salo2-releases/latest.json').expect(404);
    expect(res.body.message).toBe('POS chưa có bản phát hành Salo2 nào.');
  });

  it('CI: khoá sai → 403, không ghi gì', async () => {
    await http()
      .post('/salo2-releases/ci/chunks')
      .set(HEADER, 'wrong')
      .field('version', '2.0.0')
      .field('file', TAR)
      .field('offset', '0')
      .attach('chunk', Buffer.from('abc'), 'blob')
      .expect(403);
    await http()
      .post('/salo2-releases/ci/commit')
      .send({ version: '2.0.0', files: [] })
      .expect(403);
    await expect(fs.readdir(join(dir, '.incoming'))).rejects.toThrow();
  });

  it('CI: tải từng đoạn + commit, uploadedBy = GitHub Actions; latest.json + tải file có Range', async () => {
    const tar = Buffer.from('0123456789'.repeat(10));
    const exe = Buffer.from('MZ installer');
    const send = (file: string, offset: number, data: Buffer) =>
      http()
        .post('/salo2-releases/ci/chunks')
        .set(HEADER, TOKEN)
        .field('version', '2.0.0')
        .field('file', file)
        .field('offset', String(offset))
        .attach('chunk', data, 'blob');

    expect((await send(TAR, 0, tar.subarray(0, 60)).expect(200)).body).toEqual({
      received: 60,
    });
    await send(TAR, 70, tar.subarray(70)).expect(409);
    expect((await send(TAR, 60, tar.subarray(60)).expect(200)).body).toEqual({
      received: 100,
    });
    await send(EXE, 0, exe).expect(200);

    const commit = await http()
      .post('/salo2-releases/ci/commit')
      .set(HEADER, TOKEN)
      .send({
        version: '2.0.0',
        notes: 'Bản CI',
        files: [
          {
            name: TAR,
            platform: 'macos-x86_64-tar',
            installer: null,
            size: tar.length,
            sha256: sha(tar),
            sig: 'B'.repeat(86) + '==',
          },
          { name: EXE, platform: null, installer: 'windows-x64-setup' },
        ],
      })
      .expect(201);
    expect(commit.body).toEqual({
      version: '2.0.0',
      publishedAt: expect.any(String),
    });

    const list = await http().get('/salo2-releases').expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].uploadedBy).toEqual({ id: 0, name: 'GitHub Actions' });
    expect(list.body[0].files[0]).not.toHaveProperty('sig');

    const latest = await http().get('/salo2-releases/latest.json').expect(200);
    expect(latest.headers['cache-control']).toBe('private, no-store');
    expect(latest.body.platforms).toEqual({
      'macos-x86_64-tar': {
        // URL tuyệt đối theo Host của request (Salo2 1.0.1 chỉ nhận URL tuyệt đối)
        url: expect.stringMatching(new RegExp(`^http://127\\.0\\.0\\.1:\\d+/api/salo2-releases/files/2\\.0\\.0/${TAR.replace(/\./g, '\\.')}$`)),
        sha256: sha(tar),
        sig: 'B'.repeat(86) + '==',
        size: 100,
      },
    });

    const full = await http()
      .get(`/salo2-releases/files/2.0.0/${TAR}`)
      .buffer(true)
      .parse(binary)
      .expect(200);
    expect(full.body).toEqual(tar);
    expect(full.headers['cache-control']).toBe('private, no-store');

    const part = await http()
      .get(`/salo2-releases/files/2.0.0/${TAR}`)
      .set('Range', 'bytes=10-19')
      .buffer(true)
      .parse(binary)
      .expect(206);
    expect(part.body.toString()).toBe('0123456789');

    await http().get('/salo2-releases/files/2.0.0/nope.zip').expect(404);
    await http()
      .get('/salo2-releases/files/..%2F..%2Fetc/passwd.zip')
      .expect(404);
    await http()
      .get(`/salo2-releases/files/2.0.0/..%2F..%2Freleases.json`)
      .expect(404);
  });

  it('JSON commit: trường lạ / file lồng sai → 400 (whitelist + forbidNonWhitelisted)', async () => {
    await http()
      .post('/salo2-releases/commit')
      .send({
        version: '3.0.0',
        files: [{ name: TAR, platform: 'macos-x86_64-tar' }],
        extra: 1,
      })
      .expect(400);
    await http()
      .post('/salo2-releases/commit')
      .send({
        version: '3.0.0',
        files: [{ name: TAR, platform: 'macos-x86_64-tar', evil: 1 }],
      })
      .expect(400);
    await http()
      .post('/salo2-releases/commit')
      .send({ version: '3.0.0', files: [{ name: TAR, platform: 'bsd' }] })
      .expect(400);
    await http()
      .post('/salo2-releases/commit')
      .send({
        version: 'v3',
        files: [{ name: TAR, platform: 'macos-x86_64-tar' }],
      })
      .expect(400);
    await http()
      .post('/salo2-releases/chunks')
      .field('version', '3.0.0')
      .field('file', '../x.zip')
      .field('offset', '0')
      .attach('chunk', Buffer.from('x'), 'blob')
      .expect(400);
    await http()
      .post('/salo2-releases/chunks')
      .field('version', '3.0.0')
      .field('file', TAR)
      .field('offset', '0')
      .expect(400);
  });

  it('commit bản cũ hơn → 409; gỡ bản → 200, gỡ lại → 404', async () => {
    await http()
      .post('/salo2-releases/chunks')
      .field('version', '1.9.9')
      .field('file', TAR)
      .field('offset', '0')
      .attach('chunk', Buffer.from('old'), 'blob')
      .expect(200);
    await http()
      .post('/salo2-releases/commit')
      .send({
        version: '1.9.9',
        files: [{ name: TAR, platform: 'macos-x86_64-tar' }],
      })
      .expect(409);

    await http().delete('/salo2-releases/2.0.0').expect(200);
    await http().delete('/salo2-releases/2.0.0').expect(404);
    await http().get('/salo2-releases/latest.json').expect(404);
    await http().get(`/salo2-releases/files/2.0.0/${TAR}`).expect(404);
  });
});
