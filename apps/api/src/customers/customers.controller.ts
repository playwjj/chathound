import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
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
class MergeCustomerDto {
  @ApiProperty({ description: 'Customer merged into this one (and deleted)' }) @IsString() sourceId: string;
}

@ApiTags('customers')
@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  @RequirePermissions('customers.read')
  list(@Query() q: CustomersQuery) {
    return this.customers.list(q);
  }

  /** Profile, identities, orders (with tracking) and conversation history. */
  @Get(':id')
  @RequirePermissions('customers.read')
  get(@Param('id') id: string) {
    return this.customers.detail(id);
  }

  @Patch(':id')
  @RequirePermissions('customers.write')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateCustomerDto) {
    return this.customers.update(actor, id, dto);
  }

  @Post(':id/merge')
  @RequirePermissions('customers.write')
  merge(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: MergeCustomerDto) {
    return this.customers.merge(actor, id, dto.sourceId);
  }
}
