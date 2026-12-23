import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import * as fs from 'fs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  isProxyableMediaUrl,
  isZaloMediaUrl,
  mentionInfoFor,
  safeFileName,
  SmaxChatService,
  vietQrUrl,
} from './smax-chat.service';

const PAGE = 'zlw693698651694262958';
const pages = [
  { pid: PAGE, name: 'Diệp Trà Cs', platform: 'zaloweb', connectionError: null },
  {
    pid: 'zlwBROKEN',
    name: 'Vân Anh',
    platform: 'zaloweb',
    connectionError: { note: 'token', at: null },
  },
  { pid: 'zlOA', name: 'Lermao OA', platform: 'zalo', connectionError: null },
  { pid: 'fbPAGE', name: 'LerMao Fanpage', platform: 'facebook', connectionError: null },
];
const links: Record<string, number> = { [PAGE]: 1, zlwBROKEN: 1, zlOA: 1, fbPAGE: 1, zlwOTHER: 2 };
const contacts = [
  { id: 10, customerId: 5, kind: 'user', zaloId: '1239621715347596858' },
  { id: 11, customerId: 5, kind: 'group', zaloId: '2395241168877084467' },
  { id: 12, customerId: 6, kind: 'user', zaloId: '999999' },
];
const actor = { id: 1, name: 'Admin', canViewDebt: true };
// Tài khoản Zalo đã đăng nhập Salo / Salo2 và liên kết người dùng POS (`salo_links`): user 2 ↔ tài khoản của PAGE
const saloLinks = [{ id: 1, userId: 2, zaloUserId: '693698651694262958' }];

const makeService = (env: Record<string, string> = {}) => {
  const prisma = {
    smaxChannelUser: {
      findUnique: jest.fn(({ where: { pagePid_userId: k } }) =>
        Promise.resolve(links[k.pagePid] === k.userId ? { pagePid: k.pagePid, userId: k.userId } : null),
      ),
      findMany: jest.fn(),
    },
    saloLink: {
      findFirst: jest.fn(({ where }) =>
        Promise.resolve(saloLinks.find((l) => l.userId === where.userId && l.zaloUserId === where.zaloUserId) ?? null),
      ),
    },
    customerZaloContact: {
      findUnique: jest.fn(({ where }) =>
        Promise.resolve(contacts.find((c) => c.id === where.id) ?? null),
      ),
      findMany: jest.fn(({ where }) =>
        Promise.resolve(contacts.filter((c) => c.customerId === where.customerId)),
      ),
    },
    customer: { findUnique: jest.fn().mockResolvedValue({ code: 'TOANTEST', totalDebt: 1250000 }) },
    invoice: {
      findMany: jest.fn(({ where }) =>
        Promise.resolve(
          [7, 8]
            .map((id) => ({ id, code: `HD00000${id}` }))
            .filter((d) => (where.id ? (where.id.in as number[]).includes(d.id) : (where.code.in as string[]).includes(d.code))),
        ),
      ),
    },
    order: {
      findMany: jest.fn(({ where }) =>
        Promise.resolve(
          [7, 8]
            .map((id) => ({ id, code: `DH00000${id}` }))
            .filter((d) => (where.id ? (where.id.in as number[]).includes(d.id) : (where.code.in as string[]).includes(d.code))),
        ),
      ),
    },
    consignment: {
      findMany: jest.fn(({ where }) =>
        Promise.resolve(
          [3]
            .map((id) => ({ id, code: `KG00000${id}` }))
            .filter((d) => (where.id ? (where.id.in as number[]).includes(d.id) : (where.code.in as string[]).includes(d.code))),
        ),
      ),
    },
    leadConversation: { findMany: jest.fn().mockResolvedValue([]) },
    branch: {
      findUnique: jest.fn(({ where }) =>
        Promise.resolve({ 6: { name: 'Kho Hà Nội' }, 1: { name: 'Kho Sài Gòn' }, 4: { name: 'Văn phòng Hà Nội' } }[where.id] ?? null),
      ),
    },
    user: {
      findMany: jest.fn(({ where }) =>
        Promise.resolve(
          [
            { id: 50, name: 'Kho HN', larkUserId: 'ou_hn' },
            { id: 56, name: 'Kho SG', larkUserId: 'ou_sg' },
            { id: 16, name: 'Nguyễn Huyền Trang', larkUserId: 'ou_kt' },
          ].filter((u) =>
            where.OR
              ? where.OR[0].larkUserId.in.includes(u.larkUserId) || where.OR[1].name.in.includes(u.name)
              : !where.id || where.id.in.includes(u.id),
          ),
        ),
      ),
    },
    packingSlipImage: {
      findMany: jest.fn(({ where }) =>
        Promise.resolve(
          [
            { id: 31, imageUrl: 'https://backendpos.hisweetievietnam.com/uploads/bao-don/a.jpg' },
            { id: 32, imageUrl: 'https://backendpos.hisweetievietnam.com/uploads/bao-don/b.jpg' },
          ].filter((r) => where.id.in.includes(r.id)),
        ),
      ),
    },
    productImage: {
      findMany: jest.fn(({ where }) =>
        Promise.resolve(
          [
            { id: 1, image: 'https://pos.example.com/uploads/products/a.jpg' },
            { id: 2, image: '/uploads/products/local.jpg' },
          ].filter((r) => where.id.in.includes(r.id)),
        ),
      ),
    },
    aiThreadLabel: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    userBankAccount: {
      findUnique: jest.fn().mockResolvedValue({
        bankAccount: { bankName: 'MB', bankCode: 'MB', accountNumber: '3095686868', accountHolder: 'DIEP TRA' },
      }),
    },
  };
  const api = {
    listPages: jest.fn().mockResolvedValue(pages),
    getThread: jest.fn().mockResolvedValue({
      tid: 'zlw2395241168877084467',
      name: 'Nguyễn Toàn test group',
      chatType: 'group',
      members: { zlw1239621715347596858: 'Nguyễn Toàn' },
      memberAvatars: { zlw1239621715347596858: 'https://ava/1.jpg' },
    }),
    getMessages: jest.fn().mockResolvedValue([]),
    reactMessage: jest.fn().mockResolvedValue(undefined),
    getZaloAliases: jest.fn().mockResolvedValue(new Map()),
    renameCustomer: jest.fn((_p: string, _c: string, name: string) => Promise.resolve(name)),
    listStorage: jest.fn().mockResolvedValue([]),
    uploadStorage: jest.fn().mockResolvedValue([{ id: 'x' }]),
    deleteStorage: jest.fn().mockResolvedValue(undefined),
    getMessageStates: jest.fn().mockResolvedValue(null),
    messageAction: jest.fn().mockResolvedValue(undefined),
    listFriendAvatars: jest.fn().mockResolvedValue({ zlwX: 'https://ava/x-moi.jpg' }),
    canReact: true,
    sendZaloweb: jest.fn().mockResolvedValue({ ok: true }),
    sendThreadMessage: jest.fn().mockResolvedValue({ ok: true }),
    findFriendByPhone: jest.fn().mockResolvedValue(null),
    getFriendStatus: jest.fn().mockResolvedValue({ isFriend: true, isRequested: false, isRequesting: false }),
    requestFriend: jest.fn().mockResolvedValue({}),
    undoRequestFriend: jest.fn().mockResolvedValue({}),
    bizAlias: 'dieptra',
    listGroupThreads: jest.fn().mockResolvedValue([
      { zaloId: '2395241168877084467', name: 'test group', memberPids: ['zlw1239621715347596858', 'zlwX'], lastMessageAt: null, avatar: null, memberPreview: [] },
      { zaloId: '777', name: 'Cộng đồng', memberPids: ['zlw1239621715347596858', 'zlwY', 'zlwZ'], lastMessageAt: null, avatar: null, memberPreview: [] },
      { zaloId: '888', name: 'Nhóm khác', memberPids: ['zlwY'], lastMessageAt: null },
    ]),
  };
  const audit = { create: jest.fn().mockResolvedValue({}) };
  const config = { get: (k: string) => env[k] };
  const departments: Record<string, string[]> = { 'Kho Hà Nội': ['ou_hn'], 'Kho Sài Gòn': ['ou_sg'] };
  const lark = {
    openIdsInDepartments: jest.fn(async (names: string[]) => new Set(names.flatMap((n) => departments[n] ?? []))),
  };
  return {
    service: new SmaxChatService(prisma as any, api as any, audit as any, {} as any, config as any, lark as any),
    api,
    audit,
    lark,
    prisma,
  };
};

