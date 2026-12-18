import { ReportsModule } from './reports/reports.module';
import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_FILTER, APP_PIPE, APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { RolesModule } from './roles/roles.module';
import { PermissionsModule } from './permissions/permissions.module';
import { ProductsModule } from './products/products.module';
import { ProductVariantsModule } from './product-variants/product-variants.module';
import { CategoriesModule } from './categories/categories.module';
import { CustomerTypesModule } from './customer-types/customer-types.module';
import { CustomersModule } from './customers/customers.module';
import { SuppliersModule } from './suppliers/suppliers.module';
import { OrdersModule } from './orders/orders.module';
import { ConsignmentsModule } from './consignments/consignments.module';
import { ContractsModule } from './contracts/contracts.module';
import { PurchaseOrdersModule } from './purchase-orders/purchase-orders.module';
import { UploadModule } from './upload/upload.module';
import { UploadSessionModule } from './upload-session/upload-session.module';
import { ImportModule } from './import/import.module';
import { PdfModule } from './pdf/pdf.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { PostsModule } from './posts/posts.module';
import { TagsModule } from './tags/tags.module';
import { PostMetaModule } from './post-meta/post-meta.module';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { RolesGuard } from './auth/guards/roles.guard';
import { PermissionsGuard } from './auth/guards/permissions.guard';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { BlockScannerMiddleware } from './common/middleware/block-scanner.middleware';
import { ValidationPipe } from '@nestjs/common';
import { TrademarksModule } from './trademarks/trademarks.module';
import { BranchesModule } from './branches/branches.module';
import { PriceBooksModule } from './price-books/price-books.module';
import { CustomerGroupsModule } from './customer-groups/customer-groups.module';
import { InventoriesModule } from './inventories/inventories.module';
import { SettingsModule } from './settings/settings.module';
import { TransfersModule } from './transfers/transfers.module';
import { SaleChannelsModule } from './sale-channels/sale-channels.module';
import { InvoicesModule } from './invoices/invoices.module';
import { CashFlowsModule } from './cashflows/cashflows.module';
import { CashFlowGroupsModule } from './cashflow-groups/cashflow-groups.module';
import { NoteTemplatesModule } from './note-templates/note-templates.module';
import { UnitsModule } from './units/units.module';
import { ProductionsModule } from './productions/productions.module';
import { DestructionsModule } from './destructions/destructions.module';
import { InternalUseModule } from './internal-use/internal-use.module';
import { InternalUseReturnsModule } from './internal-use-returns/internal-use-returns.module';
import { SupplierGroupsModule } from './supplier-groups/supplier-groups.module';
import { OrderSuppliersModule } from './order-suppliers/order-suppliers.module';
import { VehicleShipmentsModule } from './vehicle-shipments/vehicle-shipments.module';
import { BorderGatesModule } from './border-gates/border-gates.module';
import { CarriersModule } from './carriers/carriers.module';
import { ProductionStagesModule } from './production-stages/production-stages.module';
import { FactoriesModule } from './factories/factories.module';
import { FactoryProductsModule } from './factory-products/factory-products.module';
import { PackingSlipsModule } from './packing-slips/packing-slips.module';
import { PackingHangsModule } from './packing-hangs/packing-hangs.module';
import { PackingLoadingsModule } from './packing-loadings/packing-loadings.module';
import { AllPackingModule } from './all-packing/all-packing.module';
import { AuditLogsModule } from './audit-logs/audit-logs.module';
import { PrintTemplatesModule } from './print-templates/print-templates.module';
import { BankAccountsModule } from './bank-accounts/bank-accounts.module';
import { ReturnOrdersModule } from './return-orders/return-orders.module';
import { ConsignmentReturnsModule } from './consignment-returns/consignment-returns.module';
import { CashFlowCollectionBranchesModule } from './cashflow-collection-branches/cashflow-collection-branches.module';
import { InventoryChecksModule } from './inventory-checks/inventory-checks.module';
import { InventoryPromoChecksModule } from './inventory-promo-checks/inventory-promo-checks.module';
import { StockAuditsModule } from './stock-audits/stock-audits.module';
import { StockConditionTransfersModule } from './stock-condition-transfers/stock-condition-transfers.module';
import { PermissionCacheModule } from './permission-cache/permission-cache.module';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { UserThrottlerGuard } from './common/guards/user-throttler.guard';
import { ipCeilingThrottler } from './common/guards/ip-ceiling.throttler';
import { FixedWindowThrottlerStorage } from './common/guards/fixed-window-throttler.storage';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
// import { SyncKiotModule } from './sync-kiot/sync-kiot.module'; // disabled: bỏ hoàn toàn sync-kiot
import { LarkSyncModule } from './lark-sync/lark-sync.module';
import { MisaSyncModule } from './misa-sync/misa-sync.module';
import { HealthController } from './health/health.controller';
import { SupplierReturnsModule } from './supplier-returns/supplier-returns.module';
import { UserBankAccountsModule } from './user-bank-accounts/user-bank-accounts.module';
import { SalesEventsModule } from './sales-events/sales-events.module';
import { SmaxModule } from './smax/smax.module';
import { LeadsModule } from './leads/leads.module';
import { QuotesModule } from './quotes/quotes.module';
import { AiAssistantModule } from './ai-assistant/ai-assistant.module';
import { MessageIntelModule } from './message-intel/message-intel.module';
import { VehicleTrackingModule } from './vehicle-tracking/vehicle-tracking.module';
import { PublicPriceModule } from './public-price/public-price.module';
import { SepayModule } from './sepay/sepay.module';
import { PromotionsModule } from './promotions/promotions.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PushModule } from './push/push.module';
import { RealtimeModule } from './realtime/realtime.module';
import { SessionModule } from './auth/session/session.module';
import { DebtTrackingModule } from './debt-tracking/debt-tracking.module';
import { DebtTicketsModule } from './debt-tickets/debt-tickets.module';
import { ExchangeRatesModule } from './exchange-rates/exchange-rates.module';
import { PaymentNotesModule } from './payment-notes/payment-notes.module';
import { RecipesModule } from './recipes/recipes.module';
import { PurchasingPlanningModule } from './purchasing-planning/purchasing-planning.module';
import { InventorySnapshotModule } from './inventory-snapshot/inventory-snapshot.module';
import { PublicApiModule } from './public-api/public-api.module';
import { CustomerDemandModule } from './customer-demand/customer-demand.module';
import { ProductQualityModule } from './product-quality/product-quality.module';
import { NewProductPriceModule } from './new-product-price/new-product-price.module';
import { CustomerReorderModule } from './customer-reorder/customer-reorder.module';
import { KhoVanModule } from './kho-van/kho-van.module';
import { PriceChangeModule } from './price-change/price-change.module';
import { SaloReleasesModule } from './salo-releases/salo-releases.module';
import { Salo2StickersModule } from './salo2-stickers/salo2-stickers.module';
import { Salo2TasksModule } from './salo2-tasks/salo2-tasks.module';
import { InternalFinanceModule } from './internal-finance/internal-finance.module';
import { InternalFundModule } from './internal-fund/internal-fund.module';
import { VpsgCashModule } from './vpsg-cash/vpsg-cash.module';
import { ManufacturersModule } from './manufacturers/manufacturers.module';

