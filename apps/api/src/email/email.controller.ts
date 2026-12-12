import { Body, Controller, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public, RequirePermissions } from '../auth/decorators.js';
import { invalid } from '../common/errors.js';
import { EmailService } from './email.service.js';
import { AccessService } from '../auth/access.service.js';
import { CurrentActor, type Actor } from '../auth/actor.js';

class DeliverabilityDto {
  @ApiProperty({ description: 'Sending domain, or the full support address' }) @IsString() domain!: string;
  @ApiPropertyOptional({ description: 'DKIM selector from your mail provider, e.g. google' }) @IsOptional() @IsString() selector?: string;
}

class TestEmailDto {
  @ApiProperty({ description: 'Where the test message goes' }) @IsString() to!: string;
}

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

  /** SPF / DKIM / DMARC DNS check for the sending domain. */
  @Post('email/deliverability-check')
  @HttpCode(200)
  @RequirePermissions('stores.manage')
  async deliverability(@Body() dto: DeliverabilityDto) {
    return this.email.deliverability(dto.domain, dto.selector);
  }

  /** Send one test message through this channel's SMTP settings. */
  @Post('channels/:id/test-email')
  @HttpCode(200)
  @RequirePermissions('stores.manage')
  async testEmail(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: TestEmailDto) {
    await this.access.channel(actor, id);
    return this.email.sendTestEmail(id, dto.to);
  }
}
