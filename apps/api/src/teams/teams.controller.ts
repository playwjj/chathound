import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { TeamsService } from './teams.service.js';

class TeamDto {
  @ApiProperty() @IsString() @MaxLength(80) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) description?: string;
  @ApiPropertyOptional({ description: 'Auto-assign new team conversations to its online members (round robin)' }) @IsOptional() @IsBoolean() autoAssign?: boolean;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(200) @IsString({ each: true }) memberIds?: string[];
}

class UpdateTeamDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) description?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() autoAssign?: boolean;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(200) @IsString({ each: true }) memberIds?: string[];
}

@ApiTags('teams')
@Controller('teams')
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  /** Everyone who works the inbox sees the teams (to assign and filter). */
  @Get()
  @RequirePermissions('inbox.read')
  list() {
    return this.teams.list();
  }

  @Post()
  @RequirePermissions('users.manage')
  create(@CurrentActor() actor: Actor, @Body() dto: TeamDto) {
    return this.teams.create(actor, dto);
  }

  @Patch(':id')
  @RequirePermissions('users.manage')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateTeamDto) {
    return this.teams.update(actor, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('users.manage')
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.teams.remove(actor, id);
  }
}
