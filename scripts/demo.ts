import express from 'express';
import EmbeddedPostgres from 'embedded-postgres';
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PostgresStore } from '../server/postgres.js';
import { ResearchService, type ProviderRequest } from '../server/research.js';
import { createApp } from '../server/app.js';
import { identityId } from '../server/store.js';
import { BASE_SECTIONS } from '../shared/contracts.js';
import { FakeProvider, identity } from '../tests/helpers.js';

const root = process.cwd(), data = path.join(root, 'data', 'demo');
await mkdir(data, { recursive: true });
const configPath = path.join(data, 'database.json');
let settings: { password: string; owner: string; port: number };
try { settings = JSON.parse(await readFile(configPath, 'utf8')); }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  settings = { password: randomUUID(), owner: randomUUID(), port: 55431 };
  await writeFile(configPath, JSON.stringify(settings), { flag: 'wx', mode: 0o600 });
}
const postgres = new EmbeddedPostgres({
  databaseDir: path.join(data, 'postgres'), user: 'postgres', password: settings.password,
  port: settings.port, persistent: true, autoRehydrateSymlinks: true, authMethod: 'scram-sha-256',
  initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-h', '127.0.0.1'],
  onLog: () => {}, onError: () => {},
});
try { await access(path.join(data, 'postgres', 'PG_VERSION')); }
catch { await postgres.initialise(); }
await postgres.start();
const store = new PostgresStore('postgresql://postgres:' + settings.password + '@127.0.0.1:' + settings.port + '/postgres');
await store.migrate();
class DemoProvider extends FakeProvider {
  async research(request: ProviderRequest) {
    if (identityId(request.identity) !== identityId(identity)) throw new Error('La demostración solo investiga a Lucía Ejemplo, persona ficticia.');
    return super.research(request);
  }
}
const service = new ResearchService(store, new DemoProvider());
const saved = await service.create(identity, settings.owner);
await service.research(saved.id, BASE_SECTIONS, false, settings.owner);
const port = 3011, url = 'http://127.0.0.1:' + port;
const app = express();
app.get('/api/health', async (_req, res) => {
  try { await store.pool.query('SELECT 1'); res.json({ ok: true, project: 'politicos', mode: 'demo', database: 'PostgreSQL', externalCalls: false }); }
  catch { res.status(503).json({ ok: false }); }
});
app.get('/', async (_req, res, next) => {
  try {
    const html = await readFile(path.join(root, 'dist', 'index.html'), 'utf8');
    res.type('html').send(html.replace('<body>', '<body><div role="status" style="padding:12px 24px;background:#fff0cc;color:#624709;font:600 15px/1.5 system-ui;text-align:center">DEMOSTRACIÓN LOCAL · PostgreSQL real · Persona y datos ficticios · Gemini desconectado. Abrí Lucía Ejemplo en búsquedas guardadas.</div>'));
  } catch (error) { next(error); }
});
app.get('/api/people', (req, res, next) => {
  void (async () => {
    const token = req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith('integrity_session='))?.slice('integrity_session='.length);
    const session = await store.session(token);
    if (session.token) {
      res.cookie('integrity_session', session.token, { httpOnly: true, sameSite: 'strict', path: '/api', maxAge: 90 * 86400000 });
      req.headers.cookie = (req.headers.cookie ? req.headers.cookie + '; ' : '') + 'integrity_session=' + session.token;
    }
    await service.create(identity, session.owner);
  })().then(() => next(), next);
});
app.use(createApp(service, { staticDir: path.join(root, 'dist'), allowedOrigins: [url], rateLimit: 60 }));
const server = app.listen(port, '127.0.0.1', async () => {
  await writeFile(path.join(data, 'process.json'), JSON.stringify({ pid: process.pid, url, databasePort: settings.port, mode: 'demo' }));
  console.log('DEMOSTRACIÓN POLÍTICOS: ' + url + ' · PostgreSQL real; proveedor simulado, sin API externa.');
});
let closing = false;
async function close() {
  if (closing) return; closing = true;
  server.close(async () => { await service.idle(); await store.close(); await postgres.stop(); });
}
process.on('SIGINT', close); process.on('SIGTERM', close);
server.on('error', async error => { console.error('No se pudo abrir la demostración:', error.message); await store.close(); await postgres.stop(); process.exitCode = 1; });
