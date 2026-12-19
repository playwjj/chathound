import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsObject, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import type { AutoReplySettings, BusinessHours } from './business-hours.js';
import { StoresService, type ChannelKind } from './stores.service.js';
import { AccessService } from '../auth/access.service.js';
import { ApiError } from '../common/errors.js';

class StoreDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) name: string;
  @ApiPropertyOptional({ example: 'Asia/Shanghai' }) @IsOptional() @IsString() timezone?: string;
  @ApiPropertyOptional({ example: 'en' }) @IsOptional() @IsString() @MaxLength(16) defaultLanguage?: string;
}
class UpdateStoreDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() timezone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(16) defaultLanguage?: string;
  @ApiPropertyOptional() @IsOptional() @IsObject() businessHours?: BusinessHours;
  @ApiPropertyOptional() @IsOptional() @IsObject() autoReply?: AutoReplySettings;
}
class ChannelDto {
  @ApiProperty({ enum: ['email', 'widget'] }) @IsIn(['email', 'widget']) kind: ChannelKind;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) name: string;
  @ApiPropertyOptional() @IsOptional() @IsObject() settings?: Record<string, unknown>;
  @ApiPropertyOptional({ description: 'Encrypted at rest, shown masked. Email: smtpPassword' }) @IsOptional() @IsObject() secrets?: Record<string, string>;
}
class UpdateChannelDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsObject() settings?: Record<string, unknown>;
  @ApiPropertyOptional({ description: 'null or empty removes a secret' }) @IsOptional() @IsObject() secrets?: Record<string, string | null>;
}
class ChannelsQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
}

@ApiTags('stores')
@Controller('stores')
export class StoresController {
  constructor(
    private readonly stores: StoresService,
    private readonly access: AccessService,
  ) {}

  /** Any signed-in user can see the stores (inbox filter). */
  @Get()
  list(@CurrentActor() actor: Actor) {
    return this.stores.list(actor.storeIds);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    this.access.assertStore(actor, id);
    return this.stores.get(id);
  }

  @Post()
  @RequirePermissions('stores.manage')
  create(@CurrentActor() actor: Actor, @Body() dto: StoreDto) {
    // A new store would be invisible to someone limited to existing stores.
    if (actor.storeIds) throw new ApiError(403, 'forbidden', 'Only administrators with access to all stores can create stores');
    return this.stores.create(actor, dto);
  }

  @Patch(':id')
  @RequirePermissions('stores.manage')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateStoreDto) {
    this.access.assertStore(actor, id);
    return this.stores.update(actor, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('stores.manage')
  async archive(@CurrentActor() actor: Actor, @Param('id') id: string) {
    this.access.assertStore(actor, id);
    await this.stores.archive(actor, id);
  }

  @Post(':id/channels')
  @RequirePermissions('stores.manage')
  createChannel(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: ChannelDto) {
    this.access.assertStore(actor, id);
    return this.stores.createChannel(actor, id, dto);
  }
}

@ApiTags('stores')
@Controller('channels')
export class ChannelsController {
  constructor(
    private readonly stores: StoresService,
    private readonly access: AccessService,
  ) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() q: ChannelsQuery) {
    const s = this.access.scope(actor, q.storeId);
    return this.stores.listChannels(s.storeId, s.storeIds);
  }

  @Get(':id')
  async get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.channel(actor, id);
    return this.stores.channelView(await this.stores.channelRow(id));
  }

  @Patch(':id')
  @RequirePermissions('stores.manage')
  async update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateChannelDto) {
    await this.access.channel(actor, id);
    return this.stores.updateChannel(actor, id, dto);
  }

  /** Returns a new inbound secret once; the old one stops working. */
  /** Widget: (re)generate the secret the store page signs visitor identities with. Returned once. */
  @Post(':id/rotate-identity-secret')
  @HttpCode(200)
  @RequirePermissions('stores.manage')
  async rotateIdentity(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.channel(actor, id);
    return this.stores.rotateIdentitySecret(actor, id);
  }

  @Post(':id/rotate-inbound-secret')
  @HttpCode(200)
  @RequirePermissions('stores.manage')
  async rotate(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.channel(actor, id);
    return this.stores.rotateInboundSecret(actor, id);
  }
}