@Module({
  controllers: [HealthController],
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),
    ScheduleModule.forRoot(),
    RedisModule,
    ThrottlerModule.forRoot({
      throttlers: [
        // Trần theo IP, chỉ cho endpoint gắn @IpCeiling. Phải đứng trước default.
        ipCeilingThrottler,
        {
          // Giới hạn mặc định toàn cục: 300 request / 60 giây / user.
          // Đếm theo user-id (UserThrottlerGuard) nên mỗi nhân viên có bucket
          // riêng, không cạnh tranh nhau khi NAT chung IP. Con số 300 chừa đủ
          // headroom cho FE bắn nhiều query song song (list + count + filter
          // + react-query prefetch + đổi branch), vẫn chặn được bot quét.
          // Auth endpoints override riêng xuống 5/60s (xem auth.controller.ts).
          name: 'default',
          ttl: 60000,
          limit: 300,
        },
      ],
      // Thay storage in-memory mặc định (lỗi timer, xem file storage).
      storage: new FixedWindowThrottlerStorage(),
    }),
    PrismaModule,
    PermissionCacheModule,
    AuthModule,
    UsersModule,
    RolesModule,
    AuditLogsModule,
    PrintTemplatesModule,
    PermissionsModule,
    ProductsModule,
    ProductVariantsModule,
    BranchesModule,
    InventoriesModule,
    SettingsModule,
    CategoriesModule,
    TrademarksModule,
    CustomerTypesModule,
    CustomersModule,
    CustomerGroupsModule,
    SuppliersModule,
    OrdersModule,
    ConsignmentsModule,
    ContractsModule,
    InvoicesModule,
    PurchaseOrdersModule,
    PriceBooksModule,
    ReportsModule,
    UploadModule,
    UploadSessionModule,
    // ExportModule,
    ImportModule,
    PdfModule,
    AnalyticsModule,
    DashboardModule,
    PostsModule,
    TagsModule,
    PostMetaModule,
    TransfersModule,
    SaleChannelsModule,
    CashFlowsModule,
    CashFlowGroupsModule,
    NoteTemplatesModule,
    UnitsModule,
    ProductionsModule,
    ManufacturersModule,
    DestructionsModule,
    InternalUseModule,
    InternalUseReturnsModule,
    SupplierGroupsModule,
    OrderSuppliersModule,
    VehicleShipmentsModule,
    BorderGatesModule,
    CarriersModule,
    ProductionStagesModule,
    FactoriesModule,
    FactoryProductsModule,
    PackingSlipsModule,
    PackingHangsModule,
    PackingLoadingsModule,
    AllPackingModule,
    BankAccountsModule,
    UserBankAccountsModule,
    SalesEventsModule,
    SmaxModule,
    LeadsModule,
    QuotesModule,
    AiAssistantModule,
    MessageIntelModule,
    VehicleTrackingModule,
    PublicPriceModule,
    ReturnOrdersModule,
    ConsignmentReturnsModule,
    InventoryChecksModule,
    InventoryPromoChecksModule,
    StockAuditsModule,
    StockConditionTransfersModule,
    CashFlowCollectionBranchesModule,
    // SyncKiotModule, // disabled: bỏ hoàn toàn sync-kiot
    LarkSyncModule,
    MisaSyncModule,
    SupplierReturnsModule,
    SepayModule,
    PromotionsModule,
    NotificationsModule,
    PushModule,
    RealtimeModule,
    SessionModule,
    DebtTrackingModule,
    DebtTicketsModule,
    ExchangeRatesModule,
    PaymentNotesModule,
    RecipesModule,
    PurchasingPlanningModule,
    InventorySnapshotModule,
    PublicApiModule,
    CustomerDemandModule,
    ProductQualityModule,
    NewProductPriceModule,
    CustomerReorderModule,
    KhoVanModule,
    PriceChangeModule,
    SaloReleasesModule,
    Salo2TasksModule,
    Salo2StickersModule,
    InternalFinanceModule,
    InternalFundModule,
    VpsgCashModule,
  ],
  providers: [
    {
      // Chạy đầu tiên: chặn flood/quét theo IP trước khi vào xác thực.
      provide: APP_GUARD,
      useClass: UserThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionsGuard,
    },
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
    {
      // Log request chậm (>= 2s) và route xuất/nhập/upload file.
      provide: APP_INTERCEPTOR,
      useClass: LoggingInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // Chặn quét trên toàn bộ route (kể cả ngoài prefix /api).
    consumer.apply(BlockScannerMiddleware).forRoutes('*');
  }
}
