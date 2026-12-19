import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();
const OLD = 'old-secret-key-old-secret-key-0123456789abcdef';
const NEW = 'new-secret-key-new-secret-key-0123456789abcdef';

describe('SECRET_KEY rotation', () => {
  let app: INestApplication;
  let storeId: string;
  let channelId: string;
  let pushKey = '';

  before(async () => {
    await resetDatabase();
    process.env.SECRET_KEY = OLD;
    let base: string;
    ({ app, base } = await startApp());
    const c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Rot', timezone: 'UTC' })).body.id;
    const ch = await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@rot.test', imap: { host: 'imap.rot.test', port: 993, secure: true, username: 'help@rot.test' } }, secrets: { imapPassword: 'imap-pw-1234' } });
    assert.equal(ch.status, 201, JSON.stringify(ch.body));
    channelId = ch.body.id;
    assert.equal((await c.patch(`/v1/stores/${storeId}/ai-settings`, { enabled: true, main: { baseUrl: 'https://llm.test/v1', apiKey: 'sk-live-rotate7777', model: 'm', inputPrice: 1, outputPrice: 2 } })).status, 200);
    assert.equal((await c.post('/v1/webhooks', { url: 'https://hooks.test/r', events: ['message.created'] })).status, 201);
    const tr = await c.put(`/v1/stores/${storeId}/shipment-tracking`, { provider: '17track', apiKey: 'track-key-rot9' });
    assert.equal(tr.status, 200, JSON.stringify(tr.body));
    pushKey = (await c.get('/v1/push')).body.publicKey;
    await app.close();
  });
  after(async () => {
    await app?.close();
    process.env.SECRET_KEY = 'test-secret-key-test-secret-key-0123456789';
  });

  it('re-encrypts every credential; the app reads them with the new key; reruns are safe', async () => {
    const { createDatabase } = await import('../src/db/database.js');
    const { rotateSecrets } = await import('../src/common/rotate-secrets.js');
    const db = createDatabase({ host: process.env.DB_HOST!, port: Number(process.env.DB_PORT), user: process.env.DB_USER!, password: process.env.DB_PASSWORD!, database: process.env.DB_NAME! });
    try {
      await assert.rejects(rotateSecrets(db, 'wrong-key-wrong-key-wrong-key-0123456789', NEW), /neither the old nor the new/);
      const dry = await rotateSecrets(db, OLD, NEW, { dryRun: true });
      assert.deepEqual(dry.rotated, { channels: 1, webhooks: 1, modelKeys: 1, shipmentTracking: 1, pushKeys: 1 });
      const r = await rotateSecrets(db, OLD, NEW);
      assert.deepEqual(r.rotated, { channels: 1, webhooks: 1, modelKeys: 1, shipmentTracking: 1, pushKeys: 1 });
      const again = await rotateSecrets(db, OLD, NEW);
      assert.deepEqual([again.rotated, again.alreadyNew], [{}, 5]);
    } finally {
      await db.destroy();
    }

    process.env.SECRET_KEY = NEW;
    let base: string;
    ({ app, base } = await startApp());
    const c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    assert.equal((await c.get(`/v1/stores/${storeId}/ai-settings`)).body.main.apiKey, '••••7777');
    assert.ok((await c.get('/v1/webhooks')).body[0].secret.startsWith('••••'));
    assert.equal((await c.get(`/v1/stores/${storeId}/shipment-tracking`)).body.provider, '17track');
    assert.equal((await c.get('/v1/push')).body.publicKey, pushKey, 'same VAPID keys after rotation');
    const { StoresService } = await import('../src/stores/stores.service.js');
    const { DATABASE } = await import('../src/db/database.js');
    const row = await (app.get(DATABASE) as any).selectFrom('channels').selectAll().where('id', '=', channelId).executeTakeFirst();
    assert.equal(app.get(StoresService).channelSecrets(row).imapPassword, 'imap-pw-1234');
  });
});
