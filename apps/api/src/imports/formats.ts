import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { htmlToText, sanitizeHtml } from '../email/text.js';

/**
 * One message of a history import, whatever the source format.
 * For CSV/JSON the conversation is given (`conversationKey`); for MBOX it is
 * worked out from the email threading headers.
 */
export interface ImportRecord {
  conversationKey: string | null;
  /** Stable id used to skip messages already imported (re-runs are safe). */
  externalId: string;
  createdAt: Date;
  direction: 'in' | 'out';
  customerEmail: string | null;
  customerName: string | null;
  /** Agent name for outbound messages. */
  author: string | null;
  subject: string | null;
  text: string;
  html: string | null;
  /** Conversation status after import (CSV/JSON); default resolved. */
  status?: string | null;
  tags?: string[];
  email?: { messageId: string | null; inReplyTo: string | null; references: string[] };
  attachments?: Array<{ filename: string; contentType: string; content: Buffer }>;
}

/**
 * Raw messages of an mbox file, streamed. Messages start at "From " lines
 * (after a blank line or at the top); ">From " quoting (mboxrd) is undone.
 */
export async function* readMbox(path: string): AsyncGenerator<Buffer> {
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  let lines: string[] = [];
  let prevBlank = true;
  for await (const line of rl) {
    if (line.startsWith('From ') && prevBlank) {
      if (lines.length) yield Buffer.from(lines.join('\r\n'));
      lines = [];
      prevBlank = false;
      continue;
    }
    lines.push(/^>+From /.test(line) ? line.slice(1) : line);
    prevBlank = line === '';
  }
  if (lines.some((l) => l.trim())) yield Buffer.from(lines.join('\r\n'));
}

/** RFC 4180 CSV (quoted fields, doubled quotes, newlines inside quotes, BOM). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  return rows;
}

function parseDate(v: unknown, where: string): Date {
  const d = new Date(String(v ?? ''));
  if (Number.isNaN(d.getTime())) throw new Error(`${where}: invalid date "${v}"`);
  return d;
}

function direction(v: unknown, where: string): 'in' | 'out' {
  const s = String(v ?? '').trim().toLowerCase();
  if (['in', 'inbound', 'customer', 'incoming', 'false', 'no', '0'].includes(s)) return 'in';
  if (['out', 'outbound', 'agent', 'outgoing', 'reply', 'true', 'yes', '1'].includes(s)) return 'out';
  throw new Error(`${where}: direction must be in or out, got "${v}"`);
}

/** Help Scout / Gorgias statuses → ChatHound statuses. */
export function normaliseStatus(v: unknown): string | null {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return null;
  if (['closed', 'solved', 'resolved', 'spam', 'deleted'].includes(s)) return 'resolved';
  if (['active', 'open', 'new'].includes(s)) return 'open';
  if (['pending', 'on-hold', 'on_hold', 'snoozed'].includes(s)) return 'pending';
  return s;
}

function tagList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((t) => String((t as any)?.tag ?? (t as any)?.name ?? t).trim().toLowerCase()).filter(Boolean);
  return String(v ?? '').split(/[;,]/).map((t) => t.trim().toLowerCase()).filter(Boolean);
}

/**
 * CSV, one row per message (or per ticket for metadata exports). The generic
 * columns are conversation_id, created_at, direction (in/out),
 * customer_email, body (+ optional message_id, customer_name, author,
 * subject, status, tags). Help Scout report exports and Gorgias ticket /
 * analytics exports are recognised by their column names and mapped:
 *   Help Scout: ID / Conversation #, Created on, Customer name,
 *     Customer email address, Subject, Status, Tags, Assignee
 *   Gorgias: Ticket ID, Creation date, Customer email, Customer name,
 *     Subject, Tags, Assignee name, Message text (analytics drill-down)
 * Those UI exports carry no message bodies (Gorgias analytics has the public
 * message text in one column); a row without a body imports as one inbound
 * message holding the subject. For full thread history use the API JSON
 * shapes readJson understands.
 */
export const CSV_COLUMNS = ['conversation_id', 'message_id', 'created_at', 'direction', 'customer_email', 'customer_name', 'author', 'subject', 'body', 'status', 'tags'];

