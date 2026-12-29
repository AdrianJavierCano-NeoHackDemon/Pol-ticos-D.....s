import express, { type ErrorRequestHandler } from 'express';
import path from 'node:path';
import { z, ZodError } from 'zod';
import { newIdentitySchema, researchSchema, questionSchema, sectionIdSchema, versionsQuerySchema } from '../shared/contracts.js';
import { ResearchService, publicError } from './research.js';
import { newElectionSchema, newPollSchema, voteSchema } from '../shared/polls.js';
import { PollError, PollService } from './polls.js';
import { VisitorLimit } from './access.js';
import { CALLBACK_PATH, type GoogleLogin } from './google.js';

const ACCOUNT_DAYS = 30;
const isRead = (req: express.Request) => req.method === 'GET' || req.method === 'HEAD';

// El informe incluye un marco aislado (srcdoc) que hereda esta política: sus sugerencias usan estilos en línea e imágenes HTTPS.
const CONTENT_POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
export interface AppOptions {
  staticDir?: string; allowedOrigins?: string[]; secureCookies?: boolean;
  /** Escrituras por minuto y por visitante. */
  rateLimit?: number;
  /** Lecturas por minuto y por visitante. */
  readLimit?: number;
  /** Ingresos por visitante cada 15 minutos. */
  loginLimit?: number;
  /** Con Google, toda la API exige una cuenta. Sin él, cada navegador tiene una sesión anónima (uso local). */
  google?: GoogleLogin;
  /** Correos de Google que administran las encuestas. Sin cuentas (uso local) administra quien usa el equipo. */
  admins?: ReadonlySet<string>;
  /** Cantidad de proxies propios delante del servidor, para conocer la dirección real del visitante. */
  trustProxy?: number;
}

