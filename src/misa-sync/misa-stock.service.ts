import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { LOCK_TTL_LONG, runExclusive } from '../redis/redis.service';
import { todayVn, type IsoDate } from '../reports/analytics/analytics-period';
import { MisaClientService } from './misa-client.service';
import { round4, stockKey, type MisaDailyRow } from './misa-stock.util';
import { MISA_STOCK_CODE_BY_POS_BRANCH_ID } from './misa-voucher.service';

// ═════════════════════════════════════════════════════════════════════════════
// Tồn kho trên Misa theo ngày, cho Phân tích › Tồn Kho Theo Ngày.
//   • API chính thức get_list_inventory_balance chỉ có tồn HIỆN TẠI: hôm nay đọc thẳng,
//     cuối mỗi đêm lưu lại vào misa_daily_stocks để các ngày sau xem được.
//   • Các ngày trước khi có lần lưu đầu tiên được nạp 1 lần từ sổ kho Misa.
//   • Ngày đã lưu thì không đổi nữa, kể cả khi Misa sửa chứng từ lùi ngày.
// ═════════════════════════════════════════════════════════════════════════════

const LIVE_TTL_MS = 2 * 60_000;
const STOCK_CODES = Object.values(MISA_STOCK_CODE_BY_POS_BRANCH_ID);

export interface MisaStock {
  /** stockKey(kho, mã) → tồn; `items` giữ mã gốc. */
  quantities: Map<string, number>;
  items: Map<string, { stockCode: string; itemCode: string }>;
}

export interface MisaStockAtDate extends MisaStock {
  /** ok: có số · none: chưa lưu ngày này · error: không lấy được. */
  status: 'ok' | 'none' | 'error';
  /** Lúc đọc tồn hiện tại (ISO); null = số đã lưu cuối ngày. */
  takenAt: string | null;
}

@Injectable()
export class MisaStockService {
  private readonly logger = new Logger(MisaStockService.name);
  private live: { at: number; stock: Promise<MisaStock> } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly misaClient: MisaClientService,
  ) {}

  /**
   * Lưu tồn hôm nay. Chạy vài lần trong giờ cuối ngày, lần sau thay lần trước: Misa hay server
   * lỗi 1 lần thì ngày đó vẫn có số (API không cho lấy lại tồn của ngày đã qua).
   */
  @Cron('0 10,25,40,55 23 * * *', { timeZone: 'Asia/Ho_Chi_Minh' })
  saveTodayScheduled() {
    return runExclusive('misa-daily-stock', LOCK_TTL_LONG, () =>
      this.saveToday(),
    );
  }

  async saveToday(): Promise<void> {
    const today = todayVn();
    const date = new Date(today);
    try {
      const { quantities, items } = await this.fetchCurrent();
      const data = [...quantities].flatMap(([key, quantity]) =>
        quantity ? [{ date, quantity, ...items.get(key)! }] : [],
      );
      await this.prisma.$transaction([
        this.prisma.misaDailyStock.deleteMany({ where: { date } }),
        this.prisma.misaDailyStock.createMany({ data }),
      ]);
      this.logger.log(`📦 Đã lưu tồn Misa ngày ${today}: ${data.length} dòng`);
    } catch (e) {
      this.logger.error(
        `❌ Không lưu được tồn Misa ngày ${today}: ${(e as Error).message}`,
      );
    }
  }

  /** Tồn Misa đến hết `date`. Không bao giờ ném lỗi: báo cáo vẫn phải hiện tồn POS. */
  async getStockAt(date: IsoDate, today: IsoDate): Promise<MisaStockAtDate> {
    try {
      if (date >= today) {
        const { at, stock } = this.getLive();
        return {
          status: 'ok',
          takenAt: new Date(at).toISOString(),
          ...(await stock),
        };
      }
      const rows = await this.prisma.misaDailyStock.findMany({
        where: { date: new Date(date) },
      });
      return {
        status: rows.length ? 'ok' : 'none',
        takenAt: null,
        ...toStock(rows.map((r) => ({ ...r, quantity: Number(r.quantity) }))),
      };
    } catch (e) {
      this.logger.error(
        `❌ Không lấy được tồn Misa ngày ${date}: ${(e as Error).message}`,
      );
      return { status: 'error', takenAt: null, ...toStock([]) };
    }
  }

  /** Tồn hiện tại trên Misa của các kho đang ghép với chi nhánh POS. */
  async fetchCurrent(): Promise<MisaStock> {
    const TAKE = 100;
    const rows: Omit<MisaDailyRow, 'date'>[] = [];
    for (let skip = 0; ; skip += TAKE) {
      const res = await this.misaClient.getInventoryBalance(skip, TAKE);
      if (!res.success) throw new Error(res.message);
      const page = (
        typeof res.data === 'string' ? JSON.parse(res.data || '[]') : res.data
      ) as Record<string, unknown>[] | null;
      for (const r of page ?? [])
        if (STOCK_CODES.includes(String(r.stock_code)))
          rows.push({
            stockCode: String(r.stock_code),
            itemCode: String(r.inventory_item_code),
            quantity: Number(r.quantity_balance) || 0,
          });
      if ((page?.length ?? 0) < TAKE) break;
    }
    if (!rows.length) throw new Error('Misa trả về danh sách tồn rỗng');
    return toStock(rows);
  }

  /** Nhiều người mở báo cáo cùng lúc thì dùng chung 1 lần gọi Misa. */
  private getLive() {
    if (!this.live || Date.now() - this.live.at > LIVE_TTL_MS) {
      const entry = { at: Date.now(), stock: this.fetchCurrent() };
      this.live = entry;
      entry.stock.catch(() => {
        if (this.live === entry) this.live = null;
      });
    }
    return this.live;
  }
}

/** Gộp các dòng cùng kho × mã (API chính thức tách theo đơn vị, số lô). */
function toStock(rows: Omit<MisaDailyRow, 'date'>[]): MisaStock {
  const stock: MisaStock = { quantities: new Map(), items: new Map() };
  for (const { stockCode, itemCode, quantity } of rows) {
    const key = stockKey(stockCode, itemCode);
    stock.quantities.set(
      key,
      round4((stock.quantities.get(key) ?? 0) + quantity),
    );
    if (!stock.items.has(key))
      stock.items.set(key, { stockCode, itemCode: itemCode.trim() });
  }
  return stock;
}
