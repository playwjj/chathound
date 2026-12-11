import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { WEBHOOK_EVENTS, WebhooksService } from './webhooks.service.js';

class WebhookDto {
  @ApiProperty() @IsString() @MaxLength(1000) url: string;
  @ApiProperty({ type: [String], enum: WEBHOOK_EVENTS }) @IsArray() @IsString({ each: true }) events: string[];
}
class UpdateWebhookDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) url?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsString({ each: true }) events?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

/**
 * Outbound webhooks. Each delivery is a JSON POST signed with
 * X-ChatHound-Signature: sha256=HMAC(secret, "<X-ChatHound-Timestamp>.<body>"),
 * retried with backoff on network errors, 408/429 and 5xx.
 */
@ApiTags('webhooks')
@Controller('webhooks')
@RequirePermissions('webhooks.manage')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get('events')
  events() {
    return WEBHOOK_EVENTS;
  }

  @Get()
  list() {
    return this.webhooks.list();
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: WebhookDto) {
    return this.webhooks.create(actor, dto);
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateWebhookDto) {
    return this.webhooks.update(actor, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.webhooks.remove(actor, id);
  }

  @Post(':id/test')
  @HttpCode(200)
  test(@Param('id') id: string) {
    return this.webhooks.test(id);
  }
}
