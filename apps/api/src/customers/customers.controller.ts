import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PrivacyService } from './privacy.service.js';
import { AccessService } from '../auth/access.service.js';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsArray, IsOptional, IsString, MaxLength } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { PageQuery } from '../common/pagination.js';
import { CustomersService } from './customers.service.js';

class CustomersQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) q?: string;
}
class UpdateCustomerDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(255) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(16) language?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsString({ each: true }) tags?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(10_000) note?: string;
}
class EraseDto {
  @ApiProperty({ description: "The customer's email, or DELETE when there is none" }) @IsString() @MaxLength(255) confirm: string;
}
class MergeCustomerDto {
  @ApiProperty({ description: 'Customer merged into this one (and deleted)' }) @IsString() sourceId: string;
}

@ApiTags('customers')
@Controller('customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly privacy: PrivacyService,
    private readonly access: AccessService,
  ) {}

  @Get()
  @RequirePermissions('customers.read')
  list(@CurrentActor() actor: Actor, @Query() q: CustomersQuery) {
    return this.customers.list({ ...q, ...this.access.scope(actor, q.storeId) });
  }

  /** Profile, identities, orders (with tracking) and conversation history. */
  @Get(':id')
  @RequirePermissions('customers.read')
  async get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.customer(actor, id);
    return this.customers.detail(id);
  }

  @Patch(':id')
  @RequirePermissions('customers.write')
  async update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateCustomerDto) {
    await this.access.customer(actor, id);
    return this.customers.update(actor, id, dto);
  }

  /** Everything held about the customer, as a JSON download (data access requests). */
  @Get(':id/export')
  @RequirePermissions('customers.write')
  async export(@CurrentActor() actor: Actor, @Param('id') id: string, @Res() res: Response) {
    await this.access.customer(actor, id);
    const data = await this.privacy.export(actor, id);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="customer-${id}.json"`);
    res.send(JSON.stringify(data, null, 2));
  }

  /** Erase the customer and everything about them (right to erasure). Irreversible. */
  @Post(':id/erase')
  @HttpCode(200)
  @RequirePermissions('customers.write')
  async erase(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: EraseDto) {
    await this.access.customer(actor, id);
    return this.privacy.erase(actor, id, dto.confirm);
  }

  @Post(':id/merge')
  @RequirePermissions('customers.write')
  async merge(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: MergeCustomerDto) {
    await this.access.customer(actor, id);
    await this.access.customer(actor, dto.sourceId);
    return this.customers.merge(actor, id, dto.sourceId);
  }
}
