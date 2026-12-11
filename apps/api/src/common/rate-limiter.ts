import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database } from '../db/database.js';
import { sha256 } from './ids.js';
import { ApiError } from './errors.js';

/**
 * Fixed-window counters kept in the database, so limits hold across processes
 * and restarts. Used for the public widget and inbound endpoints.
 */
@Injectable()
export class RateLimiter {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Count one hit; returns false when the window is already full. */
  async hit(key: string, limit: number, windowMs: number, now = Date.now()): Promise<boolean> {
    const id = sha256(key);
    const resetAt = new Date(now + windowMs);
    const current = new Date(now);
    await this.db
      .insertInto('rate_counters')
      .values({ id, hits: 1, reset_at: resetAt })
      .onDuplicateKeyUpdate({
        hits: sql`IF(reset_at <= ${current}, 1, hits + 1)`,
        reset_at: sql`IF(reset_at <= ${current}, ${resetAt}, reset_at)`,
      })
      .execute();
    const row = await this.db.selectFrom('rate_counters').select('hits').where('id', '=', id).executeTakeFirst();
    if (Math.random() < 0.02) await this.db.deleteFrom('rate_counters').where('reset_at', '<=', current).execute();
    return (row?.hits ?? 0) <= limit;
  }

  /** Throws 429 when over the limit. */
  async enforce(key: string, limit: number, windowMs: number, what = 'requests'): Promise<void> {
    if (!(await this.hit(key, limit, windowMs))) {
      throw new ApiError(HttpStatus.TOO_MANY_REQUESTS, 'too_many_requests', `Too many ${what}, slow down`);
    }
  }
}
