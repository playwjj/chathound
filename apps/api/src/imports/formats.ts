import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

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
  if (['in', 'inbound', 'customer', 'incoming'].includes(s)) return 'in';
  if (['out', 'outbound', 'agent', 'outgoing', 'reply'].includes(s)) return 'out';
  throw new Error(`${where}: direction must be in or out, got "${v}"`);
}

/**
 * Generic CSV, one row per message. Required columns: conversation_id,
 * created_at, direction (in/out), customer_email, body. Optional:
 * message_id, customer_name, author, subject, status, tags (comma or ; separated).
 */
export const CSV_COLUMNS = ['conversation_id', 'message_id', 'created_at', 'direction', 'customer_email', 'customer_name', 'author', 'subject', 'body', 'status', 'tags'];

export async function* readCsv(path: string): AsyncGenerator<ImportRecord> {
  const rows = parseCsv(await readFile(path, 'utf8'));
  if (!rows.length) return;
  const header = rows[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const col = (name: string) => header.indexOf(name);
  for (const req of ['conversation_id', 'created_at', 'direction', 'customer_email', 'body']) {
    if (col(req) < 0) throw new Error(`CSV is missing the column "${req}" (expected: ${CSV_COLUMNS.join(', ')})`);
  }
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]!;
    const get = (name: string) => (col(name) >= 0 ? (r[col(name)] ?? '').trim() : '');
    const where = `CSV row ${i + 1}`;
    const conv = get('conversation_id');
    if (!conv) throw new Error(`${where}: conversation_id is empty`);
    yield {
      conversationKey: conv,
      externalId: get('message_id') || `${conv}#${i}`,
      createdAt: parseDate(get('created_at'), where),
      direction: direction(get('direction'), where),
      customerEmail: get('customer_email') || null,
      customerName: get('customer_name') || null,
      author: get('author') || null,
      subject: get('subject') || null,
      text: get('body'),
      html: null,
      status: get('status') || null,
      tags: get('tags') ? get('tags').split(/[;,]/).map((t) => t.trim()).filter(Boolean) : [],
    };
  }
}

/**
 * Generic JSON: { "conversations": [...] } or a list, or NDJSON (one
 * conversation per line). A conversation: { id, subject?, status?, tags?,
 * customer: { email, name? }, messages: [{ id?, createdAt, direction, author?, body, html? }] }.
 */
export async function* readJson(path: string): AsyncGenerator<ImportRecord> {
  const raw = (await readFile(path, 'utf8')).replace(/^﻿/, '').trim();
  let conversations: any[];
  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      conversations = Array.isArray(parsed) ? parsed : Array.isArray(parsed.conversations) ? parsed.conversations : [parsed];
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
        status: c.status ?? null,
        tags: Array.isArray(c.tags) ? c.tags.map(String) : [],
      };
    }
  }
}
