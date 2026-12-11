import { Controller, Get, Query } from '@nestjs/common';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AccessService } from '../auth/access.service.js';
import { can, CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';

class SearchQuery {
  @ApiPropertyOptional() @IsString() @MinLength(1) @MaxLength(200) q: string;
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
}

const LIMIT = 6;

/** One box for the ⌘K palette: conversations, customers and articles the actor may see. */
@ApiTags('search')
@Controller('search')
@RequirePermissions('inbox.read')
export class SearchController {
  constructor(
    private readonly conversations: ConversationsService,
    private readonly customers: CustomersService,
    private readonly knowledge: KnowledgeService,
    private readonly access: AccessService,
  ) {}

  @Get()
  async search(@CurrentActor() actor: Actor, @Query() query: SearchQuery) {
    const q = query.q.trim();
    const scope = this.access.scope(actor, query.storeId);
    const page = { page: 1, pageSize: LIMIT };
    const [conversations, customers, articles] = await Promise.all([
      this.conversations.list(actor, { q, ...scope, ...page }),
      can(actor, 'customers.read') ? this.customers.list({ q, ...scope, ...page }) : null,
      can(actor, 'kb.read') ? this.knowledge.list({ q, ...scope, ...page }) : null,
    ]);
    const pick = (p: { data: unknown[]; total: number } | null) => (p ? { data: p.data, total: p.total } : { data: [], total: 0 });
    return {
      conversations: pick(conversations),
      customers: pick(customers),
      articles: pick(articles && { total: articles.total, data: (articles.data as Array<Record<string, unknown>>).map((a) => ({ id: a.id, title: a.title, source: a.source, storeId: a.storeId })) }),
    };
  }
}
