import { Injectable } from '@nestjs/common';

/** Ready = migrated and bootstrapped, and not shutting down (for /readyz and load balancers). */
@Injectable()
export class Readiness {
  ready = false;
  draining = false;
}
