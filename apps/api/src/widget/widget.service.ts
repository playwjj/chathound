import { SYSTEM_ACTOR } from '../auth/actor.js';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import type { ChannelRow } from '../db/schema.js';
import { ApiError, invalid, notFound } from '../common/errors.js';
import { randomToken, sha256 } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { DEFAULT_WIDGET_SETTINGS, type WidgetChannelSettings } from '../stores/stores.service.js';
import { isOpen, type BusinessHours } from '../stores/business-hours.js';
import { CsatService } from '../csat/csat.service.js';
import { AttachmentsService } from '../conversations/attachments.service.js';
import { StoresService } from '../stores/stores.service.js';
import { AttributesService } from '../attributes/attributes.service.js';
import { AuditService } from '../audit/audit.service.js';
import { checkIdentity } from './identity.js';

export interface IdentifyInput {
  name?: string;
  email?: string;
  /** Signed identity from the store page (see identity.ts). */
  identifierHash?: string;
  expires?: number;
  /** Customer attributes marked visitor-editable. */
  customAttributes?: Record<string, unknown>;
}

/** What visitors may upload: photos (damaged item, wrong size label) and PDFs (receipts). */
export const VISITOR_FILE_TYPES = /^(image\/(png|jpeg|gif|webp|heic|heif)|application\/pdf)$/;
export const VISITOR_FILE_MAX = 10 * 1024 * 1024;

export const RETURN_REASONS = {
  wrong_size: 'Wrong size or fit',
  damaged: 'Arrived damaged or faulty',
  not_as_described: 'Not as described',
  wrong_item: 'Wrong item sent',
  changed_mind: 'Changed my mind',
  other: 'Other',
} as const;
export type ReturnReason = keyof typeof RETURN_REASONS;

export interface Visitor {
  channel: ChannelRow;
  settings: WidgetChannelSettings;
  customerId: string;
  /** The customer_identities row of this visitor token (this browser only). */
  identityId?: string;
}

/**
 * Public widget API. A visitor is identified by a random token kept in the
 * browser (stored hashed); it is the visitor's only credential. Anonymous
 * visitors are separate customers and never see order data.
 */
