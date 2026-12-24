import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { DATABASE, type Database } from '../db/database.js';
import { newId } from '../common/ids.js';
import { EventBus } from '../events/event-bus.js';
import { JobsService, PermanentJobError } from '../jobs/jobs.js';
import { CommerceService } from './commerce.service.js';
import { CommerceError } from './connectors.js';
import { QuoteHoundConnector, type Quotation } from './quotehound.js';

/** Remembers which conversation QuoteHound knows, and for which customer (external_mappings). */
const REPORTED = 'reported_conversation';

/** The QuoteHound side of a store: quotations for the sidebar, conversations for its customer history. */
@Injectable()
export class QuotationsService implements OnModuleInit {
  private readonly logger = new Logger('Quotations');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly commerce: CommerceService,
    private readonly jobs: JobsService,
    private readonly bus: EventBus,
  ) {
    jobs.register({ type: 'quotehound.report_conversation', maxAttempts: 6, run: (ctx) => this.report(ctx.job.payload.connectionId, ctx.job.payload.conversationId) });
  }

  onModuleInit() {
    this.bus.subscribe((e) => {
      // Any message, not only the first: a visitor may prove who they are later.
      if (e.type === 'conversation.created' || (e.type === 'message.created' && e.public)) {
        void this.queue(e.storeId, e.conversationId).catch((err) => this.logger.warn(`Could not queue the report: ${err}`));
      }
    });
  }

  private connections(storeId: string) {
    return this.db.selectFrom('commerce_connections').selectAll().where('store_id', '=', storeId).where('platform', '=', 'quotehound').where('status', '=', 'active').execute();
  }

  /** Live and never stored. Only by verified email: anybody can type an address into the chat. */
  async forCustomer(customerId: string): Promise<{ connected: boolean; quotations: Quotation[]; error: string | null }> {
    const cust = await this.db.selectFrom('customers').select(['store_id', 'email']).where('id', '=', customerId).executeTakeFirstOrThrow();
    const conns = await this.connections(cust.store_id);
    const quotations: Quotation[] = [];
    let error: string | null = null;
    if (cust.email) {
      await Promise.all(
        conns.map(async (c) => {
          try {
            quotations.push(...(await (this.commerce.connector(c) as QuoteHoundConnector).quotations(cust.email!)));
          } catch (e) {
            error = e instanceof Error ? e.message : String(e);
            this.logger.warn(`Quotations from ${c.name}: ${error}`);
          }
        }),
      );
    }
    quotations.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
    return { connected: conns.length > 0, quotations, error };
  }

  private async queue(storeId: string, conversationId: string) {
    for (const c of await this.connections(storeId)) {
      if (!(await this.pending(c.id, conversationId))) continue;
      await this.jobs.enqueue('quotehound.report_conversation', { connectionId: c.id, conversationId }, { dedupeKey: `quotehound_report:${c.id}:${conversationId}` });
    }
  }

  /** The conversation if QuoteHound should hear about it: the customer is known, and was not reported yet. */
  private async pending(connectionId: string, conversationId: string) {
    const conv = await this.db
      .selectFrom('conversations')
      .innerJoin('customers', 'customers.id', 'conversations.customer_id')
      .innerJoin('channels', 'channels.id', 'conversations.channel_id')
      .select(['conversations.id', 'conversations.number', 'conversations.created_at', 'customers.id as customerId', 'customers.email', 'channels.kind'])
      .where('conversations.id', '=', conversationId)
      .executeTakeFirst();
    if (!conv?.email) return null;
    const known = await this.db
      .selectFrom('external_mappings')
      .select('local_id')
      .where('connection_id', '=', connectionId)
      .where('entity_type', '=', REPORTED)
      .where('external_id', '=', conversationId)
      .executeTakeFirst();
    return known?.local_id === conv.customerId ? null : { ...conv, email: conv.email };
  }

  async report(connectionId: string, conversationId: string) {
    const c = await this.db.selectFrom('commerce_connections').selectAll().where('id', '=', connectionId).executeTakeFirst();
    if (c?.status !== 'active') return { skipped: 'connection removed or paused' };
    const conv = await this.pending(connectionId, conversationId);
    if (!conv) return { skipped: 'nothing to report' };
    try {
      await (this.commerce.connector(c) as QuoteHoundConnector).report({
        id: conv.id,
        number: conv.number,
        channel: conv.kind,
        email: conv.email,
        startedAt: new Date(conv.created_at as unknown as string | Date).toISOString(),
        url: `${this.cfg.publicUrl}/inbox/${conv.id}`,
      });
    } catch (e) {
      // Wrong token, too old, refused: trying again changes nothing.
      if (e instanceof CommerceError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) throw new PermanentJobError(e.message);
      throw e;
    }
    await this.db
      .insertInto('external_mappings')
      .values({ id: newId(), connection_id: c.id, entity_type: REPORTED, external_id: conv.id, local_id: conv.customerId, created_at: new Date() })
      .onDuplicateKeyUpdate({ local_id: conv.customerId })
      .execute();
    return { reported: conv.number };
  }
}
