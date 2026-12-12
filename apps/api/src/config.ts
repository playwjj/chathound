/**
 * All configuration comes from environment variables (see .env.example).
 */
export interface AppConfig {
  port: number;
  db: { host: string; port: number; user: string; password: string; database: string };
  /** 32+ char secret used to encrypt stored credentials (AES-256-GCM). */
  secretKey: string;
  sessionTtlHours: number;
  cookieSecure: boolean;
  /** Attachments and other stored files. */
  filesDir: string;
  /** Attachments in S3-compatible object storage (S3_BUCKET set); null = local disk under FILES_DIR. */
  s3: import('./common/s3.js').S3Config | null;
  /** Max attachment size in bytes. */
  maxAttachmentBytes: number;
  /** all = one process does everything; web = HTTP only; worker = background jobs and schedules. */
  role: 'all' | 'web' | 'worker';
  workerEnabled: boolean;
  /** Share live events between instances through the database. */
  eventRelay: boolean;
  /** How long to wait for the database at start-up. */
  dbWaitSeconds: number;
  /** On SIGTERM, report not-ready this long before closing (for load balancers). */
  shutdownGraceSeconds: number;
  workerConcurrency: number;
  /** Public base URL (https://help.example.com): webhook URLs, widget snippet, email links. */
  publicUrl: string;
  trustProxy: boolean | number | string[];
  webDir: string;
  widgetDir: string;
  apiDocsPublic: boolean;
  bootstrapAdmin: { username: string; password: string } | null;
  /**
   * Test hook: replace outgoing HTTP to model providers / stores / SMTP with
   * in-process fakes. Never set in production.
   */
  fakeExternal: boolean;
  /**
   * Read-only demo instance (DEMO_MODE=1): write requests are refused, AI
   * auto-replies never send, and the login page shows the demo account.
   * The demo account is (re)created at boot with DEMO_USERNAME/DEMO_PASSWORD.
   */
  demoMode: boolean;
  demoUsername: string;
  demoPassword: string;
}

function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v !== undefined && v !== '') return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required environment variable ${name}`);
}

/** Why SECRET_KEY looks unsafe, or null. */
export function secretKeyWarning(key: string): string | null {
  if (/change[-_ ]?me|example|placeholder|secret[-_]?key/i.test(key)) {
    return 'SECRET_KEY is still the example value from .env.example';
  }
  if (new Set(key).size < 10) return 'SECRET_KEY has very few distinct characters';
  return null;
}

/** Parse TRUST_PROXY. `true` (trust anyone) is refused: clients could fake their IP. */
export function parseTrustProxy(raw: string): boolean | number | string[] {
  const v = raw.trim();
  if (v === '' || v === 'loopback') return ['loopback'];
  if (v === 'false' || v === 'off' || v === 'none') return false;
  if (v === 'true' || v === '*') {
    throw new Error('TRUST_PROXY=true would let any client fake its IP address. Name the proxy instead (1, CIDRs, loopback,uniquelocal).');
  }
  if (/^\d+$/.test(v)) return Number(v);
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

/** DATABASE_URL (mysql://user:pass@host:port/db) wins over the DB_* variables. */
function dbConfig(): AppConfig['db'] {
  const url = process.env.DATABASE_URL;
  if (url) {
    const u = new URL(url);
    return {
      host: u.hostname,
      port: Number(u.port || 3306),
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: u.pathname.replace(/^\//, ''),
    };
  }
  return {
    host: env('DB_HOST', '127.0.0.1'),
    port: Number(env('DB_PORT', '3306')),
    user: env('DB_USER', 'chathound'),
    password: env('DB_PASSWORD', ''),
    database: env('DB_NAME', 'chathound'),
  };
}

export function loadConfig(): AppConfig {
  const adminUser = process.env.ADMIN_USERNAME || 'admin';
  const adminPass = process.env.ADMIN_PASSWORD;
  const secretKey = env('SECRET_KEY');
  if (secretKey.length < 32) throw new Error('SECRET_KEY must be at least 32 characters');
  const port = Number(env('PORT', '3000'));
  const role = (process.env.ROLE || 'all').toLowerCase();
  if (role !== 'all' && role !== 'web' && role !== 'worker') throw new Error(`ROLE must be all, web or worker (got "${role}")`);
  return {
    port,
    db: dbConfig(),
    secretKey,
    sessionTtlHours: Number(env('SESSION_TTL_HOURS', '12')),
    cookieSecure: env('COOKIE_SECURE', 'false') === 'true',
    filesDir: env('FILES_DIR', './data/files'),
    s3: process.env.S3_BUCKET
      ? {
          bucket: env('S3_BUCKET'),
          region: env('S3_REGION', 'us-east-1'),
          endpoint: env('S3_ENDPOINT', `https://s3.${env('S3_REGION', 'us-east-1')}.amazonaws.com`).replace(/\/+$/, ''),
          accessKeyId: env('S3_ACCESS_KEY_ID'),
          secretAccessKey: env('S3_SECRET_ACCESS_KEY'),
          forcePathStyle: env('S3_FORCE_PATH_STYLE', 'false') === 'true',
        }
      : null,
    maxAttachmentBytes: Number(env('MAX_ATTACHMENT_MB', '15')) * 1024 * 1024,
    role: role as AppConfig['role'],
    workerEnabled: role !== 'web' && env('WORKER_ENABLED', 'true') !== 'false',
    eventRelay: (process.env.EVENT_RELAY || (role === 'all' ? 'off' : 'db')) === 'db',
    dbWaitSeconds: Math.max(0, Number(env('DB_WAIT_SECONDS', '60'))),
    shutdownGraceSeconds: Math.max(0, Number(env('SHUTDOWN_GRACE_SECONDS', '0'))),
    workerConcurrency: Math.max(1, Number(env('WORKER_CONCURRENCY', '4'))),
    publicUrl: env('PUBLIC_URL', `http://localhost:${port}`).replace(/\/+$/, ''),
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY || 'loopback'),
    webDir: env('WEB_DIR', '../web/dist'),
    widgetDir: env('WIDGET_DIR', '../widget/dist'),
    apiDocsPublic: env('API_DOCS_PUBLIC', 'false') === 'true',
    bootstrapAdmin: adminPass ? { username: adminUser, password: adminPass } : null,
    fakeExternal: process.env.CHATHOUND_FAKE_EXTERNAL === '1',
    demoMode: process.env.DEMO_MODE === '1',
    demoUsername: process.env.DEMO_USERNAME || 'demo',
    demoPassword: process.env.DEMO_PASSWORD || 'demo1234',
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
