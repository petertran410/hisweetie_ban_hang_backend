import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { analyticsDbUrl } from '../reports/analytics/analytics-prisma.service';

/** Số kết nối DB của báo cáo Kho vận (mỗi lần xem trang dùng 1 kết nối, câu thừa xếp hàng chờ). */
const POOL_SIZE = Number(process.env.KHO_VAN_DB_CONNECTIONS) || 3;

/**
 * Kết nối DB riêng cho báo cáo Kho vận, như báo cáo Phân tích (`AnalyticsPrismaService`): pool nhỏ, chờ lâu —
 * báo cáo nặng không lấy kết nối của bán hàng. Không dùng chung `AnalyticsPrismaService` vì lớp đó bọc `$queryRaw`
 * trên client gốc để đo, nên câu chạy trong `$transaction(async (tx) => …)` sẽ ra ngoài transaction (mất bảng tạm).
 */
@Injectable()
export class KhoVanPrismaService
  extends PrismaClient
  implements OnModuleDestroy
{
  constructor() {
    super({
      datasources: {
        db: { url: analyticsDbUrl(process.env.DATABASE_URL, POOL_SIZE) },
      },
    });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
