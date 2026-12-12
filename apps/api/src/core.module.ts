import { EventRelay } from './events/event-relay.js';
import { Readiness } from './common/readiness.js';
import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { APP_CONFIG, loadConfig, type AppConfig } from './config.js';
import { createDatabase, DATABASE, type Database } from './db/database.js';
import { SecretBox } from './common/secrets.js';
import { AuditService } from './audit/audit.service.js';
import { EventBus } from './events/event-bus.js';
import { RateLimiter } from './common/rate-limiter.js';
import { FileStore } from './common/files.js';

@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    { provide: DATABASE, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => createDatabase(cfg.db) },
    { provide: SecretBox, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => new SecretBox(cfg.secretKey) },
    AuditService,
    EventBus,
    EventRelay,
    Readiness,
    RateLimiter,
    FileStore,
  ],
  exports: [APP_CONFIG, DATABASE, SecretBox, AuditService, EventBus, EventRelay, Readiness, RateLimiter, FileStore],
})
export class CoreModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async onApplicationShutdown() {
    await this.db.destroy();
  }
}
