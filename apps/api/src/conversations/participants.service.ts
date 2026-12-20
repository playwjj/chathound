import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { AccessService } from '../auth/access.service.js';
import { invalid, notFound } from '../common/errors.js';
import { DATABASE, type Database } from '../db/database.js';
import { EventBus } from '../events/event-bus.js';

/**
 * Participants: agents who follow a conversation (besides its assignee) and
 * get its new-message notifications. People @mentioned in a note join it.
 */
@Injectable()
export class ParticipantsService implements OnModuleInit {
  private readonly logger = new Logger('Participants');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessService,
    private readonly bus: EventBus,
  ) {}

  onModuleInit() {
    this.bus.subscribe((e) => {
      if (e.type !== 'note.mentioned') return;
      const mentions = ((e.data ?? {}) as { mentions?: string[] }).mentions ?? [];
      void (async () => {
        for (const u of mentions) {
          const user = await this.db.selectFrom('users').select('is_active').where('id', '=', u).executeTakeFirst();
          if (user?.is_active === 1 && (await this.access.userCanAccess(u, e.storeId))) await this.insert(e.conversationId, u, null);
        }
      })().catch((err) => this.logger.warn(`Adding mentioned participants failed: ${err}`));
    });
  }

  private async insert(conversationId: string, userId: string, addedBy: string | null) {
    await this.db
      .insertInto('conversation_participants')
      .values({ conversation_id: conversationId, user_id: userId, added_by: addedBy, created_at: new Date() })
      .onDuplicateKeyUpdate({ user_id: userId })
      .execute();
  }

  async list(conversationId: string) {
    return this.db
      .selectFrom('conversation_participants')
      .innerJoin('users', 'users.id', 'conversation_participants.user_id')
      .select(['users.id', 'users.display_name as name', 'conversation_participants.created_at as since'])
      .where('conversation_participants.conversation_id', '=', conversationId)
      .orderBy('conversation_participants.created_at')
      .execute();
  }

  /** User ids following a conversation (for notifications). */
  async userIds(conversationId: string): Promise<string[]> {
    return (await this.db.selectFrom('conversation_participants').select('user_id').where('conversation_id', '=', conversationId).execute()).map((r) => r.user_id);
  }

  async add(actor: Actor, conversationId: string, userId: string) {
    const conv = await this.db.selectFrom('conversations').select(['store_id']).where('id', '=', conversationId).executeTakeFirst();
    if (!conv) throw notFound('Conversation');
    const user = await this.db.selectFrom('users').select(['id', 'is_active']).where('id', '=', userId).executeTakeFirst();
    if (!user || user.is_active !== 1) throw invalid('Unknown or deactivated user');
    if (!(await this.access.userCanAccess(userId, conv.store_id))) throw invalid('This agent has no access to the store');
    await this.insert(conversationId, userId, actor.userId);
    this.bus.emit({ type: 'conversation.updated', storeId: conv.store_id, conversationId });
    return this.list(conversationId);
  }

  async remove(conversationId: string, userId: string) {
    const conv = await this.db.selectFrom('conversations').select(['store_id']).where('id', '=', conversationId).executeTakeFirst();
    if (!conv) throw notFound('Conversation');
    await this.db.deleteFrom('conversation_participants').where('conversation_id', '=', conversationId).where('user_id', '=', userId).execute();
    this.bus.emit({ type: 'conversation.updated', storeId: conv.store_id, conversationId });
    return this.list(conversationId);
  }
}
