import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsDate, IsIn, IsNumber, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { PageQuery } from '../common/pagination.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { PipelineService } from '../automation/pipeline.service.js';
import { AiSettingsService } from './ai-settings.service.js';
import { AiService, REWRITE_STYLES, type RewriteStyle } from './ai.service.js';
import { AiRunsService } from './runs.service.js';
import { AccessService } from '../auth/access.service.js';
import { ShipmentService } from '../commerce/shipments.js';
import { INTENTS, MIN_CONFIDENCE, TIER_A_INTENTS } from './guardrails.js';

class DraftArticleDto {
  @ApiProperty() @IsString() storeId!: string;
  @ApiProperty({ description: 'The question or search term to write about' }) @IsString() @MaxLength(500) topic!: string;
}

class EndpointDto {
  @ApiPropertyOptional({ enum: ['openai', 'anthropic'], description: 'openai = OpenAI-compatible API (default); anthropic = native Claude Messages API' }) @IsOptional() @IsIn(['openai', 'anthropic']) kind?: 'openai' | 'anthropic';
  @ApiProperty({ example: 'https://api.openai.com/v1' }) @IsString() @MaxLength(500) baseUrl: string;
  @ApiPropertyOptional({ description: 'Omit to keep the stored key; empty string removes it' }) @IsOptional() @IsString() @MaxLength(500) apiKey?: string;
  @ApiProperty() @IsString() @MaxLength(128) model: string;
  @ApiPropertyOptional({ description: 'USD per 1M input tokens' }) @IsOptional() @IsNumber() inputPrice?: number;
  @ApiPropertyOptional({ description: 'USD per 1M output tokens' }) @IsOptional() @IsNumber() outputPrice?: number;
}

class AiSettingsDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
  @ApiPropertyOptional({ type: EndpointDto, nullable: true }) @IsOptional() @ValidateNested() @Type(() => EndpointDto) main?: EndpointDto | null;
  @ApiPropertyOptional({ type: EndpointDto, nullable: true }) @IsOptional() @ValidateNested() @Type(() => EndpointDto) fast?: EndpointDto | null;
  @ApiPropertyOptional({ type: EndpointDto, nullable: true }) @IsOptional() @ValidateNested() @Type(() => EndpointDto) embedding?: EndpointDto | null;
  @ApiPropertyOptional({ description: 'Tier A auto-replies' }) @IsOptional() @IsBoolean() autoReply?: boolean;
  @ApiPropertyOptional({ type: [String], description: 'Tier A intents switched off' }) @IsOptional() @IsArray() @IsString({ each: true }) disabledIntents?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() drafts?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() shareOrderData?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsNumber() minConfidence?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) styleGuide?: string;
  @ApiPropertyOptional({ description: 'USD per calendar month (UTC), 0 = no limit' }) @IsOptional() @IsNumber() monthlyBudget?: number;
}

class TestDto {
  @ApiProperty({ enum: ['main', 'fast', 'embedding'] }) @IsIn(['main', 'fast', 'embedding']) which: 'main' | 'fast' | 'embedding';
}
class DraftDto {
  @ApiPropertyOptional({ description: 'e.g. "shorter", "offer an exchange"' }) @IsOptional() @IsString() @MaxLength(1000) instruction?: string;
}
class SendDraftDto {
  @ApiPropertyOptional({ description: 'Edited text; omit to send as is' }) @IsOptional() @IsString() @MaxLength(100_000) text?: string;
}
class TranslateDto {
  @ApiProperty() @IsString() @MaxLength(20_000) text: string;
  @ApiProperty({ example: 'zh-CN' }) @IsString() @MaxLength(32) target: string;
}
class RewriteDto {
  @ApiProperty() @IsString() @MaxLength(20_000) text: string;
  @ApiProperty({ enum: REWRITE_STYLES }) @IsIn(REWRITE_STYLES) style: RewriteStyle;
}
class TranslateReplyDto {
  @ApiProperty() @IsString() @MaxLength(20_000) text: string;
  @ApiPropertyOptional({ description: "Language code; default: the customer's detected language" }) @IsOptional() @IsString() @MaxLength(32) target?: string;
}
class RunsQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() conversationId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() purpose?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() disposition?: string;
}
class UsageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() to?: Date;
}

@ApiTags('ai')
@Controller()
export class AiController {
  constructor(
    private readonly settings: AiSettingsService,
    private readonly ai: AiService,
    private readonly runs: AiRunsService,
    private readonly pipeline: PipelineService,
    private readonly conversations: ConversationsService,
    private readonly access: AccessService,
    private readonly shipments: ShipmentService,
  ) {}

  @Get('stores/:id/ai-settings')
  @RequirePermissions('ai.manage')
  getSettings(@CurrentActor() actor: Actor, @Param('id') id: string) {
    this.access.assertStore(actor, id);
    return this.settings.view(id);
  }

  @Patch('stores/:id/ai-settings')
  @RequirePermissions('ai.manage')
  updateSettings(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: AiSettingsDto) {
    this.access.assertStore(actor, id);
    return this.settings.update(actor, id, dto);
  }

