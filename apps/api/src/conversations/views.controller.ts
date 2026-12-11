import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { ViewsService } from './views.service.js';

class ViewDto {
  @ApiProperty() @IsString() @MaxLength(80) name: string;
  @ApiProperty({ description: 'status, storeId, channelId, assignee, teamId, tag, priority, intent, aiTier, needsHuman, slaOverdue, q' }) @IsObject() filters: Record<string, unknown>;
  @ApiPropertyOptional({ description: 'Visible to every agent (needs users.manage)' }) @IsOptional() @IsBoolean() shared?: boolean;
}
class UpdateViewDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsObject() filters?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() shared?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() position?: number;
}

@ApiTags('conversations')
@Controller('views')
@RequirePermissions('inbox.read')
export class ViewsController {
  constructor(private readonly views: ViewsService) {}

  @Get()
  list(@CurrentActor() actor: Actor) {
    return this.views.list(actor);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: ViewDto) {
    return this.views.create(actor, dto);
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateViewDto) {
    return this.views.update(actor, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.views.remove(actor, id);
  }
}
