import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { AccessService } from '../auth/access.service.js';
import { RequirePermissions } from '../auth/decorators.js';
import { CommerceService } from './commerce.service.js';
import { SHIPMENT_PROVIDERS, ShipmentService, type ShipmentProvider } from './shipments.js';

class ShipmentSettingsDto {
  @ApiProperty({ enum: [...SHIPMENT_PROVIDERS], nullable: true, description: 'null turns shipment status off' })
  @ValidateIf((_o, v) => v !== null)
  @IsIn([...SHIPMENT_PROVIDERS])
  provider!: ShipmentProvider | null;
  @ApiPropertyOptional({ description: 'The store’s own API key; omit or echo the masked value to keep it' }) @IsOptional() @IsString() @MaxLength(200) apiKey?: string | null;
}
class TestDto {
  @ApiProperty() @IsString() @MaxLength(64) number!: string;
}

@ApiTags('commerce')
@Controller()
export class ShipmentsController {
  constructor(
    private readonly shipments: ShipmentService,
    private readonly commerce: CommerceService,
    private readonly access: AccessService,
  ) {}

  @Get('stores/:id/shipment-tracking')
  @RequirePermissions('stores.manage')
  settings(@CurrentActor() actor: Actor, @Param('id') id: string) {
    this.access.assertStore(actor, id);
    return this.shipments.settings(id);
  }

  @Put('stores/:id/shipment-tracking')
  @RequirePermissions('stores.manage')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: ShipmentSettingsDto) {
    this.access.assertStore(actor, id);
    return this.shipments.updateSettings(actor, id, dto);
  }

  /** Look up one number now (no cache): checks the key works. */
  @Post('stores/:id/shipment-tracking/test')
  @HttpCode(200)
  @RequirePermissions('stores.manage')
  test(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: TestDto) {
    this.access.assertStore(actor, id);
    return this.shipments.status(id, dto.number, null, { fresh: true });
  }

  /** Shipment status for the tracking numbers of a customer's recent orders (sidebar). */
  @Get('customers/:id/shipments')
  @RequirePermissions('customers.read')
  async forCustomer(@CurrentActor() actor: Actor, @Param('id') id: string) {
    const storeId = await this.access.customer(actor, id);
    const orders = await this.commerce.ordersForCustomer(id, 5);
    const numbers = orders.flatMap((o) => o.tracking.filter((t) => t.number).map((t) => ({ number: t.number!, carrier: t.carrier }))).slice(0, 6);
    const out: Record<string, unknown> = {};
    for (const n of numbers) out[n.number] = await this.shipments.status(storeId, n.number, n.carrier);
    return out;
  }
}
