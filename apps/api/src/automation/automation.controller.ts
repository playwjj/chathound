import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsObject, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { AutomationService, type RuleActions, type RuleConditions } from './automation.service.js';
import { AccessService } from '../auth/access.service.js';

class RuleDto {
  @ApiProperty() @IsString() storeId: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) name: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() position?: number;
  @ApiProperty({ description: 'intents, keywords, channelKinds, newConversation, orderFulfillment, orderTotalMin, outsideHours, attributes ([{ target, key, op, value }])' }) @IsObject() conditions: RuleConditions;
  @ApiProperty({ description: 'addTags, assignTo, assignTeam, priority, status, reply, disableAi, needsHuman, setAttributes ({ key: value }), stop' }) @IsObject() actions: RuleActions;
}
class UpdateRuleDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() position?: number;
  @ApiPropertyOptional() @IsOptional() @IsObject() conditions?: RuleConditions;
  @ApiPropertyOptional() @IsOptional() @IsObject() actions?: RuleActions;
}
class RulesQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
}

@ApiTags('automation')
@Controller('automation-rules')
@RequirePermissions('automation.manage')
export class AutomationController {
  constructor(
    private readonly automation: AutomationService,
    private readonly access: AccessService,
  ) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() q: RulesQuery) {
    const s = this.access.scope(actor, q.storeId);
    return this.automation.list(s.storeId, s.storeIds);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: RuleDto) {
    this.access.assertStore(actor, dto.storeId);
    return this.automation.create(actor, dto);
  }

  @Patch(':id')
  async update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateRuleDto) {
    await this.access.rule(actor, id);
    return this.automation.update(actor, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.rule(actor, id);
    await this.automation.remove(actor, id);
  }
}
