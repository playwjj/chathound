import { Controller, Get } from '@nestjs/common';

@Controller()
export class HealthController {
  @Get('healthz')
  healthz() {
    return { status: 'ok' };
  }

  @Get('health')
  health() {
    return { status: 'ok', service: 'chathound-api' };
  }
}
