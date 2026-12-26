import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { SimulatorService } from './simulator.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

describe('SimulatorService', () => {
  it('should throw when JWT_ACCESS_SECRET is missing instead of using a hardcoded fallback', async () => {
    const prisma = { user: { findFirst: vi.fn(), create: vi.fn() } } as unknown as PrismaService;
    const jwtService = { signAsync: vi.fn() } as unknown as JwtService;
    const configService = { get: vi.fn(() => undefined) } as unknown as ConfigService;

    const service = new SimulatorService(prisma, jwtService, configService);
    await expect(service.getSimulationTokens()).rejects.toThrow(
      'Missing required environment variable: JWT_ACCESS_SECRET',
    );
  });
});
