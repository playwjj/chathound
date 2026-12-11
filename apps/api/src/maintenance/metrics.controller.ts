import { createRequire } from 'node:module';
import { Controller, Get, Header, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { ApiError } from '../common/errors.js';
import { metrics } from '../common/metrics.js';
import { DATABASE, type Database } from '../db/database.js';
import { HealthService } from './health.service.js';

const VERSION: string = (() => {
  try {
    return (createRequire(import.meta.url)('../../package.json') as { version: string }).version;
  } catch {
    return 'unknown';
  }
})();

const gauge = (name: string, help: string, rows: Array<[Record<string, string>, number]>) => [
  `# HELP ${name} ${help}`,
  `# TYPE ${name} gauge`,
  ...rows.map(([labels, v]) => {
    const l = Object.entries(labels)
      .map(([k, x]) => `${k}="${x.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
      .join(',');
    return `${name}${l ? `{${l}}` : ''} ${v}`;
  }),
];

/**
 * Prometheus scrape endpoint (GET /metrics). Scrape with an API token that
 * has the metrics.read permission: `Authorization: Bearer chk_…`.
 */
@ApiTags('system')
@Controller()
export class MetricsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly health: HealthService,
  ) {}

  @Get('metrics')
  @RequirePermissions('metrics.read')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async metrics(@CurrentActor() actor: Actor): Promise<string> {
    // Instance-wide numbers: not for someone limited to some stores.
    if (actor.storeIds) throw new ApiError(403, 'forbidden', 'Metrics cover every store');
    const now = new Date();
    const jobs = await this.db.selectFrom('jobs').select(['status', (eb) => eb.fn.countAll<number>().as('n')]).where('status', 'in', ['queued', 'running']).groupBy('status').execute();
    const due = await this.db
      .selectFrom('jobs')
      .select([(eb) => eb.fn.countAll<number>().as('n'), (eb) => eb.fn.min('run_after').as('oldest')])
      .where('status', '=', 'queued')
      .where('run_after', '<=', now)
      .executeTakeFirstOrThrow();
    const failed = await this.db
      .selectFrom('jobs')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('status', '=', 'failed')
      .where('finished_at', '>=', new Date(now.getTime() - 86400_000))
      .executeTakeFirstOrThrow();
    const convs = await this.db.selectFrom('conversations').select(['status', (eb) => eb.fn.countAll<number>().as('n')]).where('status', '!=', 'resolved').groupBy('status').execute();
    const unassigned = await this.db
      .selectFrom('conversations')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('status', '=', 'open')
      .where('assignee_id', 'is', null)
      .executeTakeFirstOrThrow();
    const issues = await this.health.issues(now);
    const oldest = due.oldest ? Math.max(0, (now.getTime() - new Date(due.oldest as Date).getTime()) / 1000) : 0;
    const lines = [
      ...gauge('chathound_info', 'Version of this instance', [[{ version: VERSION }, 1]]),
      ...gauge('chathound_jobs', 'Background jobs waiting or running', ['queued', 'running'].map((s) => [{ status: s }, Number(jobs.find((j) => j.status === s)?.n ?? 0)])),
      ...gauge('chathound_jobs_due', 'Queued jobs that are due now (backlog)', [[{}, Number(due.n)]]),
      ...gauge('chathound_jobs_oldest_due_seconds', 'How long the oldest due job has been waiting', [[{}, Math.round(oldest)]]),
      ...gauge('chathound_jobs_failed_24h', 'Jobs that failed for good in the last 24 hours', [[{}, Number(failed.n)]]),
      ...gauge('chathound_conversations', 'Conversations not resolved, by status', convs.map((c) => [{ status: c.status }, Number(c.n)])),
      ...gauge('chathound_conversations_unassigned', 'Open conversations without an assignee', [[{}, Number(unassigned.n)]]),
      ...gauge('chathound_health_issues', 'Problems shown under System health, by severity', ['error', 'warning'].map((s) => [{ severity: s }, issues.filter((i) => i.severity === s).length])),
      ...metrics.render(),
    ];
    return lines.join('\n') + '\n';
  }
}
