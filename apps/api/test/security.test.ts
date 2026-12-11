import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('two-factor sign-in and IMAP polling', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
  });
  after(async () => {
    await app?.close();
  });

  it('setup, two-step login, no code reuse, admin reset', async () => {
    const { totpAt, currentStep } = await import('../src/auth/totp.js');
    const roles = (await c.get('/v1/roles')).body;
    await c.post('/v1/users', { username: 'mia', displayName: 'Mia', password: 'Lantern5521q', roleIds: [roles.find((r: any) => r.code === 'agent').id] });
    const mia = new Client(base);
    await mia.login('mia', 'Lantern5521q');
    const setup = await mia.post('/v1/auth/two-factor/setup');
    assert.equal(setup.status, 200, JSON.stringify(setup.body));
    assert.match(setup.body.otpauthUrl, /^otpauth:\/\/totp\/ChatHound%3Amia\?/);
    assert.equal((await mia.post('/v1/auth/two-factor/enable', { code: '000000' })).status, 422);
    const step = currentStep();
    const en = await mia.post('/v1/auth/two-factor/enable', { code: totpAt(setup.body.secret, step) });
    assert.equal(en.body.enabled, true);

    const fresh = new Client(base);
    const l1 = await fresh.post('/v1/auth/login', { username: 'mia', password: 'Lantern5521q' });
    assert.equal(l1.body.twoFactorRequired, true);
    assert.equal((await fresh.get('/v1/conversations')).status, 401);
    // The code used to enable cannot be used again.
    const replay = await fresh.post('/v1/auth/login/second-factor', { challenge: l1.body.challenge, code: totpAt(setup.body.secret, step) });
    assert.equal(replay.status, 401);
    const ok = await fresh.post('/v1/auth/login/second-factor', { challenge: l1.body.challenge, code: totpAt(setup.body.secret, step + 1) });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await fresh.get('/v1/conversations')).status, 200);

    const miaId = (await fresh.get('/v1/auth/me')).body.id;
    assert.equal((await c.post(`/v1/users/${miaId}/reset-two-factor`)).status, 204);
    assert.equal((await fresh.get('/v1/conversations')).status, 401); // signed out
    const l2 = await new Client(base).post('/v1/auth/login', { username: 'mia', password: 'Lantern5521q' });
    assert.equal(l2.body.twoFactorRequired, undefined);
  });

  it('required policy blocks the API until set up', async () => {
    const { totpAt, currentStep } = await import('../src/auth/totp.js');
    // An admin without two-factor cannot require it (would lock themselves out).
    assert.equal((await c.patch('/v1/settings', { twoFactor: 'required' })).status, 422);
    const s = await c.post('/v1/auth/two-factor/setup');
    await c.post('/v1/auth/two-factor/enable', { code: totpAt(s.body.secret, currentStep()) });
    assert.equal((await c.patch('/v1/settings', { twoFactor: 'required' })).body.twoFactor, 'required');
    const mia = new Client(base);
    await mia.post('/v1/auth/login', { username: 'mia', password: 'Lantern5521q' });
    const r = await mia.get('/v1/conversations');
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, 'two_factor_setup_required');
    assert.equal((await mia.get('/v1/auth/me')).body.twoFactor.setupRequired, true);
    await c.patch('/v1/settings', { twoFactor: 'optional' });
  });

  it('IMAP: first poll takes recent mail only, then only new UIDs; duplicates of forwarded mail are skipped', async () => {
    const { FAKE_IMAP } = await import('../src/email/imap.js');
    const store = (await c.post('/v1/stores', { name: 'IMAP store' })).body;
    const ch = await c.post(`/v1/stores/${store.id}/channels`, {
      kind: 'email',
      name: 'Mailbox',
      settings: { address: 'help@imap.test', imap: { host: 'imap.test', port: 993, secure: true, username: 'help@imap.test' } },
      secrets: { imapPassword: 'pw' },
    });
    assert.equal(ch.status, 201, JSON.stringify(ch.body));
    const raw = (n: number) => Buffer.from(rawEmail({ from: `p${n}@example.com`, to: 'help@imap.test', subject: `Q${n}`, text: `Question ${n}`, messageId: `<imap-${n}@x>` }));
    FAKE_IMAP.set('imap.test', {
      uidValidity: '7',
      messages: [
        { uid: 1, source: raw(1), date: new Date(Date.now() - 30 * 86400_000) }, // old: not imported
        { uid: 2, source: raw(2), date: new Date() },
      ],
    });
    const p1 = await c.post(`/v1/channels/${ch.body.id}/poll-imap`);
    assert.deepEqual(p1.body, { fetched: 1, accepted: 1 });
    FAKE_IMAP.get('imap.test')!.messages.push({ uid: 3, source: raw(3), date: new Date() }, { uid: 4, source: raw(2), date: new Date() });
    const p2 = await c.post(`/v1/channels/${ch.body.id}/poll-imap`);
    assert.deepEqual(p2.body, { fetched: 2, accepted: 1 }); // uid 4 is a duplicate Message-ID
    const p3 = await c.post(`/v1/channels/${ch.body.id}/poll-imap`);
    assert.deepEqual(p3.body, { fetched: 0, accepted: 0 });
    await drain(app);
    const list = await c.get(`/v1/conversations?storeId=${store.id}`);
    assert.deepEqual(list.body.data.map((x: any) => x.subject).sort(), ['Q2', 'Q3']);
    const view = await c.get(`/v1/channels/${ch.body.id}`);
    assert.equal(view.body.imapStatus.error, null);
    assert.equal(view.body.secrets.imapPassword, '••••');
  });

  it('IMAP: old mail outside the first window never comes in later, even with a higher UID', async () => {
    // Reported in the real-mailbox acceptance run: a 5-day-old message with a UID above the recent ones
    // was skipped by the first poll, then imported (and answered by AI) on the next one.
    const { FAKE_IMAP } = await import('../src/email/imap.js');
    const store = (await c.post('/v1/stores', { name: 'Migrated store' })).body;
    const ch = (await c.post(`/v1/stores/${store.id}/channels`, {
      kind: 'email',
      name: 'Migrated',
      settings: { address: 'm@mig.test', imap: { host: 'mig.test', port: 993, secure: true, username: 'm' } },
    })).body;
    const msg = (n: string) => Buffer.from(rawEmail({ from: `${n}@example.com`, to: 'm@mig.test', subject: n, text: n, messageId: `<${n}@mig>` }));
    FAKE_IMAP.set('mig.test', {
      uidValidity: '9',
      messages: [
        { uid: 10, source: msg('recent-a'), date: new Date(Date.now() - 3600_000) },
        { uid: 11, source: msg('recent-b'), date: new Date(Date.now() - 1800_000) },
        { uid: 12, source: msg('old-migrated'), date: new Date(Date.now() - 5 * 86400_000) },
      ],
    });
    assert.deepEqual((await c.post(`/v1/channels/${ch.id}/poll-imap`)).body, { fetched: 2, accepted: 2 });
    assert.deepEqual((await c.post(`/v1/channels/${ch.id}/poll-imap`)).body, { fetched: 0, accepted: 0 }, 'old mail with a high UID stays out');
    FAKE_IMAP.get('mig.test')!.messages.push({ uid: 13, source: msg('new-c'), date: new Date() });
    assert.deepEqual((await c.post(`/v1/channels/${ch.id}/poll-imap`)).body, { fetched: 1, accepted: 1 });
    // The mailbox is recreated (new UIDVALIDITY): treated as a first poll again, no old-mail flood.
    FAKE_IMAP.set('mig.test', { uidValidity: '10', messages: [{ uid: 1, source: msg('old-again'), date: new Date(Date.now() - 9 * 86400_000) }, { uid: 2, source: msg('new-c'), date: new Date() }] });
    assert.deepEqual((await c.post(`/v1/channels/${ch.id}/poll-imap`)).body, { fetched: 1, accepted: 0 }, 'only the recent one, already imported');
    assert.deepEqual((await c.post(`/v1/channels/${ch.id}/poll-imap`)).body, { fetched: 0, accepted: 0 });
  });

  it('IMAP: an empty first window starts from the mailbox end, not from UID 0', async () => {
    const { FAKE_IMAP } = await import('../src/email/imap.js');
    const store = (await c.post('/v1/stores', { name: 'Quiet store' })).body;
    const ch = (await c.post(`/v1/stores/${store.id}/channels`, {
      kind: 'email',
      name: 'Quiet',
      settings: { address: 'q@quiet.test', imap: { host: 'quiet.test', port: 993, secure: true, username: 'q' } },
    })).body;
    const old = Buffer.from(rawEmail({ from: 'old@example.com', to: 'q@quiet.test', subject: 'old', text: 'old', messageId: '<old@x>' }));
    FAKE_IMAP.set('quiet.test', { uidValidity: '1', messages: [{ uid: 50, source: old, date: new Date(Date.now() - 90 * 86400_000) }] });
    assert.deepEqual((await c.post(`/v1/channels/${ch.id}/poll-imap`)).body, { fetched: 0, accepted: 0 });
    assert.deepEqual((await c.post(`/v1/channels/${ch.id}/poll-imap`)).body, { fetched: 0, accepted: 0 });
    FAKE_IMAP.delete('quiet.test');
    const failed = await c.post(`/v1/channels/${ch.id}/poll-imap`);
    assert.equal(failed.status, 500);
    assert.match((await c.get(`/v1/channels/${ch.id}`)).body.imapStatus.error, /Cannot connect/);
  });
});
