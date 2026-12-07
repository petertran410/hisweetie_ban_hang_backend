import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CustomerReorderController } from './customer-reorder.controller';
import { CustomerReorderCron } from './customer-reorder.cron';
import { CustomerReorderService } from './customer-reorder.service';

@Module({
  imports: [PrismaModule],
  controllers: [CustomerReorderController],
  providers: [CustomerReorderService, CustomerReorderCron],
  exports: [CustomerReorderService],
})
export class CustomerReorderModule {}
