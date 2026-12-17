import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { CategoriesModule } from '../categories/categories.module';
import { CustomersModule } from '../customers/customers.module';
import { InvoicesModule } from '../invoices/invoices.module';
import { OrdersModule } from '../orders/orders.module';
import { PriceBooksModule } from '../price-books/price-books.module';
import { ProductsModule } from '../products/products.module';
import { PublicApiAdminController } from './admin/public-api-admin.controller';
import { PublicApiAdminService } from './admin/public-api-admin.service';
import { PublicApiAuditService } from './core/public-api-audit.service';
import { PublicApiAuthGuard } from './core/public-api-auth.guard';
import { PublicApiExceptionFilter } from './core/public-api-exception.filter';
import { PublicApiIdempotencyInterceptor } from './core/public-api-idempotency.interceptor';
import { PublicApiIdempotencyService } from './core/public-api-idempotency.service';
import { PublicApiRateLimitGuard } from './core/public-api-rate-limit.guard';
import { PublicApiRetentionService } from './core/public-api-retention.service';
import { PublicApiOAuthController } from './oauth/public-api-oauth.controller';
import { PublicApiOAuthService } from './oauth/public-api-oauth.service';
import { PublicApiReadController } from './read/public-api-read.controller';
import { PublicApiReadService } from './read/public-api-read.service';
import { PublicApiWebhookController } from './webhooks/public-api-webhook.controller';
import { PublicApiWebhookService } from './webhooks/public-api-webhook.service';
import { PublicApiReferenceService } from './write/public-api-references.service';
import { PublicApiWriteController } from './write/public-api-write.controller';
import { PublicApiWriteService } from './write/public-api-write.service';

@Module({
  // Chỉ import module nghiệp vụ để dùng lại service của POS; không sửa gì bên trong.
  imports: [
    JwtModule.register({}),
    AuditLogsModule,
    CategoriesModule,
    CustomersModule,
    InvoicesModule,
    OrdersModule,
    PriceBooksModule,
    ProductsModule,
  ],
  // Thứ tự quan trọng: controller đọc có route động `GET :resource/:id` nên phải
  // đăng ký SAU cùng, để `/webhooks`, `/prices`… khớp route riêng trước.
  controllers: [
    PublicApiOAuthController,
    PublicApiWriteController,
    PublicApiWebhookController,
    PublicApiAdminController,
    PublicApiReadController,
  ],
  providers: [
    PublicApiAuditService,
    PublicApiAuthGuard,
    PublicApiRateLimitGuard,
    PublicApiExceptionFilter,
    PublicApiIdempotencyService,
    PublicApiIdempotencyInterceptor,
    PublicApiRetentionService,
    PublicApiOAuthService,
    PublicApiReadService,
    PublicApiReferenceService,
    PublicApiWriteService,
    PublicApiWebhookService,
    PublicApiAdminService,
  ],
})
export class PublicApiModule {}
