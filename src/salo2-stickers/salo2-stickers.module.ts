import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { Salo2StickersController } from './salo2-stickers.controller';
import { Salo2StickersService } from './salo2-stickers.service';

/** Salo2 — Bộ sticker dùng chung của công ty. */
@Module({
  imports: [PrismaModule],
  controllers: [Salo2StickersController],
  providers: [Salo2StickersService],
})
export class Salo2StickersModule {}
