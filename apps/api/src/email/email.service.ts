import { metrics } from '../common/metrics.js';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { simpleParser, type ParsedMail, type AddressObject } from 'mailparser';
import nodemailer from 'nodemailer';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { DATABASE, type Database } from '../db/database.js';
import type { ChannelRow } from '../db/schema.js';
import { ApiError, invalid } from '../common/errors.js';
import { randomToken, sha256 } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { AttachmentsService } from '../conversations/attachments.service.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { CustomersService, normaliseEmail } from '../customers/customers.service.js';
import { JobsService, PermanentJobError } from '../jobs/jobs.js';
import { StoresService, type EmailChannelSettings } from '../stores/stores.service.js';
import { FileStore } from '../common/files.js';
import { fakeImapFetch, imapFetch, type ImapFetcher } from './imap.js';
import { resolveTxt } from 'node:dns/promises';
import { evaluateDkim, evaluateDmarc, evaluateSpf, normaliseDomain, type DeliverabilityReport } from './deliverability.js';
import { messageIds, normaliseMessageId, replySubject, sanitizeHtml, stripQuoted, htmlToText, textToHtml, ticketNumber } from './text.js';

export interface OutgoingMail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  messageId: string;
  inReplyTo?: string;
  references?: string[];
  attachments: Array<{ filename: string; contentType: string; content: Buffer }>;
}

/** Test fake: outgoing mail lands here instead of an SMTP server. */
export const FAKE_OUTBOX: OutgoingMail[] = [];

export type InboundResult =
  | { status: 'accepted'; conversationId: string; messageId: string; created: boolean }
  | { status: 'duplicate' | 'ignored'; reason: string };

