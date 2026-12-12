import { Inject, Injectable, Logger } from '@nestjs/common';
import { unlink } from 'node:fs/promises';
import { simpleParser, type AddressObject } from 'mailparser';
import { DATABASE, type Database } from '../db/database.js';
import type { ImportRunsTable } from '../db/schema.js';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { FileStore } from '../common/files.js';
import { newId, sha256 } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { AttachmentsService } from '../conversations/attachments.service.js';
import { CustomersService, normaliseEmail } from '../customers/customers.service.js';
import { messageIds, normaliseMessageId, sanitizeHtml, htmlToText, stripQuoted } from '../email/text.js';
import { JobsService } from '../jobs/jobs.js';
import { STATUSES } from '../conversations/conversations.service.js';
import { readCsv, readJson, readMbox, type ImportRecord } from './formats.js';

export const IMPORT_FORMATS = ['mbox', 'csv', 'json'] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

export interface ImportOptions {
  /** MBOX: addresses whose mail counts as our replies (the channel's support address is always included). */
  ourAddresses: string[];
  /** Tag added to every imported conversation. */
  tag: string;
  /** MBOX: also import attachments. */
  attachments: boolean;
}

interface Stats {
  messages: number;
  imported: number;
  skipped: number;
  conversations: number;
  errors: string[];
}

function runView(r: ImportRunsTable) {
  return {
    id: r.id,
    storeId: r.store_id,
    channelId: r.channel_id,
    format: r.format,
    filename: r.filename,
    options: parseJson<ImportOptions>(r.options, { ourAddresses: [], tag: 'imported', attachments: true }),
    status: r.status,
    stats: parseJson<Stats | null>(r.stats, null),
    error: r.error,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
  };
}

function addresses(a: AddressObject | AddressObject[] | undefined): Array<{ address: string; name: string | null }> {
  const list = Array.isArray(a) ? a : a ? [a] : [];
  return list.flatMap((o) => o.value).filter((v) => v.address).map((v) => ({ address: v.address!.toLowerCase(), name: v.name || null }));
}

/**
 * History import. Writes conversations and messages with their original
 * times, as resolved history: no AI, automation, auto-replies, webhooks,
 * SLA timers or surveys are triggered. Re-running the same file skips what
 * is already there.
 */
