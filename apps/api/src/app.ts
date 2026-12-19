import 'reflect-metadata';
import { RequestMethod, ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import express from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createGzip } from 'node:zlib';
import { AppModule } from './app.module.js';
import { AuthService } from './auth/auth.service.js';
import { ErrorFilter } from './common/errors.js';
import { securityHeaders } from './common/security-headers.js';
import { APP_CONFIG, type AppConfig } from './config.js';
import { RateLimiter } from './common/rate-limiter.js';
import { HelpCenterService } from './help/help.service.js';
import { helpCenterRouter } from './help/pages.js';

type ReqWithRaw = express.Request & { rawBody?: Buffer };

function bodyParserErrors(err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) {
  const e = err as { type?: string } | null;
  if (e?.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'invalid_json', message: 'Request body is not valid JSON' } });
    return;
  }
  if (e?.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'payload_too_large', message: 'Request body is too large' } });
    return;
  }
  next(err);
}

const COMPRESSIBLE = /^(text\/|application\/(json|javascript|xml)|image\/svg)/;

/** gzip for text responses (console assets, API JSON); SSE and already-encoded bodies pass through. */
function compression(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!/\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) return next();
  const write = res.write.bind(res);
  const end = res.end.bind(res);
  let gz: ReturnType<typeof createGzip> | null = null;
  let decided = false;
  const decide = () => {
    if (decided) return gz;
    decided = true;
    const type = String(res.getHeader('content-type') ?? '');
    if (res.headersSent || res.statusCode !== 200 || res.getHeader('content-encoding') || type.startsWith('text/event-stream') || !COMPRESSIBLE.test(type)) return null;
    res.setHeader('Content-Encoding', 'gzip');
    res.removeHeader('Content-Length');
    res.setHeader('Vary', 'Accept-Encoding');
    gz = createGzip();
    gz.on('data', (chunk: Buffer) => write(chunk));
    gz.on('end', () => end());
    return gz;
  };
  res.write = ((chunk: any, ...args: any[]) => {
    const stream = decide();
    if (!stream) return (write as any)(chunk, ...args);
    stream.write(chunk);
    const cb = args.find((a) => typeof a === 'function');
    if (cb) cb();
    return true;
  }) as typeof res.write;
  res.end = ((chunk: any, ...args: any[]) => {
    const stream = decide();
    if (!stream) return (end as any)(chunk, ...args);
    if (chunk && typeof chunk !== 'function') stream.write(chunk);
    stream.end();
    const cb = [chunk, ...args].find((a) => typeof a === 'function');
    if (cb) res.once('finish', cb);
    return res;
  }) as typeof res.end;
  next();
}

/** Hashed build assets never change; everything else (index.html, favicon) revalidates quickly. */
function staticHeaders(res: express.Response, path: string) {
  if (/-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i.test(path)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  else if (/(index\.html|sw\.js|manifest\.webmanifest)$/.test(path)) res.setHeader('Cache-Control', 'no-cache');
}

/** /v1/docs and /v1/openapi.json need a session or token unless API_DOCS_PUBLIC=true. */
function docsGate(app: INestApplication) {
  const auth = app.get(AuthService, { strict: false });
  return async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const p = req.path;
    if (p !== '/v1/docs' && !p.startsWith('/v1/docs/') && p !== '/v1/openapi.json') return next();
    try {
      if (await auth.actorFromRequest(req)) return next();
    } catch {
      /* same 401 */
    }
    res.status(401).json({ error: { code: 'unauthorized', message: 'Authentication required' } });
  };
}

export async function createApp(opts: { logger?: boolean } = {}): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    logger: opts.logger === false ? false : ['log', 'warn', 'error'],
  });
  const cfg = app.get<AppConfig>(APP_CONFIG);
  app.set('trust proxy', cfg.trustProxy);
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(compression);
  // Widget API: called from store pages on other origins (allowed origins are checked per channel).
  app.use('/v1/widget', (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'content-type, x-visitor-token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  const captureRaw = (req: express.Request, _res: express.Response, buf: Buffer) => {
    (req as ReqWithRaw).rawBody = buf;
  };
  // Inbound raw email (message/rfc822) and store webhooks need the exact bytes.
  app.use('/v1/inbound', express.raw({ type: ['message/rfc822', 'text/plain', 'application/octet-stream'], limit: '40mb' }));
  app.use(express.json({ limit: '5mb', verify: captureRaw }));
  app.use(bodyParserErrors);
  app.use(cookieParser());
  app.setGlobalPrefix('v1', { exclude: [{ path: 'healthz', method: RequestMethod.GET }, { path: 'readyz', method: RequestMethod.GET }, { path: 'metrics', method: RequestMethod.GET }] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, errorHttpStatusCode: 422 }));
  app.useGlobalFilters(new ErrorFilter());

  const doc = new DocumentBuilder()
    .setTitle('ChatHound API')
    .setDescription('Self-hosted AI helpdesk for e-commerce. The agent console uses this same API.')
    .setVersion('1')
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'API token (chd_...)' })
    .addCookieAuth('chd_session')
    .build();
  const document = SwaggerModule.createDocument(app, doc);
  document.security = [{ bearer: [] }, { cookie: [] }];
  if (!cfg.apiDocsPublic) app.use(docsGate(app));
  SwaggerModule.setup('v1/docs', app, document, { jsonDocumentUrl: 'v1/openapi.json' });

  // Widget script, served to store pages.
  const widgetDir = resolve(cfg.widgetDir);
  if (existsSync(widgetDir)) {
    app.use('/widget', (_req: express.Request, res: express.Response, next: express.NextFunction) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      next();
    });
    app.use('/widget', express.static(widgetDir, { maxAge: '10m', setHeaders: staticHeaders }));
  }
  // Public help center (server-rendered, no console needed).
  app.use('/help', helpCenterRouter(app.get(HelpCenterService), app.get(RateLimiter), cfg.publicUrl));
  // Agent console SPA.
  const webDir = resolve(cfg.webDir);
  if (existsSync(resolve(webDir, 'index.html'))) {
    app.use(express.static(webDir, { index: false, maxAge: '1h', setHeaders: staticHeaders }));
    app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/v1/') || req.path.startsWith('/widget/') || req.path.startsWith('/help/') || req.path === '/healthz' || req.path === '/readyz' || req.path === '/metrics') return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(resolve(webDir, 'index.html'));
    });
  }
  return app;
}
