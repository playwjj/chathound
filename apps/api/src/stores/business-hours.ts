/**
 * Business hours: per weekday a list of HH:MM-HH:MM windows in the store's
 * time zone. Empty config means "always open".
 */
export interface BusinessHours {
  enabled: boolean;
  /** 0 = Sunday ... 6 = Saturday */
  days: Record<string, Array<{ start: string; end: string }>>;
}

export interface AutoReplySettings {
  /** Sent on the first customer message of a new conversation. */
  acknowledge: { enabled: boolean; text: string };
  /** Sent when a customer writes outside business hours (once per conversation per closed period). */
  outsideHours: { enabled: boolean; text: string };
  /** After a conversation is resolved, email the customer a 1-5 rating link. */
  csat: { enabled: boolean; delayMinutes: number; text: string };
  /**
   * Reply within N business minutes of each customer message. On a miss:
   * tag sla-breached, flag for humans, and optionally raise priority / reassign.
   */
  sla: { enabled: boolean; minutes: number; priority: 'high' | 'urgent' | null; assignTo: string | null };
  /** New conversations go to the online agent with the fewest open conversations (ties: longest since last assignment). */
  autoAssign: { enabled: boolean };
}

export const DEFAULT_AUTO_REPLY: AutoReplySettings = {
  acknowledge: { enabled: false, text: 'Thanks for contacting us! We received your message and will reply soon.' },
  outsideHours: { enabled: false, text: 'Thanks for your message. We are currently closed and will reply when we are back.' },
  csat: { enabled: false, delayMinutes: 10, text: 'How did we do? Please rate your conversation with us — it takes one click.' },
  sla: { enabled: false, minutes: 60, priority: 'high', assignTo: null },
  autoAssign: { enabled: false },
};

/**
 * The time `minutes` business minutes after `from` (outside business hours
 * the clock stops). Walks in 5-minute steps; gives up after 14 days.
 */
export function addBusinessMinutes(hours: BusinessHours | null | undefined, timeZone: string, from: Date, minutes: number): Date {
  if (!hours?.enabled) return new Date(from.getTime() + minutes * 60_000);
  const STEP = 5;
  let left = minutes;
  let t = from.getTime();
  const limit = t + 14 * 86400_000;
  while (left > 0 && t < limit) {
    if (isOpen(hours, timeZone, new Date(t))) left -= STEP;
    t += STEP * 60_000;
  }
  return new Date(t);
}

function localParts(date: Date, timeZone: string): { weekday: number; minutes: number } {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday!);
  return { weekday, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function isOpen(hours: BusinessHours | null | undefined, timeZone: string, at = new Date()): boolean {
  if (!hours?.enabled) return true;
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    tz = 'UTC';
  }
  const { weekday, minutes } = localParts(at, tz);
  const windows = hours.days[String(weekday)] ?? [];
  return windows.some((w) => {
    const s = toMinutes(w.start);
    const e = toMinutes(w.end);
    return e > s ? minutes >= s && minutes < e : minutes >= s || minutes < e;
  });
}

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
