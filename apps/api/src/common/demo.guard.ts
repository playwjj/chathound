import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { ApiError } from './errors.js';

/** Paths that stay writable in demo mode: signing in and out. */
const ALLOWED = ['/auth/login', '/auth/login/second-factor', '/auth/logout'];

/**
 * Read-only demo (DEMO_MODE=1): every write is refused with a friendly
 * explanation, so a public demo instance cannot be changed by visitors.
 * Reads (GET/HEAD/OPTIONS) pass; sign-in/out still work.
 */
@Injectable()
export class DemoGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (!this.cfg.demoMode) return true;
    const req = ctx.switchToHttp().getRequest<{ method: string; path: string }>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
    if (ALLOWED.some((p) => req.path.endsWith(p))) return true;
    throw new ApiError(
      HttpStatus.FORBIDDEN,
      'demo_read_only',
      'This is a read-only demo: changes are disabled. Install ChatHound to try it with your own store.',
    );
  }
}
