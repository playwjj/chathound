import { RetentionService } from './retention.service.js';
import { InboxNotificationsService } from '../notifications/inbox-notifications.service.js';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import { FileStore } from '../common/files.js';

/** Days finished background jobs (and their logs) are kept, for troubleshooting. */
export const JOB_RETENTION_DAYS = 30;
/** Uploads never attached to a sent message are removed after this many hours. */
export const ORPHAN_ATTACHMENT_HOURS = 24;

/**
 * Housekeeping, hourly: tables that only grow (jobs, logs, counters,
 * expired sessions and sign-in challenges) and uploads nobody sent.
 * Conversations, messages, customers, AI runs and audit logs are never touched.
 */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger('Maintenance');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly files: FileStore,
    private readonly notifications: InboxNotificationsService,
    private readonly retention: RetentionService,
  ) {}

  async run(now = new Date()) {
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const n = (r: { numDeletedRows: bigint }) => Number(r.numDeletedRows);
    const jobs = n(
      await this.db
        .deleteFrom('jobs')
        .where('status', 'in', ['succeeded', 'failed'])
        .where('finished_at', '<', ago(JOB_RETENTION_DAYS * 86400_000))
        .executeTakeFirst(),
    );
    const sessions = n(await this.db.deleteFrom('sessions').where('expires_at', '<', now).executeTakeFirst());
    const challenges = n(await this.db.deleteFrom('login_challenges').where('expires_at', '<', now).executeTakeFirst());
    const counters = n(await this.db.deleteFrom('rate_counters').where('reset_at', '<', now).executeTakeFirst());
    const failures = n(await this.db.deleteFrom('login_failures').where('reset_at', '<', now).executeTakeFirst());
    // Shipment status cache: answers are reused for an hour; a day-old row is only clutter.
    await this.db.deleteFrom('shipment_status').where('fetched_at', '<', new Date(now.getTime() - 86400_000)).execute();
    const orphans = await this.db
      .selectFrom('attachments')
      .select(['id', 'file_key'])
      .where('message_id', 'is', null)
      .where('created_at', '<', ago(ORPHAN_ATTACHMENT_HOURS * 3600_000))
      .limit(500)
      .execute();
    for (const a of orphans) {
      await this.files.remove(a.file_key).catch(() => {});
      await this.db.deleteFrom('attachments').where('id', '=', a.id).execute();
    }
    const result = { jobs, sessions, challenges, counters, failures, attachments: orphans.length, notifications: await this.notifications.cleanup(now), retention: await this.retention.run(now).catch((e) => (this.logger.warn(`Retention failed: ${e}`), null)) };
    if (Object.values(result).some((v) => typeof v === 'number' && v > 0)) this.logger.log(`Cleaned up ${JSON.stringify(result)}`);
    return result;
  }
}
