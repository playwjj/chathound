/**
 * Email text helpers: cut quoted history from replies, sanitise HTML for
 * display (the console also renders it in a sandboxed iframe), normalise
 * subjects and message ids.
 */

const QUOTE_MARKERS = [
  /^On .{1,200}wrote:\s*$/m,
  /^在.{1,200}写道[:：]\s*$/m,
  /^-{2,}\s*Original Message\s*-{2,}/im,
  /^-{2,}\s*原始邮件\s*-{2,}/m,
  /^From: .+\n(Sent|Date): .+/im,
  /^发件人[:：].+/m,
  /^_{10,}\s*$/m,
];

/** The new part of a reply: everything before the first quote marker / quoted block. */
export function stripQuoted(text: string): string {
  let cut = text.length;
  for (const re of QUOTE_MARKERS) {
    const m = re.exec(text);
    if (m && m.index < cut) cut = m.index;
  }
  let body = text.slice(0, cut);
  // Trailing "> ..." lines.
  const lines = body.split(/\r?\n/);
  while (lines.length && (/^\s*>/.test(lines[lines.length - 1]!) || lines[lines.length - 1]!.trim() === '')) lines.pop();
  body = lines.join('\n').trim();
  return body || text.trim();
}

/** Conservative HTML clean-up for stored email bodies. */
export function sanitizeHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|object|embed|form|meta|link|base|frame|frameset|svg|math)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|style|iframe|object|embed|form|meta|link|base|frame|frameset|input|button|textarea|select)\b[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(href|src|action|formaction|xlink:href)\s*=\s*("\s*(javascript|vbscript|data):[^"]*"|'\s*(javascript|vbscript|data):[^']*'|(javascript|vbscript|data):[^\s>]+)/gi, '')
    .replace(/\s+style\s*=\s*("[^"]*expression\([^"]*"|'[^']*expression\([^']*')/gi, '');
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function textToHtml(text: string): string {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

export function replySubject(subject: string | null, number: number): string {
  const base = (subject ?? '').replace(/\s*\[#\d+\]\s*$/, '').trim() || 'Your request';
  const re = /^(re|aw|回复)\s*[:：]/i.test(base) ? base : `Re: ${base}`;
  return `${re} [#${number}]`;
}

/** "[#123]" ticket token in a subject. */
export function ticketNumber(subject: string | null | undefined): number | null {
  const m = /\[#(\d+)\]/.exec(subject ?? '');
  return m ? Number(m[1]) : null;
}

export function normaliseMessageId(id: string | null | undefined): string | null {
  const v = id?.trim();
  if (!v) return null;
  return (v.startsWith('<') ? v : `<${v}>`).slice(0, 500);
}

/** Message ids from a References / In-Reply-To header value or list. */
export function messageIds(value: string | string[] | null | undefined): string[] {
  if (!value) return [];
  const raw = Array.isArray(value) ? value.join(' ') : value;
  return (raw.match(/<[^<>\s]+>/g) ?? []).map((v) => v.slice(0, 500));
}