@Injectable()
export class EmailService {
  private readonly logger = new Logger('Email');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly stores: StoresService,
    private readonly customers: CustomersService,
    private readonly conversations: ConversationsService,
    private readonly attachments: AttachmentsService,
    private readonly files: FileStore,
    private readonly limiter: RateLimiter,
    private readonly jobs: JobsService,
  ) {
    jobs.register({ type: 'email.send', maxAttempts: 5, run: (ctx) => this.deliver(ctx.job.payload.messageId, ctx.job.attempt, ctx.job.maxAttempts) });
    jobs.register({ type: 'email.imap_poll', maxAttempts: 1, run: (ctx) => this.pollImap(ctx.job.payload.channelId) });
    jobs.register({ type: 'widget.followup', maxAttempts: 3, run: (ctx) => this.widgetFollowup(ctx.job.payload.messageId) });
  }

  /** Authenticate a forwarder: channel public key in the URL, inbound secret as Bearer token. */
  async channelForInbound(publicKey: string, authorization: string | undefined): Promise<ChannelRow> {
    const channel = await this.db.selectFrom('channels').selectAll().where('public_key', '=', publicKey).where('kind', '=', 'email').executeTakeFirst();
    const secret = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    if (!channel || !channel.inbound_secret_hash || sha256(secret) !== channel.inbound_secret_hash) {
      throw new ApiError(HttpStatus.UNAUTHORIZED, 'unauthorized', 'Unknown channel or wrong inbound secret');
    }
    if (channel.is_active !== 1) throw new ApiError(HttpStatus.CONFLICT, 'channel_inactive', 'This channel is turned off');
    await this.limiter.enforce(`inbound:${channel.id}`, 600, 60_000, 'inbound messages');
    return channel;
  }

  /** Accept one raw RFC 822 message for an email channel. Idempotent on Message-ID. */
  async ingestRaw(channel: ChannelRow, raw: Buffer | string): Promise<InboundResult> {
    if (!raw || raw.length === 0) throw invalid('Empty message');
    const mail = await simpleParser(raw);
    return this.ingestParsed(channel, mail);
  }

  private firstAddress(a: AddressObject | AddressObject[] | undefined) {
    const list = Array.isArray(a) ? a : a ? [a] : [];
    for (const o of list) for (const v of o.value) if (v.address) return { address: v.address, name: v.name || null };
    return null;
  }

  async ingestParsed(channel: ChannelRow, mail: ParsedMail): Promise<InboundResult> {
    const settings = parseJson<EmailChannelSettings>(channel.settings, {} as EmailChannelSettings);
    const from = this.firstAddress(mail.replyTo) ?? this.firstAddress(mail.from);
    const fromEmail = normaliseEmail(from?.address);
    if (!fromEmail) return { status: 'ignored', reason: 'no sender address' };
    if (settings.address && fromEmail === settings.address.toLowerCase()) return { status: 'ignored', reason: 'sent from our own address (loop)' };
    // Never answer machines: auto-replies, bounces, bulk mail.
    const auto = String(mail.headers.get('auto-submitted') ?? 'no').toLowerCase();
    const precedence = String(mail.headers.get('precedence') ?? '').toLowerCase();
    if (auto !== 'no' || ['bulk', 'junk', 'list', 'auto_reply'].includes(precedence) || mail.headers.has('x-autoreply') || /^(mailer-daemon|postmaster)@/i.test(fromEmail)) {
      return { status: 'ignored', reason: 'automatic message' };
    }
    const messageId = normaliseMessageId(mail.messageId) ?? `<generated-${randomToken(12)}@chathound>`;
    const dup = await this.db
      .selectFrom('messages')
      .innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
      .select('messages.id')
      .where('conversations.store_id', '=', channel.store_id)
      .where('messages.email_message_id', '=', messageId)
      .executeTakeFirst();
    if (dup) return { status: 'duplicate', reason: 'message already received' };

    const customer = await this.customers.findOrCreateByEmail(channel.store_id, fromEmail, from?.name);
    const conversationId = await this.findThread(channel, customer.id, mail);

    const html = mail.html ? sanitizeHtml(mail.html) : null;
    const fullText = mail.text?.trim() || (html ? htmlToText(html) : '');
    const text = stripQuoted(fullText) || '(no text)';
    const attachmentIds: string[] = [];
    for (const a of mail.attachments ?? []) {
      if (a.contentDisposition === 'inline' && a.related) continue; // signature logos etc.
      try {
        const saved = await this.attachments.create(
          channel.store_id,
          { filename: a.filename ?? 'attachment', contentType: a.contentType ?? 'application/octet-stream', content: a.content },
          { trusted: true },
        );
        attachmentIds.push(saved.id);
      } catch (e) {
        this.logger.warn(`Dropped attachment ${a.filename}: ${e instanceof Error ? e.message : e}`);
      }
    }
    const refs = messageIds(mail.references as string | string[] | undefined);
    const res = await this.conversations.ingestInbound({
      storeId: channel.store_id,
      channelId: channel.id,
      customerId: customer.id,
      conversationId,
      subject: (mail.subject ?? '').replace(/\s*\[#\d+\]\s*/, ' ').trim() || null,
      text: text.slice(0, 100_000),
      html: html?.slice(0, 1_000_000) ?? null,
      senderName: from?.name ?? customer.name,
      email: { messageId, inReplyTo: normaliseMessageId(mail.inReplyTo), references: refs.join(' ') || null },
      attachmentIds,
    });
    return { status: 'accepted', ...res };
  }

  /**
   * Thread matching: In-Reply-To / References against stored message ids,
   * then the [#number] token in the subject. Only within the same store and
   * the same customer — a forwarded thread from someone else starts anew.
   */
  private async findThread(channel: ChannelRow, customerId: string, mail: ParsedMail): Promise<string | null> {
    const ids = [...messageIds(mail.inReplyTo), ...messageIds(mail.references as string | string[] | undefined)];
    if (ids.length) {
      const hit = await this.db
        .selectFrom('messages')
        .innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
        .select('conversations.id')
        .where('conversations.store_id', '=', channel.store_id)
        .where('conversations.customer_id', '=', customerId)
        .where('messages.email_message_id', 'in', ids.slice(-50))
        .orderBy('messages.created_at', 'desc')
        .executeTakeFirst();
      if (hit) return hit.id;
    }
    const num = ticketNumber(mail.subject);
    if (num) {
      const hit = await this.db
        .selectFrom('conversations')
        .select('id')
        .where('number', '=', num)
        .where('store_id', '=', channel.store_id)
        .where('customer_id', '=', customerId)
        .executeTakeFirst();
      if (hit) return hit.id;
    }
    return null;
  }

  // ---------- outbound ----------
  private transport(channel: ChannelRow) {
    const settings = parseJson<EmailChannelSettings>(channel.settings, {} as EmailChannelSettings);
    if (this.cfg.fakeExternal) {
      return {
        sendMail: async (m: OutgoingMail) => {
          FAKE_OUTBOX.push(m);
          return { messageId: m.messageId };
        },
      };
    }
    if (!settings.smtp?.host) throw new PermanentJobError('This email channel has no SMTP server configured (Settings → Channels)');
    const secrets = this.stores.channelSecrets(channel);
    const t = nodemailer.createTransport({
      host: settings.smtp.host,
      port: settings.smtp.port,
      secure: settings.smtp.secure,
      auth: settings.smtp.username ? { user: settings.smtp.username, pass: secrets.smtpPassword ?? '' } : undefined,
    });
    return {
      sendMail: async (m: OutgoingMail) =>
        t.sendMail({
          from: m.from,
          to: m.to,
          subject: m.subject,
          text: m.text,
          html: m.html,
          messageId: m.messageId,
          inReplyTo: m.inReplyTo,
          references: m.references,
          attachments: m.attachments,
        }),
    };
  }

  private fromHeader(settings: EmailChannelSettings, storeName: string) {
    const name = (settings.fromName || storeName).replace(/["\r\n]/g, '');
    return `"${name}" <${settings.address}>`;
  }

  /** Send one outbound message of an email conversation (job). */
  async deliver(messageId: string, attempt: number, maxAttempts: number) {
    const msg = await this.conversations.messageRow(messageId);
    if (msg.status === 'sent') return { skipped: 'already sent' };
    const conv = await this.conversations.row(msg.conversation_id);
    const channel = await this.stores.channelRow(conv.channel_id);
    const store = await this.stores.getRow(conv.store_id);
    const settings = parseJson<EmailChannelSettings>(channel.settings, {} as EmailChannelSettings);
    const contact = await this.customers.contactEmail(conv.customer_id);
    try {
      if (!contact) throw new PermanentJobError('The customer has no email address');
      if (!settings.address) throw new PermanentJobError('The email channel has no support address');
      // Thread onto the customer's last message.
      const last = await this.db
        .selectFrom('messages')
        .select(['email_message_id', 'email_references'])
        .where('conversation_id', '=', conv.id)
        .where('email_message_id', 'is not', null)
        .where('id', '!=', msg.id)
        .orderBy('created_at', 'desc')
        .executeTakeFirst();
      const refs = [...messageIds(last?.email_references), ...(last?.email_message_id ? [last.email_message_id] : [])].slice(-20);
      const domain = settings.address.split('@')[1] ?? 'chathound.local';
      const outId = `<${msg.id.toLowerCase()}.${randomToken(6)}@${domain}>`;
      const atts = await this.db.selectFrom('attachments').selectAll().where('message_id', '=', msg.id).execute();
      const body = settings.signature ? `${msg.body_text}\n\n${settings.signature}` : msg.body_text;
      const mail: OutgoingMail = {
        from: this.fromHeader(settings, store.name),
        to: contact.email,
        subject: replySubject(conv.subject, conv.number),
        text: body,
        html: textToHtml(body),
        messageId: outId,
        inReplyTo: last?.email_message_id ?? undefined,
        references: refs.length ? refs : undefined,
        attachments: await Promise.all(atts.map(async (a) => ({ filename: a.filename, contentType: a.content_type, content: await this.files.read(a.file_key) }))),
      };
      await this.transport(channel).sendMail(mail);
      metrics.emailSent.inc({ outcome: 'sent' });
      await this.conversations.markDelivery(msg.id, 'sent', null, outId);
      return { to: contact.email };
    } catch (e) {
      const final = e instanceof PermanentJobError || attempt >= maxAttempts;
      metrics.emailSent.inc({ outcome: final ? 'failed' : 'retry' });
      if (final) await this.conversations.markDelivery(msg.id, 'failed', e instanceof Error ? e.message : String(e));
      throw e;
    }
  }

  /**
   * Widget replies the visitor did not see in time go out by email (when
   * they left one and the store has an email channel).
   */
  async widgetFollowup(messageId: string) {
    const msg = await this.conversations.messageRow(messageId);
    const conv = await this.conversations.row(msg.conversation_id);
    if (conv.customer_last_seen_at && conv.customer_last_seen_at >= msg.created_at) return { skipped: 'seen in the widget' };
    const contact = await this.customers.contactEmail(conv.customer_id);
    if (!contact) return { skipped: 'no email left' };
    const store = await this.stores.getRow(conv.store_id);
    const text = `${msg.body_text}\n\n—\nThis is a reply to your chat with ${store.name}. You can answer this email to continue.`;
    const sent = await this.sendFromStore(conv.store_id, contact.email, replySubject(conv.subject ?? `Your chat with ${store.name}`, conv.number), text, msg.id);
    if (!sent) return { skipped: 'store has no usable email channel' };
    return { to: contact.email };
  }

  /**
   * Send a standalone email from the store's first active email channel
   * (widget follow-ups, CSAT surveys). False when the store has none.
   */
  async sendFromStore(storeId: string, to: string, subject: string, text: string, idSeed: string): Promise<boolean> {
    const channel = await this.db
      .selectFrom('channels')
      .selectAll()
      .where('store_id', '=', storeId)
      .where('kind', '=', 'email')
      .where('is_active', '=', 1)
      .orderBy('created_at')
      .executeTakeFirst();
    if (!channel) return false;
    const settings = parseJson<EmailChannelSettings>(channel.settings, {} as EmailChannelSettings);
    if (!settings.address) return false;
    const store = await this.stores.getRow(storeId);
    const domain = settings.address.split('@')[1] ?? 'chathound.local';
    await this.transport(channel).sendMail({
      from: this.fromHeader(settings, store.name),
      to,
      subject,
      text,
      html: textToHtml(text),
      messageId: `<${idSeed.toLowerCase()}.${randomToken(4)}@${domain}>`,
      attachments: [],
    });
    return true;
  }

  // ---------- IMAP (secondary inbound path) ----------
  private fetcher(): ImapFetcher {
    return this.cfg.fakeExternal ? fakeImapFetch : imapFetch;
  }

  /** Job: fetch new mail of one channel's IMAP mailbox and ingest it. Messages stay in the mailbox. */
  async pollImap(channelId: string) {
    const channel = await this.stores.channelRow(channelId);
    const settings = parseJson<EmailChannelSettings>(channel.settings, {} as EmailChannelSettings);
    if (channel.kind !== 'email' || channel.is_active !== 1 || !settings.imap) return { skipped: 'no IMAP' };
    const secrets = this.stores.channelSecrets(channel);
    const state = { uidValidity: channel.imap_uid_validity === null ? null : String(channel.imap_uid_validity), lastUid: channel.imap_last_uid === null ? null : Number(channel.imap_last_uid) };
    let accepted = 0;
    try {
      // First poll (no cursor yet, or the mailbox was recreated): take the recent window in one go,
      // then start from the mailbox's end. Old mail outside the window must never come in later just
      // because its UID is high (migrated or re-imported mailboxes have plenty of those).
      const firstPoll = state.lastUid === null;
      const batch = await this.fetcher()({ ...settings.imap, password: secrets.imapPassword ?? '' }, state, { firstDays: 3, max: firstPoll ? 2000 : 200 });
      const fresh = firstPoll || batch.uidValidity !== state.uidValidity;
      let lastUid = fresh ? null : state.lastUid;
      for (const m of batch.messages) {
        try {
          const r = await this.ingestRaw(channel, m.source);
          if (r.status === 'accepted') accepted++;
        } catch (e) {
          this.logger.warn(`IMAP message ${m.uid} on ${channel.name} skipped: ${e instanceof Error ? e.message : e}`);
        }
        lastUid = Math.max(lastUid ?? 0, m.uid);
        // Incremental polls save progress per message (a crash does not re-import; duplicates are ignored
        // anyway). A first poll saves only at the end: if it dies, it simply runs again.
        if (!fresh) await this.db.updateTable('channels').set({ imap_uid_validity: batch.uidValidity, imap_last_uid: lastUid }).where('id', '=', channel.id).execute();
      }
      const cursor = fresh ? Math.max(lastUid ?? 0, batch.highestUid) : (lastUid ?? batch.highestUid);
      await this.db
        .updateTable('channels')
        .set({ imap_uid_validity: batch.uidValidity, imap_last_uid: cursor, imap_last_poll_at: new Date(), imap_error: null })
        .where('id', '=', channel.id)
        .execute();
      return { fetched: batch.messages.length, accepted };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await this.db.updateTable('channels').set({ imap_last_poll_at: new Date(), imap_error: message.slice(0, 2000) }).where('id', '=', channel.id).execute();
      throw e;
    }
  }

  /** Queue a poll for every active email channel with IMAP set up (scheduler). */
  async scheduleImapPolls() {
    const rows = await this.db.selectFrom('channels').select(['id', 'settings']).where('kind', '=', 'email').where('is_active', '=', 1).execute();
    for (const r of rows) {
      if (!parseJson<EmailChannelSettings>(r.settings, {} as EmailChannelSettings).imap) continue;
      await this.jobs.enqueue('email.imap_poll', { channelId: r.id }, { dedupeKey: `imap:${r.id}` });
    }
  }

  /** Check SMTP settings by connecting (no mail sent). */
  async testSmtp(channelId: string) {
    const channel = await this.stores.channelRow(channelId);
    if (channel.kind !== 'email') throw invalid('Not an email channel');
    if (this.cfg.fakeExternal) return { ok: true };
    const settings = parseJson<EmailChannelSettings>(channel.settings, {} as EmailChannelSettings);
    if (!settings.smtp?.host) throw invalid('No SMTP server configured');
    const secrets = this.stores.channelSecrets(channel);
    const t = nodemailer.createTransport({
      host: settings.smtp.host,
      port: settings.smtp.port,
      secure: settings.smtp.secure,
      auth: settings.smtp.username ? { user: settings.smtp.username, pass: secrets.smtpPassword ?? '' } : undefined,
      connectionTimeout: 10_000,
    });
    try {
      await t.verify();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  // ---------- deliverability self-check ----------

  /** TXT lookup that treats "no such record" as empty and never hangs the request. */
  private async txt(name: string): Promise<string[][]> {
    try {
      return await Promise.race([
        resolveTxt(name),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('DNS lookup timed out')), 5000)),
      ]);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === 'ENOTFOUND' || code === 'ENODATA') return [];
      throw invalid(`DNS lookup for ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Check SPF / DKIM / DMARC DNS records for a sending domain. */
  async deliverability(domainInput: string, selector?: string): Promise<DeliverabilityReport> {
    const domain = normaliseDomain(domainInput);
    if (!domain) throw invalid('Enter a domain like yourstore.com (or the full support address)');
    const sel = selector?.trim().toLowerCase() || null;
    if (sel && !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(sel)) throw invalid('DKIM selector is a short name like "google" or "selector1"');
    const [root, dmarc, dkim] = await Promise.all([
      this.txt(domain),
      this.txt(`_dmarc.${domain}`),
      sel ? this.txt(`${sel}._domainkey.${domain}`) : Promise.resolve(null),
    ]);
    return { domain, spf: evaluateSpf(domain, root), dkim: evaluateDkim(domain, sel, dkim), dmarc: evaluateDmarc(domain, dmarc) };
  }

  /** Send one test message through an email channel's SMTP settings. */
  async sendTestEmail(channelId: string, to: string) {
    const channel = await this.stores.channelRow(channelId);
    if (channel.kind !== 'email') throw invalid('Not an email channel');
    const target = String(to ?? '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) throw invalid('Enter the address the test mail should go to');
    const settings = parseJson<EmailChannelSettings>(channel.settings, {} as EmailChannelSettings);
    if (!settings.address) throw invalid('This email channel has no support address yet');
    const store = await this.stores.getRow(channel.store_id);
    const domain = settings.address.split('@')[1] ?? 'chathound.local';
    const text = `This is a test message from ${store.name} (ChatHound). If you can read it, outgoing mail from ${settings.address} works. Check that it did not land in spam, and run the SPF/DKIM/DMARC check in Settings \u2192 Channels if it did.`;
    try {
      await this.transport(channel).sendMail({
        from: this.fromHeader(settings, store.name),
        to: target,
        subject: `Test message from ${store.name}`,
        text,
        html: textToHtml(text),
        messageId: `<test.${randomToken(6)}@${domain}>`,
        attachments: [],
      });
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    return { ok: true, to: target };
  }
}
