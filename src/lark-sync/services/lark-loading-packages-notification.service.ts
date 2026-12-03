import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as lark from '@larksuiteoapi/node-sdk';
import { PrismaService } from '../../prisma/prisma.service';
import { LARK_CLIENT } from '../lark-client.provider';
import {
  findLoadingPackageMismatch,
  LoadingPackageMismatch,
  loadingPackageSignature,
} from '../../packing-slips/loading-package-mismatch';

const CHAT_ID = 'oc_2db07103de151dd3ca22fa3eef34e5f2';

/**
 * Gửi card cảnh báo vào nhóm Lark khi số kiện báo đơn giao hàng khác tổng số kiện đã loading của
 * cùng các hoá đơn / phiếu ký gửi (xem findLoadingPackageMismatch). Env LARK_LOADING_PACKAGES_CHAT_ID ghi đè nhóm.
 */
@Injectable()
export class LarkLoadingPackagesNotificationService {
  private readonly logger = new Logger(
    LarkLoadingPackagesNotificationService.name,
  );

  constructor(
    @Inject(LARK_CLIENT) private readonly client: lark.Client,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** Dấu vân tay lệch hiện tại của báo đơn (gọi trước khi sửa) */
  async signatureOf(packingSlipId: number): Promise<string> {
    try {
      return loadingPackageSignature(
        await findLoadingPackageMismatch(this.prisma, packingSlipId),
      );
    } catch {
      return '';
    }
  }

  /** Fire-and-forget — không throw, không chặn response. */
  notifyAsync(
    packingSlipId: number,
    opts: {
      action: 'create' | 'update';
      actorId?: number;
      previousSignature?: string;
    },
  ): void {
    this.notify(packingSlipId, opts).catch((err: unknown) => {
      this.logger.error(
        `notify báo đơn #${packingSlipId} lỗi: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  async notify(
    packingSlipId: number,
    opts: {
      action: 'create' | 'update';
      actorId?: number;
      previousSignature?: string;
    },
  ): Promise<boolean> {
    const m = await findLoadingPackageMismatch(this.prisma, packingSlipId);
    if (!m) return false;
    if (
      opts.previousSignature !== undefined &&
      opts.previousSignature === loadingPackageSignature(m)
    )
      return false;

    const [branch, actor] = await Promise.all([
      this.prisma.branch.findUnique({
        where: { id: m.branchId },
        select: { name: true },
      }),
      opts.actorId
        ? this.prisma.user.findUnique({
            where: { id: opts.actorId },
            select: { name: true },
          })
        : null,
    ]);

    const chatId =
      this.config.get<string>('LARK_LOADING_PACKAGES_CHAT_ID') || CHAT_ID;
    const card = this.buildCard(m, opts.action, branch?.name, actor?.name);
    const res = await this.client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: chatId,
        msg_type: 'interactive',
        content: JSON.stringify(card),
      },
    });
    if (res?.code && res.code !== 0) {
      this.logger.error(
        `Lark IM lỗi code=${res.code} msg=${res.msg} báo đơn=${m.slipCode} chat=${chatId}`,
      );
      return false;
    }
    this.logger.log(`📨 Cảnh báo lệch số kiện ${m.slipCode} → ${chatId}`);
    return true;
  }

  buildCard(
    m: LoadingPackageMismatch,
    action: 'create' | 'update',
    branchName?: string | null,
    actorName?: string | null,
  ): Record<string, unknown> {
    const base =
      this.config.get<string>('FRONTEND_URL') || 'http://localhost:3050';
    const link = (path: string, code: string) =>
      `[${code}](${base}${path}?Code=${encodeURIComponent(code)})`;
    const diff = m.slipPackages - m.loadingTotal;

    const lines = [
      `**Chi nhánh:** ${branchName ?? ''}`,
      `**Báo đơn giao hàng:** ${link('/don-hang/bao-don', m.slipCode)} (${action === 'create' ? 'tạo mới' : 'vừa sửa'})`,
      `**Người ${action === 'create' ? 'tạo' : 'sửa'}:** ${actorName ?? ''} · ${this.formatDateTime(new Date())}`,
      `**Số kiện giao hàng:** ${m.slipPackages} · **Số kiện loading:** ${m.loadingTotal} · **Chênh lệch:** <font color='${diff < 0 ? 'red' : 'orange'}'>**${diff > 0 ? '+' : ''}${diff}**</font>`,
    ];
    const docLines = m.docs.map(
      (d) =>
        `• ${link(d.kind === 'invoice' ? '/don-hang/hoa-don' : '/don-hang/ky-gui', d.code)}: ${d.packages} kiện (loading ${link('/don-hang/bao-don', d.loadingCode)})`,
    );

    return {
      config: { wide_screen_mode: true },
      header: {
        title: {
          tag: 'plain_text',
          content: '⚠️ SỐ KIỆN GIAO HÀNG KHÁC LOADING',
        },
        template: 'orange',
      },
      elements: [
        { tag: 'div', text: { tag: 'lark_md', content: lines.join('\n') } },
        { tag: 'hr' },
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: `**Số kiện đã loading:**\n${docLines.join('\n')}`,
          },
        },
        {
          tag: 'note',
          elements: [
            {
              tag: 'lark_md',
              content:
                "Chênh lệch = số kiện giao hàng − số kiện loading: <font color='red'>đỏ</font> là giao ít hơn, <font color='orange'>cam</font> là giao nhiều hơn.",
            },
          ],
        },
      ],
    };
  }

  private formatDateTime(date: Date): string {
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour12: false,
    }).format(new Date(date));
  }
}