  /**
   * AI trust centre: the three guardrail tiers in plain terms, the current
   * switches, and what the AI actually did in the last 30 days.
   */
  @Get('stores/:id/ai-trust')
  @RequirePermissions('ai.manage')
  async trust(@CurrentActor() actor: Actor, @Param('id') id: string) {
    this.access.assertStore(actor, id);
    const s = await this.settings.view(id);
    const tiers = (['A', 'B', 'C'] as const).map((tier) => ({
      tier,
      intents: Object.entries(INTENTS)
        .filter(([, v]) => v.tier === tier)
        .map(([name, v]) => ({ name, description: v.description, disabled: tier === 'A' && s.disabledIntents.includes(name) })),
    }));
    return {
      tiers,
      tierAIntents: TIER_A_INTENTS,
      minConfidenceFloor: MIN_CONFIDENCE,
      settings: {
        enabled: s.enabled,
        autoReply: s.autoReply,
        drafts: s.drafts,
        minConfidence: s.minConfidence,
        shareOrderData: s.shareOrderData,
        monthlyBudget: s.monthlyBudget,
        spentThisMonth: s.spentThisMonth,
        /** Tracking numbers (and carrier codes) go to this service for live status; nothing else. */
        shipmentProvider: await this.shipments.provider(id),
      },
      stats: await this.runs.trustStats(id),
    };
  }

  /** Sends a minimal request to verify base URL, key and model. */
  @Post('stores/:id/ai-settings/test')
  @HttpCode(200)
  @RequirePermissions('ai.manage')
  test(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: TestDto) {
    this.access.assertStore(actor, id);
    return this.ai.testEndpoint(id, dto.which);
  }

  /** Ask for a fresh AI draft now (synchronous). */
  @Post('conversations/:id/ai-draft')
  @RequirePermissions('inbox.reply')
  async draft(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: DraftDto) {
    await this.access.conversation(actor, id);
    return this.pipeline.draftOnDemand(id, dto.instruction);
  }

  @Post('conversations/:id/drafts/:draftId/send')
  @RequirePermissions('inbox.reply')
  async sendDraft(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('draftId') draftId: string, @Body() dto: SendDraftDto) {
    await this.access.conversation(actor, id);
    return this.pipeline.sendDraft(actor, id, draftId, dto.text);
  }

  @Post('conversations/:id/drafts/:draftId/discard')
  @HttpCode(204)
  @RequirePermissions('inbox.reply')
  async discardDraft(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('draftId') draftId: string) {
    await this.access.conversation(actor, id);
    await this.pipeline.discardDraft(id, draftId);
  }

  /** A draft help article for a question (knowledge gap, search with no results); not saved. */
  @Post('knowledge/draft-article')
  @HttpCode(200)
  @RequirePermissions('kb.write')
  async draftArticle(@CurrentActor() actor: Actor, @Body() dto: DraftArticleDto) {
    this.access.assertStore(actor, dto.storeId);
    return this.ai.draftArticle(dto.storeId, dto.topic);
  }

  @Post('conversations/:id/translate')
  @HttpCode(200)
  @RequirePermissions('inbox.read')
  async translate(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: TranslateDto) {
    await this.access.conversation(actor, id);
    const conv = await this.conversations.row(id);
    return this.ai.translate(conv.store_id, dto.text, dto.target, id);
  }

  /** Tone / proofreading for the agent's own reply text (returned, not sent). */
  @Post('conversations/:id/rewrite')
  @HttpCode(200)
  @RequirePermissions('inbox.reply')
  async rewrite(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: RewriteDto) {
    await this.access.conversation(actor, id);
    return this.ai.rewrite(id, dto.text, dto.style);
  }

  /** The agent's reply in the customer's language (returned for review, not sent). */
  @Post('conversations/:id/translate-reply')
  @HttpCode(200)
  @RequirePermissions('inbox.reply')
  async translateReply(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: TranslateReplyDto) {
    await this.access.conversation(actor, id);
    return this.ai.translateReply(id, dto.text, dto.target);
  }

  @Post('conversations/:id/summarize')
  @HttpCode(200)
  @RequirePermissions('inbox.read')
  async summarize(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.conversation(actor, id);
    return this.ai.summarize(id);
  }

  @Get('conversations/:id/ai-cost')
  @RequirePermissions('inbox.read')
  async cost(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.conversation(actor, id);
    return this.runs.conversationCost(id);
  }

  @Get('ai-runs')
  @RequirePermissions('reports.read')
  listRuns(@CurrentActor() actor: Actor, @Query() q: RunsQuery) {
    return this.runs.list({ ...q, ...this.access.scope(actor, q.storeId) });
  }

  /** One AI run: context, tool calls, output, tokens, cost. Agents can open the run behind a message. */
  @Get('ai-runs/:id')
  @RequirePermissions('inbox.read')
  async run(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.aiRun(actor, id);
    return this.runs.get(id);
  }

  @Get('reports/ai-usage')
  @RequirePermissions('reports.read')
  usage(@CurrentActor() actor: Actor, @Query() q: UsageQuery) {
    const to = q.to ?? new Date();
    const from = q.from ?? new Date(to.getTime() - 30 * 86400_000);
    return this.runs.usage({ ...this.access.scope(actor, q.storeId), from, to });
  }
}
