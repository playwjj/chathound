import { Inject, Injectable, Logger, type BeforeApplicationShutdown } from '@nestjs/common';
import { hostname } from 'node:os';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { randomToken } from '../common/ids.js';
import { DATABASE, type Database } from '../db/database.js';
import { EventBus, type HelpdeskEvent } from './event-bus.js';

const POLL_MS = 500;
const KEEP_MS = 5 * 60_000;

/**
 * Shares live events between instances (EVENT_RELAY=db, the default with
 * ROLE=web/worker): each instance appends the events it raises and polls for
 * the others', handing them to its live streams only. Side-effect listeners
 * never see relayed events, so nothing runs twice.
 */
@Injectable()
export class EventRelay implements BeforeApplicationShutdown {
  private readonly logger = new Logger('EventRelay');
  readonly origin = `${hostname()}:${process.pid}:${randomToken(3)}`;
  private lastId = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private pending: HelpdeskEvent[] = [];
  private flushing: Promise<void> | null = null;
  private lastCleanup = 0;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly bus: EventBus,
  ) {}

  /** Called once the schema is migrated. */
  async start() {
    if (!this.cfg.eventRelay || this.running) return;
    const last = await this.db.selectFrom('event_relay').select((eb) => eb.fn.max('id').as('id')).executeTakeFirst();
    this.lastId = Number(last?.id ?? 0);
    this.running = true;
    this.bus.setRelay((e) => {
      this.pending.push(e);
      void this.flush();
    });
    this.schedule();
    this.logger.log(`Relaying live events through the database as ${this.origin}`);
  }

  private async flush() {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      while (this.pending.length) {
        const batch = this.pending.splice(0, 100);
        const now = new Date();
        await this.db
          .insertInto('event_relay')
          .values(batch.map((e) => ({ origin: this.origin, payload: JSON.stringify(e), created_at: now })))
          .execute()
          .catch((err) => this.logger.warn(`Could not relay ${batch.length} event(s): ${err}`));
      }
    })().finally(() => (this.flushing = null));
    return this.flushing;
  }

  private schedule() {
    if (!this.running) return;
    this.timer = setTimeout(() => void this.poll().finally(() => this.schedule()), POLL_MS);
    this.timer.unref();
  }

  async poll() {
    try {
      const rows = await this.db.selectFrom('event_relay').select(['id', 'origin', 'payload']).where('id', '>', this.lastId).orderBy('id').limit(500).execute();
      for (const r of rows) {
        this.lastId = Math.max(this.lastId, Number(r.id));
        if (r.origin === this.origin) continue;
        try {
          const e = (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as HelpdeskEvent;
          this.bus.emitRemote(e);
        } catch {
          /* skip a bad row */
        }
      }
      if (Date.now() - this.lastCleanup > 60_000) {
        this.lastCleanup = Date.now();
        await this.db.deleteFrom('event_relay').where('created_at', '<', new Date(Date.now() - KEEP_MS)).execute();
      }
    } catch (err) {
      this.logger.warn(`Relay poll failed: ${err}`);
    }
  }

  async beforeApplicationShutdown() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.bus.setRelay(null);
    await this.flush();
  }
}
