import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CarriersController } from './carriers.controller';
import { CarriersService } from './carriers.service';
import { CarrierGeocoder } from './carrier-geocoder';

@Module({
  imports: [PrismaModule],
  controllers: [CarriersController],
  providers: [CarriersService, CarrierGeocoder],
})
export class CarriersModule {}
