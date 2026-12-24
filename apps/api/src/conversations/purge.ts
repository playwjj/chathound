import type { Transaction } from 'kysely';
import type { DB } from '../db/schema.js';

/**
 * Deletes conversations with everything hanging off them, inside the caller's
 * transaction. Returns the attachment file keys to remove after commit.
 */
export async function purgeConversations(trx: Transaction<DB>, convIds: string[]) {
  const counts = { conversations: convIds.length, messages: 0, attachments: 0, aiRuns: 0 };
  const files: string[] = [];
  if (!convIds.length) return { counts, files };
  const atts = await trx
    .selectFrom('attachments')
    .innerJoin('messages', 'messages.id', 'attachments.message_id')
    .select(['attachments.id', 'attachments.file_key'])
    .where('messages.conversation_id', 'in', convIds)
    .execute();
  files.push(...atts.map((a) => a.file_key));
  counts.attachments = atts.length;
  if (atts.length) await trx.deleteFrom('attachments').where('id', 'in', atts.map((a) => a.id)).execute();
  counts.messages = Number((await trx.deleteFrom('messages').where('conversation_id', 'in', convIds).executeTakeFirst()).numDeletedRows);
  counts.aiRuns = Number((await trx.deleteFrom('ai_runs').where('conversation_id', 'in', convIds).executeTakeFirst()).numDeletedRows);
  await trx.deleteFrom('conversation_tags').where('conversation_id', 'in', convIds).execute();
  await trx.deleteFrom('conversation_participants').where('conversation_id', 'in', convIds).execute();
  await trx.deleteFrom('attribute_index').where('target', '=', 'conversation').where('record_id', 'in', convIds).execute();
  await trx.deleteFrom('csat_surveys').where('conversation_id', 'in', convIds).execute();
  await trx.deleteFrom('notifications').where('conversation_id', 'in', convIds).execute();
  await trx.deleteFrom('external_mappings').where('entity_type', '=', 'import_conversation').where('local_id', 'in', convIds).execute();
  await trx.deleteFrom('external_mappings').where('entity_type', '=', 'reported_conversation').where('external_id', 'in', convIds).execute();
  await trx.deleteFrom('conversations').where('id', 'in', convIds).execute();
  return { counts, files };
}
