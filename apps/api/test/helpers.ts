import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { createConnection, type Connection } from 'mysql2/promise';
import { createDatabase } from '../src/db/database.js';

/**
 * Tests run against a real MariaDB. Configure with TEST_DB_* variables; the
 * test database is wiped before each file. External services (model
 * providers, stores, SMTP) are replaced with in-process fakes.
 */
export function testEnv() {
  process.env.DB_HOST = process.env.TEST_DB_HOST ?? '127.0.0.1';
  process.env.DB_PORT = process.env.TEST_DB_PORT ?? '13307';
  process.env.DB_USER = process.env.TEST_DB_USER ?? 'chathound';
  process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD ?? 'devpass';
  process.env.DB_NAME = process.env.TEST_DB_NAME ?? 'chathound_test';
  delete process.env.DATABASE_URL;
  process.env.SECRET_KEY ??= 'test-secret-key-test-secret-key-0123456789';
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'Kestrel7413';
  process.env.FILES_DIR = `${process.env.TMPDIR ?? '/tmp'}/chathound-test-files`;
  process.env.WEB_DIR = '/nonexistent';
  process.env.WIDGET_DIR = '/nonexistent';
  process.env.PUBLIC_URL = 'http://help.test';
  process.env.CHATHOUND_FAKE_EXTERNAL = '1';
}

export async function resetDatabase() {
  const name = process.env.DB_NAME!;
  if (!/test/i.test(name)) throw new Error(`Refusing to wipe database "${name}": TEST_DB_NAME must contain "test".`);
  let conn: Connection | undefined;
  try {
    conn = await createConnection({ host: process.env.DB_HOST!, port: Number(process.env.DB_PORT), user: process.env.DB_USER!, password: process.env.DB_PASSWORD! });
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } catch (e) {
    throw new Error(`Test database ${process.env.DB_HOST}:${process.env.DB_PORT}/${name} is not usable: ${(e as Error).message}. Set TEST_DB_*.`);
  } finally {
    await conn?.end();
  }
  const db = createDatabase({ host: process.env.DB_HOST!, port: Number(process.env.DB_PORT), user: process.env.DB_USER!, password: process.env.DB_PASSWORD!, database: name });
  try {
    const tables = await sql<{ t: string }>`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()`.execute(db);
    await sql`SET FOREIGN_KEY_CHECKS = 0`.execute(db);
    for (const { t } of tables.rows) await sql.raw(`DROP TABLE \`${t}\``).execute(db);
    await sql`SET FOREIGN_KEY_CHECKS = 1`.execute(db);
  } finally {
    await db.destroy();
  }
}

export interface Res<T = any> {
  status: number;
  body: T;
  headers: Record<string, string>;
}

/** Minimal HTTP client with a cookie jar (session) or bearer token. */
export class Client {
  private cookie = '';
  constructor(
    readonly base: string,
    private readonly bearer?: string,
  ) {}

  async req<T = any>(method: string, path: string, body?: unknown, extra?: Record<string, string>): Promise<Res<T>> {
    const headers: Record<string, string> = { ...extra };
    if (this.cookie) headers.cookie = this.cookie;
    if (this.bearer && !headers.authorization) headers.authorization = `Bearer ${this.bearer}`;
    let payload: FormData | string | Buffer | undefined;
    if (body instanceof FormData || Buffer.isBuffer(body)) payload = body as FormData | Buffer;
    else if (typeof body === 'string') payload = body;
    else if (body !== undefined) {
      headers['content-type'] ??= 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.base + path, { method, headers, body: payload as any });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0]!;
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* not json */
    }
    return { status: res.status, body: parsed, headers: Object.fromEntries(res.headers.entries()) };
  }

  get = <T = any>(p: string) => this.req<T>('GET', p);
  post = <T = any>(p: string, b?: unknown) => this.req<T>('POST', p, b ?? {});
  patch = <T = any>(p: string, b: unknown) => this.req<T>('PATCH', p, b);
  put = <T = any>(p: string, b: unknown) => this.req<T>('PUT', p, b);
  del = <T = any>(p: string) => this.req<T>('DELETE', p);

  async login(username: string, password: string) {
    const res = await this.post('/v1/auth/login', { username, password });
    if (res.status === 200 && res.body?.mustChangePassword) {
      const changed = await this.put('/v1/auth/password', { currentPassword: password, newPassword: password });
      if (changed.status !== 204) throw new Error(`Password change failed: ${changed.status} ${JSON.stringify(changed.body)}`);
    }
    return res;
  }
}

export async function startApp(): Promise<{ app: INestApplication; base: string }> {
  const { createApp } = await import('../src/app.js');
  const app = await createApp({ logger: false });
  await app.listen(0, '127.0.0.1');
  const addr = app.getHttpServer().address();
  return { app, base: `http://127.0.0.1:${addr.port}` };
}

/** Wait for queued background work (email sending, AI, automation). */
export async function drain(app: INestApplication) {
  const { JobsService } = await import('../src/jobs/jobs.js');
  await app.get(JobsService).drain();
}

export function rawEmail(opts: { from: string; to: string; subject: string; text: string; messageId: string; inReplyTo?: string; references?: string; headers?: Record<string, string> }) {
  const lines = [
    `From: ${opts.from}`,
    `To: ${opts.to}`,
    `Subject: ${opts.subject}`,
    `Message-ID: ${opts.messageId}`,
    `Date: ${new Date().toUTCString()}`,
    ...(opts.inReplyTo ? [`In-Reply-To: ${opts.inReplyTo}`] : []),
    ...(opts.references ? [`References: ${opts.references}`] : []),
    ...Object.entries(opts.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    opts.text,
  ];
  return lines.join('\r\n');
}
