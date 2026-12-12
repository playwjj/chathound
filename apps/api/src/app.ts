import 'reflect-metadata';
import { RequestMethod, ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import express from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from './app.module.js';
import { AuthService } from './auth/auth.service.js';
import { ErrorFilter } from './common/errors.js';
import { securityHeaders } from './common/security-headers.js';
import { APP_CONFIG, type AppConfig } from './config.js';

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
    app.use('/widget', express.static(widgetDir, { maxAge: '10m' }));
  }
  // Agent console SPA.
  const webDir = resolve(cfg.webDir);
  if (existsSync(resolve(webDir, 'index.html'))) {
    app.use(express.static(webDir, { index: false, maxAge: '1h' }));
    app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/v1/') || req.path.startsWith('/widget/') || req.path === '/healthz' || req.path === '/readyz' || req.path === '/metrics') return next();
      res.sendFile(resolve(webDir, 'index.html'));
    });
  }
  return app;
}
