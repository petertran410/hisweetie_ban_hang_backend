import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { ReportSaloLinkDto, SaloLinksQueryDto } from './dto/salo-link.dto';

/** Phiên Salo đời cũ / Salo2 chưa báo tài khoản Zalo: nhận theo User-Agent. */
/** Salo (`Salo/<build> CFNetwork/… Darwin/…`) và Salo2 (`Salo2/<version> (salo-pos)`). */
const LEGACY_SALO_UAS = ['Salo/', 'Salo2/'];
const legacyApp = (ua: string | null) =>
  ua?.startsWith('Salo2/') ? 'salo2' : 'salo';
const legacyVersion = (ua: string | null) =>
  /^Salo2?\/(\S+)/.exec(ua ?? '')?.[1] ?? null;
const legacyOs = (ua: string | null) => {
  const darwin = /Darwin\/(\S+)/.exec(ua ?? '')?.[1];
  return darwin ? `Darwin ${darwin}` : null;
};

export type SaloLinkRow = {
  /** `link-<id>` (Salo đã báo tài khoản Zalo) hoặc `session-<id>` (phiên Salo cũ, chưa rõ Zalo). */
  key: string;
  user: { id: number; name: string; email: string | null } | null;
  zaloUserId: string | null;
  zaloName: string | null;
  app: string;
  appVersion: string | null;
  os: string | null;
  /** 6 ký tự cuối mã máy: đủ phân biệt các máy của 1 người, không lộ cả mã. */
  device: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  session: {
    active: boolean;
    lastUsedAt: Date;
    endedAt: Date | null;
    /** logout | remote_logout | expired | … (null khi còn hiệu lực) */
    reason: string | null;
  } | null;
};

type SessionRow = {
  id: number;
  userId: number;
  deviceId: string | null;
  userAgent: string | null;
  createdAt: Date;
  lastUsedAt: Date;
  revokedAt: Date | null;
  revokeReason: string | null;
  expiresAt: Date;
  absoluteExpiresAt: Date;
};

/**
 * Lịch sử liên kết Salo ↔ POS: tài khoản Zalo nào đăng nhập Salo trên máy nào, gắn với tài khoản POS nào, kèm
 * trạng thái phiên POS của máy đó (còn kết nối / đã ngắt).
 */
@Injectable()
export class SaloLinksService {
  constructor(private readonly prisma: PrismaService) {}

  /** Salo báo (lúc kết nối, đổi tài khoản Zalo, và mỗi ngày 1 lần): thêm dòng mới hoặc cập nhật lần thấy gần nhất. */
  async report(
    userId: number,
    deviceId: string,
    dto: ReportSaloLinkDto,
    now = new Date(),
  ) {
    const data = {
      zaloName: dto.zaloName?.trim() || null,
      app: dto.app,
      appVersion: dto.appVersion?.trim() || null,
      os: dto.os?.trim() || null,
      // Bản Salo cũ không báo globalId: giữ giá trị đã có, không xoá.
      ...(dto.zaloGlobalId ? { zaloGlobalId: dto.zaloGlobalId } : {}),
    };
    const row = await this.prisma.saloLink.upsert({
      where: {
        userId_deviceId_zaloUserId: {
          userId,
          deviceId,
          zaloUserId: dto.zaloUserId,
        },
      },
      create: {
        userId,
        deviceId,
        zaloUserId: dto.zaloUserId,
        ...data,
        firstSeenAt: now,
        lastSeenAt: now,
      },
      update: { ...data, lastSeenAt: now },
    });
    return {
      id: row.id,
      firstSeenAt: row.firstSeenAt,
      lastSeenAt: row.lastSeenAt,
    };
  }

