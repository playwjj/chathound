import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { clientIp } from '../auth/actor.js';
import { Public } from '../auth/decorators.js';
import { notFound } from '../common/errors.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { HelpCenterService, normLang } from '../help/help.service.js';
import { renderMarkdown } from '../help/markdown.js';
import { WidgetService } from './widget.service.js';

class ArticlesQuery {
  @ApiPropertyOptional({ description: 'Search text; empty returns the most read articles' }) @IsOptional() @IsString() @MaxLength(300) q?: string;
  @ApiPropertyOptional({ description: 'Visitor language (en, de-AT): articles in it first' }) @IsOptional() @IsString() @MaxLength(16) lang?: string;
}
class FeedbackDto {
  @ApiProperty({ description: 'true: "this answered my question" (counts as a chat avoided)' }) @IsBoolean() helpful: boolean;
}

/** Self-service in the widget: published help articles, before the visitor starts a chat. */
@ApiTags('widget')
@Public()
@Controller('widget/:key/articles')
export class WidgetHelpController {
  constructor(
    private readonly widget: WidgetService,
    private readonly help: HelpCenterService,
    private readonly limiter: RateLimiter,
  ) {}

  private async store(key: string, origin: string | undefined) {
    const { channel, settings } = await this.widget.channel(key, origin);
    if (settings.articleSuggestions === false) throw notFound('Articles');
    return channel.store_id;
  }

  @Get()
  async list(@Param('key') key: string, @Query() q: ArticlesQuery, @Req() req: Request, @Headers('origin') origin?: string) {
    const storeId = await this.store(key, origin);
    const text = q.q?.trim() ?? '';
    const lang = normLang(q.lang);
    if (!text) return { articles: await this.help.popular(storeId, 5, lang), query: '' };
    await this.limiter.enforce(`widget-articles:${clientIp(req)}`, 60, 60_000, 'searches');
    const articles = await this.help.search(storeId, text, 5, lang);
    await this.help.count(storeId, null, 'widget', 'searches');
    return { articles, query: text };
  }

  @Get(':id')
  async get(@Param('key') key: string, @Param('id') id: string, @Headers('origin') origin?: string) {
    const storeId = await this.store(key, origin);
    const a = await this.help.article(storeId, { id });
    await this.help.count(storeId, a.id, 'widget', 'views');
    const settings = await this.help.settings(storeId);
    return { ...a, html: renderMarkdown(a.body), url: settings.url ? `${settings.url}/a/${a.slug}` : null };
  }

  @Post(':id/feedback')
  @HttpCode(204)
  async feedback(@Param('key') key: string, @Param('id') id: string, @Body() dto: FeedbackDto, @Req() req: Request, @Headers('origin') origin?: string) {
    const storeId = await this.store(key, origin);
    const a = await this.help.article(storeId, { id });
    if (!(await this.limiter.hit(`widget-vote:${clientIp(req)}:${a.id}`, 1, 3600_000))) return;
    await this.help.count(storeId, a.id, 'widget', dto.helpful ? 'helpful' : 'unhelpful');
    if (dto.helpful) await this.help.count(storeId, a.id, 'widget', 'deflections');
  }
}
