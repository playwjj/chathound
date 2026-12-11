import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../auth/decorators.js';
import { HealthService } from './health.service.js';

/** Problems that need an administrator (failing email, store connections, AI, budget, jobs). */
@ApiTags('system')
@Controller('system/health')
@RequirePermissions('stores.manage')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  issues() {
    return this.health.issues();
  }

  @Get('summary')
  summary() {
    return this.health.summary();
  }
}
