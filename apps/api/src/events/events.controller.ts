import { metrics } from '../common/metrics.js';
import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import type { Request, Response } from 'express';
import { RequirePermissions } from '../auth/decorators.js';
import { EventBus } from './event-bus.js';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { AccessService } from '../auth/access.service.js';

class StreamQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
}

/**
 * Server-sent events for the agent console: new messages, conversation
 * changes, AI drafts. Hints to refetch; the REST API stays the source of truth.
 */
@ApiTags('events')
@Controller('events')
export class EventsController {
  constructor(
    private readonly bus: EventBus,
    private readonly access: AccessService,
  ) {}

  @Get('stream')
  @RequirePermissions('inbox.read')
  stream(@CurrentActor() actor: Actor, @Query() q: StreamQuery, @Req() req: Request, @Res() res: Response) {
    if (q.storeId) this.access.assertStore(actor, q.storeId);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    const unsubscribe = this.bus.subscribeLive((e) => {
      if (q.storeId && e.storeId !== q.storeId) return;
      if (!this.access.can(actor, e.storeId)) return;
      res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    });
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    metrics.sseConnections.add({ kind: 'agent' }, 1);
    const offShutdown = this.bus.onShutdown(() => res.end());
    res.on('close', () => {
      metrics.sseConnections.add({ kind: 'agent' }, -1);
      clearInterval(ping);
      unsubscribe();
      offShutdown();
    });
  }
}
