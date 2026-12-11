import { Inject, Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { SYSTEM_ACTOR } from '../auth/actor.js';
import { FileStore } from '../common/files.js';
import { purgeConversations } from '../conversations/purge.js';
import { DATABASE, type Database } from '../db/database.js';
import { SettingsService } from '../settings/settings.service.js';

const BATCH = 200;
/** Per daily run, so a first run on a big database does not hog it; the rest goes on the next days. */
const MAX_CONVERSATIONS = 5000;

/** Applies Settings → Data retention once a day (from maintenance). */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger('Retention');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly settings: SettingsService,
    private readonly files: FileStore,
    private readonly audit: AuditService,
  ) {}

  async run(now = new Date()) {
    const policy = (await this.settings.get()).retention;
    const before = (days: number) => new Date(now.getTime() - days * 86400_000);
    const result = { conversations: 0, messages: 0, attachments: 0, aiRunDetails: 0, auditEntries: 0 };

    if (policy.conversationsDays) {
      const cutoff = before(policy.conversationsDays);
      while (result.conversations < MAX_CONVERSATIONS) {
        const ids = (
          await this.db
            .selectFrom('conversations')
            .select('id')
            .where('status', '=', 'resolved')
            .where('last_message_at', '<', cutoff)
            .orderBy('last_message_at')
            .limit(BATCH)
            .execute()
        ).map((r) => r.id);
        if (!ids.length) break;
        const { counts, files } = await this.db.transaction().execute((trx) => purgeConversations(trx, ids));
        for (const key of files) await this.files.remove(key).catch(() => {});
        result.conversations += counts.conversations;
        result.messages += counts.messages;
        result.attachments += counts.attachments;
      }
    }

    if (policy.aiDetailsDays) {
      const r = await this.db
        .updateTable('ai_runs')
        .set({ context: null, tool_calls: null, input_summary: null, output: null, citations: null })
        .where('created_at', '<', before(policy.aiDetailsDays))
        .where((eb) => eb.or([eb('context', 'is not', null), eb('tool_calls', 'is not', null), eb('input_summary', 'is not', null), eb('output', 'is not', null), eb('citations', 'is not', null)]))
        .executeTakeFirst();
      result.aiRunDetails = Number(r.numUpdatedRows);
    }

    if (policy.auditDays) {
      const r = await this.db.deleteFrom('audit_logs').where('created_at', '<', before(policy.auditDays)).executeTakeFirst();
      result.auditEntries = Number(r.numDeletedRows);
    }

    if (Object.values(result).some((v) => v > 0)) {
      this.logger.log(`Applied retention: ${JSON.stringify(result)}`);
      await this.audit.record(SYSTEM_ACTOR, { action: 'retention.applied', entityType: 'settings', changes: result });
    }
    return result;
  }
}
