import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { Public, RequirePermissions } from '../auth/decorators.js';
import { ApiError } from '../common/errors.js';
import { PLATFORMS } from './connectors.js';
import { CommerceService } from './commerce.service.js';
import { QuotationsService } from './quotations.service.js';
import { AccessService } from '../auth/access.service.js';

class ConnectionDto {
  @ApiProperty({ enum: PLATFORMS }) @IsIn(PLATFORMS) platform: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) name?: string;
  @ApiProperty({ description: 'Shopify: your-store.myshopify.com; others: https://shop.example.com' }) @IsString() @MaxLength(500) baseUrl: string;
  @ApiProperty({
    description:
      'Shopify: accessToken + webhookSecret (app API secret), or clientId + clientSecret (app client credentials; access tokens are fetched and renewed automatically) + webhookSecret. WooCommerce: consumerKey, consumerSecret. CatalogHound, QuoteHound: apiToken',
  })
  @IsObject()
  credentials: Record<string, string>;
}
class UpdateConnectionDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsObject() credentials?: Record<string, string>;
  @ApiPropertyOptional({ enum: ['active', 'paused'] }) @IsOptional() @IsIn(['active', 'paused']) status?: 'active' | 'paused';
}
class ListQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
}
class SyncQuery {
  @ApiPropertyOptional() @IsOptional() @IsIn(['true', 'false']) full?: string;
}

@ApiTags('commerce')
@Controller()
export class CommerceController {
  constructor(
    private readonly commerce: CommerceService,
    private readonly quotations: QuotationsService,
    private readonly access: AccessService,
  ) {}

  @Get('commerce-connections')
  @RequirePermissions('stores.manage')
  list(@CurrentActor() actor: Actor, @Query() q: ListQuery) {
    const s = this.access.scope(actor, q.storeId);
    return this.commerce.list(s.storeId, s.storeIds);
  }

  @Post('stores/:storeId/commerce-connections')
  @RequirePermissions('stores.manage')
  create(@CurrentActor() actor: Actor, @Param('storeId') storeId: string, @Body() dto: ConnectionDto) {
    this.access.assertStore(actor, storeId);
    return this.commerce.create(actor, storeId, dto);
  }

  @Patch('commerce-connections/:id')
  @RequirePermissions('stores.manage')
  async update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateConnectionDto) {
    await this.access.connection(actor, id);
    return this.commerce.update(actor, id, dto);
  }

  @Delete('commerce-connections/:id')
  @HttpCode(204)
  @RequirePermissions('stores.manage')
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.connection(actor, id);
    await this.commerce.remove(actor, id);
  }

  @Post('commerce-connections/:id/sync')
  @HttpCode(202)
  @RequirePermissions('stores.manage')
  async sync(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() q: SyncQuery) {
    await this.access.connection(actor, id);
    return this.commerce.triggerSync(id, q.full === 'true');
  }

  @Post('commerce-connections/:id/register-webhooks')
  @HttpCode(200)
  @RequirePermissions('stores.manage')
  async registerWebhooks(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.connection(actor, id);
    return this.commerce.registerWebhooks(id);
  }

  /** Refresh a customer's orders from the store now (sidebar "refresh"). */
  @Post('customers/:id/refresh-orders')
  @HttpCode(200)
  @RequirePermissions('customers.read')
  async refreshCustomer(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.customer(actor, id);
    await this.commerce.refreshCustomerOrders(id);
    return this.commerce.ordersForCustomer(id, 50);
  }

  /** The customer's latest quotations, read live from QuoteHound. Empty without a verified email. */
  @Get('customers/:id/quotations')
  @RequirePermissions('customers.read')
  async customerQuotations(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.customer(actor, id);
    return this.quotations.forCustomer(id);
  }

  /** Store webhooks (signed by the platform). */
  @Public()
  @Post('inbound/commerce/:key')
  @HttpCode(200)
  async webhook(@Param('key') key: string, @Req() req: Request & { rawBody?: Buffer }, @Headers() headers: Record<string, string>) {
    const r = await this.commerce.webhook(key, req.rawBody, headers, req.body);
    if (!r.ok) throw new ApiError(401, 'unauthorized', 'Unknown webhook or bad signature');
    return r;
  }
}
