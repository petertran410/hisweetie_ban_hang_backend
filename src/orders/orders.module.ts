import { Module } from '@nestjs/common';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { OrderPaymentsController } from './order-payments.controller';
import { OrderPaymentsService } from './order-payments.service';
import { PriceBooksModule } from '../price-books/price-books.module';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { LarkSyncModule } from 'src/lark-sync/lark-sync.module';
import { PromotionsModule } from '../promotions/promotions.module';
import { SalesEventsModule } from '../sales-events/sales-events.module';

@Module({
  imports: [
    PrismaModule,
    PriceBooksModule,
    AuditLogsModule,
    LarkSyncModule,
    PromotionsModule,
    SalesEventsModule,
  ],
  controllers: [OrdersController, OrderPaymentsController],
  providers: [OrdersService, OrderPaymentsService],
  exports: [OrdersService, OrderPaymentsService],
})
export class OrdersModule {}
