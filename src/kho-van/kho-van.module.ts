import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { KhoVanController } from './kho-van.controller';
import { KhoVanService } from './kho-van.service';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [KhoVanController],
  providers: [KhoVanService],
})
export class KhoVanModule {}
