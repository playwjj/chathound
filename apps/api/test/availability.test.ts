import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('availability: roles, event relay between instances, readiness, graceful stop', () => {
  let web: INestApplication;
  let worker: INestApplication;
  let webBase: string;

  before(async () => {
    await resetDatabase();
    process.env.ROLE = 'worker';
    ({ app: worker } = await startApp());
    process.env.ROLE = 'web';
    ({ app: web, base: webBase } = await startApp());
    delete process.env.ROLE;
  });
  after(async () => {
    await worker?.close();
    await web?.close();
  });

  it('roles: web runs no worker; worker does; bad ROLE is refused', async () => {
    const { JobsService } = await import('../src/jobs/jobs.js');
    assert.equal((web.get(JobsService) as any).running, false);
    assert.equal((worker.get(JobsService) as any).running, true);
    const { loadConfig } = await import('../src/config.js');
    process.env.ROLE = 'both';
    assert.throws(() => loadConfig(), /ROLE must be/);
    delete process.env.ROLE;
    // docker-compose passes unset optional settings as empty strings: they mean "default".
    const keys = ['TRUST_PROXY', 'MAX_ATTACHMENT_MB', 'SESSION_TTL_HOURS', 'API_DOCS_PUBLIC', 'WORKER_CONCURRENCY', 'ROLE', 'EVENT_RELAY', 'DB_WAIT_SECONDS', 'SHUTDOWN_GRACE_SECONDS', 'S3_BUCKET', 'S3_REGION', 'S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_FORCE_PATH_STYLE'];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    for (const k of keys) process.env[k] = '';
    try {
      const cfg = loadConfig();
      assert.deepEqual([cfg.role, cfg.eventRelay, cfg.workerConcurrency, cfg.dbWaitSeconds, cfg.s3, cfg.maxAttachmentBytes], ['all', false, 4, 60, null, 15 * 1024 * 1024]);
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });

  it('live events cross instances; side-effect listeners stay local', async () => {
    const { EventBus } = await import('../src/events/event-bus.js');
    const live: string[] = [];
    const local: string[] = [];
    const offLive = web.get(EventBus).subscribeLive((e) => live.push(e.conversationId));
    const offLocal = web.get(EventBus).subscribe((e) => local.push(e.conversationId));
    worker.get(EventBus).emit({ type: 'conversation.updated', storeId: 's1', conversationId: 'from-worker' });
    const end = Date.now() + 5000;
    while (!live.includes('from-worker') && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    offLive();
    offLocal();
    assert.ok(live.includes('from-worker'), 'relayed to the web instance live stream');
    assert.ok(!local.includes('from-worker'), 'not to its side-effect listeners');
  });

  it('readyz: ready, then 503 while draining; open streams end so close does not hang', async () => {
    const r = await new Client(webBase).get('/readyz');
    assert.deepEqual([r.status, r.body.status, r.body.db], [200, 'ready', true]);

    const admin = new Client(webBase);
    await admin.login('admin', 'Kestrel7413');
    const stream = await fetch(`${webBase}/v1/events/stream`, { headers: { cookie: (admin as any).cookie } });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    await reader.read();

    const { Bootstrap } = await import('../src/app.module.js');
    await web.get(Bootstrap).beforeApplicationShutdown();
    const r2 = await new Client(webBase).get('/readyz');
    assert.deepEqual([r2.status, r2.body.draining], [503, true]);
    // The stream was ended by the server.
    let done = false;
    const until = Date.now() + 3000;
    while (!done && Date.now() < until) done = (await reader.read()).done;
    assert.ok(done, 'live stream closed on shutdown');
  });
});