@Injectable()
export class ImportsService {
  private readonly logger = new Logger('Import');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly files: FileStore,
    private readonly jobs: JobsService,
    private readonly customers: CustomersService,
    private readonly attachments: AttachmentsService,
  ) {
    jobs.register({ type: 'import.run', maxAttempts: 1, run: (ctx) => this.run(ctx.job.payload.runId) });
  }

  async list(storeId?: string, storeIds?: string[]) {
    let q = this.db.selectFrom('import_runs').selectAll().orderBy('created_at', 'desc').limit(50);
    if (storeId) q = q.where('store_id', '=', storeId);
    if (storeIds) q = q.where('store_id', 'in', storeIds.length ? storeIds : ['-']);
    return (await q.execute()).map(runView);
  }

  async get(id: string) {
    const r = await this.db.selectFrom('import_runs').selectAll().where('id', '=', id).executeTakeFirst();
    if (!r) throw notFound('Import');
    return runView(r);
  }

  /** Register an uploaded file (already saved under FILES_DIR) and queue the import. */
  async start(actor: Actor, dto: { channelId: string; format: ImportFormat; filename: string; fileKey: string; ourAddresses?: string[]; tag?: string; attachments?: boolean }) {
    const channel = await this.db.selectFrom('channels').select(['id', 'store_id', 'kind', 'settings']).where('id', '=', dto.channelId).executeTakeFirst();
    if (!channel) throw notFound('Channel');
    if (!IMPORT_FORMATS.includes(dto.format)) throw invalid('Format is mbox, csv or json');
    const support = normaliseEmail(parseJson<{ address?: string }>(channel.settings, {}).address);
    const ours = [...new Set([...(dto.ourAddresses ?? []).map(normaliseEmail).filter((x): x is string => !!x), ...(support ? [support] : [])])];
    if (dto.format === 'mbox' && !ours.length) throw invalid('Tell which address(es) are yours, so replies and customer mail can be told apart');
    const options: ImportOptions = { ourAddresses: ours, tag: (dto.tag ?? 'imported').trim().toLowerCase().slice(0, 64) || 'imported', attachments: dto.attachments !== false };
    const id = newId();
    await this.db
      .insertInto('import_runs')
      .values({
        id,
        store_id: channel.store_id,
        channel_id: channel.id,
        format: dto.format,
        filename: dto.filename.slice(0, 255),
        file_key: dto.fileKey,
        options: JSON.stringify(options),
        status: 'queued',
        stats: null,
        error: null,
        created_by: actor.userId,
        created_at: new Date(),
        finished_at: null,
      })
      .execute();
    await this.audit.record(actor, { action: 'import.started', entityType: 'import', entityId: id, changes: { format: dto.format, filename: dto.filename, channelId: dto.channelId } });
    await this.jobs.enqueue('import.run', { runId: id });
    return this.get(id);
  }

  /** Job: read the file and write history. */
  async run(runId: string) {
    const run = await this.db.selectFrom('import_runs').selectAll().where('id', '=', runId).executeTakeFirstOrThrow();
    if (run.status !== 'queued') return { skipped: run.status };
    await this.db.updateTable('import_runs').set({ status: 'running' }).where('id', '=', runId).execute();
    const options = parseJson<ImportOptions>(run.options, { ourAddresses: [], tag: 'imported', attachments: true });
    const stats: Stats = { messages: 0, imported: 0, skipped: 0, conversations: 0, errors: [] };
    const touched = new Set<string>();
    const created = new Set<string>();
    const statusFor = new Map<string, string>();
    const tagsFor = new Map<string, Set<string>>();
    const keyToConv = new Map<string, string>();
    const save = () => this.db.updateTable('import_runs').set({ stats: JSON.stringify(stats) }).where('id', '=', runId).execute();
    try {
      const path = this.files.path(run.file_key!);
      const records: AsyncIterable<ImportRecord> =
        run.format === 'mbox' ? this.mboxRecords(path, options, stats) : run.format === 'csv' ? readCsv(path) : readJson(path);
      for await (const rec of records) {
        stats.messages++;
        try {
          const r = await this.importOne(run, options, rec, keyToConv);
          if (!r) {
            stats.skipped++;
            continue;
          }
          stats.imported++;
          touched.add(r.conversationId);
          if (r.created) created.add(r.conversationId);
          if (rec.status) statusFor.set(r.conversationId, rec.status);
          for (const t of rec.tags ?? []) {
            const set = tagsFor.get(r.conversationId) ?? new Set<string>();
            set.add(t.slice(0, 64));
            tagsFor.set(r.conversationId, set);
          }
        } catch (e) {
          if (stats.errors.length < 20) stats.errors.push(`message ${stats.messages}: ${e instanceof Error ? e.message : e}`);
        }
        if (stats.messages % 200 === 0) await save();
      }
      for (const id of touched) await this.finalise(id, statusFor.get(id) ?? null, options.tag, tagsFor.get(id));
      stats.conversations = created.size;
      await this.db.updateTable('import_runs').set({ status: 'done', stats: JSON.stringify(stats), finished_at: new Date() }).where('id', '=', runId).execute();
      return stats;
    } catch (e) {
      // Whatever was written stays (a re-run skips it); the run reports why it stopped.
      for (const id of touched) await this.finalise(id, statusFor.get(id) ?? null, options.tag, tagsFor.get(id)).catch(() => {});
      stats.conversations = created.size;
      const message = e instanceof Error ? e.message : String(e);
      await this.db.updateTable('import_runs').set({ status: 'failed', error: message.slice(0, 2000), stats: JSON.stringify(stats), finished_at: new Date() }).where('id', '=', runId).execute();
      return { failed: message };
    } finally {
      if (run.file_key) {
        await unlink(this.files.path(run.file_key)).catch(() => {});
        await this.db.updateTable('import_runs').set({ file_key: null }).where('id', '=', runId).execute();
      }
    }
  }

  /** MBOX → records: direction from the sender, customer = the other side. */
  private async *mboxRecords(path: string, options: ImportOptions, stats: Stats): AsyncGenerator<ImportRecord> {
    for await (const raw of readMbox(path)) {
      let mail;
      try {
        mail = await simpleParser(raw);
      } catch (e) {
        if (stats.errors.length < 20) stats.errors.push(`unreadable message: ${e instanceof Error ? e.message : e}`);
        continue;
      }
      const from = addresses(mail.from)[0];
      if (!from) continue;
      const ours = options.ourAddresses.includes(from.address);
      const counterpart = ours ? [...addresses(mail.to), ...addresses(mail.cc)].find((a) => !options.ourAddresses.includes(a.address)) : from;
      if (!counterpart) continue; // internal mail between our own addresses
      const html = mail.html ? sanitizeHtml(mail.html) : null;
      const full = mail.text?.trim() || (html ? htmlToText(html) : '');
      const messageId = normaliseMessageId(mail.messageId);
      yield {
        conversationKey: null,
        externalId: messageId ?? `mbox:${sha256(raw.toString('utf8')).slice(0, 32)}`,
        createdAt: mail.date ?? new Date(),
        direction: ours ? 'out' : 'in',
        customerEmail: counterpart.address,
        customerName: ours ? counterpart.name : from.name,
        author: ours ? from.name || from.address : null,
        subject: (mail.subject ?? '').replace(/\s*\[#\d+\]\s*/, ' ').trim() || null,
        text: stripQuoted(full) || '(no text)',
        html,
        email: { messageId, inReplyTo: normaliseMessageId(mail.inReplyTo), references: messageIds(mail.references as string | string[] | undefined) },
        attachments: options.attachments
          ? (mail.attachments ?? []).filter((a) => !(a.contentDisposition === 'inline' && a.related)).map((a) => ({ filename: a.filename ?? 'attachment', contentType: a.contentType ?? 'application/octet-stream', content: a.content }))
          : [],
      };
    }
  }

  private dedupeId(run: ImportRunsTable, rec: ImportRecord): string {
    if (rec.email?.messageId) return rec.email.messageId;
    return `<import.${sha256(`${run.store_id}|${run.format}|${rec.conversationKey ?? ''}|${rec.externalId}`).slice(0, 40)}@chathound>`;
  }

  private async importOne(run: ImportRunsTable, options: ImportOptions, rec: ImportRecord, keyToConv: Map<string, string>): Promise<{ conversationId: string; created: boolean } | null> {
    const dedupe = this.dedupeId(run, rec);
    const exists = await this.db
      .selectFrom('messages')
      .innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
      .select('messages.id')
      .where('conversations.store_id', '=', run.store_id)
      .where('messages.email_message_id', '=', dedupe)
      .executeTakeFirst();
    if (exists) return null;

    const email = normaliseEmail(rec.customerEmail);
    const customer = email
      ? await this.customers.findOrCreateByEmail(run.store_id, email, rec.customerName)
      : await this.anonymousCustomer(run.store_id, `${run.format}:${rec.conversationKey ?? rec.externalId}`, rec.customerName);

    // Which conversation: CSV/JSON by key (remembered across runs), MBOX by thread headers.
    let conversationId: string | null = null;
    const mapKey = rec.conversationKey ? `${run.format}:${rec.conversationKey}`.slice(0, 191) : null;
    if (mapKey) {
      conversationId = keyToConv.get(mapKey) ?? null;
      if (!conversationId) {
        const m = await this.db.selectFrom('external_mappings').select('local_id').where('connection_id', '=', run.store_id).where('entity_type', '=', 'import_conversation').where('external_id', '=', mapKey).executeTakeFirst();
        conversationId = m?.local_id ?? null;
      }
    } else if (rec.email) {
      const ids = [...rec.email.references, ...(rec.email.inReplyTo ? [rec.email.inReplyTo] : [])];
      if (ids.length) {
        const hit = await this.db
          .selectFrom('messages')
          .innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
          .select('conversations.id')
          .where('conversations.store_id', '=', run.store_id)
          .where('conversations.customer_id', '=', customer.id)
          .where('messages.email_message_id', 'in', ids.slice(-50))
          .executeTakeFirst();
        conversationId = hit?.id ?? null;
      }
    }

    let created = false;
    if (!conversationId) {
      conversationId = newId();
      created = true;
      await this.db
        .insertInto('conversations')
        .values({
          id: conversationId,
          store_id: run.store_id,
          channel_id: run.channel_id,
          customer_id: customer.id,
          subject: rec.subject?.slice(0, 500) ?? null,
          status: 'resolved',
          priority: 'normal',
          assignee_id: null,
          snoozed_until: null,
          language: null,
          intent: null,
          intent_confidence: null,
          ai_tier: null,
          needs_human: 0,
          message_count: 0,
          last_message_at: rec.createdAt,
          last_customer_message_at: null,
          customer_last_seen_at: null,
          first_response_at: null,
          resolved_at: rec.createdAt,
          created_at: rec.createdAt,
          updated_at: new Date(),
        })
        .execute();
      if (mapKey) {
        await this.db
          .insertInto('external_mappings')
          .values({ id: newId(), connection_id: run.store_id, entity_type: 'import_conversation', external_id: mapKey, local_id: conversationId, created_at: new Date() })
          .onDuplicateKeyUpdate({ local_id: conversationId })
          .execute();
      }
    }
    if (mapKey) keyToConv.set(mapKey, conversationId);

    const messageId = newId();
    await this.db
      .insertInto('messages')
      .values({
        id: messageId,
        conversation_id: conversationId,
        kind: 'message',
        direction: rec.direction,
        sender_type: rec.direction === 'in' ? 'customer' : 'agent',
        sender_id: rec.direction === 'in' ? customer.id : null,
        sender_name: rec.direction === 'in' ? (rec.customerName ?? customer.name) : (rec.author ?? 'Agent'),
        body_text: (rec.text || '(no text)').slice(0, 100_000),
        body_html: rec.html?.slice(0, 1_000_000) ?? null,
        status: rec.direction === 'out' ? 'sent' : null,
        error: null,
        ai_run_id: null,
        mentions: null,
        email_message_id: dedupe,
        email_in_reply_to: rec.email?.inReplyTo ?? null,
        email_references: rec.email?.references.join(' ') || null,
        created_at: rec.createdAt,
        updated_at: rec.createdAt,
      })
      .execute();
    for (const a of rec.attachments ?? []) {
      try {
        const saved = await this.attachments.create(run.store_id, a, { trusted: true });
        await this.db.updateTable('attachments').set({ message_id: messageId }).where('id', '=', saved.id).execute();
      } catch (e) {
        this.logger.warn(`Import attachment ${a.filename} skipped: ${e instanceof Error ? e.message : e}`);
      }
    }
    return { conversationId, created };
  }

  private async anonymousCustomer(storeId: string, key: string, name: string | null) {
    const value = sha256(key);
    const ident = await this.db.selectFrom('customer_identities').select('customer_id').where('store_id', '=', storeId).where('kind', '=', 'import').where('value', '=', value).executeTakeFirst();
    if (ident) return this.customers.row(ident.customer_id);
    const id = newId();
    const now = new Date();
    await this.db
      .insertInto('customers')
      .values({ id, store_id: storeId, name: name?.slice(0, 255) ?? null, email: null, phone: null, language: null, timezone: null, tags: null, note: null, created_at: now, updated_at: now })
      .execute();
    await this.db.insertInto('customer_identities').values({ id: newId(), store_id: storeId, customer_id: id, kind: 'import', value, verified: 0, created_at: now }).execute();
    return this.customers.row(id);
  }

  /** Recompute counters and times from the messages, set status and the import tag. */
  private async finalise(conversationId: string, status: string | null, tag: string, extraTags?: Set<string>) {
    const msgs = await this.db.selectFrom('messages').select(['direction', 'created_at']).where('conversation_id', '=', conversationId).where('kind', '=', 'message').orderBy('created_at').execute();
    if (!msgs.length) return;
    const firstIn = msgs.find((m) => m.direction === 'in');
    const firstReply = firstIn ? msgs.find((m) => m.direction === 'out' && m.created_at >= firstIn.created_at) : undefined;
    const lastIn = [...msgs].reverse().find((m) => m.direction === 'in');
    const last = msgs[msgs.length - 1]!;
    const s = status && (STATUSES as readonly string[]).includes(status.toLowerCase()) && status.toLowerCase() !== 'snoozed' ? status.toLowerCase() : 'resolved';
    const conv = await this.db.selectFrom('conversations').select(['status', 'created_at']).where('id', '=', conversationId).executeTakeFirstOrThrow();
    await this.db
      .updateTable('conversations')
      .set({
        message_count: msgs.length,
        created_at: msgs[0]!.created_at < conv.created_at ? msgs[0]!.created_at : conv.created_at,
        last_message_at: last.created_at,
        last_customer_message_at: lastIn?.created_at ?? null,
        first_response_at: firstReply?.created_at ?? null,
        // A conversation already live in ChatHound keeps its status; imported ones get the source status.
        ...(conv.status === 'resolved' && { status: s, resolved_at: s === 'resolved' ? last.created_at : null }),
        updated_at: new Date(),
      })
      .where('id', '=', conversationId)
      .execute();
    for (const t of [tag, ...(extraTags ?? [])]) {
      await this.db.insertInto('conversation_tags').values({ conversation_id: conversationId, tag: t }).onDuplicateKeyUpdate({ tag: t }).execute();
    }
  }
}
