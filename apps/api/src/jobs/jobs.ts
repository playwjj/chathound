import { metrics } from '../common/metrics.js';
import { BeforeApplicationShutdown, Inject, Injectable, Logger } from '@nestjs/common';
import { hostname } from 'node:os';
import { sql } from 'kysely';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { DATABASE, type Database } from '../db/database.js';
import type { JobsTable } from '../db/schema.js';
import { newId, randomToken } from '../common/ids.js';
import { parseJson } from '../common/json.js';

export interface JobContext<P = any> {
  job: { id: string; type: string; payload: P; attempt: number; maxAttempts: number };
  log(level: 'info' | 'warn' | 'error', message: string): Promise<void>;
}

export interface JobHandler<P = any> {
  type: string;
  maxAttempts?: number;
  run(ctx: JobContext<P>): Promise<unknown>;
}

/** A failure retrying cannot fix: the job fails without further attempts. */
export class PermanentJobError extends Error {}

/** Exponential backoff: 10s, 40s, 160s, ... capped at 1h. */
export function backoffMs(attempt: number): number {
  return Math.min(3600_000, 10_000 * 4 ** Math.max(0, attempt - 1));
}

const POLL_MS = 1000;
const STALE_AFTER_MS = 10 * 60_000;

export function jobView(j: JobsTable) {
  return {
    id: j.id,
    type: j.type,
    status: j.status,
    payload: parseJson(j.payload, {}),
    result: parseJson(j.result, null),
    error: j.error,
    attempts: j.attempts,
    maxAttempts: j.max_attempts,
    runAfter: j.run_after,
    createdAt: j.created_at,
    startedAt: j.started_at,
    finishedAt: j.finished_at,
  };
}

/**
 * Database-table job queue (sync, AI generation, email sending): retries with
 * backoff, logs, idempotency via dedupe keys. Several processes can run
 * workers side by side; jobs are claimed with FOR UPDATE SKIP LOCKED.
 */
@Injectable()
export class JobsService implements BeforeApplicationShutdown {
  private readonly logger = new Logger('Jobs');
  readonly handlers = new Map<string, JobHandler>();
  readonly workerId = `${hostname()}:${process.pid}:${randomToken(4)}`;
  private running = false;
  private active = new Set<Promise<void>>();
  private wake: (() => void) | null = null;
  private loop: Promise<void> | null = null;
  private lastRecovery = 0;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  register(handler: JobHandler) {
    this.handlers.set(handler.type, handler);
  }

  /**
   * Queue a job. With a dedupe key, a job of the same key that is still
   * queued is reused instead of adding another.
   */
  async enqueue(type: string, payload: unknown, opts: { dedupeKey?: string; delayMs?: number; priority?: number; maxAttempts?: number } = {}) {
    const now = new Date();
    if (opts.dedupeKey) {
      const existing = await this.db
        .selectFrom('jobs')
        .select('id')
        .where('dedupe_key', '=', opts.dedupeKey)
        .where('status', '=', 'queued')
        .executeTakeFirst();
      if (existing) return existing.id;
    }
    const id = newId();
    await this.db
      .insertInto('jobs')
      .values({
        id,
        type,
        status: 'queued',
        priority: opts.priority ?? 0,
        payload: JSON.stringify(payload ?? {}),
        result: null,
        error: null,
        dedupe_key: opts.dedupeKey ?? null,
        attempts: 0,
        max_attempts: opts.maxAttempts ?? this.handlers.get(type)?.maxAttempts ?? 3,
        run_after: new Date(now.getTime() + (opts.delayMs ?? 0)),
        locked_by: null,
        heartbeat_at: null,
        created_at: now,
        started_at: null,
        finished_at: null,
      })
      .execute();
    this.wake?.();
    return id;
  }

  async get(id: string) {
    const j = await this.db.selectFrom('jobs').selectAll().where('id', '=', id).executeTakeFirst();
    if (!j) return null;
    const logs = await this.db.selectFrom('job_logs').selectAll().where('job_id', '=', id).orderBy('id').execute();
    return { ...jobView(j), logs: logs.map((l) => ({ level: l.level, message: l.message, at: l.created_at })) };
  }

