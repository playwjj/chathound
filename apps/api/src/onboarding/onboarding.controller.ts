import { Body, Controller, Get, HttpCode, Inject, Post, Query } from '@nestjs/common';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsArray, IsOptional, IsString } from 'class-validator';
import { parseJson } from '../common/json.js';
import { AccessService } from '../auth/access.service.js';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { AiSettingsService } from '../ai/ai-settings.service.js';
import { DATABASE, type Database } from '../db/database.js';

class OnboardingQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
}

class WizardDoneDto {
  @ApiPropertyOptional({ description: 'Wizard steps the merchant skipped' }) @IsOptional() @IsArray() @IsString({ each: true }) skipped?: string[];
}

const WIZARD_KEY = 'onboardingWizard';

/** The "Getting started" checklist (Chatwoot-style onboarding), worked out from what exists. */
@ApiTags('system')
@Controller('onboarding')
@RequirePermissions('stores.manage')
export class OnboardingController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessService,
    private readonly ai: AiSettingsService,
  ) {}

  @Get()
  async status(@CurrentActor() actor: Actor, @Query() q: OnboardingQuery) {
    const storeId = q.storeId ?? null;
    if (storeId) this.access.assertStore(actor, storeId);
    // No store picked: count across every store the actor can see (all of them for admins).
    const storeIds = storeId ? [storeId] : (actor.storeIds ?? undefined);
    const count = async (table: 'channels' | 'commerce_connections' | 'kb_articles' | 'conversations' | 'automation_rules', extra?: (qb: any) => any) => {
      if (storeIds && storeIds.length === 0) return 0;
      let qb: any = this.db.selectFrom(table).select((eb: any) => eb.fn.countAll().as('n'));
      if (storeIds) qb = qb.where('store_id', 'in', storeIds);
      if (extra) qb = extra(qb);
      return Number((await qb.executeTakeFirst())?.n ?? 0);
    };
    const aiConfigured = async () => {
      const ids =
        storeIds ??
        (await this.db.selectFrom('stores').select('id').execute()).map((r) => r.id);
      for (const id of ids) {
        const cfg = await this.ai.config(id).catch(() => null);
        if (cfg?.main) return cfg;
      }
      return null;
    };
    const [stores, channels, emailChannels, widgetConvs, connections, articles, agents, macros, rules, ai, wizardRow] = await Promise.all([
      this.db.selectFrom('stores').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
      count('channels', (qb) => qb.where('is_active', '=', 1)),
      count('channels', (qb) => qb.where('is_active', '=', 1).where('kind', '=', 'email')),
      count('conversations'),
      count('commerce_connections'),
      count('kb_articles', (qb) => qb.where('is_active', '=', 1)),
      this.db.selectFrom('users').select((eb) => eb.fn.countAll<number>().as('n')).where('is_active', '=', 1).executeTakeFirstOrThrow(),
      this.db
        .selectFrom('macros')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where((eb) => (storeIds ? eb.or([eb('store_id', 'in', storeIds), eb('store_id', 'is', null)]) : eb('store_id', 'is', null)))
        .executeTakeFirstOrThrow()
        .then((r) => Number(r.n)),
      count('automation_rules'),
      aiConfigured(),
      this.db.selectFrom('app_settings').selectAll().where('name', '=', WIZARD_KEY).executeTakeFirst(),
    ]);
    const steps = [
      { key: 'store', done: Number(stores.n) > 0, path: '/settings/stores' },
      { key: 'channel', done: channels > 0, path: '/settings/channels' },
      { key: 'commerce', done: connections > 0, path: '/settings/commerce' },
      { key: 'ai', done: !!ai?.main, path: '/settings/ai' },
      { key: 'knowledge', done: articles > 0, path: '/knowledge' },
      { key: 'agents', done: Number(agents.n) > 1, path: '/settings/agents' },
      { key: 'responses', done: macros + rules > 0, path: '/settings/macros' },
      { key: 'conversation', done: widgetConvs > 0, path: '/inbox' },
    ];
    const wizard = parseJson<{ completedAt?: string; skipped?: string[] }>(wizardRow?.value, {});
    return {
      steps,
      done: steps.filter((s) => s.done).length,
      total: steps.length,
      emailChannel: emailChannels > 0,
      wizard: { completed: !!wizard.completedAt, skipped: wizard.skipped ?? [] },
    };
  }

  /** The setup wizard was finished or dismissed: do not auto-open it again. */
  @Post('wizard-complete')
  @HttpCode(200)
  async wizardComplete(@Body() dto: WizardDoneDto) {
    const value = JSON.stringify({ completedAt: new Date().toISOString(), skipped: (dto.skipped ?? []).slice(0, 10) });
    await this.db
      .insertInto('app_settings')
      .values({ name: WIZARD_KEY, value, updated_at: new Date() })
      .onDuplicateKeyUpdate({ value, updated_at: new Date() })
      .execute();
    return { ok: true };
  }
}
