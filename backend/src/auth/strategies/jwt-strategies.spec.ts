import { ConfigService } from '@nestjs/config';
import { JwtStrategy } from './jwt.strategy.js';
import { JwtRefreshStrategy } from './jwt-refresh.strategy.js';

function createConfig(values: Record<string, string | undefined>): ConfigService {
  return {
    get: vi.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

describe('JWT Strategy secret validation', () => {
  it('JwtStrategy should throw when JWT_ACCESS_SECRET is missing or blank', () => {
    expect(() => new JwtStrategy(createConfig({}))).toThrow(
      'Missing required environment variable: JWT_ACCESS_SECRET',
    );
    expect(() => new JwtStrategy(createConfig({ JWT_ACCESS_SECRET: '   ' }))).toThrow(
      'Missing required environment variable: JWT_ACCESS_SECRET',
    );
  });

  it('JwtStrategy should ignore SUPABASE_JWT_SECRET and require JWT_ACCESS_SECRET', () => {
    expect(
      () => new JwtStrategy(createConfig({ SUPABASE_JWT_SECRET: 'supabase-secret' })),
    ).toThrow('Missing required environment variable: JWT_ACCESS_SECRET');

    expect(
      () =>
        new JwtStrategy(
          createConfig({
            JWT_ACCESS_SECRET: 'app-access-secret',
            SUPABASE_JWT_SECRET: 'different-supabase-secret',
          }),
        ),
    ).not.toThrow();
  });

  it('JwtRefreshStrategy should throw when JWT_REFRESH_SECRET is missing or blank', () => {
    expect(() => new JwtRefreshStrategy(createConfig({}))).toThrow(
      'Missing required environment variable: JWT_REFRESH_SECRET',
    );
    expect(
      () => new JwtRefreshStrategy(createConfig({ JWT_REFRESH_SECRET: '' })),
    ).toThrow('Missing required environment variable: JWT_REFRESH_SECRET');
  });
});
