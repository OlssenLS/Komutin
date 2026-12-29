import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { ReportsModule } from '../reports/reports.module.js';
import { CommuteRouteController } from './commute-route.controller.js';
import { CommuteRouteService } from './commute-route.service.js';

@Module({
  imports: [PrismaModule, ReportsModule],
  controllers: [CommuteRouteController],
  providers: [CommuteRouteService],
  exports: [CommuteRouteService],
})
export class CommuteRouteModule {}
