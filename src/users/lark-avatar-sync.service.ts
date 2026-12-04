import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as lark from '@larksuiteoapi/node-sdk';
import { PrismaService } from '../prisma/prisma.service';
import { LARK_CLIENT } from '../lark-sync/lark-client.provider';
import { runExclusive, LOCK_TTL_LONG } from '../redis/redis.service';

/** contact.user.batch nhận tối đa 50 open_id mỗi lần */
const BATCH = 50;

export interface LarkAvatarSyncResult {
  /** Số người dùng có Lark ID */
  total: number;
  /** Số người đổi avatar */
  updated: number;
  /** Lark ID không tìm thấy trên Lark (sai ID / đã nghỉ / ngoài phạm vi app) */
  notFound: number;
}

/**
 * Đồng bộ avatar người dùng POS từ tài khoản Lark (theo Lark ID = open_id). Lấy ảnh 240px (đủ nét cho avatar
 * 32–48px trên màn hình retina). Chạy mỗi ngày + khi bấm nút ở trang Người dùng + khi lưu Lark ID.
 */
@Injectable()
export class LarkAvatarSyncService {
  private readonly logger = new Logger(LarkAvatarSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(LARK_CLIENT) private readonly client: lark.Client,
  ) {}

  @Cron('15 3 * * *', { timeZone: 'Asia/Ho_Chi_Minh' })
  dailySyncScheduled() {
    return runExclusive('lark-avatar-sync', LOCK_TTL_LONG, () =>
      this.dailySync(),
    );
  }

  async dailySync(): Promise<void> {
    try {
      const r = await this.syncAll();
      this.logger.log(
        `Đồng bộ avatar Lark: ${r.updated}/${r.total} đổi, ${r.notFound} không tìm thấy`,
      );
    } catch (error) {
      this.logger.warn(
        `Đồng bộ avatar Lark lỗi: ${(error as Error).message ?? error}`,
      );
    }
  }

  async syncAll(): Promise<LarkAvatarSyncResult> {
    const users = await this.prisma.user.findMany({
      where: { larkUserId: { not: null } },
      select: { id: true, larkUserId: true, avatar: true },
    });
    let updated = 0;
    let notFound = 0;
    for (let i = 0; i < users.length; i += BATCH) {
      const chunk = users.slice(i, i + BATCH);
      const avatars = await this.fetchAvatars(chunk.map((u) => u.larkUserId!));
      for (const u of chunk) {
        const url = avatars.get(u.larkUserId!);
        if (url === undefined) {
          notFound++;
          continue;
        }
        if (url === u.avatar) continue;
        await this.prisma.user.update({
          where: { id: u.id },
          data: { avatar: url },
        });
        updated++;
      }
    }
    return { total: users.length, updated, notFound };
  }

  /** Sau khi lưu Lark ID của một người: lấy avatar theo Lark ID mới. Lỗi Lark chỉ ghi log, không chặn luồng gọi */
  async syncUser(userId: number): Promise<void> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { larkUserId: true, avatar: true },
      });
      if (!user?.larkUserId) return;
      const avatars = await this.fetchAvatars([user.larkUserId]);
      if (!avatars.has(user.larkUserId)) return;
      const url = avatars.get(user.larkUserId) ?? null;
      if (url === user.avatar) return;
      await this.prisma.user.update({
        where: { id: userId },
        data: { avatar: url },
      });
    } catch (error) {
      this.logger.warn(
        `Lấy avatar Lark người dùng ${userId} lỗi: ${(error as Error).message ?? error}`,
      );
    }
  }

  /** open_id → URL avatar (null nếu tài khoản không đặt ảnh); open_id không có trên Lark thì không có trong map */
  private async fetchAvatars(
    openIds: string[],
  ): Promise<Map<string, string | null>> {
    const res: any = await this.client.contact.user.batch({
      params: { user_ids: openIds, user_id_type: 'open_id' },
    });
    if (res?.code) throw new Error(`code=${res.code} msg=${res.msg}`);
    const map = new Map<string, string | null>();
    for (const u of res?.data?.items ?? []) {
      if (typeof u?.open_id !== 'string') continue;
      map.set(
        u.open_id,
        u.avatar?.avatar_240 || u.avatar?.avatar_origin || null,
      );
    }
    return map;
  }
}
