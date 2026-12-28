import {
  Controller,
  Get,
  Post,
  Res,
  HttpCode,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { SimulatorService } from './simulator.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

@Controller(['simulator', 'simulation'])
export class SimulatorController {
  private readonly logger = new Logger(SimulatorController.name);

  constructor(private readonly simulatorService: SimulatorService) {}

  private servePublicAsset(
    res: Response,
    fileName: string,
    contentType: 'html' | 'css' | 'application/javascript',
  ) {
    const candidates = [
      path.resolve(process.cwd(), 'public', fileName),
      path.resolve(process.cwd(), 'backend', 'public', fileName),
      path.resolve(__dirname, '..', '..', 'public', fileName),
    ];

    const foundPath = candidates.find((c) => fs.existsSync(c));
    if (!foundPath) {
      return res
        .status(HttpStatus.NOT_FOUND)
        .type('text/plain')
        .send(`${fileName} not found. Please ensure backend/public/${fileName} exists.`);
    }

    const content = fs.readFileSync(foundPath, 'utf8');
    return res.type(contentType).send(content);
  }

  /**
   * GET /simulator
   * Serves the soft-neobrutalist transit graph simulator UI (index.html)
   */
  @Get()
  @HttpCode(HttpStatus.OK)
  serveSimulatorHtml(@Res() res: Response) {
    return this.servePublicAsset(res, 'index.html', 'html');
  }

  @Get('styles.css')
  @HttpCode(HttpStatus.OK)
  serveSimulatorStyles(@Res() res: Response) {
    return this.servePublicAsset(res, 'styles.css', 'css');
  }

  @Get('script.js')
  @HttpCode(HttpStatus.OK)
  serveSimulatorScript(@Res() res: Response) {
    return this.servePublicAsset(res, 'script.js', 'application/javascript');
  }

  /**
   * GET /simulator/tracks
   * Returns railway tracks and station sequences for map rendering
   */
  @Get('tracks')
  @HttpCode(HttpStatus.OK)
  getTracks() {
    return this.simulatorService.getTracks();
  }

  /**
   * GET /simulator/tokens
   * Returns 3 valid JWT tokens for simulation test commuters
   */
  @Get('tokens')
  @HttpCode(HttpStatus.OK)
  async getTokens() {
    return this.simulatorService.getSimulationTokens();
  }

  /**
   * POST /simulator/reset
   * Wipes all disruption reports and resets station live statuses
   */
  @Post('reset')
  @HttpCode(HttpStatus.OK)
  async resetAll() {
    return this.simulatorService.resetAllTestData();
  }
}
