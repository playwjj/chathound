import { Controller, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public, RequirePermissions } from '../auth/decorators.js';
import { invalid } from '../common/errors.js';
import { EmailService } from './email.service.js';
import { AccessService } from '../auth/access.service.js';
import { CurrentActor, type Actor } from '../auth/actor.js';

/**
 * Inbound email: a forwarder (Cloudflare Email Worker, Mailgun/SendGrid
 * route, a procmail script...) POSTs each raw message (Content-Type:
 * message/rfc822) with the channel's inbound secret as Bearer token.
 */
@ApiTags('email')
@Controller()
export class EmailController {
  constructor(
    private readonly email: EmailService,
    private readonly access: AccessService,
  ) {}

  @Public()
  @Post('inbound/email/:publicKey')
  @HttpCode(202)
  async inbound(@Param('publicKey') publicKey: string, @Headers('authorization') auth: string | undefined, @Req() req: Request) {
    const channel = await this.email.channelForInbound(publicKey, auth);
    const body = req.body as unknown;
    let raw: Buffer | null = null;
    if (Buffer.isBuffer(body)) raw = body;
    else if (body && typeof body === 'object' && typeof (body as { raw?: unknown }).raw === 'string') raw = Buffer.from((body as { raw: string }).raw);
    if (!raw?.length) throw invalid('Send the raw message as message/rfc822, or JSON { "raw": "..." }');
    return this.email.ingestRaw(channel, raw);
  }

  /** Fetch IMAP mail now (otherwise every 2 minutes). */
  @Post('channels/:id/poll-imap')
  @HttpCode(200)
  @RequirePermissions('stores.manage')
  async pollImap(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.channel(actor, id);
    return this.email.pollImap(id);
  }

  @Post('channels/:id/test-smtp')
  @HttpCode(200)
  @RequirePermissions('stores.manage')
  async testSmtp(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.channel(actor, id);
    return this.email.testSmtp(id);
  }
}
