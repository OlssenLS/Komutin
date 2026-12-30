import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service.js';
import { getRequiredJwtSecret } from './jwt-secret.util.js';
import { SignupDto } from './dto/signup.dto.js';
import { LoginDto } from './dto/login.dto.js';
import {
  AuthSuccessResponse,
  AuthTokenResponse,
  ActionStatusResponse,
  UserDto,
} from './dto/auth-response.dto.js';

const DEFAULT_ACCESS_EXPIRES_IN_SECONDS = 900;

function parseDurationToSeconds(value: string | undefined): number {
  if (!value) {
    return DEFAULT_ACCESS_EXPIRES_IN_SECONDS;
  }
  const trimmed = value.trim();
  const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*(s|m|h|d)?$/i);
  if (!match) {
    return DEFAULT_ACCESS_EXPIRES_IN_SECONDS;
  }
  const amount = Number(match[1]);
  const unit = (match[2] || 's').toLowerCase();
  if (!Number.isFinite(amount) || amount <= 0) {
    return DEFAULT_ACCESS_EXPIRES_IN_SECONDS;
  }
  const multipliers: Record<string, number> = {
    s: 1,
    m: 60,
    h: 3600,
    d: 86400,
  };
  return Math.floor(amount * (multipliers[unit] ?? 1));
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async signup(dto: SignupDto): Promise<AuthSuccessResponse> {
    const normalizedEmail = dto.email.trim().toLowerCase();
    const normalizedUsername = dto.username.trim().toLowerCase();

    const existingEmail = await this.findUserByEmail(normalizedEmail);
    if (existingEmail) {
      throw new ConflictException('An account with this email address already exists');
    }

    const existingUsername = await this.findUserByUsername(normalizedUsername);
    if (existingUsername) {
      throw new ConflictException('This username is already taken');
    }

    const hashedPassword = await bcrypt.hash(dto.password, 10);
    const user = await this.createUser({
      email: normalizedEmail,
      username: normalizedUsername,
      password: hashedPassword,
      name: dto.name.trim(),
      avatarUrl: dto.avatarUrl,
    });

    const tokens = await this.generateTokens(user.id, user.email, user.username, user.role);
    await this.updateRefreshToken(user.id, tokens.refreshToken);

    return {
      user: this.mapToUserDto(user),
      tokens,
    };
  }

  async login(dto: LoginDto): Promise<AuthSuccessResponse> {
    const identifier = (dto.identifier || dto.email || dto.username || '').trim();
    if (!identifier) {
      throw new BadRequestException('Please provide an email or username');
    }

    const user = await this.findUserByIdentifier(identifier);
    if (!user) {
      throw new UnauthorizedException('Invalid email/username or password');
    }

    const isPasswordValid = await bcrypt.compare(dto.password, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid email/username or password');
    }

    const tokens = await this.generateTokens(user.id, user.email, user.username, user.role);
    await this.updateRefreshToken(user.id, tokens.refreshToken);

    return {
      user: this.mapToUserDto(user),
      tokens,
    };
  }

  async refreshTokens(userId: string, refreshToken: string): Promise<AuthTokenResponse> {
    const user = await this.findUserById(userId);
    if (!user || !user.hashedRefreshToken) {
      throw new ForbiddenException('Access Denied: Invalid session');
    }

    const isTokenMatch = await bcrypt.compare(refreshToken, user.hashedRefreshToken);
    if (!isTokenMatch) {
      throw new ForbiddenException('Access Denied: Invalid refresh token');
    }

    const tokens = await this.generateTokens(user.id, user.email, user.username, user.role);
    await this.updateRefreshToken(user.id, tokens.refreshToken);

    return tokens;
  }

  async logout(userId: string): Promise<ActionStatusResponse> {
    await this.clearRefreshToken(userId);
    return {
      success: true,
      message: 'Successfully logged out',
    };
  }

  async getProfile(userId: string): Promise<UserDto> {
    const user = await this.findUserById(userId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    return this.mapToUserDto(user);
  }

  private mapToUserDto(user: any): UserDto {
    return {
      id: user.id,
      email: user.email,
      username: user.username,
      name: user.name,
      avatarUrl: user.avatarUrl ?? null,
      points: user.points ?? 0,
      level: user.level ?? 1,
      role: user.role ?? 'COMMUTER',
      createdAt:
        user.createdAt instanceof Date
          ? user.createdAt.toISOString()
          : new Date(user.createdAt).toISOString(),
    };
  }

  private async generateTokens(
    userId: string,
    email: string,
    username: string,
    role: string,
  ): Promise<AuthTokenResponse> {
    const accessSecret = getRequiredJwtSecret(this.configService, 'JWT_ACCESS_SECRET');
    const accessExpiresIn =
      this.configService.get<string>('JWT_ACCESS_EXPIRES_IN') || '15m';
    const refreshSecret = getRequiredJwtSecret(this.configService, 'JWT_REFRESH_SECRET');
    const refreshExpiresIn =
      this.configService.get<string>('JWT_REFRESH_EXPIRES_IN') || '7d';

    const payload = { sub: userId, email, username, role };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: accessSecret,
        expiresIn: accessExpiresIn as any,
      }),
      this.jwtService.signAsync(payload, {
        secret: refreshSecret,
        expiresIn: refreshExpiresIn as any,
      }),
    ]);

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: parseDurationToSeconds(accessExpiresIn),
    };
  }

  private async updateRefreshToken(userId: string, refreshToken: string): Promise<void> {
    const hashedRefreshToken = await bcrypt.hash(refreshToken, 10);
    await this.prisma.user.update({
      where: { id: userId },
      data: { hashedRefreshToken },
    });
  }

  private async clearRefreshToken(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { hashedRefreshToken: null },
    });
  }

  private async findUserByEmail(email: string): Promise<any | null> {
    return this.prisma.user.findUnique({
      where: { email },
    });
  }

  private async findUserByUsername(username: string): Promise<any | null> {
    return this.prisma.user.findUnique({
      where: { username },
    });
  }

  private async findUserByIdentifier(identifier: string): Promise<any | null> {
    if (identifier.includes('@')) {
      return this.findUserByEmail(identifier.toLowerCase());
    }

    // Try finding by username first, if not found try email
    const byUsername = await this.findUserByUsername(identifier.toLowerCase());
    if (byUsername) return byUsername;

    return this.findUserByEmail(identifier.toLowerCase());
  }

  private async findUserById(id: string): Promise<any | null> {
    return this.prisma.user.findUnique({
      where: { id },
    });
  }

  private async createUser(data: {
    email: string;
    username: string;
    password: string;
    name: string;
    avatarUrl?: string;
  }): Promise<any> {
    return this.prisma.user.create({
      data: {
        email: data.email,
        username: data.username,
        password: data.password,
        name: data.name,
        avatarUrl: data.avatarUrl,
      },
    });
  }
}
