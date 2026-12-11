import { ImapFlow } from 'imapflow';

export interface ImapConfig {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  mailbox: string;
}

export interface ImapBatch {
  uidValidity: string;
  /** Highest UID currently in the mailbox (UIDNEXT - 1): where the next poll starts when nothing was fetched. */
  highestUid: number;
  messages: Array<{ uid: number; source: Buffer }>;
}

/**
 * New messages since the last poll. A first poll (or a mailbox whose
 * UIDVALIDITY changed) takes only the last `firstDays` days, so connecting a
 * busy shared mailbox does not import its whole history.
 */
export type ImapFetcher = (cfg: ImapConfig, state: { uidValidity: string | null; lastUid: number | null }, opts: { firstDays: number; max: number }) => Promise<ImapBatch>;

export const imapFetch: ImapFetcher = async (cfg, state, opts) => {
  const client = new ImapFlow({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.username, pass: cfg.password },
    logger: false,
    socketTimeout: 60_000,
  });
  await client.connect();
  try {
    const lock = await client.getMailboxLock(cfg.mailbox || 'INBOX');
    try {
      const mb = client.mailbox;
      if (!mb) throw new Error('Mailbox did not open');
      const uidValidity = String(mb.uidValidity);
      const fresh = state.uidValidity !== uidValidity || state.lastUid === null;
      let uids: number[];
      if (fresh) {
        uids = (await client.search({ since: new Date(Date.now() - opts.firstDays * 86400_000) }, { uid: true })) || [];
      } else {
        uids = (await client.search({ uid: `${state.lastUid! + 1}:*` }, { uid: true })) || [];
        uids = uids.filter((u) => u > state.lastUid!);
      }
      uids.sort((a, b) => a - b);
      const take = uids.slice(0, opts.max);
      const messages: ImapBatch['messages'] = [];
      if (take.length) {
        for await (const m of client.fetch(take, { uid: true, source: true }, { uid: true })) {
          if (m.source) messages.push({ uid: m.uid, source: m.source });
        }
      }
      messages.sort((a, b) => a.uid - b.uid);
      return { uidValidity, highestUid: Math.max(0, Number(mb.uidNext ?? 1) - 1), messages };
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
};

/** Test fake: mailboxes keyed by host. */
export const FAKE_IMAP = new Map<string, { uidValidity: string; messages: Array<{ uid: number; source: Buffer; date: Date }> }>();

export const fakeImapFetch: ImapFetcher = async (cfg, state, opts) => {
  const box = FAKE_IMAP.get(cfg.host);
  if (!box) throw new Error(`Cannot connect to ${cfg.host}`);
  const fresh = state.uidValidity !== box.uidValidity || state.lastUid === null;
  const since = Date.now() - opts.firstDays * 86400_000;
  const list = box.messages.filter((m) => (fresh ? m.date.getTime() >= since : m.uid > state.lastUid!)).slice(0, opts.max);
  return { uidValidity: box.uidValidity, highestUid: Math.max(0, ...box.messages.map((m) => m.uid)), messages: list.map((m) => ({ uid: m.uid, source: m.source })) };
};
