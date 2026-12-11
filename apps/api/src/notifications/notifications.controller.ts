import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { ApiError } from '../common/errors.js';
import { PageQuery } from '../common/pagination.js';
import { InboxNotificationsService } from './inbox-notifications.service.js';

class ListQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() unread?: boolean;
}
class ReadAllDto {
  @ApiPropertyOptional({ description: 'Only this conversation' }) @IsOptional() @IsString() conversationId?: string;
}

function me(actor: Actor): string {
  if (actor.kind !== 'user' || !actor.userId) throw new ApiError(403, 'forbidden', 'Notifications belong to agents, not API tokens');
  return actor.userId;
}

/** The current agent's notifications (the bell). */
@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: InboxNotificationsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() q: ListQuery) {
    return this.notifications.list(me(actor), q);
  }

  @Get('unread-count')
  async unread(@CurrentActor() actor: Actor) {
    return { unread: await this.notifications.unreadCount(me(actor)) };
  }

  @Post('read-all')
  @HttpCode(200)
  readAll(@CurrentActor() actor: Actor, @Body() dto: ReadAllDto) {
    return this.notifications.markAllRead(me(actor), dto.conversationId);
  }

  @Post(':id/read')
  @HttpCode(200)
  read(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.notifications.markRead(me(actor), id);
  }
}
