import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import type { Request, Response } from 'express';
import { clientIp } from '../auth/actor.js';
import { Public } from '../auth/decorators.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { EventBus } from '../events/event-bus.js';
import { WidgetService } from './widget.service.js';

class SessionDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) visitorToken?: string;
}
class SendDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(5000) text: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
}
class IdentifyDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
}
class MessagesQuery {
  @ApiPropertyOptional({ description: '0 = background poll, do not mark replies as read' }) @IsOptional() @IsIn(['0', '1']) seen?: string;
}
class RateDto {
  @ApiProperty({ minimum: 1, maximum: 5 }) @IsInt() @Min(1) @Max(5) rating: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) comment?: string;
}
class StreamQuery {
  @ApiProperty() @IsString() token: string;
}

/** Public API used by the embeddable widget (CORS-enabled, rate-limited). */
@ApiTags('widget')
@Public()
@Controller('widget/:key')
export class WidgetController {
  constructor(
    private readonly widget: WidgetService,
    private readonly conversations: ConversationsService,
    private readonly bus: EventBus,
  ) {}

  @Get('config')
  config(@Param('key') key: string, @Headers('origin') origin?: string) {
    return this.widget.config(key, origin);
  }

  @Post('session')
  @HttpCode(200)
  session(@Param('key') key: string, @Body() dto: SessionDto, @Req() req: Request, @Headers('origin') origin?: string) {
    return this.widget.session(key, origin, clientIp(req), dto.visitorToken);
  }

  @Get('messages')
  async messages(@Param('key') key: string, @Query() q: MessagesQuery, @Headers('x-visitor-token') token?: string, @Headers('origin') origin?: string) {
    return this.widget.messages(await this.widget.visitor(key, origin, token), q.seen !== '0');
  }

  @Post('messages')
  async send(@Param('key') key: string, @Body() dto: SendDto, @Req() req: Request, @Headers('x-visitor-token') token?: string, @Headers('origin') origin?: string) {
    return this.widget.send(await this.widget.visitor(key, origin, token), clientIp(req), dto);
  }

  /** The visitor has the chat open and has seen the latest replies. */
  @Post('seen')
  @HttpCode(204)
  async seen(@Param('key') key: string, @Headers('x-visitor-token') token?: string, @Headers('origin') origin?: string) {
    await this.widget.markSeen(await this.widget.visitor(key, origin, token));
  }

  /** Rate the latest (resolved) chat, when the store asks for ratings. */
  @Post('rate')
  @HttpCode(200)
  async rate(@Param('key') key: string, @Body() dto: RateDto, @Req() req: Request, @Headers('x-visitor-token') token?: string, @Headers('origin') origin?: string) {
    return this.widget.rate(await this.widget.visitor(key, origin, token), clientIp(req), dto);
  }

  @Post('identify')
  @HttpCode(200)
  async identify(@Param('key') key: string, @Body() dto: IdentifyDto, @Headers('x-visitor-token') token?: string, @Headers('origin') origin?: string) {
    return this.widget.identify(await this.widget.visitor(key, origin, token), dto);
  }

  /** SSE: new customer-visible messages in the visitor's conversations. EventSource cannot send headers, so the token is a query parameter. */
  @Get('stream')
  async stream(@Param('key') key: string, @Query() q: StreamQuery, @Req() req: Request, @Res() res: Response) {
    const v = await this.widget.visitor(key, req.headers.origin, q.token);
    const own = new Set(await this.widget.visitorConversationIds(v));
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    const unsubscribe = this.bus.subscribe((e) => {
      if (e.type === 'conversation.created' && e.storeId === v.channel.store_id) {
        // A conversation this visitor just opened.
        void this.widget.visitorConversationIds(v).then((ids) => ids.forEach((id) => own.add(id)));
        return;
      }
      if (e.type === 'conversation.status_changed' && own.has(e.conversationId)) {
        res.write(`event: status\ndata: ${JSON.stringify({ status: (e.data as { to?: string })?.to ?? null })}\n\n`);
        return;
      }
      if (e.type !== 'message.created' || !e.public || !own.has(e.conversationId) || !e.messageId) return;
      void this.conversations
        .message(e.messageId)
        .then(async (m) => {
          res.write(`event: message\ndata: ${JSON.stringify(this.widget.publicMessage(m))}\n\n`);
        })
        .catch(() => {});
    });
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    res.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
  }
}
