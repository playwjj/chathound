import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiError } from '../common/errors.js';
import { can, clientIp, type AuthedRequest } from './actor.js';
import { AuthService, SESSION_COOKIE } from './auth.service.js';
import { ACCOUNT_SETUP_KEY, PERMISSIONS_KEY, PUBLIC_KEY } from './decorators.js';

/** Global guard: every route needs a session or API token unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const actor = await this.auth.actorFromRequest(req);
    if (!actor) throw new ApiError(HttpStatus.UNAUTHORIZED, 'unauthorized', 'Authentication required');
    req.actor = actor;
    if ((actor.mustChangePassword || actor.twoFactorSetupRequired) && !this.reflector.getAllAndOverride<boolean>(ACCOUNT_SETUP_KEY, targets)) {
      throw actor.mustChangePassword
        ? new ApiError(HttpStatus.FORBIDDEN, 'password_change_required', 'Set a new password first (PUT /v1/auth/password)')
        : new ApiError(HttpStatus.FORBIDDEN, 'two_factor_setup_required', 'Set up two-factor sign-in first (POST /v1/auth/two-factor/setup, then /enable)');
    }
    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, targets) ?? [];
    const missing = required.filter((p) => !can(actor, p));
    if (missing.length) throw new ApiError(HttpStatus.FORBIDDEN, 'forbidden', 'Missing permission', { missing });
    return true;
  }
}

export { SESSION_COOKIE, clientIp };