  async list(q: { page: number; pageSize: number; status?: string; type?: string }) {
    let query = this.db.selectFrom('jobs');
    if (q.status) query = query.where('status', '=', q.status);
    if (q.type) query = query.where('type', '=', q.type);
    const [rows, count] = await Promise.all([
      query.selectAll().orderBy('created_at', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
    ]);
    return { data: rows.map(jobView), page: q.page, pageSize: q.pageSize, total: Number(count.n) };
  }

  async retry(id: string) {
    await this.db
      .updateTable('jobs')
      .set({ status: 'queued', run_after: new Date(), error: null, attempts: 0, finished_at: null })
      .where('id', '=', id)
      .where('status', '=', 'failed')
      .execute();
    this.wake?.();
  }

  // ---------- worker ----------
  start() {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
    this.logger.log(`Worker ${this.workerId} started (concurrency ${this.cfg.workerConcurrency})`);
  }

  /** Stop claiming and let running jobs finish while the database is still open. */
  async beforeApplicationShutdown() {
    if (!this.running) return;
    this.running = false;
    this.wake?.();
    await this.loop;
    await Promise.allSettled([...this.active]);
  }

  /** Test helper: wait until no job is queued (due now) or running. */
  async drain(timeoutMs = 20_000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const row = await this.db
        .selectFrom('jobs')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('type', 'in', [...this.handlers.keys(), '-'])
        .where((eb) => eb.or([eb('status', '=', 'running'), eb.and([eb('status', '=', 'queued'), eb('run_after', '<=', new Date())])]))
        .executeTakeFirstOrThrow();
      if (Number(row.n) === 0 && this.active.size === 0) return;
      this.wake?.();
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('Jobs did not drain');
  }

  private async run() {
    while (this.running) {
      try {
        await this.recoverStale();
        while (this.running && this.active.size < this.cfg.workerConcurrency) {
          const job = await this.claim();
          if (!job) break;
          const p = this.execute(job).finally(() => {
            this.active.delete(p);
            this.wake?.();
          });
          this.active.add(p);
        }
      } catch (e) {
        this.logger.error(e);
      }
      if (!this.running) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, POLL_MS);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = null;
    }
  }

  private async claim(): Promise<JobsTable | null> {
    const types = [...this.handlers.keys()];
    if (!types.length) return null;
    return this.db.transaction().execute(async (trx) => {
      const now = new Date();
      const found = await sql<{ id: string }>`
        SELECT id FROM jobs
        WHERE status = 'queued' AND run_after <= ${now} AND type IN (${sql.join(types)})
        ORDER BY priority DESC, created_at
        LIMIT 1
        FOR UPDATE SKIP LOCKED`.execute(trx);
      const id = found.rows[0]?.id;
      if (!id) return null;
      await trx
        .updateTable('jobs')
        .set({ status: 'running', locked_by: this.workerId, attempts: sql`attempts + 1`, heartbeat_at: now, started_at: sql`COALESCE(started_at, ${now})` })
        .where('id', '=', id)
        .execute();
      return trx.selectFrom('jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    });
  }

  private async recoverStale() {
    const now = Date.now();
    if (now - this.lastRecovery < 60_000) return;
    this.lastRecovery = now;
    await this.db
      .updateTable('jobs')
      .set({ status: 'queued', locked_by: null, run_after: new Date() })
      .where('status', '=', 'running')
      .where('heartbeat_at', '<', new Date(now - STALE_AFTER_MS))
      .execute();
  }

  private async log(jobId: string, level: string, message: string) {
    await this.db.insertInto('job_logs').values({ job_id: jobId, level, message: message.slice(0, 4000), created_at: new Date() }).execute();
  }

  private async execute(job: JobsTable) {
    const handler = this.handlers.get(job.type)!;
    const ctx: JobContext = {
      job: { id: job.id, type: job.type, payload: parseJson(job.payload, {}), attempt: job.attempts, maxAttempts: job.max_attempts },
      log: (level, message) => this.log(job.id, level, message),
    };
    try {
      const result = await handler.run(ctx);
      await this.db
        .updateTable('jobs')
        .set({ status: 'succeeded', result: result === undefined ? null : JSON.stringify(result), finished_at: new Date(), locked_by: null })
        .where('id', '=', job.id)
        .execute();
      metrics.jobsProcessed.inc({ type: job.type, outcome: 'succeeded' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const permanent = e instanceof PermanentJobError;
      const final = permanent || job.attempts >= job.max_attempts;
      metrics.jobsProcessed.inc({ type: job.type, outcome: final ? 'failed' : 'retry' });
      await this.log(job.id, 'error', message).catch(() => {});
      await this.db
        .updateTable('jobs')
        .set(
          final
            ? { status: 'failed', error: message.slice(0, 4000), finished_at: new Date(), locked_by: null }
            : { status: 'queued', error: message.slice(0, 4000), run_after: new Date(Date.now() + backoffMs(job.attempts)), locked_by: null },
        )
        .where('id', '=', job.id)
        .execute();
      if (final) this.logger.warn(`Job ${job.type} ${job.id} failed: ${message}`);
    }
  }
}
