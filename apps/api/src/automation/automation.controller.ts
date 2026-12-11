import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsObject, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { AutomationService, type RuleActions, type RuleConditions } from './automation.service.js';

class RuleDto {
  @ApiProperty() @IsString() storeId: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) name: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() position?: number;
  @ApiProperty({ description: 'intents, keywords, channelKinds, newConversation, orderFulfillment, outsideHours' }) @IsObject() conditions: RuleConditions;
  @ApiProperty({ description: 'addTags, assignTo, priority, status, reply, disableAi, needsHuman, stop' }) @IsObject() actions: RuleActions;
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
  constructor(private readonly automation: AutomationService) {}

  @Get()
  list(@Query() q: RulesQuery) {
    return this.automation.list(q.storeId);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: RuleDto) {
    return this.automation.create(actor, dto);
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateRuleDto) {
    return this.automation.update(actor, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.automation.remove(actor, id);
  }
}
