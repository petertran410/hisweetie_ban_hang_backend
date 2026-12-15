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

@Module({
  imports: [
    HttpModule.register({
      timeout: 60000,
      maxRedirects: 5,
    }),
    ConfigModule,
    PrismaModule,
  ],
  controllers: [MisaSyncController],
  providers: [
    MisaAuthService,
    MisaDictionaryService,
    MisaVoucherService,
    MisaTransferVoucherService,
    MisaSyncCron,
  ],
  exports: [
    MisaAuthService,
    MisaDictionaryService,
    MisaVoucherService,
    MisaTransferVoucherService,
    MisaSyncCron,
  ],
})
export class MisaSyncModule {}
