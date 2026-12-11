import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { PageQuery } from '../common/pagination.js';
import { JobsService } from '../jobs/jobs.js';
import { KnowledgeService } from './knowledge.service.js';
import { AccessService } from '../auth/access.service.js';

class KbQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
  @ApiPropertyOptional({ enum: ['manual', 'product', 'reply'] }) @IsOptional() @IsIn(['manual', 'product', 'reply']) source?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) q?: string;
}
class ArticleDto {
  @ApiProperty() @IsString() storeId: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(500) title: string;
  @ApiProperty({ description: 'Markdown' }) @IsString() @MinLength(1) @MaxLength(200_000) body: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}
class UpdateArticleDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) title?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200_000) body?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}
class SearchQuery {
  @ApiProperty() @IsString() storeId: string;
  @ApiProperty() @IsString() @MaxLength(500) q: string;
}
class SaveReplyDto {
  @ApiProperty() @IsString() messageId: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) title?: string;
}
class StoreRef {
  @ApiProperty() @IsString() storeId: string;
}

@ApiTags('knowledge')
@Controller('kb')
export class KnowledgeController {
  constructor(
    private readonly kb: KnowledgeService,
    private readonly jobs: JobsService,
    private readonly access: AccessService,
  ) {}

  @Get('articles')
  @RequirePermissions('kb.read')
  list(@CurrentActor() actor: Actor, @Query() q: KbQuery) {
    return this.kb.list({ ...q, ...this.access.scope(actor, q.storeId) });
  }

  /** Try retrieval as the AI would see it. */
  @Get('search')
  @RequirePermissions('kb.read')
  async search(@CurrentActor() actor: Actor, @Query() q: SearchQuery) {
    this.access.assertStore(actor, q.storeId);
    const r = await this.kb.search(q.storeId, q.q, { limit: 8 });
    return { mode: r.mode, hits: r.hits };
  }

  @Get('mode')
  @RequirePermissions('kb.read')
  async mode(@CurrentActor() actor: Actor, @Query() q: StoreRef) {
    this.access.assertStore(actor, q.storeId);
    return this.kb.mode(q.storeId);
  }

  @Get('articles/:id')
  @RequirePermissions('kb.read')
  async get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.article(actor, id);
    return this.kb.get(id);
  }

  @Post('articles')
  @RequirePermissions('kb.write')
  create(@CurrentActor() actor: Actor, @Body() dto: ArticleDto) {
    this.access.assertStore(actor, dto.storeId);
    return this.kb.create(actor, dto);
  }

  @Patch('articles/:id')
  @RequirePermissions('kb.write')
  async update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateArticleDto) {
    await this.access.article(actor, id);
    return this.kb.update(actor, id, dto);
  }

  @Delete('articles/:id')
  @HttpCode(204)
  @RequirePermissions('kb.write')
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.article(actor, id);
    await this.kb.remove(actor, id);
  }

  /** "Save to knowledge base" on a sent reply. */
  @Post('save-reply')
  @RequirePermissions('kb.write')
  async saveReply(@CurrentActor() actor: Actor, @Body() dto: SaveReplyDto) {
    await this.access.message(actor, dto.messageId);
    return this.kb.saveReply(actor, dto.messageId, dto.title);
  }

  /** Re-embed every article (after changing the embedding model). */
  @Post('reindex')
  @HttpCode(202)
  @RequirePermissions('kb.write')
  async reindex(@CurrentActor() actor: Actor, @Body() dto: StoreRef) {
    this.access.assertStore(actor, dto.storeId);
    return { jobId: await this.jobs.enqueue('kb.reindex_store', { storeId: dto.storeId }, { dedupeKey: `kb.reindex:${dto.storeId}` }) };
  }
}
