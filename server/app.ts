import express, { type ErrorRequestHandler } from 'express';
import path from 'node:path';
import { ZodError } from 'zod';
import { identitySchema, researchSchema, questionSchema, sectionIdSchema, versionsQuerySchema } from '../shared/contracts.js';
import { ResearchService, publicError } from './research.js';

export function createApp(service: ResearchService, options: { staticDir?: string; allowedOrigins?: string[]; rateLimit?: number; secureCookies?: boolean } = {}) {
  const app = express();
  app.disable('x-powered-by');
  const allowedOrigins = new Set(options.allowedOrigins ?? ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:3001', 'http://127.0.0.1:3001']);
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Reject cross-origin reads as well as writes; no permissive CORS.
    if (req.headers.origin && !allowedOrigins.has(req.headers.origin)) return res.status(403).json({ error: 'Origen no permitido' });
    if (req.method !== 'GET' && (req.get('X-Requested-With') !== 'integrity-monitor' || !req.is('application/json')))
      return res.status(403).json({ error: 'Se requiere una solicitud JSON de la aplicación' });
    next();
  });
  app.use(express.json({ limit: '16kb' }));
  let windowStart = Date.now(), used = 0;
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET') {
      if (Date.now() - windowStart >= 60000) { windowStart = Date.now(); used = 0; }
      if (++used > (options.rateLimit ?? 30)) {
        res.setHeader('Retry-After', '60'); return res.status(429).json({ error: 'Límite local de solicitudes. Esperá un minuto.' });
      }
    }
    next();
  });
  const route = (handler: (req: express.Request, res: express.Response) => Promise<unknown> | unknown): express.RequestHandler =>
    (req, res, next) => { Promise.resolve().then(() => handler(req, res)).catch(next); };
  app.use('/api', (req, res, next) => { void (async () => {
    if (req.path === '/health') return;
    const cookie = req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith('integrity_session='))?.slice('integrity_session='.length);
    const session = await service.store.session(cookie);
    res.locals.owner = session.owner;
    res.setHeader('Vary', 'Cookie');
    if (session.token) res.cookie('integrity_session', session.token, {
      httpOnly: true, sameSite: 'strict', secure: options.secureCookies ?? false, maxAge: 90 * 86400000, path: '/api',
    });
  })().then(() => next(), next); });
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/people', route(async (_req, res) => res.json(await service.list(res.locals.owner))));
  app.post('/api/people', route(async (req, res) => res.json(await service.create(identitySchema.parse(req.body), res.locals.owner))));
  app.get('/api/people/:id', route(async (req, res) => res.json(await service.view(String(req.params.id), res.locals.owner))));
  app.get('/api/people/:id/sections/:section/versions', route(async (req, res) => {
    const query = versionsQuerySchema.parse(req.query), section = sectionIdSchema.parse(req.params.section);
    res.json(await service.versions(String(req.params.id), section, res.locals.owner, query.before, query.limit));
  }));
  // Quitar de la biblioteca: borra el vínculo y las preguntas privadas; el informe público queda como caché compartida.
  app.delete('/api/people/:id', route(async (req, res) => { await service.forget(String(req.params.id), res.locals.owner); res.status(204).end(); }));
  // Borrar todo el historial privado y la sesión; la cookie se invalida.
  app.delete('/api/session', route(async (_req, res) => {
    await service.forgetAll(res.locals.owner);
    res.clearCookie('integrity_session', { httpOnly: true, sameSite: 'strict', secure: options.secureCookies ?? false, path: '/api' });
    res.status(204).end();
  }));
  app.post('/api/people/:id/research', route(async (req, res) => {
    const body = researchSchema.parse(req.body);
    res.json(await service.research(String(req.params.id), body.sections, body.force, res.locals.owner));
  }));
  app.post('/api/people/:id/questions', route(async (req, res) => {
    const body = questionSchema.parse(req.body);
    res.json(await service.ask(String(req.params.id), body.question, body.force, res.locals.owner));
  }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));
  if (options.staticDir) {
    app.use(express.static(options.staticDir));
    app.get('*', (_req, res) => res.sendFile(path.resolve(options.staticDir!, 'index.html')));
  }
  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    const status = error instanceof ZodError ? 400 :
      (typeof error.status === 'number' && [400, 404, 413].includes(error.status) ? error.status : 502);
    const message = error instanceof ZodError ? 'Datos inválidos o incompletos. Verificá identidad, sección y pregunta.' :
      status === 404 ? 'Identidad no encontrada' : status === 413 ? 'Solicitud demasiado extensa' : publicError(error);
    res.status(status).json({ error: message });
  };
  app.use(errorHandler);
  return app;
}
