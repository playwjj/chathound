import { metrics } from '../common/metrics.js';
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsEmail, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { FileInterceptor } from '@nestjs/platform-express';
import { invalid } from '../common/errors.js';
import type { Request, Response } from 'express';
import { clientIp } from '../auth/actor.js';
import { Public } from '../auth/decorators.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { EventBus } from '../events/event-bus.js';
import { RETURN_REASONS, VISITOR_FILE_MAX, WidgetService, type ReturnReason } from './widget.service.js';

class SessionDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) visitorToken?: string;
}
class SendDto {
  @ApiProperty() @IsString() @MaxLength(5000) text: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(5) @IsString({ each: true }) attachmentIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
}
class IdentifyDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional({ description: 'HMAC-SHA256 (hex) of "<lowercased email>:<expires>" with the channel identity secret' }) @IsOptional() @IsString() @MaxLength(128) identifierHash?: string;
  @ApiPropertyOptional({ description: 'Unix time (seconds) the signature expires; at most 31 days ahead' }) @IsOptional() @IsInt() expires?: number;
  @ApiPropertyOptional({ description: 'Customer attributes marked visitor-editable' }) @IsOptional() @IsObject() customAttributes?: Record<string, unknown>;
}
class ReturnRequestDto {
  @ApiProperty({ example: '#1001' }) @IsString() @MaxLength(64) orderNumber: string;
  @ApiProperty({ description: 'Email used for the order' }) @IsEmail() @MaxLength(254) email: string;
  @ApiProperty({ description: 'Which items, in the visitor\'s words' }) @IsString() @MaxLength(1000) items: string;
  @ApiProperty({ enum: Object.keys(RETURN_REASONS) }) @IsIn(Object.keys(RETURN_REASONS)) reason: ReturnReason;
  @ApiProperty({ enum: ['refund', 'exchange'] }) @IsIn(['refund', 'exchange']) resolution: 'refund' | 'exchange';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) note?: string;
  @ApiPropertyOptional({ type: [String], description: 'Photos uploaded first via /attachments' }) @IsOptional() @IsArray() @ArrayMaxSize(5) @IsString({ each: true }) attachmentIds?: string[];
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

  /** Upload a photo or PDF (multipart field "file"); send its id with the next message. */
  @Post('attachments')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: VISITOR_FILE_MAX + 1 } }))
  async upload(
    @Param('key') key: string,
    @UploadedFile() file: { originalname: string; mimetype: string; buffer: Buffer } | undefined,
    @Req() req: Request,
    @Headers('x-visitor-token') token?: string,
    @Headers('origin') origin?: string,
  ) {
    const v = await this.widget.visitor(key, origin, token);
    if (!file) throw invalid('No file uploaded (multipart field "file")');
    return this.widget.upload(v, clientIp(req), { filename: file.originalname, contentType: file.mimetype, content: file.buffer });
  }

  /** Download a file of the visitor's own chat. Token in the query so <img> and links work. */
  @Get('attachments/:id')
  async download(@Param('key') key: string, @Param('id') id: string, @Query() q: StreamQuery, @Req() req: Request, @Res() res: Response) {
    const v = await this.widget.visitor(key, req.headers.origin, q.token);
    const f = await this.widget.attachmentForVisitor(v, id);
    const image = /^image\/(png|jpeg|gif|webp)$/.test(f.contentType);
    res.setHeader('Content-Type', image ? f.contentType : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${image ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(f.content);
  }

  /** Rate the latest (resolved) chat, when the store asks for ratings. */
  @Post('rate')
  @HttpCode(200)
  async rate(@Param('key') key: string, @Body() dto: RateDto, @Req() req: Request, @Headers('x-visitor-token') token?: string, @Headers('origin') origin?: string) {
    return this.widget.rate(await this.widget.visitor(key, origin, token), clientIp(req), dto);
  }

  /** "Return or exchange" form: becomes a tagged message; the order check goes to agents only. */
  @Post('return-request')
  @HttpCode(201)
  async returnRequest(@Param('key') key: string, @Body() dto: ReturnRequestDto, @Req() req: Request, @Headers('x-visitor-token') token?: string, @Headers('origin') origin?: string) {
    if (!dto.items.trim() || !dto.orderNumber.replace(/^#/, '').trim()) throw invalid('Order number and items are required');
    return this.widget.returnRequest(await this.widget.visitor(key, origin, token), clientIp(req), dto);
  }

  @Post('identify')
  @HttpCode(200)
  async identify(@Param('key') key: string, @Body() dto: IdentifyDto, @Req() req: Request, @Headers('x-visitor-token') token?: string, @Headers('origin') origin?: string) {
    return this.widget.identify(await this.widget.visitor(key, origin, token), clientIp(req), dto);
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
    const unsubscribe = this.bus.subscribeLive((e) => {
      if (e.type === 'conversation.created' && e.storeId === v.channel.store_id) {
        // A conversation this visitor just opened.
        void this.widget.visitorConversationIds(v).then((ids) => ids.forEach((id) => own.add(id)));
        return;
      }
      if (e.type === 'conversation.status_changed' && own.has(e.conversationId)) {
        res.write(`event: status\ndata: ${JSON.stringify({ status: (e.data as { to?: string })?.to ?? null })}\n\n`);
        return;
      }
      // A message in a conversation this visitor just started (created right before its event arrives).
      const d = e.data as { customerId?: string; channelId?: string } | undefined;
      if (e.type === 'message.created' && d?.customerId === v.customerId && d.channelId === v.channel.id) own.add(e.conversationId);
      if (e.type !== 'message.created' || !e.public || !own.has(e.conversationId) || !e.messageId) return;
      void this.conversations
        .message(e.messageId)
        .then(async (m) => {
          res.write(`event: message\ndata: ${JSON.stringify(this.widget.publicMessage(m))}\n\n`);
        })
        .catch(() => {});
    });
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    metrics.sseConnections.add({ kind: 'widget' }, 1);
    const offShutdown = this.bus.onShutdown(() => res.end());
    res.on('close', () => {
      metrics.sseConnections.add({ kind: 'widget' }, -1);
      clearInterval(ping);
      unsubscribe();
      offShutdown();
    });
  }
}
