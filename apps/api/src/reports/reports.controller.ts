import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { toCsv } from '../common/csv.js';
import { AiRunsService } from '../ai/runs.service.js';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate, IsOptional, IsString } from 'class-validator';
import { RequirePermissions } from '../auth/decorators.js';
import { ReportsService } from './reports.service.js';

class RangeQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() to?: Date;
}

function range(q: RangeQuery) {
  const to = q.to ?? new Date();
  return { storeId: q.storeId, from: q.from ?? new Date(to.getTime() - 30 * 86400_000), to };
}

@ApiTags('reports')
@Controller('reports')
@RequirePermissions('reports.read')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly runs: AiRunsService,
  ) {}

  private sendCsv(res: Response, name: string, body: string) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send(body);
  }

  /** Volume, first response and resolution times, per-agent numbers, AI share, CSAT. */
  @Get('team')
  team(@Query() q: RangeQuery) {
    return this.reports.team(range(q));
  }

  /** Per-agent numbers as CSV. */
  @Get('team.csv')
  async teamCsv(@Query() q: RangeQuery, @Res() res: Response) {
    const r = await this.reports.team(range(q));
    const body = toCsv(
      ['agent', 'assigned', 'resolved', 'replies', 'ai_assisted_replies', 'median_first_response_minutes', 'csat_responses', 'csat_average'],
      r.agents.map((a) => [a.name, a.assigned, a.resolved, a.replies, a.aiAssistedReplies, a.medianFirstResponseMinutes, a.csat.responses, a.csat.average]),
    );
    this.sendCsv(res, `team-${r.from.toISOString().slice(0, 10)}-${r.to.toISOString().slice(0, 10)}.csv`, body);
  }

  /** Every AI run in the range as CSV (cost reconciliation with the model provider). */
  @Get('ai-runs.csv')
  async aiRunsCsv(@Query() q: RangeQuery, @Res() res: Response) {
    const { from, to, storeId } = range(q);
    const rows = await this.runs.exportRange({ storeId, from, to });
    const body = toCsv(
      ['time', 'store_id', 'conversation_id', 'purpose', 'model', 'intent', 'tier', 'confidence', 'disposition', 'prompt_tokens', 'completion_tokens', 'cost_usd', 'latency_ms', 'error'],
      rows.map((r) => [r.created_at, r.store_id, r.conversation_id, r.purpose, r.model, r.intent, r.tier, r.confidence, r.disposition, r.prompt_tokens, r.completion_tokens, r.cost, r.latency_ms, r.error]),
    );
    this.sendCsv(res, `ai-runs-${from.toISOString().slice(0, 10)}-${to.toISOString().slice(0, 10)}.csv`, body);
  }

  /** Draft acceptance per intent, auto-reply readiness for tier A, and knowledge gaps. */
  @Get('ai-quality')
  aiQuality(@Query() q: RangeQuery) {
    return this.reports.aiQuality(range(q));
  }

  @Get('csat-comments')
  comments(@Query() q: RangeQuery) {
    return this.reports.csatComments(range(q));
  }
}