  /**
   * Mọi liên kết của mọi tài khoản, mới thấy gần nhất trước. Gồm cả phiên Salo cũ (trước khi Salo báo tài khoản Zalo)
   * của máy chưa có dòng liên kết nào — hiện "chưa rõ" ở cột Zalo.
   */
  async list(q: SaloLinksQueryDto, now = new Date()) {
    const [links, legacy] = await Promise.all([
      this.prisma.saloLink.findMany({ orderBy: { lastSeenAt: 'desc' } }),
      this.prisma.authSession.findMany({
        where: {
          OR: LEGACY_SALO_UAS.map((p) => ({ userAgent: { startsWith: p } })),
        },
        select: SESSION_SELECT,
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    const deviceKey = (userId: number, deviceId: string | null) =>
      `${userId}:${deviceId ?? ''}`;
    const linkedDevices = new Set(
      links.map((l) => deviceKey(l.userId, l.deviceId)),
    );
    // Phiên POS của từng máy có liên kết (1 user + 1 máy = 1 dòng auth_sessions; lấy dòng mới nhất)
    const sessions = await this.prisma.authSession.findMany({
      where: {
        OR: links.length
          ? links.map((l) => ({ userId: l.userId, deviceId: l.deviceId }))
          : [{ id: -1 }],
      },
      select: SESSION_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    const latest = new Map<string, SessionRow>();
    for (const s of [...sessions, ...legacy]) {
      const key = deviceKey(s.userId, s.deviceId);
      if (!latest.has(key)) latest.set(key, s);
    }

    const users = new Map(
      (
        await this.prisma.user.findMany({
          where: {
            id: {
              in: [...new Set([...links, ...legacy].map((r) => r.userId))],
            },
          },
          select: { id: true, name: true, email: true },
        })
      ).map((u) => [u.id, u]),
    );
    const sessionOf = (s: SessionRow | undefined): SaloLinkRow['session'] => {
      if (!s) return null;
      const expired = s.expiresAt <= now || s.absoluteExpiresAt <= now;
      const active = !s.revokedAt && !expired;
      return {
        active,
        lastUsedAt: s.lastUsedAt,
        endedAt: active
          ? null
          : (s.revokedAt ??
            (s.expiresAt < s.absoluteExpiresAt
              ? s.expiresAt
              : s.absoluteExpiresAt)),
        reason: active ? null : (s.revokeReason ?? 'expired'),
      };
    };
    const short = (deviceId: string | null) =>
      deviceId ? deviceId.slice(-6) : '—';

    const rows: SaloLinkRow[] = links.map((l) => ({
      key: `link-${l.id}`,
      user: users.get(l.userId) ?? null,
      zaloUserId: l.zaloUserId,
      zaloName: l.zaloName,
      app: l.app,
      appVersion: l.appVersion,
      os: l.os,
      device: short(l.deviceId),
      firstSeenAt: l.firstSeenAt,
      lastSeenAt: l.lastSeenAt,
      session: sessionOf(latest.get(deviceKey(l.userId, l.deviceId))),
    }));
    for (const s of legacy) {
      if (linkedDevices.has(deviceKey(s.userId, s.deviceId))) continue;
      if (latest.get(deviceKey(s.userId, s.deviceId)) !== s) continue;
      rows.push({
        key: `session-${s.id}`,
        user: users.get(s.userId) ?? null,
        zaloUserId: null,
        zaloName: null,
        app: legacyApp(s.userAgent),
        appVersion: legacyVersion(s.userAgent),
        os: legacyOs(s.userAgent),
        device: short(s.deviceId),
        firstSeenAt: s.createdAt,
        lastSeenAt: s.lastUsedAt,
        session: sessionOf(s),
      });
    }

    const search = q.search?.trim().toLowerCase();
    const matched = (
      search
        ? rows.filter((r) =>
            [r.user?.name, r.user?.email, r.zaloName, r.zaloUserId].some((v) =>
              v?.toLowerCase().includes(search),
            ),
          )
        : rows
    ).sort(
      (a, b) =>
        b.lastSeenAt.getTime() - a.lastSeenAt.getTime() ||
        a.key.localeCompare(b.key),
    );
    const pageSize = q.pageSize ?? 50;
    const page = q.page ?? 1;
    return {
      total: matched.length,
      page,
      pageSize,
      summary: {
        zaloAccounts: new Set(
          rows.filter((r) => r.zaloUserId).map((r) => r.zaloUserId),
        ).size,
        posUsers: new Set(rows.map((r) => r.user?.id).filter(Boolean)).size,
        active: rows.filter((r) => r.session?.active).length,
      },
      rows: matched.slice((page - 1) * pageSize, page * pageSize),
    };
  }
}

const SESSION_SELECT = {
  id: true,
  userId: true,
  deviceId: true,
  userAgent: true,
  createdAt: true,
  lastUsedAt: true,
  revokedAt: true,
  revokeReason: true,
  expiresAt: true,
  absoluteExpiresAt: true,
} as const;