export function createApp(service: ResearchService, options: AppOptions = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', options.trustProxy ?? 0);
  const google = options.google;
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', CONTENT_POLICY);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-Robots-Tag', 'noindex');
    if (options.secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  const allowedOrigins = new Set(options.allowedOrigins ?? ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:3001', 'http://127.0.0.1:3001']);
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    // Reject cross-origin reads as well as writes; no permissive CORS.
    if (req.headers.origin && !allowedOrigins.has(req.headers.origin)) return res.status(403).json({ error: 'Origen no permitido' });
    if (!isRead(req) && (req.get('X-Requested-With') !== 'integrity-monitor' || !req.is('application/json')))
      return res.status(403).json({ error: 'Se requiere una solicitud JSON de la aplicación' });
    next();
  });
  const writes = new VisitorLimit(options.rateLimit ?? 30, 60000), reads = new VisitorLimit(options.readLimit ?? 300, 60000);
  const logins = new VisitorLimit(options.loginLimit ?? 20, 15 * 60000);
  app.use('/api', (req, res, next) => {
    if (req.path !== '/health' && (isRead(req) ? reads : writes).exceeded(req.ip)) {
      res.setHeader('Retry-After', '60'); return res.status(429).json({ error: 'Límite de solicitudes alcanzado. Esperá un minuto.' });
    }
    next();
  });
  app.use(express.json({ limit: '16kb' }));
  const route = (handler: (req: express.Request, res: express.Response) => Promise<unknown> | unknown): express.RequestHandler =>
    (req, res, next) => { Promise.resolve().then(() => handler(req, res)).catch(next); };
  const cookieOf = (req: express.Request, name = 'integrity_session') => req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith(name + '='))?.slice(name.length + 1);
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: options.secureCookies ?? false, path: '/api' } as const;
  // La vuelta desde Google es una navegación entre sitios: esta cookie temporal necesita SameSite=Lax.
  const loginCookie = { ...cookieOptions, sameSite: 'lax', path: CALLBACK_PATH } as const;
  const accountOf = async (req: express.Request) => {
    const token = cookieOf(req);
    return google && token ? service.store.findAccount(token) : undefined;
  };
  const isAdmin = (email: string | null) => !google || (!!email && !!options.admins?.has(email.toLowerCase()));
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/access', route(async (req, res) => { const email = (await accountOf(req))?.email ?? null; res.json({ required: !!google, email, admin: isAdmin(email) }); }));
  if (google) {
    app.get('/api/login', (_req, res) => {
      const { url, cookie } = google.begin();
      res.cookie('integrity_login', cookie, { ...loginCookie, maxAge: 10 * 60000 }); res.redirect(303, url);
    });
    app.get(CALLBACK_PATH, route(async (req, res) => {
      const cookie = cookieOf(req, 'integrity_login');
      res.clearCookie('integrity_login', loginCookie);
      if (logins.exceeded(req.ip)) return res.redirect(303, '/?ingreso=limite');
      if (req.query.error) return res.redirect(303, '/?ingreso=cancelado');
      let account;
      try { account = await google.finish(cookie, req.query.state, req.query.code); }
      catch { return res.redirect(303, '/?ingreso=error'); }
      const token = await service.store.openAccount(account, ACCOUNT_DAYS);
      res.cookie('integrity_session', token, { ...cookieOptions, maxAge: ACCOUNT_DAYS * 86400000 });
      return res.redirect(303, '/');
    }));
    app.post('/api/logout', route(async (req, res) => {
      const token = cookieOf(req);
      if (token) await service.store.closeSession(token);
      res.clearCookie('integrity_session', cookieOptions); res.status(204).end();
    }));
  }
  app.use('/api', (req, res, next) => { void (async () => {
    if (google) {
      const account = await accountOf(req);
      if (!account) { res.status(401).json({ error: 'Entrá con tu cuenta para continuar.' }); return false; }
      res.locals.owner = account.owner; res.locals.admin = isAdmin(account.email); return true;
    }
    const cookie = cookieOf(req);
    const session = await service.store.session(cookie);
    res.locals.owner = session.owner; res.locals.admin = true;
    res.setHeader('Vary', 'Cookie');
    if (session.token) res.cookie('integrity_session', session.token, { ...cookieOptions, maxAge: 90 * 86400000 });
    return true;
  })().then(allowed => { if (allowed) next(); }, next); });
  app.param('id', (_req, res, next, id) => { if (/^[a-f0-9-]{36,64}$/.test(id)) next(); else res.status(404).json({ error: 'No encontrado' }); });
  app.get('/api/people', route(async (_req, res) => res.json(await service.list(res.locals.owner))));
  app.post('/api/people', route(async (req, res) => res.json(await service.create(newIdentitySchema.parse(req.body), res.locals.owner))));
  app.get('/api/people/:id', route(async (req, res) => res.json(await service.view(String(req.params.id), res.locals.owner))));
  app.get('/api/people/:id/sections/:section/versions', route(async (req, res) => {
    const query = versionsQuerySchema.parse(req.query), section = sectionIdSchema.parse(req.params.section);
    res.json(await service.versions(String(req.params.id), section, res.locals.owner, query.before, query.limit));
  }));
  // Quitar de la biblioteca: borra el vínculo y las preguntas privadas; el informe público queda como caché compartida.
  app.delete('/api/people/:id', route(async (req, res) => { await service.forget(String(req.params.id), res.locals.owner); res.status(204).end(); }));
  // Borrar todo el historial privado, la cuenta si existe y sus sesiones; la cookie se invalida.
  app.delete('/api/session', route(async (_req, res) => {
    await service.forgetAll(res.locals.owner);
    res.clearCookie('integrity_session', cookieOptions);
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
  const polls = new PollService(service.store, service.now);
  const onlyAdmin = (res: express.Response) => { if (!res.locals.admin) throw new PollError(403, 'Solo quien administra puede hacer esto.'); };
  const admin = (handler: (req: express.Request) => Promise<void>) => route(async (req, res) => {
    onlyAdmin(res);
    await handler(req); res.status(204).end();
  });
  for (const [action, withdrawn] of [['withdraw', true], ['restore', false]] as const) app.post('/api/people/:id/' + action, route(async (req, res) => {
    onlyAdmin(res); res.json(await service.setWithdrawn(String(req.params.id), withdrawn, res.locals.owner));
  }));
  const idOf = (req: express.Request) => z.string().uuid().parse(req.params.id);
  app.get('/api/polls', route(async (_req, res) => res.json(await polls.page(res.locals.owner, res.locals.admin))));
  app.post('/api/polls/:id/vote', route(async (req, res) => { await polls.vote(idOf(req), voteSchema.parse(req.body).option, res.locals.owner); res.status(204).end(); }));
  app.post('/api/polls', admin(req => polls.create(newPollSchema.parse(req.body))));
  app.post('/api/polls/:id/close', admin(req => polls.close(idOf(req))));
  app.delete('/api/polls/:id', admin(req => polls.remove(idOf(req))));
  app.post('/api/elections', admin(req => polls.addElection(newElectionSchema.parse(req.body))));
  app.delete('/api/elections/:id', admin(req => polls.removeElection(idOf(req))));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));
  if (options.staticDir) {
    app.use(express.static(options.staticDir));
    app.get('*', (_req, res) => res.sendFile(path.resolve(options.staticDir!, 'index.html')));
  }
  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof PollError) { res.status(error.status).json({ error: error.message }); return; }
    // Solicitudes que no se pueden leer: JSON roto, codificación desconocida o dirección mal formada.
    if (error instanceof URIError || ['entity.parse.failed', 'request.aborted', 'request.size.invalid'].includes(error.type)) { res.status(400).json({ error: 'No se pudo leer la solicitud.' }); return; }
    if (['charset.unsupported', 'encoding.unsupported'].includes(error.type)) { res.status(415).json({ error: 'La codificación de la solicitud no es compatible.' }); return; }
    const status = error instanceof ZodError ? 400 :
      (typeof error.status === 'number' && [400, 404, 409, 413].includes(error.status) ? error.status : 502);
    const message = error instanceof ZodError ? 'Datos inválidos o incompletos. Revisá lo que cargaste.' :
      status === 404 ? 'Identidad no encontrada' : status === 413 ? 'Solicitud demasiado extensa' : publicError(error);
    res.status(status).json({ error: message });
  };
  app.use(errorHandler);
  return app;
}