const CSV_ALIASES: Record<string, string[]> = {
  conversation_id: ['conversation_id', 'ticket_id', 'conversation_#', 'conversation_number', 'id', 'number'],
  message_id: ['message_id'],
  created_at: ['created_at', 'creation_date', 'created_on', 'created_datetime', 'created', 'date'],
  direction: ['direction', 'from_agent'],
  customer_email: ['customer_email', 'customer_email_address', 'customer_email_addresses', 'email'],
  customer_name: ['customer_name', 'name'],
  author: ['author', 'assignee_name', 'assignee', 'agent', 'sender_name'],
  subject: ['subject'],
  body: ['body', 'message_text', 'message', 'text', 'content'],
  status: ['status'],
  tags: ['tags'],
};

export async function* readCsv(path: string): AsyncGenerator<ImportRecord> {
  const rows = parseCsv(await readFile(path, 'utf8'));
  if (!rows.length) return;
  const header = rows[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const col = (name: string) => {
    for (const alias of CSV_ALIASES[name] ?? [name]) {
      const i = header.indexOf(alias);
      if (i >= 0) return i;
    }
    return -1;
  };
  for (const req of ['conversation_id', 'created_at', 'customer_email']) {
    if (col(req) < 0) throw new Error(`CSV is missing the column "${req}" (expected: ${CSV_COLUMNS.join(', ')}; Help Scout and Gorgias export columns are also recognised)`);
  }
  if (col('body') < 0 && col('subject') < 0) throw new Error('CSV has neither a "body" nor a "subject" column: nothing to import');
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]!;
    const get = (name: string) => (col(name) >= 0 ? (r[col(name)] ?? '').trim() : '');
    const where = `CSV row ${i + 1}`;
    const conv = get('conversation_id');
    if (!conv) throw new Error(`${where}: conversation_id is empty`);
    const body = get('body');
    const subject = get('subject') || null;
    yield {
      conversationKey: conv,
      externalId: get('message_id') || `${conv}#${i}`,
      createdAt: parseDate(get('created_at'), where),
      direction: get('direction') ? direction(get('direction'), where) : 'in',
      customerEmail: get('customer_email') || null,
      customerName: get('customer_name') || null,
      author: get('author') || null,
      subject,
      // Metadata-only export row: keep the subject as the opening message.
      text: body || subject || '(no text)',
      html: null,
      status: normaliseStatus(get('status')),
      tags: tagList(get('tags')),
    };
  }
}

function attachmentNote(names: string[]): string {
  return names.length ? `\n[Attachments in the original system: ${names.join(', ')}]` : '';
}

/** Help Scout Inbox API 2.0 conversation (threads embedded). */
function* helpScoutRecords(c: any): Generator<ImportRecord> {
  const key = String(c.id ?? c.number ?? '');
  const cust = c.primaryCustomer ?? c.customer ?? {};
  const customerName = [cust.first, cust.last].filter(Boolean).join(' ') || cust.name || null;
  const threads = c._embedded?.threads ?? c.threads ?? [];
  for (const [i, th] of threads.entries()) {
    const type = String(th.type ?? '').toLowerCase();
    if (!['customer', 'message', 'chat', 'note', 'reply'].includes(type)) continue; // line items, workflow events…
    const html = th.body ? sanitizeHtml(String(th.body)) : null;
    const text = (html ? htmlToText(html) : '') || '(no text)';
    const names = (th.attachments ?? []).map((a: any) => a.filename ?? a.name).filter(Boolean);
    yield {
      conversationKey: `helpscout:${key}`,
      externalId: th.id !== undefined ? `hs-${th.id}` : `${key}#${i}`,
      createdAt: parseDate(th.createdAt ?? c.createdAt, `Help Scout conversation ${key} thread ${i + 1}`),
      direction: type === 'customer' || type === 'chat' ? 'in' : 'out',
      customerEmail: cust.email ?? null,
      customerName,
      author: type === 'customer' ? null : [th.createdBy?.first, th.createdBy?.last].filter(Boolean).join(' ') || th.createdBy?.email || null,
      subject: c.subject ?? null,
      text: (type === 'note' ? `[Internal note] ${text}` : text) + attachmentNote(names),
      html,
      status: normaliseStatus(c.status),
      tags: tagList(c.tags),
    };
  }
}

