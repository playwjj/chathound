import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import { notFound } from '../common/errors.js';
import type { Actor } from './actor.js';

/**
 * Store-level access. A user (and their API tokens) may be limited to some
 * stores; everything belonging to another store behaves as if it did not
 * exist (404), so ids cannot be probed. Unlimited actors (null) see all.
 */
@Injectable()
export class AccessService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  can(actor: Actor, storeId: string | null | undefined): boolean {
    if (!actor.storeIds) return true;
    return !!storeId && actor.storeIds.includes(storeId);
  }

  assertStore(actor: Actor, storeId: string | null | undefined, what = 'Store') {
    if (!this.can(actor, storeId)) throw notFound(what);
  }

  /**
   * Filter for list endpoints: the requested store (checked), or every store
   * the actor may see. `{}` means no filter (unlimited actor, no store asked).
   */
  scope(actor: Actor, requested?: string | null): { storeId?: string; storeIds?: string[] } {
    if (requested) {
      this.assertStore(actor, requested);
      return { storeId: requested };
    }
    return actor.storeIds ? { storeIds: actor.storeIds } : {};
  }

  private async check(actor: Actor, storeId: string | null | undefined, what: string) {
    if (storeId === undefined) throw notFound(what);
    // Store-less records (global macros) are visible to everyone.
    if (storeId !== null) this.assertStore(actor, storeId, what);
  }

  async conversation(actor: Actor, id: string) {
    const r = await this.db.selectFrom('conversations').select('store_id').where('id', '=', id).executeTakeFirst();
    await this.check(actor, r?.store_id, 'Conversation');
    return r!.store_id;
  }

  async customer(actor: Actor, id: string) {
    const r = await this.db.selectFrom('customers').select('store_id').where('id', '=', id).executeTakeFirst();
    await this.check(actor, r?.store_id, 'Customer');
    return r!.store_id;
  }

  async channel(actor: Actor, id: string) {
    const r = await this.db.selectFrom('channels').select('store_id').where('id', '=', id).executeTakeFirst();
    await this.check(actor, r?.store_id, 'Channel');
    return r!.store_id;
  }

  async connection(actor: Actor, id: string) {
    const r = await this.db.selectFrom('commerce_connections').select('store_id').where('id', '=', id).executeTakeFirst();
    await this.check(actor, r?.store_id, 'Connection');
  }

  async article(actor: Actor, id: string) {
    const r = await this.db.selectFrom('kb_articles').select('store_id').where('id', '=', id).executeTakeFirst();
    await this.check(actor, r?.store_id, 'Article');
  }

  async rule(actor: Actor, id: string) {
    const r = await this.db.selectFrom('automation_rules').select('store_id').where('id', '=', id).executeTakeFirst();
    await this.check(actor, r?.store_id, 'Rule');
  }

  async macro(actor: Actor, id: string) {
    const r = await this.db.selectFrom('macros').select('store_id').where('id', '=', id).executeTakeFirst();
    await this.check(actor, r ? r.store_id : undefined, 'Macro');
  }

  async aiRun(actor: Actor, id: string) {
    const r = await this.db.selectFrom('ai_runs').select('store_id').where('id', '=', id).executeTakeFirst();
    await this.check(actor, r?.store_id, 'AI run');
  }

  async attachment(actor: Actor, id: string) {
    const r = await this.db.selectFrom('attachments').select('store_id').where('id', '=', id).executeTakeFirst();
    await this.check(actor, r?.store_id, 'Attachment');
  }

  async message(actor: Actor, id: string) {
    const r = await this.db
      .selectFrom('messages')
      .innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
      .select('conversations.store_id')
      .where('messages.id', '=', id)
      .executeTakeFirst();
    await this.check(actor, r?.store_id, 'Message');
  }

  async importRun(actor: Actor, id: string) {
    const r = await this.db.selectFrom('import_runs').select('store_id').where('id', '=', id).executeTakeFirst();
    await this.check(actor, r?.store_id, 'Import');
  }

  /** Users who may work on a store (for assignment pickers and checks). */
  async userCanAccess(userId: string, storeId: string): Promise<boolean> {
    const rows = await this.db.selectFrom('user_stores').select('store_id').where('user_id', '=', userId).execute();
    return !rows.length || rows.some((r) => r.store_id === storeId);
  }
}
