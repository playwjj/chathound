import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { external } from '../src/common/http.js';
import { Client, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();
process.env.S3_BUCKET = 'chathound';
process.env.S3_ENDPOINT = 'http://s3.test';
process.env.S3_REGION = 'eu-central-1';
process.env.S3_ACCESS_KEY_ID = 'AKIATEST';
process.env.S3_SECRET_ACCESS_KEY = 'secret';
process.env.S3_FORCE_PATH_STYLE = 'true';

/** In-memory S3 stand-in: checks that requests are signed, keeps objects in a map. */
const objects = new Map<string, Buffer>();
let unsigned = 0;
external.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.host !== 's3.test') return new Response('nope', { status: 404 });
  const h = new Headers(init?.headers as Record<string, string>);
  if (!/^AWS4-HMAC-SHA256 Credential=AKIATEST\/\d{8}\/eu-central-1\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/.test(h.get('authorization') ?? '')) {
    unsigned++;
    return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
  }
  assert.ok(url.pathname.startsWith('/chathound/'), 'path-style bucket');
  const key = decodeURIComponent(url.pathname.slice('/chathound/'.length));
  if (init?.method === 'PUT') {
    objects.set(key, Buffer.from(init.body as Buffer));
    return new Response(null, { status: 200 });
  }
  if (init?.method === 'DELETE') {
    objects.delete(key);
    return new Response(null, { status: 204 });
  }
  const o = objects.get(key);
  return o ? new Response(o) : new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
};

describe('attachments in object storage', () => {
  let app: INestApplication;
  let c: Client;
  let storeId: string;

  before(async () => {
    await resetDatabase();
    ({ app, base: (globalThis as any).__base } = await startApp());
    c = new Client((globalThis as any).__base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'S3 Store' })).body.id;
  });
  after(async () => {
    await app?.close();
  });

  it('uploads to the bucket, downloads from it, and cleanup deletes the object', async () => {
    const form = new FormData();
    form.append('file', new Blob(['%PDF-1.4 receipt'], { type: 'application/pdf' }), 'Quittung März.pdf');
    const up = await c.post(`/v1/attachments?storeId=${storeId}`, form);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    assert.equal(objects.size, 1);
    const [key] = [...objects.keys()];
    assert.match(key, new RegExp(`^attachments/${storeId}/\\d{4}/\\d{2}/[0-9A-Z]{26}-Quittung_M_+rz\\.pdf$`));
    const { DATABASE } = await import('../src/db/database.js');
    const db = app.get(DATABASE);
    assert.equal((await db.selectFrom('attachments').select('file_key').where('id', '=', up.body.id).executeTakeFirstOrThrow()).file_key, `s3:${key}`);

    const res = await fetch(`${(globalThis as any).__base}/v1/attachments/${up.body.id}`, { headers: { cookie: (c as any).cookie } });
    assert.equal(res.status, 200);
    assert.equal(Buffer.from(await res.arrayBuffer()).toString(), '%PDF-1.4 receipt');

    await db.updateTable('attachments').set({ created_at: new Date(Date.now() - 40 * 86400_000) }).where('id', '=', up.body.id).execute();
    const { MaintenanceService } = await import('../src/maintenance/maintenance.service.js');
    assert.equal((await app.get(MaintenanceService).run()).attachments, 1);
    assert.equal(objects.size, 0, 'orphan upload removed from the bucket');
    assert.equal(unsigned, 0);
  });

  it('files saved on disk before switching to object storage still open; imports stay local', async () => {
    const { FileStore } = await import('../src/common/files.js');
    const files = app.get(FileStore);
    assert.equal(files.backend, 's3');
    const local = await files.save('imports', 'old.mbox', 'From x');
    assert.ok(!local.startsWith('s3:'));
    assert.equal((await files.read(local)).toString(), 'From x');
    assert.equal(objects.size, 0);
    await files.remove(local);
  });
});
