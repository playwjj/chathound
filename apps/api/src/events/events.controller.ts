import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import type { Request, Response } from 'express';
import { RequirePermissions } from '../auth/decorators.js';
import { EventBus } from './event-bus.js';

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
  constructor(private readonly bus: EventBus) {}

  @Get('stream')
  @RequirePermissions('inbox.read')
  stream(@Query() q: StreamQuery, @Req() req: Request, @Res() res: Response) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    const unsubscribe = this.bus.subscribe((e) => {
      if (q.storeId && e.storeId !== q.storeId) return;
      res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    });
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    res.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
  }
}
