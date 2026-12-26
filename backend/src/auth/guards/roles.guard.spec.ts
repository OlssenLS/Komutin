import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { RolesGuard } from './roles.guard.js';
import { ROLES_KEY } from '../decorators/roles.decorator.js';

function createMockContext(user?: { role?: string }): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  let guard: RolesGuard;
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new RolesGuard(reflector);
  });

  it('should allow access when no roles metadata is defined', () => {
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    expect(guard.canActivate(createMockContext())).toBe(true);
  });

  it('should allow access when user has a required role', () => {
    const spy = vi
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue([Role.ADMIN]);

    expect(guard.canActivate(createMockContext({ role: Role.ADMIN }))).toBe(true);
    expect(spy).toHaveBeenCalledWith(ROLES_KEY, [expect.anything(), expect.anything()]);
  });

  it('should throw ForbiddenException when user has COMMUTER role', () => {
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.ADMIN]);
    expect(() =>
      guard.canActivate(createMockContext({ role: Role.COMMUTER })),
    ).toThrow(ForbiddenException);
  });

  it('should throw ForbiddenException when user has MODERATOR role', () => {
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.ADMIN]);
    expect(() =>
      guard.canActivate(createMockContext({ role: Role.MODERATOR })),
    ).toThrow(ForbiddenException);
  });

  it('should throw ForbiddenException when user or role is missing', () => {
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.ADMIN]);
    expect(() => guard.canActivate(createMockContext(undefined))).toThrow(
      ForbiddenException,
    );
    expect(() => guard.canActivate(createMockContext({}))).toThrow(
      ForbiddenException,
    );
  });
});