@Injectable()
export class WidgetService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly customers: CustomersService,
    private readonly conversations: ConversationsService,
    private readonly limiter: RateLimiter,
    private readonly csat: CsatService,
    private readonly attachments: AttachmentsService,
    private readonly stores: StoresService,
    private readonly attributes: AttributesService,
    private readonly audit: AuditService,
  ) {}

  async channel(publicKey: string, origin: string | undefined) {
    const channel = await this.db.selectFrom('channels').selectAll().where('public_key', '=', publicKey).where('kind', '=', 'widget').executeTakeFirst();
    if (!channel || channel.is_active !== 1) throw notFound('Widget');
    const settings = { ...DEFAULT_WIDGET_SETTINGS, ...parseJson<Partial<WidgetChannelSettings>>(channel.settings, {}) };
    if (settings.allowedOrigins.length && (!origin || !settings.allowedOrigins.includes(origin.replace(/\/+$/, '')))) {
      throw new ApiError(HttpStatus.FORBIDDEN, 'origin_not_allowed', 'This website may not use this chat widget');
    }
    return { channel, settings };
  }

  async config(publicKey: string, origin: string | undefined) {
    const { channel, settings } = await this.channel(publicKey, origin);
    const store = await this.db.selectFrom('stores').select(['name', 'timezone', 'business_hours']).where('id', '=', channel.store_id).executeTakeFirstOrThrow();
    const published =
      settings.articleSuggestions !== false &&
      !!(await this.db.selectFrom('kb_articles').select('id').where('store_id', '=', channel.store_id).where('is_public', '=', 1).where('is_active', '=', 1).limit(1).executeTakeFirst());
    // Customer attributes the store lets visitors fill in: extra fields in the contact form.
    const contactFields = (await this.attributes.list('customer'))
      .filter((d) => d.visitorEditable)
      .slice(0, 6)
      .map((d) => ({ key: d.key, label: d.label, type: d.type, options: d.options, description: d.description }));
    return {
      storeName: store.name,
      contactFields,
      color: settings.color,
      position: settings.position,
      greeting: settings.greeting,
      greetingRules: settings.greetingRules ?? [],
      requireEmail: settings.requireEmail,
      offlineMode: settings.offlineMode,
      returnRequests: settings.returnRequests !== false,
      articles: published,
      online: isOpen(parseJson<BusinessHours | null>(store.business_hours, null), store.timezone),
    };
  }

  /** New visitor token (or confirm an existing one). */
  async session(publicKey: string, origin: string | undefined, ip: string | null, token?: string) {
    const { channel } = await this.channel(publicKey, origin);
    if (token) {
      const v = await this.visitorByToken(channel, token);
      if (v) return { visitorToken: token };
    }
    await this.limiter.enforce(`widget-session:${ip}`, 30, 3600_000, 'chat sessions');
    const fresh = `wv_${randomToken(24)}`;
    await this.customers.findOrCreateVisitor(channel.store_id, sha256(fresh));
    return { visitorToken: fresh };
  }

  private async visitorByToken(channel: ChannelRow, token: string) {
    if (!token?.startsWith('wv_')) return null;
    return this.db
      .selectFrom('customer_identities')
      .select(['id', 'customer_id'])
      .where('store_id', '=', channel.store_id)
      .where('kind', '=', 'widget')
      .where('value', '=', sha256(token))
      .executeTakeFirst();
  }

  async visitor(publicKey: string, origin: string | undefined, token: string | undefined): Promise<Visitor> {
    const { channel, settings } = await this.channel(publicKey, origin);
    const ident = token ? await this.visitorByToken(channel, token) : null;
    if (!ident) throw new ApiError(HttpStatus.UNAUTHORIZED, 'unauthorized', 'Unknown visitor; start a new session');
    return { channel, settings, customerId: ident.customer_id, identityId: ident.id };
  }

  /** The visitor's current conversation on this channel (latest that is not resolved). */
  private async currentConversation(v: Visitor) {
    return this.db
      .selectFrom('conversations')
      .select(['id', 'status'])
      .where('customer_id', '=', v.customerId)
      .where('channel_id', '=', v.channel.id)
      .where('status', '!=', 'resolved')
      .orderBy('last_message_at', 'desc')
      .executeTakeFirst();
  }

  /** seen=false: background poll with the panel closed; does not count as the visitor having read replies. */
  /** The latest conversation, resolved or not: the visitor keeps seeing the thread (and can rate it). */
  private async latestConversation(v: Visitor) {
    return this.db
      .selectFrom('conversations')
      .select(['id', 'status'])
      .where('customer_id', '=', v.customerId)
      .where('channel_id', '=', v.channel.id)
      .orderBy('last_message_at', 'desc')
      .executeTakeFirst();
  }

  async messages(v: Visitor, seen = true) {
    const conv = await this.latestConversation(v);
    if (!conv) return { conversationId: null, messages: [], rating: { asked: false, rating: null } };
    if (seen) await this.db.updateTable('conversations').set({ customer_last_seen_at: new Date() }).where('id', '=', conv.id).execute();
    const msgs = await this.conversations.messages(conv.id, { publicOnly: true });
    return { conversationId: conv.id, status: conv.status, messages: msgs.map((m) => this.publicMessage(m)), rating: await this.csat.widgetState(conv.id) };
  }

  publicMessage(m: { id: string; direction: string; senderType: string; senderName: string | null; text: string; createdAt: Date; attachments: Array<{ id: string; filename: string; contentType: string }> }) {
    return {
      id: m.id,
      from: m.direction === 'in' ? 'visitor' : m.senderType === 'ai_auto' ? 'bot' : 'agent',
      // Agent first names only; never internal details.
      name: m.direction === 'in' ? null : m.senderType === 'ai_auto' ? 'AI assistant' : m.senderType === 'system' ? null : (m.senderName ?? '').split(/\s+/)[0] || null,
      text: m.text,
      attachments: m.attachments.map((a) => ({ id: a.id, filename: a.filename, contentType: a.contentType })),
      createdAt: m.createdAt,
    };
  }

  async upload(v: Visitor, ip: string | null, file: { filename: string; contentType: string; content: Buffer }) {
    await this.limiter.enforce(`widget-upload:${v.customerId}`, 20, 3600_000, 'uploads');
    await this.limiter.enforce(`widget-upload-ip:${ip}`, 40, 3600_000, 'uploads');
    const a = await this.attachments.create(v.channel.store_id, file, { uploadedBy: `visitor:${v.customerId}`, maxBytes: VISITOR_FILE_MAX, types: VISITOR_FILE_TYPES });
    return { id: a.id, filename: a.filename, contentType: a.contentType };
  }

  /** A file of a customer-visible message in the visitor's own conversations. */
  async attachmentForVisitor(v: Visitor, id: string) {
    const a = await this.db
      .selectFrom('attachments')
      .innerJoin('messages', 'messages.id', 'attachments.message_id')
      .innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
      .select(['attachments.filename', 'attachments.content_type', 'attachments.file_key'])
      .where('attachments.id', '=', id)
      .where('messages.kind', '=', 'message')
      .where('conversations.customer_id', '=', v.customerId)
      .where('conversations.channel_id', '=', v.channel.id)
      .executeTakeFirst();
    if (!a) throw notFound('Attachment');
    return { filename: a.filename, contentType: a.content_type, content: await this.attachments.read(a.file_key) };
  }

  async send(v: Visitor, ip: string | null, dto: { text: string; name?: string; email?: string; attachmentIds?: string[] }) {
    const text = dto.text.trim();
    if (!text && !dto.attachmentIds?.length) throw invalid('Message is empty');
    await this.limiter.enforce(`widget-msg:${v.customerId}`, 20, 60_000, 'messages');
    await this.limiter.enforce(`widget-msg-ip:${ip}`, 60, 60_000, 'messages');
    if (dto.name || dto.email) await this.customers.recordClaim(v.customerId, { name: dto.name, email: dto.email });
    if (v.settings.requireEmail && !(await this.customers.contactEmail(v.customerId))) {
      throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'email_required', 'Please leave your email address first');
    }
    const conv = await this.currentConversation(v);
    if (!conv) await this.limiter.enforce(`widget-conv-ip:${ip}`, 10, 3600_000, 'new conversations');
    const customer = await this.customers.row(v.customerId);
    const res = await this.conversations.ingestInbound({
      storeId: v.channel.store_id,
      channelId: v.channel.id,
      customerId: v.customerId,
      conversationId: conv?.id ?? null,
      subject: conv ? null : (text || 'Attachment').slice(0, 120),
      text: text.slice(0, 5000),
      senderName: customer.name,
      attachmentIds: dto.attachmentIds,
      attachmentOwner: `visitor:${v.customerId}`,
    });
    return { conversationId: res.conversationId, messageId: res.messageId };
  }

  /**
   * "Return or exchange" form. Becomes the visitor's message (so the AI and
   * agents see it like any other), tagged return-request. Whether the order
   * number and email match a synced order goes into an internal note for the
   * agent only: visitors are anonymous and never see order data. Approving
   * the return stays with people.
   */
  async returnRequest(
    v: Visitor,
    ip: string | null,
    dto: { orderNumber: string; email: string; items: string; reason: ReturnReason; resolution: 'refund' | 'exchange'; note?: string; attachmentIds?: string[] },
  ) {
    if (v.settings.returnRequests === false) throw new ApiError(HttpStatus.NOT_FOUND, 'not_found', 'Return requests are not available here');
    await this.limiter.enforce(`widget-return:${ip}`, 10, 3600_000, 'return requests');
    const number = dto.orderNumber.trim().replace(/^#/, '');
    const email = dto.email.trim().toLowerCase();
    const lines = [
      `Return request (${dto.resolution === 'exchange' ? 'exchange' : 'refund'})`,
      `Order: #${number}`,
      `Items: ${dto.items.trim()}`,
      `Reason: ${RETURN_REASONS[dto.reason]}`,
      ...(dto.note?.trim() ? [`Note: ${dto.note.trim()}`] : []),
    ];
    const sent = await this.send(v, ip, { text: lines.join('\n'), email, attachmentIds: dto.attachmentIds });
    await this.conversations.addTags(sent.conversationId, ['return-request']);

    const orders = await this.db.selectFrom('order_snapshots').selectAll().where('store_id', '=', v.channel.store_id).where('order_number', 'in', [`#${number}`, number]).execute();
    const match = orders.find((o) => (o.email ?? '').toLowerCase() === email);
    let check: string;
    if (match) {
      const items = parseJson<Array<{ title?: string; quantity?: number }>>(match.line_items, [])
        .map((i) => `${i.quantity ?? 1}× ${i.title ?? '?'}`)
        .join(', ');
      const placed = match.placed_at ? new Date(match.placed_at).toISOString().slice(0, 10) : 'unknown date';
      check = `✓ Order ${match.order_number} matches the email given (placed ${placed}, ${match.fulfillment_status ?? match.status ?? 'status unknown'}; ${items || 'no items'}).`;
    } else if (orders.length) {
      check = `⚠ Order #${number} exists but the email given (${email}) does not match it. Verify the customer before acting.`;
    } else {
      check = `⚠ Order #${number} is not among the synced orders. Check it in the store admin.`;
    }
    await this.conversations.note({ ...SYSTEM_ACTOR, name: 'ChatHound' }, sent.conversationId, { text: `Return request check: ${check}` });
    return sent;
  }

  async rate(v: Visitor, ip: string | null, dto: { rating: number; comment?: string }) {
    await this.limiter.enforce(`widget-rate:${ip}`, 20, 3600_000, 'ratings');
    const conv = await this.latestConversation(v);
    if (!conv) throw invalid('Nothing to rate');
    return this.csat.answerFromWidget(conv.id, dto);
  }

  /**
   * The visitor says who they are. With a valid signature from the store page
   * (the shop vouches for its logged-in customer), the visitor becomes that
   * verified customer: order questions work in the chat. Without one, or when
   * the signature is wrong or expired, the email is only an unverified claim.
   */
  async identify(v: Visitor, ip: string | null, dto: IdentifyInput) {
    // Validate visitor-set attributes first: a refused value must not leave the identity half-applied.
    const attrs = dto.customAttributes && Object.keys(dto.customAttributes).length ? dto.customAttributes : null;
    if (attrs) await this.attributes.checkVisitorValues(attrs);
    let customerId = v.customerId;
    let verified = false;
    if (dto.identifierHash !== undefined) {
      if (!dto.email || dto.expires === undefined) throw invalid('A signed identity needs email, expires and identifierHash');
      const secret = this.stores.identitySecret(v.channel);
      if (!secret) throw invalid('Identity verification is not set up for this widget');
      const result = checkIdentity(secret, dto.email, dto.expires, dto.identifierHash);
      // Bounded failures per address (successes are not limited): signatures cannot be brute-forced.
      if (result !== 'ok') await this.limiter.enforce(`widget-identity-fail:${ip}`, 30, 3600_000, 'identity checks');
      if (result === 'ok') {
        customerId = await this.adoptVerified(v, dto.email, dto.name);
        verified = true;
      } else {
        await this.audit.record(
          { kind: 'system', id: 'widget', name: 'widget', userId: null, permissions: [], ip },
          { action: 'widget.identity_rejected', entityType: 'channel', entityId: v.channel.id, changes: { reason: result } },
        );
      }
    }
    if (!verified) await this.customers.recordClaim(v.customerId, { name: dto.name, email: dto.email });
    if (attrs) await this.attributes.setFromVisitor(customerId, attrs);
    return { ok: true, verified };
  }

  /**
   * Point this visitor at the verified customer for the email. An anonymous
   * visitor's chats move along (same person, vouched for by the store); a
   * visitor already bound to another verified customer (shared device, a
   * different shopper logged in) keeps those chats where they are.
   */
  private async adoptVerified(v: Visitor, email: string, name?: string) {
    const target = await this.customers.findOrCreateByEmail(v.channel.store_id, email, name ?? null);
    if (target.id === v.customerId) return target.id;
    const current = await this.db.selectFrom('customers').select(['id', 'email']).where('id', '=', v.customerId).executeTakeFirstOrThrow();
    const anonymous = !current.email;
    await this.db.transaction().execute(async (trx) => {
      // Only this browser's token moves: the previous customer's other devices stay theirs.
      if (!v.identityId) throw invalid('Unknown visitor; start a new session');
      await trx.updateTable('customer_identities').set({ customer_id: target.id }).where('id', '=', v.identityId).where('kind', '=', 'widget').execute();
      if (anonymous) {
        await trx.updateTable('conversations').set({ customer_id: target.id }).where('customer_id', '=', v.customerId).where('channel_id', '=', v.channel.id).execute();
        await trx.deleteFrom('customer_identities').where('customer_id', '=', v.customerId).where('kind', '=', 'email_claim').execute();
        const left = await trx.selectFrom('conversations').select('id').where('customer_id', '=', v.customerId).limit(1).executeTakeFirst();
        const ids = await trx.selectFrom('customer_identities').select('id').where('customer_id', '=', v.customerId).limit(1).executeTakeFirst();
        if (!left && !ids) await trx.deleteFrom('customers').where('id', '=', v.customerId).execute();
      }
    });
    await this.audit.record(
      { kind: 'system', id: 'widget', name: 'widget', userId: null, permissions: [], ip: null },
      { action: 'widget.identity_verified', entityType: 'customer', entityId: target.id, changes: { channelId: v.channel.id, fromVisitor: v.customerId, movedChats: anonymous } },
    );
    return target.id;
  }

  async markSeen(v: Visitor) {
    await this.db.updateTable('conversations').set({ customer_last_seen_at: new Date() }).where('customer_id', '=', v.customerId).where('channel_id', '=', v.channel.id).where('status', '!=', 'resolved').execute();
  }

  async visitorConversationIds(v: Visitor): Promise<string[]> {
    const rows = await this.db.selectFrom('conversations').select('id').where('customer_id', '=', v.customerId).where('channel_id', '=', v.channel.id).execute();
    return rows.map((r) => r.id);
  }
}