describe('SmaxChatService', () => {
  it('getMessages: tid = "zlw" + ID Zalo, chuẩn hoá & khử trùng theo pid', async () => {
    const { service, api } = makeService();
    api.getMessages.mockResolvedValue([
      { id: 'b', pid: 'm2', type: 'zaloweb_message', message: 'ok', sender_pid: PAGE, created_at: '2026-10-26T02:00:00Z' },
      { id: 'a', pid: 'm1', type: 'zaloweb_message', message: 'ok', sender_pid: 'zlw1239621715347596858', created_at: '2026-10-26T01:00:00Z', zaloweb: { group_layout_id: 'L1', sticker_id: '21237', attachments: [{ url: 'u', type: 'photo' }] } },
      { id: 'b2', pid: 'm2', type: 'zaloweb_message', message: 'ok', sender_pid: PAGE, created_at: '2026-10-26T02:00:00Z' },
    ]);

    const res = await service.getMessages(5, actor, PAGE, 11);

    expect(api.getMessages).toHaveBeenCalledWith(PAGE, 'zlw2395241168877084467', undefined);
    expect(res.thread).toEqual({ name: 'Nguyễn Toàn test group', chatType: 'group' });
    expect(res.senders).toEqual({ zlw1239621715347596858: { name: 'Nguyễn Toàn', avatar: 'https://ava/1.jpg' } });
    expect(res.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(res.messages[0]).toMatchObject({ fromMe: false, senderPid: 'zlw1239621715347596858', senderName: 'Nguyễn Toàn', albumId: 'L1', stickerId: '21237', attachments: [{ url: 'u', thumbnail: null, title: '', type: 'photo' }] });
    expect(res.messages[1]).toMatchObject({ fromMe: true, senderName: null, albumId: null });
  });

  it('getMessages: avatar người gửi ưu tiên ảnh bạn bè của kênh (ảnh thread Smax hay hết hạn)', async () => {
    const { service, api } = makeService();
    api.listFriendAvatars.mockResolvedValue({ zlw1239621715347596858: 'https://ava/1-moi.jpg' });
    api.getMessages.mockResolvedValue([]);
    // Lần đầu: danh sách bạn bè đang tải ngầm → tạm dùng ảnh thread
    expect((await service.getMessages(5, actor, PAGE, 11)).senders).toEqual({
      zlw1239621715347596858: { name: 'Nguyễn Toàn', avatar: 'https://ava/1.jpg' },
    });
    await new Promise((r) => setImmediate(r));
    expect((await service.getMessages(5, actor, PAGE, 11)).senders).toEqual({
      zlw1239621715347596858: { name: 'Nguyễn Toàn', avatar: 'https://ava/1-moi.jpg' },
    });
    expect(api.listFriendAvatars).toHaveBeenCalledTimes(1);
  });

  it('normalize: ảnh/tệp/sticker Facebook (mime_type, url_preview, name, facebook.sticker)', () => {
    const { service } = makeService();
    const base = { type: 'facebook_message', platform: 'facebook', sender_pid: 'fbU', created_at: '2026-11-03T06:00:00Z' };
    const [img, file, sticker] = service.normalize(
      [
        {
          ...base,
          id: '1',
          pid: 'm1',
          facebook: { attachments: [{ mime_type: 'image', url: 'https://cdn/a.png', url_preview: 'https://cdn/a-s.png' }] },
        },
        {
          ...base,
          id: '2',
          pid: 'm2',
          created_at: '2026-11-03T06:01:00Z',
          facebook: { attachments: [{ mime_type: 'application/pdf', url: 'https://cdn/b.pdf', name: 'bao-gia.pdf' }] },
        },
        {
          ...base,
          id: '3',
          pid: 'm3',
          created_at: '2026-11-03T06:02:00Z',
          facebook: {
            sticker: 'https://fbcdn/s.png',
            attachments: [{ name: 'sticker-1', mime_type: 'image/png', url: 'https://fbcdn/s.png' }],
          },
        },
      ] as any,
      'fbPAGE',
      {},
    );
    expect(img.attachments).toEqual([{ url: 'https://cdn/a.png', thumbnail: 'https://cdn/a-s.png', title: '', type: 'image' }]);
    expect(file.attachments).toEqual([{ url: 'https://cdn/b.pdf', thumbnail: null, title: 'bao-gia.pdf', type: 'file' }]);
    expect(sticker.stickerImage).toBe('https://fbcdn/s.png');
    expect(sticker.attachments).toEqual([]);
  });

  it('normalize: sticker Zalo OA (attachment type "sticker") → stickerImage, không hiện "Tệp đính kèm"', () => {
    const { service } = makeService();
    const url = 'https://zalo-api.zadn.vn/api/emoticon/oasticker?eid=1&size=130';
    const [m] = service.normalize(
      [
        {
          id: '1',
          pid: 'zlA',
          type: 'zalo_message',
          platform: 'zalo',
          sender_pid: 'zlU',
          created_at: '2026-11-07T04:31:32Z',
          zalo: { id: 'A', attachments: [{ url, type: 'sticker' }] },
        },
      ] as any,
      'zlPAGE',
      {},
    );
    expect(m.stickerImage).toBe(url);
    expect(m.attachments).toEqual([]);
  });

  describe('Thư viện Smax', () => {
    const CDN = 'https://cdn-vn.smax.in/s04/smaxai/bizs/68bb9e0029a67b92c1bf71f3/gallery/1-a.png?expire=1&signature=x';
    afterEach(() => jest.restoreAllMocks());

    it('libraryFiles: map tệp, chỉ giữ link CDN Smax, cursor = created_at tệp cuối khi đủ trang', async () => {
      const { service, api } = makeService();
      const rows = Array.from({ length: 30 }, (_, i) => ({
        id: `s${i}`, name: `a${i}.png`, mime: 'image/png', size: 10, url: CDN, created_at: `2026-11-07T09:00:${String(59 - i).padStart(2, '0')}Z`,
      }));
      rows[3].url = 'https://evil.example/x.png';
      api.listStorage.mockResolvedValue(rows);
      const res = await service.libraryFiles({ albumId: 'g1', keyword: ' cat ', type: 'image' });
      expect(api.listStorage).toHaveBeenCalledWith({ groupId: 'g1', name: 'cat', type: 'image', cursor: undefined, limit: 30 });
      expect(res.files).toHaveLength(29);
      expect(res.files[0]).toEqual({ id: 's0', name: 'a0.png', mime: 'image/png', size: 10, url: CDN, createdAt: rows[0].created_at });
      expect(res.nextCursor).toBe(new Date(rows[29].created_at).getTime());
      api.listStorage.mockResolvedValue(rows.slice(0, 5));
      expect((await service.libraryFiles({})).nextCursor).toBeNull();
    });

    const ACTOR = { id: 1, name: 'Admin' } as any;
    const ALBUM = '698047d04657dc2d1fbf965e';
    const file = (name: string, mimetype: string, size = 3) =>
      ({ originalname: name, mimetype, size, buffer: Buffer.alloc(size) }) as Express.Multer.File;

    it('libraryUpload: tải lên album đang xem, ghi audit; chặn loại tệp lạ / album sai', async () => {
      const { service, api, audit } = makeService();
      await expect(service.libraryUpload(ACTOR, [file('a.exe', 'application/x-msdownload')])).rejects.toThrow('Không hỗ trợ loại tệp');
      await expect(service.libraryUpload(ACTOR, [file('a.png', 'image/png')], 'bad album')).rejects.toThrow('Album không hợp lệ');
      expect(api.uploadStorage).not.toHaveBeenCalled();
      await expect(service.libraryUpload(ACTOR, [file('Bảng giá.png', 'image/png')], ALBUM)).resolves.toEqual({ uploaded: 1 });
      expect(api.uploadStorage).toHaveBeenCalledWith([{ buffer: expect.any(Buffer), name: 'Bảng giá.png', mime: 'image/png' }], ALBUM);
      expect(audit.create.mock.calls.at(-1)[0]).toMatchObject({ actionCode: 'SMAX_LIBRARY_UPLOAD', entityType: 'smax_library', entityId: ALBUM });
    });

    it('libraryDelete: xoá theo id Smax, ghi audit kèm tên tệp; id sai → 400', async () => {
      const { service, api, audit } = makeService();
      await expect(service.libraryDelete(ACTOR, [{ id: '../x' }])).rejects.toBeInstanceOf(BadRequestException);
      await service.libraryDelete(ACTOR, [{ id: ALBUM, name: 'a.png' }, { id: ALBUM }]);
      expect(api.deleteStorage).toHaveBeenCalledWith([ALBUM]);
      expect(audit.create.mock.calls.at(-1)[0]).toMatchObject({ actionCode: 'SMAX_LIBRARY_DELETE', actionType: 'DELETE' });
    });

    it('importLibraryFiles: chỉ nhận link Thư viện Smax; tải về rồi lưu như tệp tải lên', async () => {
      const { service } = makeService();
      await expect(service.importLibraryFiles([{ url: 'https://evil.example/a.png', name: 'a.png' }])).rejects.toBeInstanceOf(BadRequestException);
      jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response(Buffer.from('img'), { status: 200, headers: { 'content-type': 'image/png' } }),
      );
      const upload = jest.spyOn(service, 'uploadAttachments').mockResolvedValue([{ path: 'smax-chat/x.png' }] as any);
      await expect(service.importLibraryFiles([{ url: CDN, name: 'catalogue.png', mime: 'image/jpeg' }])).resolves.toEqual([{ path: 'smax-chat/x.png' }]);
      expect(upload.mock.calls[0][0][0]).toMatchObject({ originalname: 'catalogue.png', mimetype: 'image/png', size: 3 });
    });
  });

  describe('công bố sản phẩm', () => {
    const STORED = '1796192399593-1901d3d12bf9aa72.pdf';
    const URL = `https://pos.example/uploads/products/cong-bo/${STORED}`;
    let root: string;
    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'cong-bo-'));
      mkdirSync(join(root, 'uploads/products/cong-bo'), { recursive: true });
      jest.spyOn(process, 'cwd').mockReturnValue(root);
    });
    afterEach(() => {
      jest.restoreAllMocks();
      rmSync(root, { recursive: true, force: true });
    });
    const withDoc = (doc: { url: string; originalName: string | null } | null) => {
      const { service, prisma } = makeService();
      (prisma as any).productDocument = {
        findUnique: jest.fn().mockResolvedValue(doc && { ...doc, product: { code: 'SP007602' } }),
      };
      (service as any).uploads = { getFileUrl: (n: string, d: string) => `https://pos.example/uploads/${d}/${n}` };
      return service;
    };

    it('chép PDF sang tệp đính kèm mang tên gốc; gửi lại dùng chung 1 bản', async () => {
      writeFileSync(join(root, 'uploads/products/cong-bo', STORED), 'pdf');
      const service = withDoc({ url: URL, originalName: 'Nho xanh đóng lon.pdf' });
      const first = await service.attachPublication(1);
      expect(first).toMatchObject({
        path: 'smax-chat/1901d3d12bf9aa72/Nho-xanh-dong-lon.pdf',
        kind: 'file',
        name: 'Nho xanh đóng lon.pdf',
        size: 3,
      });
      expect(readFileSync(join(root, 'uploads', first.path), 'utf8')).toBe('pdf');
      await expect(service.attachPublication(1)).resolves.toEqual(first);
    });

    it('chép lại khi bản sao dở dang; thiếu tên gốc → theo mã hàng', async () => {
      writeFileSync(join(root, 'uploads/products/cong-bo', STORED), 'pdf');
      const service = withDoc({ url: URL, originalName: null });
      const { path } = await service.attachPublication(1);
      expect(path).toBe('smax-chat/1901d3d12bf9aa72/Cong-bo-SP007602.pdf');
      writeFileSync(join(root, 'uploads', path), 'p');
      await service.attachPublication(1);
      expect(readFileSync(join(root, 'uploads', path), 'utf8')).toBe('pdf');
    });

    it('không có / file mất / ngoài thư mục công bố → báo không tìm thấy', async () => {
      await expect(withDoc(null).attachPublication(1)).rejects.toBeInstanceOf(NotFoundException);
      await expect(withDoc({ url: URL, originalName: 'a.pdf' }).attachPublication(1)).rejects.toThrow('không còn trên máy chủ');
      await expect(
        withDoc({ url: 'https://pos.example/uploads/products/cong-bo/../../.env', originalName: 'a.pdf' }).attachPublication(1),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('getMessages: Smax lỗi khi lấy thread vẫn trả tin nhắn', async () => {
    const { service, api } = makeService();
    api.getThread.mockRejectedValue(new Error('Smax 500'));
    api.getMessages.mockResolvedValue([
      { id: 'a', pid: 'm1', type: 'zaloweb_message', message: 'hi', sender_pid: PAGE, created_at: '2026-10-26T01:00:00Z' },
    ]);

    const res = await service.getMessages(5, actor, PAGE, 10);

    expect(res.thread).toBeNull();
    expect(res.messages).toHaveLength(1);
  });

  it('lookupByPhone: tách SĐT VN đầu tiên, đổi sang 84…', async () => {
    const { service, api } = makeService();
    for (const raw of ['0901391300.1', '090 139 1300', '090.139.1300', '+84 901 391 300']) {
      await service.lookupByPhone(1, PAGE, raw);
    }
    expect(api.findFriendByPhone.mock.calls.map((c) => c[1])).toEqual(
      Array(4).fill('84901391300'),
    );
    await expect(service.lookupByPhone(1, PAGE, '12345')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('scanSharedGroups: lọc nhóm có khách, đánh dấu đã lưu, cache chỉ mục theo kênh', async () => {
    const { service, api } = makeService();

    const res = await service.scanSharedGroups(5, 1, PAGE);
    await service.scanSharedGroups(5, 1, PAGE);

    expect(res.groups).toEqual([
      { zaloId: '2395241168877084467', name: 'test group', memberCount: 2, lastMessageAt: null, avatar: null, memberPreview: [], saved: true },
      { zaloId: '777', name: 'Cộng đồng', memberCount: 3, lastMessageAt: null, avatar: null, memberPreview: [], saved: false },
    ]);
    expect(res.truncated).toBe(false);
    expect(api.listGroupThreads).toHaveBeenCalledTimes(1);

    await service.scanSharedGroups(5, 1, PAGE, true);
    expect(api.listGroupThreads).toHaveBeenCalledTimes(2);
  });

  it('scanSharedGroups: khách chưa có ID Zalo cá nhân → 400', async () => {
    const { service } = makeService();
    await expect(service.scanSharedGroups(7, 1, PAGE)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('chặn kênh không thuộc người gọi, ID Zalo cá nhân dùng với kênh OA, contact của khách khác', async () => {
    const { service } = makeService();
    await expect(service.getMessages(5, actor, 'zlwOTHER', 10)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.getMessages(5, actor, 'zlwNOPE', 10)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.getMessages(5, actor, 'zlOA', 10)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.getMessages(5, actor, PAGE, 12)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('send: chặn kênh mất kết nối và yêu cầu xác nhận ở môi trường thử nghiệm', async () => {
    const { service, api } = makeService();
    await expect(
      service.sendMessage(5, actor, { pagePid: 'zlwBROKEN', contactId: 10, text: 'hi', confirmed: true }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: 'hi' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(api.sendZaloweb).not.toHaveBeenCalled();
  });

  it('send: gửi uid cho chat trực tiếp, grid cho nhóm, ghi audit log', async () => {
    const { service, api, audit } = makeService();
    await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: ' chào ', confirmed: true });
    await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 11, text: 'nhóm', confirmed: true });

    expect(api.sendZaloweb).toHaveBeenNthCalledWith(1, PAGE, { uid: '1239621715347596858' }, { message: 'chào' });
    expect(api.sendZaloweb).toHaveBeenNthCalledWith(2, PAGE, { grid: '2395241168877084467' }, { message: 'nhóm' });
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'SMAX_CHAT_SEND', entityCode: 'TOANTEST', userId: 1 }),
    );
  });

  it('tag thành viên: nhóm Zalo gửi kèm mentionInfo (vị trí theo text đã trim); chat trực tiếp bỏ qua', async () => {
    const { service, api } = makeService();
    const mentions = [{ uid: '8480515010592', pos: 2, len: 12 }];
    await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 11, text: '  @Nguyễn Hằng gửi GPKD', mentions, confirmed: true });
    await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: '  @Nguyễn Hằng gửi GPKD', mentions, confirmed: true });

    expect(api.sendZaloweb).toHaveBeenNthCalledWith(1, PAGE, { grid: '2395241168877084467' }, {
      message: '@Nguyễn Hằng gửi GPKD',
      mentionInfo: JSON.stringify([{ pos: 0, uid: '8480515010592', len: 12, type: 0 }]),
    });
    expect(api.sendZaloweb).toHaveBeenNthCalledWith(2, PAGE, { uid: '1239621715347596858' }, { message: '@Nguyễn Hằng gửi GPKD' });
  });

  it('mentionInfoFor: bỏ tag lệch vị trí / vượt độ dài / chồng nhau', () => {
    expect(mentionInfoFor('chào', [{ uid: '123', pos: 0, len: 3 }])).toBeUndefined();
    expect(mentionInfoFor('@An', [{ uid: '123', pos: 0, len: 9 }])).toBeUndefined();
    expect(
      JSON.parse(
        mentionInfoFor('@An @Bình', [
          { uid: '222', pos: 4, len: 5 },
          { uid: '111', pos: 0, len: 3 },
          { uid: '333', pos: 1, len: 3 },
        ])!,
      ),
    ).toEqual([
      { pos: 0, uid: '111', len: 3, type: 0 },
      { pos: 4, uid: '222', len: 5, type: 0 },
    ]);
  });

  it('production không cần confirmed; giới hạn 20 tin/phút/người', async () => {
    const { service, api } = makeService({ NODE_ENV: 'production' });
    for (let i = 0; i < 20; i++) {
      await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: `t${i}` });
    }
    await expect(
      service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: 'quá' }),
    ).rejects.toMatchObject({ status: 429 });
    expect(api.sendZaloweb).toHaveBeenCalledTimes(20);
  });

  describe('gửi kèm tệp', () => {
    const env = { SMAX_MEDIA_PUBLIC_URL: 'https://pos.example.com/' };
    const img = (n: string) => ({ path: `smax-chat/${n}.jpg`, kind: 'image' as const, name: `${n}.jpg` });
    const pdf = { path: 'smax-chat/bao-gia.pdf', kind: 'file' as const, name: 'bao-gia.pdf' };
    let exists: jest.SpyInstance;
    beforeEach(() => {
      exists = jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    });
    afterEach(() => exists.mockRestore());

    it('chữ 1 tin, ảnh gom 1 tin (album), mỗi tệp 1 tin riêng', async () => {
      const { service, api, audit } = makeService(env);
      await service.sendMessage(5, actor, {
        pagePid: PAGE,
        contactId: 10,
        text: 'Báo giá',
        attachments: [img('a'), pdf, img('b')],
        confirmed: true,
      });

      const u = 'https://pos.example.com/uploads/smax-chat';
      expect(api.sendZaloweb.mock.calls.map((c) => c[2])).toEqual([
        { message: 'Báo giá' },
        { images: [`${u}/a.jpg`, `${u}/b.jpg`] },
        { file: `${u}/bao-gia.pdf` },
      ]);
      expect(audit.create.mock.calls[0][0].metadata).toMatchObject({ sentParts: 3, totalParts: 3 });
    });

    it('chỉ có tệp, không có chữ → chỉ gửi tệp', async () => {
      const { service, api } = makeService(env);
      await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, attachments: [pdf], confirmed: true });
      expect(api.sendZaloweb.mock.calls.map((c) => c[2])).toEqual([
        { file: 'https://pos.example.com/uploads/smax-chat/bao-gia.pdf' },
      ]);
    });

    it('lỗi giữa chừng → báo đã gửi bao nhiêu phần, vẫn ghi audit', async () => {
      const { service, api, audit } = makeService(env);
      api.sendZaloweb.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Smax: không kết nối được'));
      await expect(
        service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: 'x', attachments: [pdf], confirmed: true }),
      ).rejects.toMatchObject({ status: 502, message: expect.stringContaining('Đã gửi 1/2 phần') });
      expect(audit.create.mock.calls[0][0].metadata).toMatchObject({ sentParts: 1, totalParts: 2 });
    });

    it('chặn đường dẫn lạ / thiếu domain công khai', async () => {
      const { service, api } = makeService(env);
      for (const path of ['../.env', 'other/x.jpg', 'https://evil.com/x.jpg']) {
        await expect(
          service.sendMessage(5, actor, {
            pagePid: PAGE, contactId: 10, attachments: [{ path, kind: 'image', name: 'x' }], confirmed: true,
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      const local = makeService({ SMAX_MEDIA_PUBLIC_URL: 'http://localhost:3060' });
      await expect(
        local.service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, attachments: [pdf], confirmed: true }),
      ).rejects.toThrow('SMAX_MEDIA_PUBLIC_URL');
      expect(api.sendZaloweb).not.toHaveBeenCalled();
    });
  });

  it('đặt xe giao hàng: gửi grid vào nhóm cố định qua kênh cố định (không cần kênh của người bấm), ghi audit hóa đơn', async () => {
    const { service, api, audit } = makeService();
    const staff = { id: 3, name: 'Kho', canViewDebt: false }; // không liên kết kênh nào
    await expect(service.bookDelivery(staff, { invoiceId: 7, text: 'Đặt xe' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.bookDelivery(staff, { invoiceId: 999, text: 'Đặt xe', confirmed: true }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(api.sendZaloweb).not.toHaveBeenCalled();

    await service.bookDelivery(staff, { invoiceId: 7, text: ' Thông tin người gửi:\nKho ', confirmed: true });
    expect(api.sendZaloweb).toHaveBeenCalledWith(
      PAGE,
      { grid: '612515329498631054' },
      { message: 'Thông tin người gửi:\nKho' },
    );
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'SMAX_DELIVERY_BOOKING', entityType: 'invoices', entityCode: 'HD000007', userId: 3 }),
    );
    await expect(service.deliveryBookingTarget()).resolves.toMatchObject({
      channelName: 'Diệp Trà Cs',
      connectionError: false,
    });
  });

  it('đặt xe giao hàng nhiều hóa đơn: 1 tin, ghi audit từng hóa đơn; thiếu hóa đơn → 404', async () => {
    const { service, api, audit } = makeService();
    await expect(
      service.bookDelivery(actor, { invoiceIds: [7, 999], text: 'Đặt xe', confirmed: true }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.bookDelivery(actor, { text: 'Đặt xe', confirmed: true })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(api.sendZaloweb).not.toHaveBeenCalled();

    await service.bookDelivery(actor, { invoiceIds: [8, 7, 8], text: 'Người nhận 1\nNgười nhận 2', confirmed: true });
    expect(api.sendZaloweb).toHaveBeenCalledTimes(1);
    expect(audit.create).toHaveBeenCalledTimes(2);
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        entityCode: 'HD000007',
        message: expect.stringContaining('gộp chung chuyến với HD000008'),
      }),
    );
  });

  it('đặt xe giao hàng từ đơn đặt hàng: tra bảng order, ghi audit orders; không gộp với hóa đơn', async () => {
    const { service, api, audit } = makeService();
    await expect(
      service.bookDelivery(actor, { invoiceId: 7, orderId: 8, text: 'Đặt xe', confirmed: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.bookDelivery(actor, { orderId: 999, text: 'Đặt xe', confirmed: true }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(api.sendZaloweb).not.toHaveBeenCalled();

    await service.bookDelivery(actor, { orderId: 7, text: 'Đặt xe', confirmed: true });
    expect(api.sendZaloweb).toHaveBeenCalledTimes(1);
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: 'SMAX_DELIVERY_BOOKING',
        entityType: 'orders',
        entityId: '7',
        entityCode: 'DH000007',
        message: expect.stringContaining('đơn đặt hàng DH000007'),
        metadata: expect.objectContaining({ orderCodes: ['DH000007'] }),
      }),
    );
  });

  it('đặt xe giao hàng: kênh mất kết nối → 409, không gửi', async () => {
    const { service, api } = makeService({ SMAX_DELIVERY_PAGE_PID: 'zlwBROKEN' });
    await expect(
      service.bookDelivery(actor, { invoiceId: 7, text: 'Đặt xe', confirmed: true }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(api.sendZaloweb).not.toHaveBeenCalled();
  });

  it('đặt xe giao hàng: người gửi theo phòng ban Lark của chi nhánh, chi nhánh khác/Lark lỗi → mọi nhân sự', async () => {
    const { service, lark } = makeService();
    await expect(service.deliveryBookingSenders(6)).resolves.toMatchObject({ userIds: [50, 16] });
    await expect(service.deliveryBookingSenders(1)).resolves.toMatchObject({ userIds: [56] });
    await expect(service.deliveryBookingSenders(4)).resolves.toMatchObject({ userIds: null });
    lark.openIdsInDepartments.mockRejectedValueOnce(new Error('Lark down'));
    await expect(service.deliveryBookingSenders(1)).resolves.toMatchObject({ userIds: null });
    // Trả kèm tên để chọn người gửi; người đang thao tác luôn có trong danh sách
    const sg = await service.deliveryBookingSenders(1, 16);
    expect(sg.users.map((u) => u.id).sort()).toEqual([16, 56]);
    const other = await service.deliveryBookingSenders(4);
    expect(other.users).toHaveLength(3);
  });

  describe('lịch sử / thu hồi / gửi lại tin đặt xe', () => {
    const TEXT = '🚚 ĐẶT XE GIAO HÀNG\nHD000007, HD000008';
    const sentAt = new Date(Date.now() - 60 * 60_000);
    const booking = (id: number, invoiceId: number, extra: Record<string, unknown> = {}, at = sentAt) => ({
      id,
      actionCode: 'SMAX_DELIVERY_BOOKING',
      createdAt: at,
      userId: 3,
      userName: 'Kho',
      entityType: 'invoices',
      entityId: String(invoiceId),
      entityCode: `HD00000${invoiceId}`,
      metadata: { text: TEXT, invoiceCodes: ['HD000007', 'HD000008'], ...extra },
    });
    const setup = (logs: any[]) => {
      const ctx = makeService();
      const auditLog = ctx.prisma.auditLog as any;
      auditLog.findUnique = jest.fn(({ where }) => Promise.resolve(logs.find((l) => l.id === where.id) ?? null));
      auditLog.findFirst = jest.fn().mockResolvedValue(null);
      auditLog.findMany = jest.fn(({ where }) =>
        Promise.resolve(
          logs.filter(
            (l) =>
              (where.actionCode?.in ?? [where.actionCode]).includes(l.actionCode) &&
              (!where.entityId || l.entityId === where.entityId),
          ),
        ),
      );
      return ctx;
    };

    it('gửi: lưu batchId (+ pid nếu Smax trả) cho từng hóa đơn của tin', async () => {
      const { service, api, audit } = makeService();
      api.sendZaloweb.mockResolvedValueOnce({ pid: 'zlw8611234968211' });
      await service.bookDelivery(actor, { invoiceIds: [7, 8], text: 'Đặt xe', confirmed: true });
      const metas = audit.create.mock.calls.map(([a]: any[]) => a.metadata);
      expect(metas).toHaveLength(2);
      expect(metas[0].batchId).toMatch(/^[0-9a-f]{16}$/);
      expect(metas[1].batchId).toBe(metas[0].batchId);
      expect(metas[0].msgPid).toBe('zlw8611234968211');
    });

    it('lịch sử: tin mới nhất trước, đánh dấu tin đã thu hồi, chỉ cho thu hồi trong 24 giờ', async () => {
      const old = booking(1, 7, {}, new Date(Date.now() - 30 * 60 * 60_000));
      const recent = booking(5, 7, { resendOf: 1 });
      const recall = {
        id: 6,
        actionCode: 'SMAX_DELIVERY_BOOKING_RECALL',
        createdAt: new Date(),
        userName: 'Admin',
        entityId: '7',
        metadata: { bookingLogId: 5 },
      };
      const { service } = setup([recall, recent, old]);
      const rows = await service.deliveryBookingHistory({ invoiceId: 7 });
      expect(rows.map((r) => r.id)).toEqual([5, 1]);
      expect(rows[0]).toMatchObject({
        resendOf: 1,
        recalledBy: 'Admin',
        canRecall: false,
        codes: ['HD000007', 'HD000008'],
        docs: [
          { id: 7, code: 'HD000007', entityType: 'invoices' },
          { id: 8, code: 'HD000008', entityType: 'invoices' },
        ],
      });
      expect(rows[1]).toMatchObject({ recalledAt: null, canRecall: false, text: TEXT });
    });

    it('thu hồi: nhật ký cũ chưa có pid → tìm tin theo nội dung + giờ gửi, ghi thu hồi cho mọi hóa đơn của tin', async () => {
      const { service, api, audit } = setup([booking(1, 7), booking(2, 8)]);
      api.getMessages.mockResolvedValue([
        { pid: 'zlwOTHER', sender_pid: 'zlwX', message: TEXT, created_at: sentAt.toISOString() },
        { pid: 'zlwFAR', sender_pid: PAGE, message: TEXT, created_at: new Date(sentAt.getTime() - 20 * 60_000).toISOString() },
        { pid: 'zlw8611234968211', sender_pid: PAGE, message: `${TEXT}\r\n`, created_at: new Date(sentAt.getTime() + 800).toISOString() },
      ]);
      await service.recallDeliveryBooking(actor, 2, { confirmed: true, canOrders: false });
      expect(api.messageAction).toHaveBeenCalledWith(PAGE, 'zlw612515329498631054', 'zlw8611234968211', 'recall');
      const recalls = audit.create.mock.calls.map(([a]: any[]) => a);
      expect(recalls.map((a: any) => [a.actionCode, a.entityId, a.metadata.bookingLogId])).toEqual([
        ['SMAX_DELIVERY_BOOKING_RECALL', '7', 1],
        ['SMAX_DELIVERY_BOOKING_RECALL', '8', 2],
      ]);
    });

    it('thu hồi: quá 24 giờ / đã thu hồi / không tìm thấy tin → báo lỗi, không gọi Smax', async () => {
      const tooOld = booking(1, 7, { msgPid: 'zlw1' }, new Date(Date.now() - 25 * 60 * 60_000));
      const { service, api, prisma } = setup([tooOld, booking(2, 7, { batchId: 'b2' }), booking(3, 7, { batchId: 'b3' })]);
      await expect(service.recallDeliveryBooking(actor, 1, { confirmed: true, canOrders: true })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      (prisma.auditLog as any).findFirst.mockResolvedValueOnce({ id: 9 });
      await expect(service.recallDeliveryBooking(actor, 2, { confirmed: true, canOrders: true })).rejects.toBeInstanceOf(
        ConflictException,
      );
      api.getMessages.mockResolvedValue([]);
      await expect(service.recallDeliveryBooking(actor, 3, { confirmed: true, canOrders: true })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(service.recallDeliveryBooking(actor, 99, { confirmed: true, canOrders: true })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(api.messageAction).not.toHaveBeenCalled();
    });

    it('gộp hóa đơn + phiếu ký gửi 1 tin: nhật ký từng chứng từ đúng loại; không gộp với đơn đặt hàng', async () => {
      const { service, api, audit } = makeService();
      await expect(
        service.bookDelivery(actor, { consignmentIds: [3], orderIds: [7], text: 'Đặt xe', confirmed: true }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.bookDelivery(actor, { consignmentIds: [99], text: 'Đặt xe', confirmed: true }),
      ).rejects.toThrow('Không tìm thấy phiếu ký gửi');
      await service.bookDelivery(actor, { invoiceIds: [7], consignmentIds: [3], text: 'Đặt xe', confirmed: true });
      expect(api.sendZaloweb).toHaveBeenCalledTimes(1);
      const created = audit.create.mock.calls.map(([a]: any[]) => a);
      expect(created.map((a: any) => [a.entityType, a.entityCode])).toEqual([
        ['invoices', 'HD000007'],
        ['consignments', 'KG000003'],
      ]);
      expect(created[1].message).toContain('phiếu ký gửi KG000003 (gộp chung chuyến với HD000007)');
      expect(created[1].metadata.codes).toEqual(['HD000007', 'KG000003']);
    });

    it('sửa tin: thu hồi tin cũ rồi gửi tin mới (ghi editOf)', async () => {
      const { service, api, audit } = setup([booking(1, 7, { msgPid: 'zlwOLD', batchId: 'b1' })]);
      await service.editDeliveryBooking(actor, 1, { invoiceId: 7, text: 'Tin mới', confirmed: true }, { canOrders: false });
      expect(api.messageAction).toHaveBeenCalledWith(PAGE, 'zlw612515329498631054', 'zlwOLD', 'recall');
      expect(api.sendZaloweb).toHaveBeenCalledWith(PAGE, { grid: '612515329498631054' }, { message: 'Tin mới' });
      expect(api.messageAction.mock.invocationCallOrder[0]).toBeLessThan(api.sendZaloweb.mock.invocationCallOrder[0]);
      const created = audit.create.mock.calls.map(([a]: any[]) => a);
      expect(created.map((a: any) => a.actionCode)).toEqual(['SMAX_DELIVERY_BOOKING_RECALL', 'SMAX_DELIVERY_BOOKING']);
      expect(created[1]).toMatchObject({ entityId: '7', metadata: expect.objectContaining({ editOf: 1, text: 'Tin mới' }) });
      expect(created[1].message).toContain('Sửa tin đặt xe');
    });

    it('sửa tin: thu hồi lỗi → báo lỗi rõ, KHÔNG gửi tin mới; gửi lỗi sau khi thu hồi → báo tin cũ đã thu hồi', async () => {
      const { service, api, audit } = setup([booking(1, 7, { msgPid: 'zlwOLD', batchId: 'b1' })]);
      api.messageAction.mockRejectedValueOnce(new Error('Smax 500'));
      await expect(
        service.editDeliveryBooking(actor, 1, { invoiceId: 7, text: 'Tin mới', confirmed: true }, { canOrders: false }),
      ).rejects.toThrow(/Không thu hồi được tin trong nhóm Zalo: Smax 500 — chưa gửi tin mới/);
      expect(api.sendZaloweb).not.toHaveBeenCalled();
      expect(audit.create).not.toHaveBeenCalled();

      api.sendZaloweb.mockRejectedValueOnce(new Error('timeout'));
      await expect(
        service.editDeliveryBooking(actor, 1, { invoiceId: 7, text: 'Tin mới', confirmed: true }, { canOrders: false }),
      ).rejects.toThrow(/Đã thu hồi tin cũ nhưng gửi tin mới lỗi: timeout/);
      // Tin cũ đã thu hồi → vẫn ghi nhật ký thu hồi để bỏ trạng thái Đã đặt xe
      expect(audit.create).toHaveBeenCalledWith(expect.objectContaining({ actionCode: 'SMAX_DELIVERY_BOOKING_RECALL' }));
    });

    it('sửa tin: nội dung trống / quá 24 giờ → báo lỗi trước khi thu hồi', async () => {
      const old = booking(1, 7, { msgPid: 'zlwOLD' }, new Date(Date.now() - 25 * 60 * 60_000));
      const { service, api } = setup([old]);
      await expect(
        service.editDeliveryBooking(actor, 1, { invoiceId: 7, text: '  ', confirmed: true }, { canOrders: false }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.editDeliveryBooking(actor, 1, { invoiceId: 7, text: 'Tin mới', confirmed: true }, { canOrders: false }),
      ).rejects.toThrow(/24 giờ — chưa gửi tin mới/);
      expect(api.messageAction).not.toHaveBeenCalled();
      expect(api.sendZaloweb).not.toHaveBeenCalled();
    });

    it('gửi lại: cùng nội dung cho mọi hóa đơn của tin, ghi resendOf; tin đơn đặt hàng cần orders:update', async () => {
      const order = { ...booking(4, 7), entityType: 'orders', entityCode: 'DH000007' };
      const { service, api, audit } = setup([booking(1, 7, { batchId: 'b1' }), booking(2, 8, { batchId: 'b1' }), order]);
      await service.resendDeliveryBooking(actor, 2, { confirmed: true, canOrders: false });
      expect(api.sendZaloweb).toHaveBeenCalledWith(PAGE, { grid: '612515329498631054' }, { message: TEXT });
      const created = audit.create.mock.calls.map(([a]: any[]) => a);
      expect(created.map((a: any) => [a.entityCode, a.metadata.resendOf])).toEqual([
        ['HD000007', 2],
        ['HD000008', 2],
      ]);
      expect(created[0].message).toContain('Gửi lại tin đặt xe');
      await expect(service.resendDeliveryBooking(actor, 4, { confirmed: true, canOrders: false })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  it('safeFileName: bỏ dấu, ký tự lạ, giữ đuôi', () => {
    expect(safeFileName('Báo giá tháng 10 (Đợt 2).pdf')).toBe('Bao-gia-thang-10-Dot-2.pdf');
    expect(safeFileName('../../.env')).toBe('env');
    expect(safeFileName('???')).toBe('tep');
  });

  it('getPaymentInfo: QR đúng số nợ + mã KH; không có quyền công nợ → QR không kèm số tiền', async () => {
    const { service } = makeService();
    const info = await service.getPaymentInfo(5, actor);
    expect(info).toMatchObject({ bank: { accountNumber: '3095686868' }, amount: 1250000 });
    expect(info.qrUrl).toBe(
      'https://img.vietqr.io/image/MB-3095686868-compact1.png?amount=1250000&addInfo=TOANTEST&accountName=DIEP+TRA',
    );
    const noDebt = await service.getPaymentInfo(5, { ...actor, canViewDebt: false });
    expect(noDebt.amount).toBeNull();
    expect(noDebt.qrUrl).not.toContain('amount=');
  });

  it('gửi kèm ảnh QR: chỉ nhận link vietqr.io, gom vào album ảnh', async () => {
    const { service, api } = makeService();
    const qr = vietQrUrl({ bankCode: 'MB', accountNumber: '1', accountHolder: 'A' }, 5000, 'KH1');
    await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: 'Công nợ', qrImageUrl: qr, confirmed: true });
    expect(api.sendZaloweb.mock.calls.map((c) => c[2])).toEqual([{ message: 'Công nợ' }, { images: [qr] }]);
    await expect(
      service.sendMessage(5, actor, {
        pagePid: PAGE, contactId: 10, qrImageUrl: 'https://evil.com/x.png', confirmed: true,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('gửi kèm ảnh sản phẩm: tra URL theo id trong DB, gom album; chặn ảnh không https / id lạ', async () => {
    const { service, api } = makeService();
    await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: 'SP', productImageIds: [1], confirmed: true });
    expect(api.sendZaloweb.mock.calls.map((c) => c[2])).toEqual([
      { message: 'SP' },
      { images: ['https://pos.example.com/uploads/products/a.jpg'] },
    ]);
    for (const ids of [[2], [99]]) {
      await expect(
        service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, productImageIds: ids, confirmed: true }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('gửi sticker: 1 tin riêng sau chữ; chặn mã sticker lạ', async () => {
    const { service, api } = makeService();
    await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: 'hi', stickerId: '21237', confirmed: true });
    expect(api.sendZaloweb.mock.calls.map((c) => c[2])).toEqual([{ message: 'hi' }, { stickerId: '21237' }]);
    await expect(
      service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, stickerId: 'abc', confirmed: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('recentChats: khớp khách theo ID Zalo đã lưu, rồi theo mã khách trong tên nhóm; cache 10s', async () => {
    const { service, api } = makeService();
    (service as any).prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([
      { pagePid: PAGE, pageName: 'Diệp Trà Cs', platform: 'zaloweb', userId: 1 },
    ]);
    (service as any).prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([
      { id: 11, kind: 'group', zaloId: '2395241168877084467', customer: { id: 5, code: 'TOANTEST', name: 'Toàn test' } },
      { id: 13, kind: 'group', zaloId: '2395241168877084467', customer: { id: 6, code: 'KH6', name: 'Chi nhánh 2' } },
    ]);
    (service as any).prisma.customer.findMany = jest.fn().mockResolvedValue([
      { id: 77, code: 'KH005844', name: 'Mr Vũ' },
    ]);
    (api as any).listRecentThreads = jest.fn().mockResolvedValue([
      { tid: 'zlw2395241168877084467', pagePid: PAGE, name: 'test group', isGroup: true, lastMessage: 'attach', lastMessageAt: null, unread: true, messageCount: 5, avatar: null, memberPreview: [] },
      { tid: 'zlw3102735962735863553', pagePid: PAGE, name: 'TGNL VŨNG TÀU MR VŨ - DIỆP TRÀ kh005844', isGroup: true, lastMessage: 'hi', lastMessageAt: null, unread: false },
      { tid: 'zlw999', pagePid: PAGE, name: 'Nhóm lạ', isGroup: true, lastMessage: 'x', lastMessageAt: null, unread: false },
    ]);

    const { items } = await service.recentChats(1);
    await service.recentChats(1);

    expect(items.map((i) => [i.match?.type ?? null, i.match?.customer.id ?? null])).toEqual([
      ['linked', 5],
      ['byCode', 77],
      [null, null],
    ]);
    expect(items[0].match).toMatchObject({
      contactId: 11,
      customers: [
        { id: 5, code: 'TOANTEST', name: 'Toàn test', contactId: 11 },
        { id: 6, code: 'KH6', name: 'Chi nhánh 2', contactId: 13 },
      ],
    });
    expect(items[0]).toMatchObject({
      lastMessage: '[Tệp/ảnh]',
      channelName: 'Diệp Trà Cs',
      zaloId: '2395241168877084467',
      messageCount: 5,
      smaxUrl: `https://smax.ai/bizs/dieptra/chats/${PAGE}?tid=zlw2395241168877084467`,
    });
    expect((api as any).listRecentThreads).toHaveBeenCalledTimes(1);
  });

  it('recentChats: kênh đã bật phân loại tin → nhãn hội thoại tự động thay nhãn nút "Phân loại"; gắn tay vẫn ưu tiên', async () => {
    const { service, api } = makeService();
    (service as any).prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([
      { pagePid: PAGE, pageName: 'Diệp Trà Cs', platform: 'zaloweb', userId: 1 },
    ]);
    (service as any).prisma.aiThreadLabel.findMany = jest.fn().mockResolvedValue([
      { pagePid: PAGE, tid: 'zlw5550000002', label: 'price', reason: 'AI cũ', pending: true, lastMessageAt: null, manual: false },
      { pagePid: PAGE, tid: 'zlw5550000003', label: 'order', reason: 'Nhân viên gắn tay', pending: true, lastMessageAt: null, manual: true },
    ]);
    (api as any).listRecentThreads = jest.fn().mockResolvedValue(
      ['zlw5550000001', 'zlw5550000002', 'zlw5550000003'].map((tid) => ({
        tid, pagePid: PAGE, name: tid, isGroup: true, lastMessage: 'x', lastMessageAt: null, unread: false,
      })),
    );
    const threadLabels = jest.fn().mockResolvedValue(
      new Map([[`${PAGE}:zlw5550000001`, { label: 'complaint', reason: 'Khiếu nại lúc 09:10', pending: true, stale: false, at: new Date() }]]),
    );
    (service as any).intelQuery = {
      coveredPagePids: jest.fn().mockResolvedValue([PAGE]),
      threadLabels,
      excludedKeys: jest.fn().mockResolvedValue(new Set()),
    };
    (service as any).prisma.customer.findMany = jest.fn().mockResolvedValue([]);
    (service as any).prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);

    const res = await service.recentChats(1);
    expect(res.intelPagePids).toEqual([PAGE]);
    expect(res.items.map((i) => i.aiLabel?.label ?? null)).toEqual(['complaint', null, 'order']);
    expect(res.items[0].aiLabel).toMatchObject({ auto: true, pending: true, reason: 'Khiếu nại lúc 09:10', manual: false });
    expect(res.items[2].aiLabel).toMatchObject({ manual: true });
  });

  it('recentChats tự gắn khi chắc chắn: đúng 1 mã khách / tên trùng khít đúng 1 khách; không gắn lại, không thay ID cá nhân', async () => {
    const { service, api, audit } = makeService();
    const prisma = (service as any).prisma;
    prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([
      { pagePid: PAGE, pageName: 'Diệp Trà Cs', platform: 'zaloweb', userId: 1 },
    ]);
    prisma.customerZaloContact.findMany = jest.fn(({ where }) =>
      Promise.resolve(
        where.customerId?.in ? [{ customerId: 82, zaloId: '123456', pagePid: null }] : [],
      ),
    );
    prisma.customerZaloContact.create = jest.fn(({ data }) => Promise.resolve({ id: 100, ...data }));
    prisma.user.findUnique = jest.fn().mockResolvedValue({ name: 'Sale A' });
    prisma.customer.findMany = jest.fn(({ where }) =>
      Promise.resolve(
        where.code
          ? [
              { id: 77, code: 'KH005844', name: 'Mr Vũ' },
              { id: 99, code: 'KH000999', name: 'Khách cũ' },
              { id: 95, code: 'KH003326', name: 'Khách buôn Ms. Thảo - Thanh Hóa (Sale 1 - A1)' },
            ]
          : where.name?.contains
            ? [
                { id: 84, code: 'KH84', name: 'Ms Hoài Diễm - Buôn Ma Thuột, Đắk Lắk (Sale 4)' },
                { id: 85, code: 'KH85', name: 'Mr Tí - Q1 (Sale 1)' },
                { id: 86, code: 'KH86', name: 'Mr Tí - Q1 (Sale 2 - A2)' },
                { id: 88, code: 'KH88', name: 'Ms Hồng Cẩm - Quy Nhơn, Bình Định (Sale 4)' },
                // bản trùng ngừng hoạt động: truy vấn lọc isActive thì không có
                ...(where.isActive ? [] : [{ id: 87, code: 'KH87', name: 'Ms Hồng Cẩm - Quy Nhơn, Bình Định (Sale 4)' }]),
              ]
            : where.name
            ? [
                { id: 81, code: 'KH81', name: 'Chị Hoa - Tân Phú, HCM (Sale 4)' },
                { id: 90, code: 'KH90', name: 'Anh Nam' },
                { id: 91, code: 'KH91', name: 'anh nam' },
                { id: 82, code: 'KH82', name: 'Chị Lan' },
                { id: 83, code: 'KH83', name: 'Mr Long - Năm Căn, Cà Mau (Sale 4)' },
              ]
            : [],
      ),
    );
    const report = (bd: string, hd: string, name: string) =>
      `🎉 Báo đơn ${bd} - Giao hàng thành công\n🏪 Chi nhánh: Kho Sài Gòn\n🧾 Hoá đơn: ${hd}\n👤 Khách hàng: ${name}\n📦 Số kiện: 2`;
    prisma.smaxMessage = {
      findMany: jest.fn().mockResolvedValue([
        { pagePid: PAGE, tid: 'zlw5620000001', text: report('BD1', 'HD1', 'Ms Ngân - Vĩnh Châu, Sóc Trăng (Sale 4)') },
        { pagePid: PAGE, tid: 'zlw5620000001', text: report('BD4', 'HD4', 'Ms Ngân - Vĩnh Châu, Sóc Trăng (Sale 4)') },
        // nhóm nội bộ nhận báo đơn nhiều khách
        { pagePid: PAGE, tid: 'zlw5630000001', text: report('BD1', 'HD1', 'Ms Ngân - Vĩnh Châu, Sóc Trăng (Sale 4)') },
        { pagePid: PAGE, tid: 'zlw5630000001', text: report('BD2', 'HD2', 'Anh Nam') },
        // tên trong tin khác tên khách của hoá đơn
        { pagePid: PAGE, tid: 'zlw5640000001', text: report('BD3', 'HD3', 'Khách khác') },
        // nhóm nhà cung cấp / nội bộ có tin báo đơn của khách
        { pagePid: PAGE, tid: 'zlw5650000001', text: report('BD5', 'HD5', 'Ms Hải Anh - Biên Hòa (Sale 4)') },
        { pagePid: PAGE, tid: 'zlw5660000001', text: report('BD6', 'HD6', 'Mr. Hải Setup - Gò Vấp (Sale 1)') },
        // báo đơn của cặp mã A1/A2 cùng khách (KH… và KH….1)
        { pagePid: PAGE, tid: 'zlw5670000001', text: report('BD7', 'HD7', 'Khách buôn Ms. Thảo - Thanh Hóa (Sale 1 - A1)') },
        { pagePid: PAGE, tid: 'zlw5670000001', text: report('BD8', 'HD8', 'Khách buôn Ms. Thảo - Thanh Hóa (Sale 2 - A2)') },
        { pagePid: PAGE, tid: 'zlw5680000001', text: report('BD9', 'HD9', 'Khách buôn Ms Trang - Q6 (Sale 1 - A1)') },
        { pagePid: PAGE, tid: 'zlw5680000001', text: report('BD10', 'HD10', 'Khách buôn Ms Trang - Q6 (Sale 2 - A2)') },
      ]),
    };
    prisma.invoice.findMany = jest.fn().mockResolvedValue([
      { code: 'HD1', customer: { id: 89, code: 'KH89', name: 'Ms Ngân - Vĩnh Châu, Sóc Trăng (Sale 4)' } },
      { code: 'HD4', customer: { id: 89, code: 'KH89', name: 'Ms Ngân - Vĩnh Châu, Sóc Trăng (Sale 4)' } },
      { code: 'HD2', customer: { id: 90, code: 'KH90', name: 'Anh Nam' } },
      { code: 'HD3', customer: { id: 92, code: 'KH92', name: 'Chị Lan Hai' } },
      { code: 'HD5', customer: { id: 93, code: 'KH93', name: 'Ms Hải Anh - Biên Hòa (Sale 4)' } },
      { code: 'HD6', customer: { id: 94, code: 'KH94', name: 'Mr. Hải Setup - Gò Vấp (Sale 1)' } },
      { code: 'HD7', customer: { id: 95, code: 'KH003326', name: 'Khách buôn Ms. Thảo - Thanh Hóa (Sale 1 - A1)' } },
      { code: 'HD8', customer: { id: 96, code: 'KH003326.1', name: 'Khách buôn Ms. Thảo - Thanh Hóa (Sale 2 - A2)' } },
      { code: 'HD9', customer: { id: 97, code: 'KH001395', name: 'Khách buôn Ms Trang - Q6 (Sale 1 - A1)' } },
      { code: 'HD10', customer: { id: 98, code: 'KH001395.1', name: 'Khách buôn Ms Trang - Q6 (Sale 2 - A2)' } },
    ]);
    // zlw557 đã tự gắn trước đây (nhân viên đã gỡ) → không gắn lại
    prisma.auditLog.findMany = jest.fn(({ where }) =>
      Promise.resolve(where.actionCode === 'SMAX_AUTO_LINK' ? [{ entityId: `${PAGE}:zlw557` }] : []),
    );
    const t = (tid: string, name: string, isGroup: boolean) => ({
      tid, pagePid: PAGE, name, isGroup, lastMessage: 'hi', lastMessageAt: null, unread: false,
    });
    (api as any).listRecentThreads = jest.fn().mockResolvedValue([
      t('zlw3102735962735863553', 'TGNL VŨNG TÀU MR VŨ - DIỆP TRÀ kh005844', true),
      t('zlw5540000001', 'Chị Hoa -  Tân Phú, HCM (Sale 4)', true),
      t('zlw555', 'Anh Nam', false), // 2 khách cùng tên
      t('zlw556', 'Chị Lan', false), // khách đã có ID Zalo cá nhân khác
      t('zlw557', 'KH000999 cũ', true),
      t('zlw5580000001', 'Diệp Trà - Mr Long - Năm Căn, Cà Mau (Sale 4)', true), // bỏ thương hiệu đầu tên
      t('zlw5590000001', 'Diệp Trà - Ms Hoài Diễm - Buôn Ma Thuột, Đắk Lắk', true), // tên khách có nhãn Sale
      t('zlw5600000001', 'Mr Tí - Q1', true), // 2 khách khác nhãn Sale
      t('zlw5610000001', 'Ms Hồng Cẩm - Quy Nhơn, Bình Định - Diệp trà', true), // bỏ khách ngừng hoạt động
      t('zlw5620000001', 'Diệp Trà/Ms Ngân - Vĩnh Châu', true), // báo đơn của 1 khách, tên nhóm có từ chung
      t('zlw5630000001', 'Báo đơn', true), // báo đơn nhiều khách
      t('zlw5640000001', 'Ngân B', true), // tên trong báo đơn lệch
      t('zlw5650000001', 'NCC- HI SWEETIE VIỆT NAM', true), // không có từ chung với tên khách
      t('zlw5660000001', 'Mr Hải Lê Setup x LerMao (nhóm nội bộ)', true), // nhóm nội bộ
      t('zlw5670000001', 'KH003326 KB Ms. Thảo - Thanh Hóa - Diệp Trà', true), // mã trong tên + báo đơn cặp A1/A2
      t('zlw5680000001', 'Diệp Trà - KB Ms Trang Q6', true), // báo đơn cặp A1/A2 → gắn cả 2
      t('zlw5690000001', 'KH005844 ANH VŨ - DIỆP TRÀ (NỘI BỘ)', true), // mã khách nhưng nhóm nội bộ
    ]);

    const { items } = await service.recentChats(1);

    expect(items.map((i) => [i.match?.type ?? null, i.match?.customer.id ?? null])).toEqual([
      ['linked', 77],
      ['linked', 81],
      [null, null],
      [null, null],
      ['byCode', 99],
      ['linked', 83],
      ['linked', 84],
      [null, null],
      ['linked', 88],
      ['linked', 89],
      [null, null],
      [null, null],
      [null, null],
      [null, null],
      ['linked', 95],
      ['linked', 97],
      ['byCode', 77], // nội bộ: chỉ gợi ý theo mã, không tự gắn
    ]);
    // nhóm gắn cả cặp A1/A2
    expect(items[14].match?.customers?.map((c: { id: number }) => c.id)).toEqual([95, 96]);
    expect(items[15].match?.customers?.map((c: { id: number }) => c.id)).toEqual([97, 98]);
    expect(prisma.customerZaloContact.create.mock.calls.map((c: any[]) => [c[0].data.customerId, c[0].data.zaloId])).toEqual([
      [77, '3102735962735863553'],
      [81, '5540000001'],
      [83, '5580000001'],
      [84, '5590000001'],
      [88, '5610000001'],
      [95, '5670000001'], // mã trong tên → trước các lần gắn theo báo đơn
      [89, '5620000001'],
      [96, '5670000001'],
      [97, '5680000001'],
      [98, '5680000001'],
    ]);
    expect(audit.create.mock.calls.filter((c: any[]) => c[0].actionCode === 'SMAX_AUTO_LINK')).toHaveLength(10);
  });

  it('recentChats: cảnh báo khách chờ quá 30 phút giờ làm; nhóm kiểm người gửi tin cuối (nền)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    jest.setSystemTime(new Date('2026-11-23T10:00:00+07:00')); // Thứ 2
    try {
      const { service, api } = makeService();
      (service as any).prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([
        { pagePid: PAGE, pageName: 'Diệp Trà Cs', platform: 'zaloweb', userId: 1 },
      ]);
      (service as any).prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
      (service as any).prisma.customer.findMany = jest.fn().mockResolvedValue([]);
      api.listPages.mockResolvedValue([...pages, { pid: 'zlwSTAFF', name: 'Diệp Trà - Mr Sĩ Phú', platform: 'zaloweb' }]);
      const at = (hm: string) => `2026-11-23T${hm}:00+07:00`;
      const thread = (tid: string, isGroup: boolean, last: string, byCustomer: string, text = 'gửi giá giúp chị') => ({
        tid, pagePid: PAGE, name: tid, isGroup, lastMessage: text, lastMessageAt: at(last), lastCustomerAt: at(byCustomer),
        unread: true, messageCount: 1, avatar: null, memberPreview: [],
      });
      (api as any).listRecentThreads = jest.fn().mockResolvedValue([
        thread('zlw1001', false, '08:30', '08:30', 'chưa gửi hàng cho chị à'), // 90 phút, bực
        thread('zlw1002', false, '09:00', '08:00'), // bên mình trả lời sau → không báo
        thread('zlw1003', false, '09:45', '09:45'), // mới 15 phút
        thread('zlw1004', true, '08:00', '08:00'), // nhóm: tin cuối của nhân viên kênh khác
        thread('zlw1005', true, '08:00', '08:00'), // nhóm: tin cuối của khách
      ]);
      api.getMessages.mockImplementation(async (_p: string, tid: string) => [
        { id: '1', pid: 'p1', type: 'zaloweb_message', sender_pid: tid === 'zlw1004' ? 'zlwSTAFF' : 'zlwKHACH', created_at: at('08:00') },
      ]);

      const first = await service.recentChats(1);
      const waitingOf = (r: typeof first) => Object.fromEntries(r.items.map((i) => [i.tid, i.waiting]));
      expect(waitingOf(first)).toEqual({
        zlw1001: { minutes: 90, since: at('08:30'), upset: true },
        zlw1002: null,
        zlw1003: null,
        zlw1004: null, // đang kiểm nền
        zlw1005: null,
      });
      await new Promise((r) => setImmediate(r));
      jest.setSystemTime(new Date('2026-11-23T10:00:20+07:00'));
      const second = await service.recentChats(1);
      expect(waitingOf(second).zlw1004).toBeNull();
      expect(waitingOf(second).zlw1005).toEqual({ minutes: 120, since: at('08:00'), upset: false });
      expect(api.getMessages).toHaveBeenCalledTimes(2);

      // "Bỏ qua" đúng tin đang chờ → hết báo (mốc lệch vài giây, vd bỏ qua từ app Olaz lấy giờ theo Zalo);
      // bỏ qua tin cũ hơn (khách đã nhắn tiếp) → vẫn báo
      (service as any).prisma.auditLog.findMany = jest.fn().mockResolvedValue([
        { entityId: `${PAGE}:zlw1001`, metadata: { since: new Date(new Date(at('08:30')).getTime() + 3_000).toISOString() } },
        { entityId: `${PAGE}:zlw1005`, metadata: { since: at('07:00') } },
      ]);
      const third = await service.recentChats(1);
      expect(waitingOf(third).zlw1001).toBeNull();
      expect(waitingOf(third).zlw1005).toMatchObject({ since: at('08:00') });
    } finally {
      jest.useRealTimers();
    }
  });

  it('recentChats fresh (nút ⟳): bỏ qua cache 10s, nhưng dùng chung kết quả vừa lấy < 2s', async () => {
    const { service, api } = makeService();
    (service as any).prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([
      { pagePid: PAGE, pageName: 'Diệp Trà Cs', platform: 'zaloweb', userId: 1 },
    ]);
    (service as any).prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
    (service as any).prisma.customer.findMany = jest.fn().mockResolvedValue([]);
    (api as any).listRecentThreads = jest.fn().mockResolvedValue([]);
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      await service.recentChats(1);
      await service.recentChats(1, undefined, 30, undefined, true); // < 2s → dùng chung
      expect((api as any).listRecentThreads).toHaveBeenCalledTimes(1);

      now.mockReturnValue(1_003_000);
      await service.recentChats(1); // 3s < 10s → vẫn cache
      expect((api as any).listRecentThreads).toHaveBeenCalledTimes(1);
      await service.recentChats(1, undefined, 30, undefined, true); // > 2s → lấy mới
      expect((api as any).listRecentThreads).toHaveBeenCalledTimes(2);

      now.mockReturnValue(1_014_000);
      await service.recentChats(1); // > 10s kể từ lần lấy mới → lấy lại
      expect((api as any).listRecentThreads).toHaveBeenCalledTimes(3);
    } finally {
      now.mockRestore();
    }
  });

  describe('nhóm Zalo gắn nhiều khách', () => {
    const activityMocks = (prisma: any) => {
      prisma.order = {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, code: 'DH1', customerId: 6, orderDate: new Date('2026-10-30'), grandTotal: 100, statusValue: 'ok', orderStatus: null },
        ]),
      };
      prisma.invoice.findMany = jest.fn().mockResolvedValue([
        { id: 2, code: 'HD2', customerId: 5, purchaseDate: new Date('2026-10-29'), grandTotal: 200, debtAmount: 50, statusValue: 'ok' },
      ]);
    };

    it('getContext: nhóm kèm các khách khác cùng gắn (sharedWith)', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      activityMocks(prisma);
      prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([]);
      prisma.customer.findUnique = jest.fn().mockResolvedValue({
        id: 5, code: 'TOANTEST', name: 'Toàn test', contactNumber: null, phone: null, totalDebt: 10, debtPolicy: null,
        zaloContacts: [{ id: 11, customerId: 5, kind: 'group', zaloId: '2395241168877084467', name: 'Nhóm' }],
      });
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([
        { id: 13, kind: 'group', zaloId: '2395241168877084467', customer: { id: 6, code: 'KH6', name: 'Chi nhánh 2' } },
      ]);
      const ctx = await service.getContext(5, actor);
      expect(prisma.customerZaloContact.findMany.mock.calls[0][0].where).toEqual({
        zaloId: { in: ['2395241168877084467'] }, customerId: { not: 5 },
      });
      expect(ctx.contacts.groups[0].sharedWith).toEqual([{ id: 6, code: 'KH6', name: 'Chi nhánh 2', contactId: 13 }]);
    });

    it('getContext: số Zalo cá nhân cũng kèm khách khác cùng gắn (1 hội thoại cá nhân gắn nhiều khách)', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      activityMocks(prisma);
      prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([]);
      prisma.customer.findUnique = jest.fn().mockResolvedValue({
        id: 5, code: 'KH5', name: 'Chi nhánh 1', contactNumber: null, phone: null, totalDebt: 0, debtPolicy: null,
        zaloContacts: [{ id: 21, customerId: 5, kind: 'user', zaloId: '1275760735523956246', name: 'Chủ quán', pagePid: null }],
      });
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([
        { id: 22, kind: 'user', zaloId: '1275760735523956246', customer: { id: 6, code: 'KH6', name: 'Chi nhánh 2' } },
      ]);
      const ctx = await service.getContext(5, actor);
      expect(prisma.customerZaloContact.findMany.mock.calls[0][0].where.zaloId).toEqual({ in: ['1275760735523956246'] });
      expect(ctx.contacts.users![0].sharedWith).toEqual([{ id: 6, code: 'KH6', name: 'Chi nhánh 2', contactId: 22 }]);
    });

    it('gắn thêm khách từ hội thoại cá nhân: khách đã có số Zalo khác trên kênh → báo lỗi, không thay', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      prisma.customer.findUnique = jest.fn().mockResolvedValue({ id: 6 });
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([
        { id: 30, customerId: 6, kind: 'user', zaloId: '999000111', pagePid: PAGE },
      ]);
      prisma.customerZaloContact.update = jest.fn();
      prisma.customerZaloContact.create = jest.fn(({ data }) => Promise.resolve({ id: 31, ...data }));
      const dto = { kind: 'user' as const, zaloId: '1275760735523956246', pagePid: PAGE };
      await expect(service.createContact(6, { id: 1, name: 'A' }, { ...dto, keepExisting: true })).rejects.toThrow(
        'Khách đã gắn số Zalo khác',
      );
      expect(prisma.customerZaloContact.update).not.toHaveBeenCalled();
      // ⚙ ID Zalo của khách (không keepExisting): thay số như cũ
      await service.createContact(6, { id: 1, name: 'A' }, dto);
      expect(prisma.customerZaloContact.update).toHaveBeenCalled();
    });

    it('gắn nhóm: ghi tài khoản Zalo thấy ID nhóm (kênh gửi kèm, không thì dò Smax); getContext kèm tên tài khoản', async () => {
      const { service, api } = makeService();
      const prisma = (service as any).prisma;
      prisma.customer.findUnique = jest.fn().mockResolvedValue({ id: 5 });
      prisma.customerZaloContact.create = jest.fn(({ data }) => Promise.resolve({ id: 99, ...data }));
      (api as any).findThreadPages = jest.fn().mockResolvedValue(new Map([['zlw7770001', PAGE]]));
      const actorA = { id: 1, name: 'A' };

      await expect(service.createContact(5, actorA, { kind: 'group', zaloId: '7770001', pagePid: PAGE })).resolves.toMatchObject({ pagePid: PAGE });
      expect((api as any).findThreadPages).not.toHaveBeenCalled();
      // Không gửi kèm / kênh không phải Zalo cá nhân → dò trên Smax qua các kênh Zalo cá nhân
      await expect(service.createContact(5, actorA, { kind: 'group', zaloId: '7770001', pagePid: 'zlOA' })).resolves.toMatchObject({ pagePid: PAGE });
      expect((api as any).findThreadPages).toHaveBeenCalledWith([PAGE, 'zlwBROKEN'], ['zlw7770001']);
      // Smax lỗi → vẫn lưu, chưa rõ tài khoản
      (api as any).findThreadPages.mockRejectedValueOnce(new Error('down'));
      await expect(service.createContact(5, actorA, { kind: 'group', zaloId: '7770001' })).resolves.toMatchObject({ pagePid: null });

      activityMocks(prisma);
      prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([]);
      prisma.customer.findUnique = jest.fn().mockResolvedValue({
        id: 5, code: 'KH5', name: 'Khách', contactNumber: null, phone: null, totalDebt: 0, debtPolicy: null,
        zaloContacts: [
          { id: 11, customerId: 5, kind: 'group', zaloId: '7770001', name: 'Nhóm', pagePid: PAGE },
          { id: 12, customerId: 5, kind: 'group', zaloId: '888', name: 'Nhóm', pagePid: null },
        ],
      });
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
      const ctx = await service.getContext(5, actor);
      expect(ctx.contacts.groups.map((g: any) => g.pageName)).toEqual(['Diệp Trà Cs', null]);
    });
  });

  describe('kênh khác Zalo cá nhân (Zalo OA, Facebook, Shopee…)', () => {
    const OA_TID = 'zl7844228381489578393';

    it('đọc tin theo tid kênh khác, đính kèm ở m[platform]; không gọi API nội bộ thu hồi', async () => {
      const { service, api } = makeService();
      api.getMessages.mockResolvedValue([
        {
          id: 'x', pid: 'zld1a7', type: 'zalo_message', platform: 'zalo', sender_pid: OA_TID,
          created_at: '2026-11-01T07:52:45Z',
          zalo: { attachments: [{ url: 'https://zalo-api.zadn.vn/sticker.png', type: 'sticker' }] },
        },
      ]);
      const res = await service.getThreadMessages(1, 'zlOA', OA_TID);
      expect(api.getMessages).toHaveBeenCalledWith('zlOA', OA_TID, undefined);
      expect(api.getMessageStates).not.toHaveBeenCalled();
      expect(res.canReact).toBe(false);
      // Sticker Zalo OA hiện như sticker, không thành "Tệp đính kèm"
      expect(res.messages[0].stickerImage).toBe('https://zalo-api.zadn.vn/sticker.png');
      expect(res.messages[0].attachments).toEqual([]);
      await expect(service.getThreadMessages(1, 'zlOA', 'bad tid!')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('gửi qua thread (không qua zaloweb-messages): chữ kèm trả lời, ảnh QR thành picture; chặn sticker', async () => {
      const { service, api, audit } = makeService();
      const qr = vietQrUrl({ bankCode: 'MB', accountNumber: '1', accountHolder: 'A' }, 5000, 'KH1');
      await service.sendToThread(actor, {
        pagePid: 'zlOA', tid: OA_TID, text: 'Dạ shop gửi ạ', replyToPid: 'zld1a7c64d20fe65a73ce8', qrImageUrl: qr, confirmed: true,
      });
      expect(api.sendZaloweb).not.toHaveBeenCalled();
      expect(api.sendThreadMessage.mock.calls).toEqual([
        ['zlOA', OA_TID, { replyToPid: 'zld1a7c64d20fe65a73ce8', messages: [{ message: 'Dạ shop gửi ạ' }] }],
        ['zlOA', OA_TID, { messages: [{ picture: qr }] }],
      ]);
      expect(audit.create.mock.calls[0][0]).toMatchObject({ metadata: { platform: 'zalo', tid: OA_TID } });
      await expect(
        service.sendToThread(actor, { pagePid: 'zlOA', tid: OA_TID, stickerId: '21237', confirmed: true }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('thả cảm xúc, tra SĐT, quét nhóm chung chỉ có trên Zalo cá nhân', async () => {
      const { service } = makeService();
      await expect(
        service.reactMessage(actor, { pagePid: 'zlOA', tid: OA_TID, pid: 'zlw123456', reaction: 'LIKE', confirmed: true }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.lookupByPhone(1, 'zlOA', '0901391300')).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.scanSharedGroups(5, 1, 'zlOA')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('gắn hội thoại kênh khác cho khách: lưu tid + pagePid; thiếu kênh / kênh Zalo cá nhân → 400', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      prisma.customer.findUnique = jest.fn().mockResolvedValue({ id: 5 });
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([
        { id: 10, customerId: 5, kind: 'user', zaloId: '1239621715347596858', pagePid: null },
      ]);
      prisma.customerZaloContact.create = jest.fn(({ data }) => Promise.resolve({ id: 99, ...data }));
      prisma.customerZaloContact.update = jest.fn();
      const saved = await service.createContact(5, { id: 1, name: 'A' }, { kind: 'user', zaloId: OA_TID, pagePid: 'zlOA', name: 'Giang Ngô' });
      // Không ghi đè ID Zalo cá nhân đã có
      expect(prisma.customerZaloContact.update).not.toHaveBeenCalled();
      expect(saved).toMatchObject({ zaloId: OA_TID, pagePid: 'zlOA', kind: 'user' });
      await expect(service.createContact(5, { id: 1, name: 'A' }, { kind: 'user', zaloId: OA_TID })).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.createContact(5, { id: 1, name: 'A' }, { kind: 'user', zaloId: OA_TID, pagePid: PAGE }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('chat theo khách: hội thoại kênh khác chỉ dùng đúng kênh của nó', async () => {
      const { service, api } = makeService();
      const prisma = (service as any).prisma;
      prisma.customerZaloContact.findUnique = jest.fn().mockResolvedValue({
        id: 20, customerId: 5, kind: 'user', zaloId: OA_TID, pagePid: 'zlOA',
      });
      await service.getMessages(5, actor, 'zlOA', 20);
      expect(api.getMessages).toHaveBeenCalledWith('zlOA', OA_TID, undefined);
      await expect(service.getMessages(5, actor, PAGE, 20)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('recentChats theo kênh khác: khớp tid đã lưu đúng trang, gợi ý khách theo SĐT', async () => {
      const { service, api } = makeService();
      const prisma = (service as any).prisma;
      prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([
        { pagePid: 'zlOA', pageName: 'Lermao OA', platform: 'zalo', userId: 1 },
      ]);
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([
        { id: 20, kind: 'user', zaloId: OA_TID, pagePid: 'zlOA', customer: { id: 5, code: 'TOANTEST', name: 'Toàn test' } },
      ]);
      prisma.customer.findMany = jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 8, code: 'KH8', name: 'Chị Thư', contactNumber: '0913597795.1', phone: null }]);
      (api as any).listRecentThreads = jest.fn().mockResolvedValue([
        { tid: OA_TID, pagePid: 'zlOA', platform: 'zalo', isComment: false, controlledBy: null, name: 'Giang Ngô', isGroup: false, canReply: true, phones: [], lastMessage: 'hi', lastMessageAt: null, unread: true, messageCount: 2, avatar: null, memberPreview: [] },
        { tid: 'zl999', pagePid: 'zlOA', platform: 'zalo', isComment: false, controlledBy: null, name: 'Thư', isGroup: false, canReply: false, phones: ['+84913597795'], lastMessage: 'x', lastMessageAt: null, unread: false, messageCount: 1, avatar: null, memberPreview: [] },
      ]);
      const { items } = await service.recentChats(1, 'zlOA');
      prisma.leadConversation.findMany.mockResolvedValueOnce([
        { tid: 'zl999', pagePid: 'zlOA', lead: { id: 3, name: 'Thư', status: 'new' } },
      ]);
      prisma.customer.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
      const again = await service.recentChats(1, 'zlOA', 31);
      expect(items.map((i) => [i.zaloId, i.match?.type, i.match?.customer.id, i.canReply])).toEqual([
        [OA_TID, 'linked', 5, true],
        ['zl999', 'byPhone', 8, false],
      ]);
      expect(again.items[1]).toMatchObject({ lead: { id: 3, name: 'Thư' }, phones: ['+84913597795'] });
    });
  });

  it('recentChats Facebook: gợi ý khách theo SĐT khách gõ trong tin và SĐT của lead đã gắn', async () => {
    const { service, api } = makeService();
    const prisma = (service as any).prisma;
    prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([
      { pagePid: 'fbPAGE', pageName: 'Fanpage', platform: 'facebook', userId: 1 },
    ]);
    prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
    prisma.leadConversation.findMany.mockResolvedValueOnce([
      { tid: 'fb222', pagePid: 'fbPAGE', lead: { id: 4, name: 'Linh', status: 'new', phoneNormalized: '0941889555' } },
    ]);
    prisma.customer.findMany = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 8, code: 'KH8', name: 'Thu Hiền', contactNumber: '0365692400', phone: null },
        { id: 9, code: 'KH9', name: 'Linh', contactNumber: null, phone: '0941889555.1' },
      ]);
    (api as any).listRecentThreads = jest.fn().mockResolvedValue([
      { tid: 'fb111', pagePid: 'fbPAGE', platform: 'facebook', isComment: false, name: 'Thu Hiền Ngô', isGroup: false, canReply: true, phones: [], lastMessage: 'sđt em 0365 692 400 nha', lastMessageAt: null, unread: true, messageCount: 1, avatar: null, memberPreview: [] },
      { tid: 'fb222', pagePid: 'fbPAGE', platform: 'facebook', isComment: false, name: 'Linh', isGroup: false, canReply: true, phones: [], lastMessage: 'hi', lastMessageAt: null, unread: false, messageCount: 1, avatar: null, memberPreview: [] },
      { tid: 'fb333', pagePid: 'fbPAGE', platform: 'facebook', isComment: false, name: 'Lạ', isGroup: false, canReply: true, phones: [], lastMessage: 'giá bao nhiêu', lastMessageAt: null, unread: false, messageCount: 1, avatar: null, memberPreview: [] },
    ]);
    const { items } = await service.recentChats(1, 'fbPAGE');
    expect(items.map((i) => [i.tid, i.match?.type ?? null, i.match?.customer.code ?? null, i.lead?.id ?? null])).toEqual([
      ['fb111', 'byPhone', 'KH8', null],
      ['fb222', 'byPhone', 'KH9', 4],
      ['fb333', null, null, null],
    ]);
  });

  describe('Meta Business AI (Messenger)', () => {
    const FB_TID = 'fb29490790703872140';

    it('bật: gọi pass-control qua API nội bộ + audit; chặn hội thoại bình luận và kênh không phải Facebook', async () => {
      const { service, api, audit } = makeService();
      (api as any).passControlBizAI = jest.fn().mockResolvedValue(undefined);
      api.getThread.mockResolvedValueOnce({ tid: FB_TID, name: 'Thư Trần', isComment: false, controlledBy: 'SMAXAI' });
      await service.passControlBizAI(actor, { pagePid: 'fbPAGE', tid: FB_TID, confirmed: true });
      expect((api as any).passControlBizAI).toHaveBeenCalledWith('fbPAGE', FB_TID);
      expect(audit.create.mock.calls[0][0]).toMatchObject({ actionCode: 'SMAX_META_AI_ON', entityId: FB_TID });

      api.getThread.mockResolvedValueOnce({ tid: 'fb1_fb2', name: 'x', isComment: true });
      await expect(service.passControlBizAI(actor, { pagePid: 'fbPAGE', tid: 'fb1_fb2', confirmed: true })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.passControlBizAI(actor, { pagePid: 'zlOA', tid: 'zl123456', confirmed: true })).rejects.toBeInstanceOf(BadRequestException);
      expect((api as any).passControlBizAI).toHaveBeenCalledTimes(1);
    });

    it('tắt: gửi tin Messenger kèm thẻ HUMAN_AGENT (chỉ fanpage Facebook)', async () => {
      const { service, api } = makeService();
      await service.sendToThread(actor, { pagePid: 'fbPAGE', tid: FB_TID, text: 'Dạ em hỗ trợ ạ', humanAgent: true, confirmed: true });
      expect(api.sendThreadMessage).toHaveBeenCalledWith('fbPAGE', FB_TID, {
        messages: [{ message: 'Dạ em hỗ trợ ạ', message_tag: 'HUMAN_AGENT' }],
      });
      await service.sendToThread(actor, { pagePid: 'zlOA', tid: 'zl123456', text: 'hi', humanAgent: true, confirmed: true });
      expect(api.sendThreadMessage).toHaveBeenLastCalledWith('zlOA', 'zl123456', { messages: [{ message: 'hi' }] });
    });
  });

  it('recentChats tìm kiếm: gửi keyword cho Smax, chỉ giữ hội thoại khớp tên (không dấu, không phân biệt hoa thường)', async () => {
    const { service, api } = makeService();
    (service as any).prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([
      { pagePid: PAGE, pageName: 'Diệp Trà Cs', platform: 'zaloweb', userId: 1 },
    ]);
    (service as any).prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
    (service as any).prisma.customer.findMany = jest.fn().mockResolvedValue([]);
    (api as any).listRecentThreads = jest.fn().mockResolvedValue([
      { tid: 'zlw1', pagePid: PAGE, name: 'Diệp Trà - Ms Thúy - Tân Phú', isGroup: true, lastMessage: 'a', lastMessageAt: null, unread: false },
      // Smax khớp do thành viên / nội dung tin → bỏ
      { tid: 'zlw2', pagePid: PAGE, name: 'CỘNG ĐỒNG LERMAO HƯNG YÊN', isGroup: true, lastMessage: 'chị Thúy ơi', lastMessageAt: null, unread: false },
      { tid: 'zlw3', pagePid: PAGE, name: 'THUY NGUYEN', isGroup: false, lastMessage: 'b', lastMessageAt: null, unread: false },
    ]);

    const { items } = await service.recentChats(1, undefined, 50, '  thúy ');

    expect(items.map((i) => i.tid)).toEqual(['zlw1', 'zlw3']);
    expect((api as any).listRecentThreads).toHaveBeenCalledWith([PAGE], 50, 'thúy');
  });

  it('recentChats: tên gợi nhớ Zalo của kênh ưu tiên hơn tên Smax (chỉ 1-1), tìm được theo tên gợi nhớ', async () => {
    const { service, api } = makeService();
    (service as any).prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([
      { pagePid: PAGE, pageName: 'Diệp Trà Cs', platform: 'zaloweb', userId: 1 },
    ]);
    (service as any).prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
    (service as any).prisma.customer.findMany = jest.fn().mockResolvedValue([]);
    (api as any).getZaloAliases = jest.fn().mockResolvedValue(new Map([['zlw3', 'Hải RT - Lermao HP'], ['zlw1', 'không áp cho nhóm']]));
    (api as any).listRecentThreads = jest.fn().mockResolvedValue([
      { tid: 'zlw1', pagePid: PAGE, name: 'Báo đơn', isGroup: true, lastMessage: 'a', lastMessageAt: null, unread: false },
      { tid: 'zlw3', pagePid: PAGE, name: 'Hải RT', isGroup: false, lastMessage: 'b', lastMessageAt: null, unread: false },
    ]);

    const { items } = await service.recentChats(1);
    expect(items.map((i) => i.name)).toEqual(['Báo đơn', 'Hải RT - Lermao HP']);
    const found = await service.recentChats(1, undefined, 30, 'lermao');
    expect(found.items.map((i) => i.tid)).toEqual(['zlw3']);
    // Tên gợi nhớ cache theo kênh
    expect((api as any).getZaloAliases).toHaveBeenCalledTimes(1);
  });

  it('renameThread: đổi tên trên Smax (customer pid = tid), ghi audit; chặn tên rỗng / kênh không phải Zalo cá nhân', async () => {
    const { service, api, audit } = makeService();
    const tid = 'zlw2395241168877084467';
    const res = await service.renameThread(actor, { pagePid: PAGE, tid, name: '  Báo   đơn HN ' });
    expect(api.renameCustomer).toHaveBeenCalledWith(PAGE, tid, 'Báo đơn HN');
    expect(res).toEqual({ name: 'Báo đơn HN', alias: null });
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'SMAX_THREAD_RENAME', entityId: tid, metadata: expect.objectContaining({ from: 'Nguyễn Toàn test group', to: 'Báo đơn HN' }) }),
    );
    await expect(service.renameThread(actor, { pagePid: PAGE, tid, name: '   ' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.renameThread(actor, { pagePid: 'zlOA', tid: 'zl123456', name: 'X' })).rejects.toBeInstanceOf(BadRequestException);
    expect(api.renameCustomer).toHaveBeenCalledTimes(1);
    // Trùng tên đang hiện (tên gợi nhớ) → không gọi Smax
    (api as any).getZaloAliases = jest.fn().mockResolvedValue(new Map([[tid, 'Báo đơn Kho HN']]));
    (service as any).aliasCache.clear();
    expect(await service.renameThread(actor, { pagePid: PAGE, tid, name: 'Báo đơn Kho HN' })).toEqual({ name: 'Báo đơn Kho HN', alias: 'Báo đơn Kho HN' });
    expect(api.renameCustomer).toHaveBeenCalledTimes(1);
  });

  it('friendAction: đồng ý = gửi lời mời lại, thu hồi = undo; chỉ cho Zalo cá nhân; ghi audit', async () => {
    const { service, api, audit } = makeService();
    const res = await service.friendAction(5, actor, { pagePid: PAGE, contactId: 10, action: 'accept' });
    expect(api.requestFriend).toHaveBeenCalledWith(PAGE, '1239621715347596858', 'Xin chào, mình là Diệp Trà Cs');
    expect(res.friend).toEqual({ isFriend: true, isRequested: false, isRequesting: false });
    await service.friendAction(5, actor, { pagePid: PAGE, contactId: 10, action: 'undo' });
    expect(api.undoRequestFriend).toHaveBeenCalledWith(PAGE, '1239621715347596858');
    expect(audit.create.mock.calls.map((c) => c[0].actionCode)).toEqual(['SMAX_FRIEND_ACTION', 'SMAX_FRIEND_ACTION']);
    await expect(
      service.friendAction(5, actor, { pagePid: PAGE, contactId: 11, action: 'request' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('hội thoại chưa gắn khách: đọc / gửi theo tid (uid hoặc grid), chặn tid lạ và kênh của người khác', async () => {
    const { service, api, audit } = makeService();
    await service.getThreadMessages(1, PAGE, 'zlw45460453502640815');
    expect(api.getMessages).toHaveBeenCalledWith(PAGE, 'zlw45460453502640815', undefined);

    await service.sendToThread(actor, { pagePid: PAGE, tid: 'zlw45460453502640815', text: 'hi', confirmed: true });
    await service.sendToThread(actor, { pagePid: PAGE, tid: 'zlw777', isGroup: true, text: 'nhóm', confirmed: true });
    expect(api.sendZaloweb.mock.calls.map((c) => c[1])).toEqual([{ uid: '45460453502640815' }, { grid: '777' }]);
    expect(audit.create.mock.calls[0][0]).toMatchObject({ entityType: 'smax_threads', entityId: 'zlw45460453502640815' });

    await expect(service.getThreadMessages(1, PAGE, '../x')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.getThreadMessages(1, 'zlwOTHER', 'zlw777')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('trả lời: phần chữ qua thread kèm reply_to_pid; chuyển tiếp ảnh/tệp Zalo', async () => {
    const { service, api } = makeService();
    await service.sendMessage(5, actor, {
      pagePid: PAGE,
      contactId: 10,
      text: 'ok ạ',
      replyToPid: 'zlw8420175530134',
      forwardMedia: [
        { url: 'https://photo-stal-35.zdn.vn/no/jpg/a/b.jpg', kind: 'image' },
        { url: 'https://do36.dlfl.vn/9b60/4779', kind: 'file' },
      ],
      confirmed: true,
    });
    expect(api.sendThreadMessage).toHaveBeenCalledWith(PAGE, 'zlw1239621715347596858', {
      replyToPid: 'zlw8420175530134',
      messages: [{ message: 'ok ạ' }],
    });
    expect(api.sendZaloweb.mock.calls.map((c) => c[2])).toEqual([
      { images: ['https://photo-stal-35.zdn.vn/no/jpg/a/b.jpg'] },
      { file: 'https://do36.dlfl.vn/9b60/4779' },
    ]);
  });

  it('trả lời: Smax báo 5xx nhưng tin đã tới → coi là đã gửi (tránh gửi trùng khi thử lại)', async () => {
    const { service, api, audit } = makeService();
    api.sendThreadMessage.mockRejectedValueOnce(new BadGatewayException('Smax: không kết nối được'));
    api.getMessages.mockResolvedValueOnce([
      { pid: 'zlw1', sender_pid: PAGE, message: 'ok ạ', created_at: new Date().toISOString() },
    ]);
    await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: 'ok ạ', replyToPid: 'zlw8420215128116', confirmed: true });
    expect(audit.create).toHaveBeenCalled();

    // Không thấy tin trên Smax → vẫn báo lỗi
    api.sendThreadMessage.mockRejectedValueOnce(new BadGatewayException('Smax: không kết nối được'));
    api.getMessages.mockResolvedValueOnce([]);
    await expect(
      service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: 'lần 2', replyToPid: 'zlw8420215128116', confirmed: true }),
    ).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('báo đơn: 1 ảnh gửi trước chữ, nhiều ảnh gửi chữ trước; cần quyền xem Báo đơn', async () => {
    const { service, api } = makeService();
    const slipActor = { ...actor, canViewPackingSlips: true };
    await service.sendMessage(5, slipActor, {
      pagePid: PAGE, contactId: 10, text: '🎉 Báo đơn BD1', packingSlipImageIds: [31], imagesFirst: true, confirmed: true,
    });
    expect(api.sendZaloweb.mock.calls.map((c) => c[2])).toEqual([
      { images: ['https://backendpos.hisweetievietnam.com/uploads/bao-don/a.jpg'] },
      { message: '🎉 Báo đơn BD1' },
    ]);
    api.sendZaloweb.mockClear();
    await service.sendMessage(5, slipActor, {
      pagePid: PAGE, contactId: 10, text: '🎉 Báo đơn BD2', packingSlipImageIds: [31, 32], confirmed: true,
    });
    expect(api.sendZaloweb.mock.calls.map((c) => Object.keys(c[2]))).toEqual([['message'], ['images']]);
    await expect(
      service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: 'x', packingSlipImageIds: [31], confirmed: true }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('cảm xúc: gộp theo icon, đánh dấu của kênh; thả/thu hồi qua API nội bộ + audit', async () => {
    const { service, api, audit } = makeService();
    api.getMessages.mockResolvedValueOnce([
      {
        pid: 'zlw1', sender_pid: 'zlwX', message: 'ok', created_at: new Date().toISOString(),
        zaloweb: {
          customer_reactions: [
            { customer_pid: 'zlwX', customer_name: 'Khách', icons: [{ name: 'HEART', number: 2 }] },
            { customer_pid: PAGE, customer_name: 'Kênh', icons: [{ name: 'HEART', number: 1 }, { name: 'LIKE', number: 1 }] },
          ],
        },
      },
    ]);
    const page = await service.getThreadMessages(1, PAGE, 'zlw45460453502640815');
    expect(page.canReact).toBe(true);
    expect(page.messages[0].reactions).toEqual([
      { icon: 'HEART', count: 3, mine: true, users: [{ name: 'Khách', avatar: null }, { name: 'Kênh', avatar: null }] },
      { icon: 'LIKE', count: 1, mine: true, users: [{ name: 'Kênh', avatar: null }] },
    ]);

    // Avatar bạn bè tải ngầm → lần tải sau dùng ảnh mới
    expect(api.listFriendAvatars).toHaveBeenCalledWith(PAGE);
    await new Promise((r) => setImmediate(r));
    api.getMessages.mockResolvedValueOnce([
      {
        pid: 'zlw2', sender_pid: 'zlwX', message: 'a', created_at: new Date().toISOString(),
        zaloweb: { customer_reactions: [{ customer_pid: 'zlwX', customer_name: 'Khách', customer_picture: 'https://ava/cu.jpg', icons: [{ name: 'LIKE' }] }] },
      },
    ]);
    const page2 = await service.getThreadMessages(1, PAGE, 'zlw45460453502640815');
    expect(page2.messages[0].reactions[0].users[0].avatar).toBe('https://ava/x-moi.jpg');

    await service.reactMessage(actor, { pagePid: PAGE, tid: 'zlw45460453502640815', pid: 'zlw8420215128116', reaction: 'NONE', confirmed: true });
    expect(api.reactMessage).toHaveBeenCalledWith(PAGE, 'zlw45460453502640815', 'zlw8420215128116', 'NONE');
    expect(audit.create.mock.calls.at(-1)[0]).toMatchObject({ actionCode: 'SMAX_CHAT_REACT' });
    await expect(
      service.reactMessage(actor, { pagePid: PAGE, tid: 'zlw45460453502640815', pid: 'zlw8420215128116', reaction: 'KISS', confirmed: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.reactMessage(actor, { pagePid: 'zlwOTHER', tid: 'zlw45460453502640815', pid: 'zlw8420215128116', reaction: 'LIKE', confirmed: true }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('thu hồi / xoá tin: gộp trạng thái API nội bộ, ẩn tin đã xoá phía mình; gọi API + audit', async () => {
    const { service, api, audit } = makeService();
    const at = new Date().toISOString();
    api.getMessages.mockResolvedValueOnce([
      { pid: 'zlw1', sender_pid: PAGE, message: 'đã thu hồi', created_at: at },
      { pid: 'zlw2', sender_pid: 'zlwX', message: 'đã xoá phía mình', created_at: at },
      { pid: 'zlw3', sender_pid: 'zlwX', message: 'thường', created_at: at },
    ]);
    api.getMessageStates.mockResolvedValueOnce(
      new Map([
        ['zlw1', { status: 'deleted' }],
        ['zlw2', { status: 'sent', deleted: { at } }],
        ['zlw3', { status: 'sent' }],
      ]),
    );
    const page = await service.getThreadMessages(1, PAGE, 'zlw45460453502640815', '2026-10-30T00:00:00.000Z');
    expect(api.getMessageStates).toHaveBeenCalledWith(PAGE, 'zlw45460453502640815', '2026-10-30T00:00:00.000Z');
    expect(page.messages.map((m) => [m.id, m.recalled])).toEqual([['zlw1', true], ['zlw3', false]]);
    expect(page.hasMore).toBe(false);

    // API nội bộ lỗi → vẫn trả tin như thường
    api.getMessages.mockResolvedValueOnce([{ pid: 'zlw4', sender_pid: PAGE, message: 'x', created_at: at }]);
    api.getMessageStates.mockRejectedValueOnce(new Error('401'));
    const page2 = await service.getThreadMessages(1, PAGE, 'zlw45460453502640815');
    expect(page2.messages.map((m) => [m.id, m.recalled])).toEqual([['zlw4', false]]);

    await service.messageAction(actor, { pagePid: PAGE, tid: 'zlw45460453502640815', pid: 'zlw8420215128116', action: 'recall', confirmed: true });
    expect(api.messageAction).toHaveBeenCalledWith(PAGE, 'zlw45460453502640815', 'zlw8420215128116', 'recall');
    expect(audit.create.mock.calls.at(-1)[0]).toMatchObject({ actionCode: 'SMAX_CHAT_RECALL' });
    await service.messageAction(actor, { pagePid: PAGE, tid: 'zlw45460453502640815', pid: 'zlw8420215128116', action: 'delete', confirmed: true });
    expect(audit.create.mock.calls.at(-1)[0]).toMatchObject({ actionCode: 'SMAX_CHAT_DELETE' });
    await expect(
      service.messageAction(actor, { pagePid: PAGE, tid: 'zlw45460453502640815', pid: 'abc', action: 'recall', confirmed: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.messageAction(actor, { pagePid: 'zlwOTHER', tid: 'zlw45460453502640815', pid: 'zlw8420215128116', action: 'delete', confirmed: true }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('chặn chuyển tiếp/tải link ngoài Zalo và trả lời không có chữ', async () => {
    const { service } = makeService();
    expect(isZaloMediaUrl('https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=1')).toBe(true);
    expect(isZaloMediaUrl('https://evil.com/zdn.vn/x.jpg')).toBe(false);
    expect(isZaloMediaUrl('http://photo.zdn.vn/x.jpg')).toBe(false);
    // Tải qua backend: thêm ảnh QR VietQR (mẫu in), không mở cho chuyển tiếp
    expect(isProxyableMediaUrl('https://img.vietqr.io/image/BIDV-1-compact1.png?amount=0')).toBe(true);
    expect(isZaloMediaUrl('https://img.vietqr.io/image/BIDV-1-compact1.png')).toBe(false);
    expect(isProxyableMediaUrl('https://img.vietqr.io.evil.com/x.png')).toBe(false);
    await expect(
      service.sendMessage(5, actor, {
        pagePid: PAGE, contactId: 10, forwardMedia: [{ url: 'https://evil.com/a.jpg', kind: 'image' }], confirmed: true,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, stickerId: '1', replyToPid: 'zlw1', confirmed: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.fetchZaloMedia('https://evil.com/a.jpg')).rejects.toBeInstanceOf(BadRequestException);
  });
  describe('threadMatch (client chat ngoài POS, vd Olaz)', () => {
    const contact = (id: number, zaloId: string, customerId: number, pagePid: string | null = null, kind = 'user') => ({
      id, kind, zaloId, pagePid, customer: { id: customerId, code: `KH${customerId}`, name: `Khách ${customerId}` },
    });

    it('Zalo cá nhân: khớp theo số Zalo, trả mọi khách gắn cùng hội thoại', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([contact(11, '555', 5), contact(12, '555', 6)]);
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue(null);
      const r = await service.threadMatch(1, PAGE, 'zlw555');
      expect(prisma.customerZaloContact.findMany.mock.calls[0][0].where).toEqual({ zaloId: '555' });
      expect(r).toMatchObject({
        zaloId: '555',
        lead: null,
        match: { type: 'linked', customer: { id: 5 }, contactId: 11, customers: [{ id: 5, contactId: 11 }, { id: 6, contactId: 12 }] },
      });
    });

    it('nhóm gắn trên tài khoản Zalo A hiện cả trên Zalo B (khác số Zalo, cùng mã chung); ghi mã chung cho liên kết cũ', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      const G = 'ILTFFOJAMBG50Q5J6T563FQA56C6C400';
      const onA = { ...contact(21, '4450', 7, 'zlwA', 'group'), globalId: G };
      const onBOld = { ...contact(22, '9999', 8, PAGE, 'group'), globalId: null };
      const otherKind = { ...contact(23, '1234', 9, 'zlwC', 'user'), globalId: G };
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([onA, onBOld, otherKind]);
      prisma.customerZaloContact.updateMany = jest.fn().mockResolvedValue({ count: 1 });
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue(null);
      const r = await service.threadMatch(1, PAGE, 'zlw9999', 'Nhóm A', true, G);
      expect(prisma.customerZaloContact.findMany.mock.calls[0][0].where).toEqual({
        OR: [{ zaloId: '9999' }, { globalId: G }],
      });
      // Liên kết của chính kênh trước, rồi liên kết từ Zalo A; khác loại (người) không tính
      expect(r.match).toMatchObject({
        type: 'linked',
        customer: { id: 8 },
        customers: [{ id: 8, contactId: 22 }, { id: 7, contactId: 21 }],
      });
      await new Promise((res) => setImmediate(res));
      expect(prisma.customerZaloContact.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [22] }, globalId: null },
        data: { globalId: G },
      });
    });

    it('mã chung sai dạng / kênh khác Zalo cá nhân: chỉ khớp số Zalo như cũ', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue(null);
      await service.threadMatch(1, PAGE, 'zlw555', undefined, false, 'bad id!');
      expect(prisma.customerZaloContact.findMany.mock.calls[0][0].where).toEqual({ zaloId: '555' });
    });

    it('chưa gắn: gợi ý theo mã KH trong tên nhóm, kèm lead của hội thoại', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue({ lead: { id: 3, name: 'Lead A', status: 'new' } });
      prisma.customer.findMany = jest.fn().mockResolvedValue([{ id: 9, code: 'KH009', name: 'Quán A' }]);
      const r = await service.threadMatch(1, PAGE, 'zlw777', 'Nhóm đặt hàng kh009 - Quán A');
      expect(prisma.customer.findMany.mock.calls[0][0].where).toEqual({ code: { in: ['KH009'] } });
      expect(r.match).toEqual({ type: 'byCode', customer: { id: 9, code: 'KH009', name: 'Quán A' } });
      expect(r.lead).toEqual({ id: 3, name: 'Lead A', status: 'new' });
    });

    it('Zalo cá nhân đăng nhập Salo, liên kết tài khoản POS (chưa là kênh Smax): là kênh của bạn — tra khách đã gắn, gợi ý, tự gắn', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      const assertOwn = jest.spyOn(service, 'assertOwnChannel');
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue(null);
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([contact(11, '555', 5, PAGE), contact(12, '555', 6, 'zlw1')]);
      const linked = await service.threadMatch(2, PAGE, 'zlw555', 'Khách A');
      expect(linked).toMatchObject({ autoLinked: false, match: { type: 'linked', customer: { id: 5 }, customers: [{ id: 5, contactId: 11 }] } });
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
      prisma.customer.findMany = jest.fn().mockResolvedValue([{ id: 9, code: 'KH009', name: 'Quán A' }]);
      const autoLink = jest.fn().mockResolvedValue([contact(31, '777', 9, PAGE, 'group')]);
      (service as any).autoLink = autoLink;
      const auto = await service.threadMatch(2, PAGE, 'zlw777', 'Nhóm KH009 - Quán A', true);
      expect(autoLink).toHaveBeenCalledWith(2, [expect.objectContaining({ tid: 'zlw777', pagePid: PAGE })], [{ id: 9, code: 'KH009', name: 'Quán A' }]);
      expect(auto).toMatchObject({ autoLinked: true, match: { type: 'linked', customer: { id: 9 } } });
      autoLink.mockResolvedValue([]);
      const suggested = await service.threadMatch(2, PAGE, 'zlw778', 'Nhóm KH009 - Quán A', true);
      expect(suggested).toMatchObject({ autoLinked: false, match: { type: 'byCode', customer: { id: 9 } } });
      expect(assertOwn).not.toHaveBeenCalled();
    });

    it('Zalo cá nhân chưa liên kết Salo với tài khoản POS này và không là kênh Smax: bị chặn', async () => {
      const { service } = makeService();
      // user 3: chưa liên kết Salo với tài khoản Zalo của PAGE, PAGE cũng không là kênh Smax của user 3
      await expect(service.threadMatch(3, PAGE, 'zlw555')).rejects.toBeInstanceOf(ForbiddenException);
      // tài khoản Zalo khác (user 2 chỉ liên kết PAGE)
      await expect(service.threadMatch(2, 'zlw111', 'zlw555')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.isSaloZaloAccount(2, PAGE)).resolves.toBe(true);
      await expect(service.isSaloZaloAccount(2, 'fbPAGE')).resolves.toBe(false);
    });

    it('kênh khác Zalo cá nhân vẫn phải là kênh của bạn', async () => {
      const { service } = makeService();
      await expect(service.threadMatch(2, 'fbPAGE', 'fb123')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.threadMatch(2, PAGE, 'fb123')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('kênh khác Zalo cá nhân: chỉ khớp ID lưu cho đúng trang', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      prisma.customerZaloContact.findMany = jest
        .fn()
        .mockResolvedValue([contact(21, 'fb123', 5, 'fbOTHER'), contact(22, 'fb123', 6, 'fbPAGE')]);
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue(null);
      const r = await service.threadMatch(1, 'fbPAGE', 'fb123');
      expect(r.match).toMatchObject({ type: 'linked', customer: { id: 6 }, customers: [{ id: 6, contactId: 22 }] });
    });

    it('chưa gắn, chưa có lead: tự gắn như danh sách chat POS (autoLink) và báo autoLinked', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue(null);
      prisma.customer.findMany = jest.fn().mockResolvedValue([{ id: 9, code: 'KH009', name: 'Quán A' }]);
      const autoLink = jest.fn().mockResolvedValue([contact(31, '777', 9, PAGE, 'group')]);
      (service as any).autoLink = autoLink;
      const r = await service.threadMatch(1, PAGE, 'zlw777', ' Nhóm KH009 - Quán A ', true);
      expect(autoLink).toHaveBeenCalledWith(
        1,
        [expect.objectContaining({ tid: 'zlw777', pagePid: PAGE, name: 'Nhóm KH009 - Quán A', isGroup: true, isComment: false })],
        [{ id: 9, code: 'KH009', name: 'Quán A' }],
      );
      expect(r).toMatchObject({ autoLinked: true, match: { type: 'linked', customer: { id: 9 }, contactId: 31 } });
    });

    it('không tự gắn khi đã gắn, đã có lead, hoặc thiếu tên; autoLink không chắc chắn → gợi ý', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      const autoLink = jest.fn().mockResolvedValue([]);
      (service as any).autoLink = autoLink;
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue(null);
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([contact(11, '555', 5)]);
      await expect(service.threadMatch(1, PAGE, 'zlw555', 'Khách A')).resolves.toMatchObject({ autoLinked: false });
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue({ lead: { id: 3, name: 'L', status: 'new' } });
      await service.threadMatch(1, PAGE, 'zlw556', 'Khách B');
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue(null);
      await service.threadMatch(1, PAGE, 'zlw557');
      expect(autoLink).not.toHaveBeenCalled();
      prisma.customer.findMany = jest.fn().mockResolvedValue([{ id: 9, code: 'KH009', name: 'Quán A' }]);
      const r = await service.threadMatch(1, PAGE, 'zlw558', 'KH009 + KH010');
      expect(autoLink).toHaveBeenCalledTimes(1);
      expect(r).toMatchObject({ autoLinked: false, match: { type: 'byCode', customer: { id: 9 } } });
    });

    it('tên khớp đúng 1 cặp mã A1/A2 cùng gốc → tự gắn cả cặp; khác gốc mã thì không', async () => {
      const { service, audit } = makeService();
      const prisma = (service as any).prisma;
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
      prisma.customerZaloContact.create = jest.fn(({ data }) => Promise.resolve({ id: 200 + data.customerId, ...data }));
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue(null);
      prisma.user.findUnique = jest.fn().mockResolvedValue({ name: 'Admin' });
      prisma.customer.findUnique = jest.fn().mockResolvedValue({ id: 1 });
      prisma.smaxMessage = { findMany: jest.fn().mockResolvedValue([]) };
      prisma.auditLog.findMany = jest.fn().mockResolvedValue([]);
      prisma.customer.findMany = jest.fn(({ where }) =>
        Promise.resolve(
          where.name?.contains
            ? [
                { id: 10, code: 'KH002453', name: 'NLPC Hưng Thưởng - Hưng Yên (Sale 1 - A1)' },
                { id: 11, code: 'KH002453.1', name: 'NLPC Hưng Thưởng - Hưng Yên (Sale 2 - A2)' },
                { id: 85, code: 'KH85', name: 'Mr Tí - Q1 (Sale 1)' },
                { id: 86, code: 'KH86', name: 'Mr Tí - Q1 (Sale 2 - A2)' },
              ]
            : [],
        ),
      );

      const r = await service.threadMatch(1, PAGE, 'zlw77010001', 'Diệp trà - NLPC Hưng Thưởng - Hưng Yên', true);
      expect(r.autoLinked).toBe(true);
      expect(r.match?.customers?.map((c: { id: number }) => c.id)).toEqual([10, 11]);
      expect(prisma.customerZaloContact.create.mock.calls.map((c: any[]) => [c[0].data.customerId, c[0].data.kind, c[0].data.zaloId])).toEqual([
        [10, 'group', '77010001'],
        [11, 'group', '77010001'],
      ]);
      const logs = audit.create.mock.calls.filter((c: any[]) => c[0].actionCode === 'SMAX_AUTO_LINK');
      expect(logs.map((c: any[]) => c[0].metadata.reason)).toEqual([
        'tên trùng khít (bỏ "Diệp Trà", nhãn Sale), cặp mã A1/A2',
        'tên trùng khít (bỏ "Diệp Trà", nhãn Sale), cặp mã A1/A2',
      ]);

      // 2 khách khác gốc mã (KH85 / KH86) → không chắc là 1 khách → không gắn
      prisma.customerZaloContact.create.mockClear();
      const other = await service.threadMatch(1, PAGE, 'zlw77020001', 'Mr Tí - Q1', true);
      expect(other).toMatchObject({ autoLinked: false, match: null });
      // Nhóm nội bộ không tự gắn, kể cả cặp A1/A2
      const internal = await service.threadMatch(1, PAGE, 'zlw77030001', 'NLPC Hưng Thưởng - Hưng Yên (nội bộ)', true);
      expect(internal.autoLinked).toBe(false);
      expect(prisma.customerZaloContact.create).not.toHaveBeenCalled();
    });

    it('kênh không liên kết với user / tid sai → từ chối, không đọc khách', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      prisma.customerZaloContact.findMany = jest.fn();
      await expect(service.threadMatch(1, 'zlwOTHER', 'zlw555')).rejects.toThrow('Kênh này không liên kết');
      await expect(service.threadMatch(1, PAGE, 'not a tid!')).rejects.toThrow('Hội thoại không hợp lệ');
      expect(prisma.customerZaloContact.findMany).not.toHaveBeenCalled();
    });
  });
  describe('số Zalo cá nhân theo kênh (mỗi tài khoản Zalo thấy 1 số khác)', () => {
    const OTHER = 'zlwBROKEN'; // kênh Zalo cá nhân khác, cũng liên kết với user 1

    it('gửi tin / kết bạn / quét nhóm: số của kênh khác bị chặn, số cũ chưa rõ kênh vẫn dùng như trước', async () => {
      const { service, api } = makeService();
      const prisma = (service as any).prisma;
      const mine = { id: 20, customerId: 5, kind: 'user', zaloId: '1111111', pagePid: PAGE };
      const other = { id: 21, customerId: 5, kind: 'user', zaloId: '2222222', pagePid: OTHER };
      prisma.customerZaloContact.findUnique = jest.fn(({ where }) =>
        Promise.resolve([mine, other, contacts[0]].find((c) => c.id === where.id) ?? null),
      );
      await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 20, text: 'a', confirmed: true });
      await service.sendMessage(5, actor, { pagePid: PAGE, contactId: 10, text: 'b', confirmed: true }); // ID cũ (null)
      expect(api.sendZaloweb.mock.calls.map((c: any[]) => c[1])).toEqual([{ uid: '1111111' }, { uid: '1239621715347596858' }]);
      await expect(
        service.sendMessage(5, actor, { pagePid: PAGE, contactId: 21, text: 'c', confirmed: true }),
      ).rejects.toThrow('ID Zalo này của kênh khác');
      expect(api.sendZaloweb).toHaveBeenCalledTimes(2);
      await expect(service.friendAction(5, actor, { pagePid: PAGE, contactId: 21, action: 'request' })).rejects.toThrow(
        'ID Zalo này của kênh khác',
      );
      expect(api.requestFriend).not.toHaveBeenCalled();

      // Quét nhóm chung: lấy số của đúng kênh; chỉ có số kênh khác → báo tra SĐT trên kênh này
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([other, mine]);
      await service.scanSharedGroups(5, 1, PAGE, true);
      expect(api.listGroupThreads).toHaveBeenCalled();
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([other]);
      await expect(service.scanSharedGroups(5, 1, PAGE, true)).rejects.toThrow('thuộc kênh khác');
    });

    it('gắn số Zalo cá nhân: ghi kèm kênh, mỗi kênh 1 số; số của kênh khác giữ nguyên', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      prisma.customer.findUnique = jest.fn().mockResolvedValue({ id: 5 });
      prisma.customerZaloContact.create = jest.fn(({ data }) => Promise.resolve({ id: 99, ...data }));
      prisma.customerZaloContact.update = jest.fn(({ where, data }) => Promise.resolve({ id: where.id, ...data }));
      const saved = (rows: object[]) => (prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue(rows));
      const actorA = { id: 1, name: 'A' };

      // Khách đã có số trên kênh khác → thêm dòng mới cho kênh này, không thay
      saved([{ id: 30, kind: 'user', zaloId: '2222222', pagePid: OTHER }]);
      await expect(service.createContact(5, actorA, { kind: 'user', zaloId: 'zlw1111111', pagePid: PAGE })).resolves.toMatchObject({
        zaloId: '1111111',
        pagePid: PAGE,
      });
      expect(prisma.customerZaloContact.update).not.toHaveBeenCalled();

      // Cùng kênh → thay số của kênh đó
      saved([{ id: 31, kind: 'user', zaloId: '3333333', pagePid: PAGE }]);
      await service.createContact(5, actorA, { kind: 'user', zaloId: '1111111', pagePid: PAGE });
      expect(prisma.customerZaloContact.update).toHaveBeenLastCalledWith({
        where: { id: 31 },
        data: { zaloId: '1111111', pagePid: PAGE, name: null },
      });

      // Chính số cũ chưa rõ kênh → ghi thêm kênh cho nó
      saved([{ id: 32, kind: 'user', zaloId: '1111111', pagePid: null }]);
      await service.createContact(5, actorA, { kind: 'user', zaloId: '1111111', pagePid: PAGE });
      expect(prisma.customerZaloContact.update).toHaveBeenLastCalledWith({
        where: { id: 32 },
        data: { zaloId: '1111111', pagePid: PAGE, name: null },
      });
    });

    it('khớp hội thoại / tự gắn: số chỉ khớp trên kênh của nó; khách có số ở kênh khác vẫn tự gắn được ở kênh này', async () => {
      const { service, audit } = makeService();
      const prisma = (service as any).prisma;
      const other = { id: 41, kind: 'user', zaloId: '5555555', pagePid: OTHER, customer: { id: 5, code: 'KH5', name: 'Khách A' } };
      prisma.customerZaloContact.findMany = jest.fn(({ where }) =>
        Promise.resolve(where.customerId?.in ? [{ customerId: 5, zaloId: '7777777', pagePid: OTHER }] : where.zaloId === '5555555' ? [other] : []),
      );
      prisma.leadConversation.findFirst = jest.fn().mockResolvedValue(null);
      // Số 5555555 của kênh khác: hội thoại zlw5555555 trên PAGE là người khác → không khớp
      await expect(service.threadMatch(1, PAGE, 'zlw5555555')).resolves.toMatchObject({ match: null });
      await expect(service.threadMatch(1, OTHER, 'zlw5555555')).resolves.toMatchObject({ match: { type: 'linked', customer: { id: 5 } } });

      // Tự gắn chat 1-1 trên PAGE: khách A chỉ có số ở kênh khác → vẫn gắn số của PAGE
      prisma.customerZaloContact.create = jest.fn(({ data }) => Promise.resolve({ id: 100, ...data }));
      prisma.customer.findUnique = jest.fn().mockResolvedValue({ id: 5 });
      prisma.customer.findMany = jest.fn(({ where }) =>
        Promise.resolve(where.name?.in ? [{ id: 5, code: 'KH5', name: 'Khách A' }] : []),
      );
      prisma.smaxMessage = { findMany: jest.fn().mockResolvedValue([]) };
      prisma.auditLog.findMany = jest.fn().mockResolvedValue([]);
      prisma.user.findUnique = jest.fn().mockResolvedValue({ name: 'Admin' });
      const r = await service.threadMatch(1, PAGE, 'zlw88888888', 'Khách A');
      expect(r.autoLinked).toBe(true);
      expect(prisma.customerZaloContact.create.mock.calls[0][0].data).toMatchObject({
        customerId: 5,
        kind: 'user',
        zaloId: '88888888',
        pagePid: PAGE,
      });
      expect(audit.create).toHaveBeenCalledWith(expect.objectContaining({ actionCode: 'SMAX_AUTO_LINK' }));
    });

    it('getContext trả mọi số cá nhân kèm tên kênh (giữ `user` cho client cũ)', async () => {
      const { service } = makeService();
      const prisma = (service as any).prisma;
      prisma.smaxChannelUser.findMany = jest.fn().mockResolvedValue([]);
      prisma.order = { findMany: jest.fn().mockResolvedValue([]) };
      prisma.invoice.findMany = jest.fn().mockResolvedValue([]);
      prisma.customerZaloContact.findMany = jest.fn().mockResolvedValue([]);
      prisma.customer.findUnique = jest.fn().mockResolvedValue({
        id: 5, code: 'KH5', name: 'Khách', contactNumber: null, phone: null, totalDebt: 0, debtPolicy: null,
        zaloContacts: [
          { id: 50, customerId: 5, kind: 'user', zaloId: '1111111', pagePid: PAGE },
          { id: 51, customerId: 5, kind: 'user', zaloId: '2222222', pagePid: null },
        ],
      });
      const ctx = await service.getContext(5, actor);
      expect(ctx.contacts.user).toMatchObject({ id: 50 });
      expect(ctx.contacts.users.map((u: any) => [u.id, u.pageName])).toEqual([
        [50, 'Diệp Trà Cs'],
        [51, null],
      ]);
    });
  });
  it('waitSkips: hội thoại đã "Bỏ qua" của kênh (mốc mới nhất mỗi hội thoại); kênh không liên kết → từ chối', async () => {
    const { service } = makeService();
    const prisma = (service as any).prisma;
    prisma.auditLog.findMany = jest.fn().mockResolvedValue([
      { entityId: `${PAGE}:zlw1`, metadata: { since: '2026-12-05T01:00:00.000Z' }, createdAt: new Date('2026-12-05T02:00:00Z') },
      { entityId: `${PAGE}:zlw1`, metadata: { since: '2026-12-05T03:00:00.000Z' }, createdAt: new Date('2026-12-05T04:00:00Z') },
      { entityId: `${PAGE}:zlw2`, metadata: { since: '2026-12-05T05:00:00.000Z' }, createdAt: new Date('2026-12-05T06:00:00Z') },
      { entityId: `${PAGE}:zlw3`, metadata: null, createdAt: new Date('2026-12-05T06:00:00Z') },
    ]);
    const r = await service.waitSkips(1, PAGE);
    expect(prisma.auditLog.findMany.mock.calls[0][0].where).toMatchObject({
      actionCode: 'SMAX_WAIT_SKIP',
      entityId: { startsWith: `${PAGE}:` },
    });
    expect(r.skips.map((x: any) => [x.tid, x.since])).toEqual([
      ['zlw1', '2026-12-05T03:00:00.000Z'],
      ['zlw2', '2026-12-05T05:00:00.000Z'],
    ]);
    await expect(service.waitSkips(1, 'zlwOTHER')).rejects.toThrow('Kênh này không liên kết');
  });

  it('"Bỏ qua" cảnh báo khách chờ: tài khoản Zalo đăng nhập Salo2 liên kết POS (không phải kênh Smax của bạn) vẫn dùng được', async () => {
    const { service } = makeService();
    const prisma = (service as any).prisma;
    prisma.auditLog.findMany = jest.fn().mockResolvedValue([
      { entityId: `${PAGE}:zlw1`, metadata: { since: '2026-12-05T01:00:00.000Z' }, createdAt: new Date('2026-12-05T02:00:00Z') },
    ]);
    const create = jest.spyOn((service as any).auditLogs, 'create').mockResolvedValue(null);
    // user 2: không phải kênh Smax của PAGE, nhưng tài khoản Zalo của PAGE đã liên kết qua Salo
    const r = await service.waitSkips(2, PAGE);
    expect(r.skips.map((x: any) => x.tid)).toEqual(['zlw1']);
    await service.skipWait({ id: 2, name: 'Sale' } as any, { pagePid: PAGE, tid: 'zlw999', since: '2026-12-05T03:00:00.000Z' });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: 'SMAX_WAIT_SKIP', entityId: `${PAGE}:zlw999`, userId: 2 }),
    );
    // Chưa liên kết Salo, không phải kênh Smax → từ chối như cũ
    await expect(service.waitSkips(3, PAGE)).rejects.toThrow('Kênh này không liên kết');
  });
});
