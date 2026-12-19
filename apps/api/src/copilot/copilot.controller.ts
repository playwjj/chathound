import { Controller, Get, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { AccessService } from '../auth/access.service.js';
import { RequirePermissions } from '../auth/decorators.js';
import { CopilotService } from './copilot.service.js';

@ApiTags('conversations')
@Controller('conversations')
export class CopilotController {
  constructor(
    private readonly copilot: CopilotService,
    private readonly access: AccessService,
  ) {}

  /** Next-step suggestions for the agent: order alerts, hints, canned responses, articles. Read-only. */
  @Get(':id/copilot')
  @RequirePermissions('inbox.read')
  async suggest(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.conversation(actor, id);
    return this.copilot.suggest(id);
  }
}
