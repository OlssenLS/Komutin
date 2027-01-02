import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CommuteRouteService } from './commute-route.service.js';
import { CreateSavedRouteDto } from './dto/create-saved-route.dto.js';
import { UpdateSavedRouteDto } from './dto/update-saved-route.dto.js';
import { ComputeRouteQueryDto } from './dto/compute-route.dto.js';

interface AuthenticatedRequest {
  user: {
    id: string;
    email?: string;
    username?: string;
  };
}

@Controller('routes')
export class CommuteRouteController {
  constructor(private readonly commuteRouteService: CommuteRouteService) {}

  @Get('compute')
  @HttpCode(HttpStatus.OK)
  async computeRoute(@Query() query: ComputeRouteQueryDto) {
    return this.commuteRouteService.computeLiveRoute(
      query.originStationId,
      query.destinationStationId,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Get('feed/personalized')
  @HttpCode(HttpStatus.OK)
  async getPersonalizedFeed(@Req() req: AuthenticatedRequest) {
    return this.commuteRouteService.getPersonalizedFeed(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createSavedRoute(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateSavedRouteDto,
  ) {
    return this.commuteRouteService.createSavedRoute(req.user.id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get()
  @HttpCode(HttpStatus.OK)
  async getSavedRoutes(@Req() req: AuthenticatedRequest) {
    return this.commuteRouteService.getSavedRoutes(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  async updateSavedRoute(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: UpdateSavedRouteDto,
  ) {
    return this.commuteRouteService.updateSavedRoute(req.user.id, id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async deleteSavedRoute(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.commuteRouteService.deleteSavedRoute(req.user.id, id);
  }
}
