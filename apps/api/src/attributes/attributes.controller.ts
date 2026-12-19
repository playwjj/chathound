import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';
import { AccessService } from '../auth/access.service.js';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { ATTRIBUTE_TARGETS, ATTRIBUTE_TYPES, AttributesService, type AttributeTarget, type AttributeType } from './attributes.service.js';

class ListQuery {
  @ApiPropertyOptional({ enum: ATTRIBUTE_TARGETS }) @IsOptional() @IsIn(ATTRIBUTE_TARGETS) appliesTo?: AttributeTarget;
}
class CreateDto {
  @ApiProperty({ enum: ATTRIBUTE_TARGETS }) @IsIn(ATTRIBUTE_TARGETS) appliesTo: AttributeTarget;
  @ApiProperty({ example: 'vip_since', description: 'Used in the API; lowercase, digits, underscores' }) @IsString() @MaxLength(64) key: string;
  @ApiProperty({ example: 'VIP since' }) @IsString() @MinLength(1) @MaxLength(120) label: string;
  @ApiProperty({ enum: ATTRIBUTE_TYPES }) @IsIn(ATTRIBUTE_TYPES) type: AttributeType;
  @ApiPropertyOptional({ type: [String], description: 'Choices, for type list' }) @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) options?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) description?: string;
  @ApiPropertyOptional({ description: 'Customer attributes only: visitors may fill it in (pre-chat form, widget identify)' }) @IsOptional() @IsBoolean() visitorEditable?: boolean;
}
class UpdateDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(1) @MaxLength(120) label?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) options?: string[];
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) position?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() visitorEditable?: boolean;
}
class ValuesDto {
  @ApiProperty({ description: 'Attribute key → value; null clears a value. Other attributes keep their values.', example: { plan: 'gold', vip_since: '2025-03-01' } })
  @IsObject()
  values: Record<string, unknown>;
}

@ApiTags('custom attributes')
@Controller('attributes')
export class AttributesController {
  constructor(private readonly attributes: AttributesService) {}

  @Get()
  @RequirePermissions('inbox.read')
  list(@Query() q: ListQuery) {
    return this.attributes.list(q.appliesTo);
  }

  @Post()
  @RequirePermissions('stores.manage')
  create(@CurrentActor() actor: Actor, @Body() dto: CreateDto) {
    return this.attributes.create(actor, dto);
  }

  @Patch(':id')
  @RequirePermissions('stores.manage')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateDto) {
    return this.attributes.update(actor, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('stores.manage')
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.attributes.remove(actor, id);
  }
}

/** Set custom attribute values on a customer or a conversation. */
@ApiTags('custom attributes')
@Controller()
export class AttributeValuesController {
  constructor(
    private readonly attributes: AttributesService,
    private readonly access: AccessService,
  ) {}

  @Put('customers/:id/attributes')
  @RequirePermissions('customers.write')
  async customer(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: ValuesDto) {
    await this.access.customer(actor, id);
    return { customAttributes: await this.attributes.setCustomer(actor, id, dto.values) };
  }

  @Put('conversations/:id/attributes')
  @RequirePermissions('inbox.reply')
  async conversation(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: ValuesDto) {
    await this.access.conversation(actor, id);
    return { customAttributes: await this.attributes.setConversation(actor, id, dto.values) };
  }
}
