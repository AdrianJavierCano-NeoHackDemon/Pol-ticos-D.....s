let startupStage = 'begin';
import express from 'express';
import { Client } from 'pg';
import { parse } from 'dotenv';
import { readFile, mkdir, open, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PostgresStore } from '../dist-server/server/postgres.js';
import { ResearchService, publicError } from '../dist-server/server/research.js';
import { createApp } from '../dist-server/server/app.js';
import { GeminiProvider } from '../dist-server/server/gemini.js';
import { diagnosticFrom } from '../dist-server/server/errors.js';
import { identityId } from '../dist-server/server/store.js';
import { identitySchema } from '../dist-server/shared/contracts.js';

async function main() {
  const root = process.cwd(), directory = path.join(root, 'data', 'real');
  await mkdir(directory, { recursive: true });
  startupStage = 'env-file';
  const env = parse(await readFile(path.join(root, '.env.local')));
  const key = env.GEMINI_API_KEY?.trim();
  if (!key) throw Object.assign(new Error('Configuración pendiente'), { code: 'MISSING_KEY' });
  startupStage = 'identity-file';
  const request = JSON.parse(await readFile(path.join(root, 'data', 'live-check', 'alfredo-cornejo-request.json'), 'utf8'));
  startupStage = 'identity-hash';
  const identity = identitySchema.parse(request.identity), targetId = identityId(identity);
  startupStage = 'database-settings';
  const database = JSON.parse(await readFile(path.join(root, 'data', 'demo', 'database.json'), 'utf8'));
  const connection = { host: '127.0.0.1', port: database.port, user: 'postgres', password: database.password };
  startupStage = 'admin-client';
  const admin = new Client({ ...connection, database: 'postgres' });
  startupStage = 'admin-connect';
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', ['politicos_real']);
    if (!exists.rowCount) await admin.query('CREATE DATABASE politicos_real');
  } finally { await admin.end(); }
  startupStage = 'real-database-url';
  const url = 'postgresql://postgres:' + encodeURIComponent(database.password) + '@127.0.0.1:' + database.port + '/politicos_real';
  startupStage = 'store-migration';
  const store = new PostgresStore(url); await store.migrate();
  startupStage = 'provider-preparation';
  const marker = path.join(directory, 'single-attempt.json');
  const model = env.GEMINI_MODEL?.trim() || 'gemini-3-flash-preview';
  class SingleVerificationProvider extends GeminiProvider {
    async research(input) {
      if (identityId(input.identity) !== targetId || input.section !== 'profile' || input.question)
        throw Object.assign(new Error('Fuera del alcance autorizado'), { code: 'LIVE_CHECK_BLOCKED' });
      let handle;
      try { handle = await open(marker, 'wx', 0o600); }
      catch (e) {
        if (e.code === 'EEXIST') throw Object.assign(new Error('La prueba única ya fue intentada'), { code: 'LIVE_CHECK_BLOCKED' });
        throw e;
      }
      const attempt = { identityId: targetId, section: 'profile', model, startedAt: new Date().toISOString(), status: 'started', maxAttempts: 1 };
      try {
        await handle.writeFile(JSON.stringify(attempt, null, 2)); await handle.sync(); await handle.close();
        const result = await super.research(input);
        await writeFile(marker, JSON.stringify({ ...attempt, status: 'provider_response_received', finishedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
        return result;
      } catch (error) {
        await handle.close().catch(() => {});
        const safe = publicError(error);
        await writeFile(marker, JSON.stringify({ ...attempt, status: 'failed', finishedAt: new Date().toISOString(), message: safe, diagnostic: diagnosticFrom(error) }, null, 2), { mode: 0o600 });
        throw error;
      }
    }
  }
  startupStage = 'service-construction';
  const service = new ResearchService(store, new SingleVerificationProvider({ apiKey: key, model, maxCallsPerHour: 1 }), () => Date.now(), { hour: 1 });
  const base = 'http://127.0.0.1:3012';
  startupStage = 'express-construction';
  const app = express();
  app.get('/api/health', async (_req, res) => {
    try {
      await store.pool.query('SELECT 1');
      let attempted = false;
      try { await readFile(marker); attempted = true; } catch {}
      res.json({ ok: true, project: 'politicos', mode: 'real-limited', database: 'PostgreSQL', model, maxExternalAttempts: 1, attempted });
    } catch { res.status(503).json({ ok: false }); }
  });
  app.get('/', async (_req, res, next) => {
    try {
      const html = await readFile(path.join(root, 'dist', 'index.html'), 'utf8');
      res.type('html').send(html.replace('<body>', '<body><div role="status" style="padding:12px 24px;background:#e2f1ea;color:#154d3a;font:600 15px/1.5 system-ui;text-align:center">PRUEBA REAL ACOTADA · Alfredo Cornejo · Solo trayectoria pública · Máximo un intento externo, sin reintentos automáticos. Abrí el perfil guardado para ver el resultado o su error.</div>'));
    } catch (error) { next(error); }
  });
  app.get('/api/people', (req, res, next) => {
    void (async () => {
      const old = req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith('integrity_session='))?.slice('integrity_session='.length);
      const session = await store.session(old);
      if (session.token) {
        res.cookie('integrity_session', session.token, { httpOnly: true, sameSite: 'strict', path: '/api', maxAge: 90 * 86400000 });
        req.headers.cookie = [...(req.headers.cookie ?? '').split(';').map(s => s.trim()).filter(s => s && !s.startsWith('integrity_session=')), 'integrity_session=' + session.token].join('; ');
      }
      await service.create(identity, session.owner);
    })().then(() => next(), next);
  });
  startupStage = 'api-construction';
  app.use(createApp(service, { staticDir: path.join(root, 'dist'), allowedOrigins: [base], rateLimit: 30 }));
  startupStage = 'listen';
  const server = app.listen(3012, '127.0.0.1', async () => {
    await writeFile(path.join(directory, 'process.json'), JSON.stringify({ pid: process.pid, url: base, mode: 'real-limited', database: 'politicos_real', identityId: targetId }));
    console.log('POLÍTICOS REAL ACOTADO: ' + base + ' · Una sección y un intento máximo; demo conservada en 3011.');
  });
  let closing = false;
  async function close() {
    if (closing) return; closing = true;
    server.close(async () => { await service.idle(); await store.close(); });
  }
  process.on('SIGINT', close); process.on('SIGTERM', close);
  server.on('error', async () => { console.error('No se pudo abrir el puerto local de la instancia real.'); await store.close(); process.exitCode = 1; });
}
main().catch(error => {
  const allowedCodes = ['ENOENT','EACCES','ECONNREFUSED','ENOTFOUND','28P01','3D000','42501','42601','42P01','42703','23505','23514','MISSING_KEY'];
  console.error(JSON.stringify({ stage: startupStage, category: allowedCodes.includes(error?.code) ? error.code : error?.name === 'ZodError' ? 'INVALID_IDENTITY' : error?.name === 'SyntaxError' ? 'INVALID_JSON' : 'INTERNAL' }));
  console.error(error?.code === 'MISSING_KEY' ? 'Falta guardar GEMINI_API_KEY en el archivo local.' : 'No se pudo preparar la instancia real; revisar la base local y la configuración. Se omitió el detalle sensible.');
  process.exitCode = 1;
});
