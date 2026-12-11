import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../auth/decorators.js';
import { HealthService } from './health.service.js';
import { AccessService } from '../auth/access.service.js';
import { CurrentActor, type Actor } from '../auth/actor.js';

/** Problems that need an administrator (failing email, store connections, AI, budget, jobs). */
@ApiTags('system')
@Controller('system/health')
@RequirePermissions('stores.manage')
export class HealthController {
  constructor(
    private readonly health: HealthService,
    private readonly access: AccessService,
  ) {}

  /** Problems of the stores this actor works on (store-less ones, like background jobs, for everyone). */
  private async mine(actor: Actor) {
    return (await this.health.issues()).filter((i) => !i.storeId || this.access.can(actor, i.storeId));
  }

  @Get()
  issues(@CurrentActor() actor: Actor) {
    return this.mine(actor);
  }

  @Get('summary')
  async summary(@CurrentActor() actor: Actor) {
    const issues = await this.mine(actor);
    return { errors: issues.filter((i) => i.severity === 'error').length, warnings: issues.filter((i) => i.severity === 'warning').length };
  }
}
