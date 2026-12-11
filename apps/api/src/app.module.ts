import { Controller, Get, Inject, Injectable, Logger, Module, OnApplicationBootstrap, Query, Param, Post, HttpCode } from '@nestjs/common';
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
import { NotificationsController } from './notifications/notifications.controller.js';
import { SearchController } from './search/search.controller.js';
import { OnboardingController } from './onboarding/onboarding.controller.js';
import { Public, RequirePermissions } from './auth/decorators.js';
import { validatePasswordStrength } from './auth/password.js';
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
export class Bootstrap implements OnApplicationBootstrap {
  private readonly logger = new Logger('Bootstrap');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly accounts: AccountsService,
    private readonly jobs: JobsService,
    private readonly pipeline: PipelineService,
  ) {}

  async onApplicationBootstrap() {
    const applied = await migrateToLatest(this.db);
    if (applied.length) this.logger.log(`Applied migrations: ${applied.join(', ')}`);
    const warn = secretKeyWarning(this.cfg.secretKey);
    if (warn) this.logger.warn(`${warn}. Stored model keys and store credentials are encrypted with it; set a random value (openssl rand -base64 48).`);
    await this.accounts.ensurePresets();
    await this.ensureAdmin();
    if (this.cfg.workerEnabled) {
      this.jobs.start();
      this.pipeline.startScheduler();
    }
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
    private readonly jobs: JobsService,
  ) {}

  @Public()
  @Get('healthz')
  async healthz() {
    await sql`SELECT 1`.execute(this.db);
    return { status: 'ok' };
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
    TwoFactorService,
    SettingsService,
    { provide: APP_GUARD, useClass: AuthGuard },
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
