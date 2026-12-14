import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SalesEventsController } from './sales-events.controller';
import { SalesEventsService } from './sales-events.service';

@Module({
  imports: [PrismaModule],
  controllers: [SalesEventsController],
  providers: [SalesEventsService],
  exports: [SalesEventsService],
})
export class SalesEventsModule {}
