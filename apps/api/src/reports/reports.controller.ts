import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { toCsv } from '../common/csv.js';
import { AiRunsService } from '../ai/runs.service.js';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate, IsOptional, IsString } from 'class-validator';
import { RequirePermissions } from '../auth/decorators.js';
import { ReportsService } from './reports.service.js';
import { LiveReportService } from './live.js';
import { AccessService } from '../auth/access.service.js';
import { CurrentActor, type Actor } from '../auth/actor.js';

class RangeQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
  @ApiPropertyOptional({ description: 'Only conversations of this team (team report)' }) @IsOptional() @IsString() teamId?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() to?: Date;
}

function window(q: RangeQuery) {
  const to = q.to ?? new Date();
  return { from: q.from ?? new Date(to.getTime() - 30 * 86400_000), to };
}

@ApiTags('reports')
@Controller('reports')
@RequirePermissions('reports.read')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly runs: AiRunsService,
    private readonly access: AccessService,
    private readonly liveReport: LiveReportService,
  ) {}

  /** Right now: agents, queue, SLA, today's totals (store time zone with a storeId). */
  @Get('live')
  live(@CurrentActor() actor: Actor, @Query() q: RangeQuery) {
    return this.liveReport.live(this.access.scope(actor, q.storeId));
  }

  /** Period plus the stores this actor may report on. */
  private range(actor: Actor, q: RangeQuery) {
    return { ...this.access.scope(actor, q.storeId), ...window(q), ...(q.teamId && { teamId: q.teamId }) };
  }

  private sendCsv(res: Response, name: string, body: string) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send(body);
  }

  /** Volume, first response and resolution times, per-agent numbers, AI share, CSAT. */
  @Get('team')
  team(@CurrentActor() actor: Actor, @Query() q: RangeQuery) {
    return this.reports.team(this.range(actor, q));
  }

  /** Per-agent numbers as CSV. */
  @Get('team.csv')
  async teamCsv(@CurrentActor() actor: Actor, @Query() q: RangeQuery, @Res() res: Response) {
    const r = await this.reports.team(this.range(actor, q));
    const body = toCsv(
      ['agent', 'assigned', 'resolved', 'replies', 'ai_assisted_replies', 'median_first_response_minutes', 'csat_responses', 'csat_average'],
      r.agents.map((a) => [a.name, a.assigned, a.resolved, a.replies, a.aiAssistedReplies, a.medianFirstResponseMinutes, a.csat.responses, a.csat.average]),
    );
    this.sendCsv(res, `team-${r.from.toISOString().slice(0, 10)}-${r.to.toISOString().slice(0, 10)}.csv`, body);
  }

  /** Every AI run in the range as CSV (cost reconciliation with the model provider). */
  @Get('ai-runs.csv')
  async aiRunsCsv(@CurrentActor() actor: Actor, @Query() q: RangeQuery, @Res() res: Response) {
    const scope = this.range(actor, q);
    const { from, to } = scope;
    const rows = await this.runs.exportRange(scope);
    const body = toCsv(
      ['time', 'store_id', 'conversation_id', 'purpose', 'model', 'intent', 'tier', 'confidence', 'disposition', 'prompt_tokens', 'completion_tokens', 'cost_usd', 'latency_ms', 'error'],
      rows.map((r) => [r.created_at, r.store_id, r.conversation_id, r.purpose, r.model, r.intent, r.tier, r.confidence, r.disposition, r.prompt_tokens, r.completion_tokens, r.cost, r.latency_ms, r.error]),
    );
    this.sendCsv(res, `ai-runs-${from.toISOString().slice(0, 10)}-${to.toISOString().slice(0, 10)}.csv`, body);
  }

  /** Draft acceptance per intent, auto-reply readiness for tier A, and knowledge gaps. */
  @Get('ai-quality')
  aiQuality(@CurrentActor() actor: Actor, @Query() q: RangeQuery) {
    return this.reports.aiQuality(this.range(actor, q));
  }

  @Get('csat-comments')
  comments(@CurrentActor() actor: Actor, @Query() q: RangeQuery) {
    return this.reports.csatComments(this.range(actor, q));
  }
}
