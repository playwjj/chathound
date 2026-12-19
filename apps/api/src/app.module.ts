import { RetentionService } from './maintenance/retention.service.js';
import { BeforeApplicationShutdown, Controller, Get, Inject, Injectable, Logger, Module, OnApplicationBootstrap, Query, Param, Post, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { EventBus } from './events/event-bus.js';
import { EventRelay } from './events/event-relay.js';
import { Readiness } from './common/readiness.js';
import { APP_GUARD } from '@nestjs/core';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { sql } from 'kysely';
import { AccountsService } from './accounts/accounts.service.js';
import { AuditController, AuthController, RolesController, SystemSettingsController, TokensController, UsersController } from './accounts/accounts.controllers.js';
import { TwoFactorService } from './auth/two-factor.service.js';
import { SettingsService } from './settings/settings.service.js';
import { SYSTEM_ACTOR } from './auth/actor.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthService } from './auth/auth.service.js';
import { AccessService } from './auth/access.service.js';
import { TeamsService } from './teams/teams.service.js';
import { TeamsController } from './teams/teams.controller.js';
import { ViewsService } from './conversations/views.service.js';
import { ViewsController } from './conversations/views.controller.js';
import { InboxNotificationsService } from './notifications/inbox-notifications.service.js';
import { ParticipantsService } from './conversations/participants.service.js';
import { PushService } from './notifications/push.service.js';
import { PushController } from './notifications/push.controller.js';
import { NotificationsController } from './notifications/notifications.controller.js';
import { SearchController } from './search/search.controller.js';
import { OnboardingController } from './onboarding/onboarding.controller.js';
import { Public, RequirePermissions } from './auth/decorators.js';
import { hashPassword, validatePasswordStrength } from './auth/password.js';
import { DemoGuard } from './common/demo.guard.js';
import { ApiError, notFound } from './common/errors.js';
import { PageQuery } from './common/pagination.js';
import { APP_CONFIG, secretKeyWarning, type AppConfig } from './config.js';
import { CoreModule } from './core.module.js';
import { AttachmentsService } from './conversations/attachments.service.js';
import { AttachmentsController, ConversationsController, MacrosController } from './conversations/conversations.controller.js';
import { ConversationsService } from './conversations/conversations.service.js';
import { MacrosService } from './conversations/macros.service.js';
import { CustomersController } from './customers/customers.controller.js';
import { CustomersService } from './customers/customers.service.js';
import { PrivacyService } from './customers/privacy.service.js';
import { DATABASE, type Database } from './db/database.js';
import { migrateToLatest } from './db/migrate.js';
import { EventsController } from './events/events.controller.js';
import { JobsService } from './jobs/jobs.js';
import { ChannelsController, StoresController } from './stores/stores.controller.js';
import { StoresService } from './stores/stores.service.js';
import { PipelineService } from './automation/pipeline.service.js';
import { FEATURE_MODULES, FEATURE_PROVIDERS, FEATURE_CONTROLLERS } from './features.js';

/** On start: migrations, preset roles, first super admin, worker. */
@Injectable()
export class Bootstrap implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Bootstrap');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly accounts: AccountsService,
    private readonly jobs: JobsService,
    private readonly pipeline: PipelineService,
    private readonly relay: EventRelay,
    private readonly readiness: Readiness,
    private readonly bus: EventBus,
  ) {}

  /** The database may come up after us (compose, orchestrators): wait for it. */
  private async waitForDatabase() {
    const deadline = Date.now() + this.cfg.dbWaitSeconds * 1000;
    for (let attempt = 1; ; attempt++) {
      try {
        await sql`SELECT 1`.execute(this.db);
        return;
      } catch (e) {
        if (Date.now() >= deadline) throw e;
        if (attempt === 1 || attempt % 10 === 0) this.logger.warn(`Waiting for the database (${(e as Error).message})`);
        await new Promise((r) => setTimeout(r, Math.min(5000, 250 * attempt)));
      }
    }
  }

  async onApplicationBootstrap() {
    await this.waitForDatabase();
    const applied = await migrateToLatest(this.db);
    if (applied.length) this.logger.log(`Applied migrations: ${applied.join(', ')}`);
    const warn = secretKeyWarning(this.cfg.secretKey);
    if (warn) this.logger.warn(`${warn}. Stored model keys and store credentials are encrypted with it; set a random value (openssl rand -base64 48).`);
    await this.accounts.ensurePresets();
    await this.ensureAdmin();
    if (this.cfg.demoMode) await this.ensureDemoUser();
    if (this.cfg.workerEnabled) {
      this.jobs.start();
      this.pipeline.startScheduler();
    }
    await this.relay.start();
    this.readiness.ready = true;
    this.logger.log(`Ready (role ${this.cfg.role}${this.cfg.workerEnabled ? ', worker on' : ', worker off'}${this.cfg.eventRelay ? ', event relay on' : ''})`);
  }

  /** Graceful stop: report not ready, end live streams (clients reconnect), then let jobs finish. */
  async beforeApplicationShutdown() {
    this.readiness.ready = false;
    this.readiness.draining = true;
    this.bus.closeStreams();
    if (this.cfg.shutdownGraceSeconds > 0) await new Promise((r) => setTimeout(r, this.cfg.shutdownGraceSeconds * 1000));
  }

  private async ensureAdmin() {
    const anyUser = await this.db.selectFrom('users').select('id').limit(1).executeTakeFirst();
    if (anyUser) return;
    if (!this.cfg.bootstrapAdmin) {
      this.logger.warn('No users exist. Set ADMIN_PASSWORD (and optionally ADMIN_USERNAME) to create the first super admin.');
      return;
    }
    const { username, password } = this.cfg.bootstrapAdmin;
    const role = await this.db.selectFrom('roles').select('id').where('code', '=', 'super_admin').executeTakeFirstOrThrow();
    const weak = validatePasswordStrength(password, username);
    try {
      await this.accounts.createUser(SYSTEM_ACTOR, { username, displayName: 'Admin', password, roleIds: [role.id] }, { mustChangePassword: !!weak, allowWeakPassword: true });
    } catch (e) {
      this.logger.error(`Could not create the first super admin: ${e instanceof ApiError ? JSON.stringify(e.getResponse()) : String(e)}`);
      return;
    }
    this.logger.log(weak ? `Created super admin "${username}" (weak ADMIN_PASSWORD: a new one is required at first sign-in)` : `Created super admin "${username}"`);
  }

  /**
   * Demo mode: the public demo account always exists with the configured
   * password and the super-admin role (writes are refused by DemoGuard, so
   * the role only decides what visitors can see). Reset at every boot.
   */
  private async ensureDemoUser() {
    const { demoUsername: username, demoPassword: password } = this.cfg;
    const role = await this.db.selectFrom('roles').select('id').where('code', '=', 'super_admin').executeTakeFirstOrThrow();
    const existing = await this.db.selectFrom('users').select('id').where('username', '=', username).executeTakeFirst();
    if (!existing) {
      await this.accounts.createUser(SYSTEM_ACTOR, { username, displayName: 'Demo', password, roleIds: [role.id] }, { mustChangePassword: false, allowWeakPassword: true });
    } else {
      await this.db
        .updateTable('users')
        .set({ password_hash: await hashPassword(password), must_change_password: 0, is_active: 1, totp_secret: null, totp_pending_secret: null, totp_enabled_at: null, updated_at: new Date() })
        .where('id', '=', existing.id)
        .execute();
      await this.db.insertInto('user_roles').values({ user_id: existing.id, role_id: role.id }).onDuplicateKeyUpdate({ role_id: role.id }).execute();
    }
    this.logger.log(`Demo mode: read-only, demo account "${username}" ready`);
  }
}

class JobsQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsIn(['queued', 'running', 'succeeded', 'failed']) status?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() type?: string;
}

@ApiTags('system')
@Controller()
export class SystemController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly jobs: JobsService,
    private readonly readiness: Readiness,
  ) {}

  /** Demo mode: the login page shows the public demo account. Off in normal installs. */
  @Public()
  @Get('demo-info')
  demoInfo() {
    if (!this.cfg.demoMode) return { demoMode: false };
    return { demoMode: true, username: this.cfg.demoUsername, password: this.cfg.demoPassword };
  }

  /** Liveness: the process answers and reaches the database. */
  @Public()
  @Get('healthz')
  async healthz() {
    await sql`SELECT 1`.execute(this.db);
    return { status: 'ok' };
  }

  /** Readiness: migrated, bootstrapped, not draining, database reachable. 503 otherwise. */
  @Public()
  @Get('readyz')
  async readyz(@Res({ passthrough: true }) res: Response) {
    let db = true;
    try {
      await sql`SELECT 1`.execute(this.db);
    } catch {
      db = false;
    }
    const ready = this.readiness.ready && !this.readiness.draining && db;
    if (!ready) res.status(503);
    return { status: ready ? 'ready' : 'not_ready', db, draining: this.readiness.draining };
  }

  @Public()
  @Get('health')
  health() {
    return this.healthz();
  }

  /** Background jobs (sync, AI, email delivery) for troubleshooting. */
  @Get('jobs')
  @RequirePermissions('stores.manage')
  listJobs(@Query() q: JobsQuery) {
    return this.jobs.list(q);
  }

  @Get('jobs/:id')
  @RequirePermissions('stores.manage')
  async job(@Param('id') id: string) {
    const j = await this.jobs.get(id);
    if (!j) throw notFound('Job');
    return j;
  }

  @Post('jobs/:id/retry')
  @HttpCode(204)
  @RequirePermissions('stores.manage')
  async retry(@Param('id') id: string) {
    await this.jobs.retry(id);
  }
}

@Module({
  imports: [CoreModule, ...FEATURE_MODULES],
  controllers: [
    SystemController,
    AuthController,
    UsersController,
    RolesController,
    TokensController,
    AuditController,
    SystemSettingsController,
    StoresController,
    ChannelsController,
    CustomersController,
    ConversationsController,
    PushController,
    MacrosController,
    AttachmentsController,
    EventsController,
    TeamsController,
    ViewsController,
    NotificationsController,
    SearchController,
    OnboardingController,
    ...FEATURE_CONTROLLERS,
  ],
  providers: [
    Bootstrap,
    AuthService,
    AccessService,
    TeamsService,
    ViewsService,
    InboxNotificationsService,
    ParticipantsService,
    PushService,
    TwoFactorService,
    SettingsService,
    RetentionService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: DemoGuard },
    AccountsService,
    JobsService,
    StoresService,
    CustomersService,
    PrivacyService,
    ConversationsService,
    MacrosService,
    AttachmentsService,
    ...FEATURE_PROVIDERS,
  ],
})
export class AppModule {}
