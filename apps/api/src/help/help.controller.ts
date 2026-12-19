import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsDate, IsOptional, IsString, MaxLength } from 'class-validator';
import { AccessService } from '../auth/access.service.js';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { HelpCenterService } from './help.service.js';

class StoreRef {
  @ApiProperty() @IsString() storeId: string;
}
class HelpSettingsDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
  @ApiPropertyOptional({ description: 'Address: /help/<slug>' }) @IsOptional() @IsString() @MaxLength(64) slug?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) title?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) intro?: string;
  @ApiPropertyOptional({ example: '#4f46e5' }) @IsOptional() @IsString() @MaxLength(7) color?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) contactUrl?: string;
}
class RangeQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() to?: Date;
}

@ApiTags('help center')
@Controller('help-center')
export class HelpCenterController {
  constructor(
    private readonly help: HelpCenterService,
    private readonly access: AccessService,
  ) {}

  @Get()
  @RequirePermissions('kb.read')
  get(@CurrentActor() actor: Actor, @Query() q: StoreRef) {
    this.access.assertStore(actor, q.storeId);
    return this.help.settings(q.storeId);
  }

  @Put()
  @RequirePermissions('stores.manage')
  update(@CurrentActor() actor: Actor, @Query() q: StoreRef, @Body() dto: HelpSettingsDto) {
    this.access.assertStore(actor, q.storeId);
    return this.help.updateSettings(actor, q.storeId, dto);
  }

  /** Views, votes, searches and chats avoided (visitor found the answer in the widget). */
  @Get('report')
  @RequirePermissions('reports.read')
  report(@CurrentActor() actor: Actor, @Query() q: RangeQuery) {
    const scope = this.access.scope(actor, q.storeId);
    const to = q.to ?? new Date();
    const from = q.from ?? new Date(to.getTime() - 30 * 86400_000);
    return this.help.report(scope.storeIds ?? null, scope.storeId, from, to);
  }
}
