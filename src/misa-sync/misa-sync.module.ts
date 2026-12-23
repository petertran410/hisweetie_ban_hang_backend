import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { MisaAuthService } from './misa-auth.service';
import { MisaDictionaryService } from './misa-dictionary.service';
import { MisaVoucherService } from './misa-voucher.service';
import { MisaTransferVoucherService } from './misa-transfer-voucher.service';
import { MisaSyncController } from './misa-sync.controller';
import { MisaSyncCron } from './misa-sync.cron';
import { MisaClientService } from './misa-client.service';
import { MisaReceiptService } from './misa-receipt.service';
import { MisaStockService } from './misa-stock.service';
import { MisaReceiptController } from './misa-receipt.controller';
import { SepayModule } from '../sepay/sepay.module';

@Module({
  imports: [
    HttpModule.register({
      timeout: 60000,
      maxRedirects: 5,
    }),
    ConfigModule,
    PrismaModule,
    SepayModule,
  ],
  controllers: [MisaSyncController, MisaReceiptController],
  providers: [
    MisaAuthService,
    MisaDictionaryService,
    MisaVoucherService,
    MisaTransferVoucherService,
    MisaSyncCron,
    MisaClientService,
    MisaReceiptService,
    MisaStockService,
  ],
  exports: [
    MisaAuthService,
    MisaDictionaryService,
    MisaVoucherService,
    MisaTransferVoucherService,
    MisaSyncCron,
    MisaStockService,
  ],
})
export class MisaSyncModule {}
