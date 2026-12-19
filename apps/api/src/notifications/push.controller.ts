import { Body, Controller, Delete, Get, Headers, HttpCode, Post } from '@nestjs/common';
import { ApiProperty, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsString, MaxLength, ValidateNested } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { invalid } from '../common/errors.js';
import { PushService } from './push.service.js';

class PushKeys {
  @ApiProperty() @IsString() @MaxLength(200) p256dh!: string;
  @ApiProperty() @IsString() @MaxLength(100) auth!: string;
}
class SubscribeDto {
  @ApiProperty() @IsString() @MaxLength(1000) endpoint!: string;
  @ApiProperty({ type: PushKeys }) @ValidateNested() @Type(() => PushKeys) keys!: PushKeys;
}
class UnsubscribeDto {
  @ApiProperty() @IsString() @MaxLength(1000) endpoint!: string;
}

/** Browser push for the signed-in agent's devices. */
@ApiTags('notifications')
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  private uid(actor: Actor) {
    if (!actor.userId) throw invalid('Push is for signed-in agents');
    return actor.userId;
  }

  /** The VAPID public key browsers subscribe with, and how many devices of mine are subscribed. */
  @Get()
  async info(@CurrentActor() actor: Actor) {
    return { publicKey: (await this.push.vapid()).publicKey, devices: await this.push.count(this.uid(actor)) };
  }

  @Post('subscriptions')
  subscribe(@CurrentActor() actor: Actor, @Body() dto: SubscribeDto, @Headers('user-agent') ua?: string) {
    return this.push.subscribe(this.uid(actor), dto, ua);
  }

  @Delete('subscriptions')
  @HttpCode(200)
  unsubscribe(@CurrentActor() actor: Actor, @Body() dto: UnsubscribeDto) {
    return this.push.unsubscribe(this.uid(actor), dto.endpoint);
  }
}
