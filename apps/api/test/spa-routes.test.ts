import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();
// As in the image: the console is served, with a fallback to index.html for its routes.
const webDir = `${process.env.TMPDIR ?? '/tmp'}/chathound-test-web`;
mkdirSync(webDir, { recursive: true });
writeFileSync(`${webDir}/index.html`, '<!doctype html><title>console</title>');
process.env.WEB_DIR = webDir;

describe('console fallback does not shadow server routes', () => {
  let app: INestApplication;
  let base: string;
  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
  });
  after(async () => {
    await app?.close();
  });

  it('console routes get index.html; /metrics, /healthz and the API do not', async () => {
    const inbox = await fetch(`${base}/inbox`);
    assert.equal(inbox.status, 200);
    assert.match(await inbox.text(), /<title>console/);
    assert.equal((await fetch(`${base}/metrics`)).status, 401);
    assert.deepEqual(await (await fetch(`${base}/healthz`)).json(), { status: 'ok' });
    assert.equal((await fetch(`${base}/v1/nope`)).status, 404);
  });
});