/** Gorgias API ticket (messages embedded, or a bare message list). */
function* gorgiasRecords(t: any): Generator<ImportRecord> {
  const key = String(t.id ?? '');
  const cust = t.customer ?? {};
  const messages = t.messages ?? [];
  for (const [i, m] of messages.entries()) {
    const html = m.body_html ? sanitizeHtml(String(m.body_html)) : null;
    const text = String(m.body_text ?? '').trim() || (html ? htmlToText(html) : '') || '(no text)';
    const names = (m.attachments ?? []).map((a: any) => a.name ?? a.filename).filter(Boolean);
    const fromAgent = m.from_agent === true || m.from_agent === 'true';
    yield {
      conversationKey: `gorgias:${key}`,
      externalId: m.id !== undefined ? `g-${m.id}` : `${key}#${i}`,
      createdAt: parseDate(m.created_datetime ?? m.created_at ?? t.created_datetime, `Gorgias ticket ${key} message ${i + 1}`),
      direction: fromAgent ? 'out' : 'in',
      customerEmail: cust.email ?? m.sender?.email ?? null,
      customerName: cust.name ?? null,
      author: fromAgent ? (m.sender?.name ?? m.user?.name ?? null) : null,
      subject: t.subject ?? null,
      text: (m.is_internal_note ? `[Internal note] ${text}` : text) + attachmentNote(names),
      html,
      status: normaliseStatus(t.status),
      tags: tagList(t.tags),
    };
  }
}

function isHelpScout(c: any): boolean {
  return !!(c && (c.primaryCustomer || c._embedded?.threads || (Array.isArray(c.threads) && c.threads.some((t: any) => t && 'createdBy' in t))));
}
function isGorgias(c: any): boolean {
  return !!(c && Array.isArray(c.messages) && c.messages.some((m: any) => m && ('from_agent' in m || 'body_text' in m || 'created_datetime' in m)));
}

/**
 * JSON history: the generic shape ({ conversations: [...] } or a list, or
 * NDJSON; a conversation: { id, subject?, status?, tags?, customer: { email,
 * name? }, messages: [{ id?, createdAt, direction, author?, body, html? }] }),
 * plus Help Scout Inbox API 2.0 exports ({ _embedded: { conversations } },
 * threads embedded) and Gorgias API ticket exports ({ data: [...] } or a
 * list, messages embedded). Internal notes import as agent messages marked
 * "[Internal note]"; attachment binaries are not in these exports, so file
 * names are noted in the message text.
 */
export async function* readJson(path: string): AsyncGenerator<ImportRecord> {
  const raw = (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').trim();
  let conversations: any[];
  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      conversations = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.conversations)
          ? parsed.conversations
          : Array.isArray(parsed._embedded?.conversations)
            ? parsed._embedded.conversations
            : Array.isArray(parsed.data)
              ? parsed.data
              : Array.isArray(parsed.tickets)
                ? parsed.tickets
                : [parsed];
    } catch {
      conversations = raw.split(/\r?\n/).filter((l) => l.trim()).map((l, i) => {
        try {
          return JSON.parse(l);
        } catch {
          throw new Error(`NDJSON line ${i + 1} is not valid JSON`);
        }
      });
    }
  } else throw new Error('Not a JSON file');
  for (const [ci, c] of conversations.entries()) {
    if (isHelpScout(c)) {
      yield* helpScoutRecords(c);
      continue;
    }
    if (isGorgias(c)) {
      yield* gorgiasRecords(c);
      continue;
    }
    const key = String(c?.id ?? `conversation-${ci + 1}`);
    const where = `conversation ${key}`;
    if (!Array.isArray(c?.messages) || !c.messages.length) throw new Error(`${where}: no messages`);
    for (const [mi, m] of c.messages.entries()) {
      yield {
        conversationKey: key,
        externalId: m.id !== undefined ? String(m.id) : `${key}#${mi}`,
        createdAt: parseDate(m.createdAt ?? m.created_at, `${where} message ${mi + 1}`),
        direction: direction(m.direction, `${where} message ${mi + 1}`),
        customerEmail: c.customer?.email ?? null,
        customerName: c.customer?.name ?? null,
        author: m.author ?? null,
        subject: c.subject ?? null,
        text: String(m.body ?? m.text ?? ''),
        html: m.html ?? null,
        status: normaliseStatus(c.status),
        tags: tagList(c.tags),
      };
    }
  }
}
