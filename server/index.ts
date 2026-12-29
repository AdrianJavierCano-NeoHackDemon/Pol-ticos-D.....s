import { config } from 'dotenv';
import path from 'node:path';
import { PROJECT_ROOT, COMPILED_SERVER } from './paths.js';
import { PostgresStore } from './postgres.js';
import { FileStore } from './store.js';
import { ResearchService } from './research.js';
import { GeminiProvider } from './gemini.js';
import { createApp } from './app.js';
import { publicationSettings } from './access.js';
import { adminEmails } from './polls.js';
import { GoogleLogin } from './google.js';
import { BackgroundWorker, backgroundSettings } from './background.js';

const root = PROJECT_ROOT;
const production = COMPILED_SERVER || process.env.NODE_ENV === 'production';
config({ path: path.join(root, '.env.local'), quiet: true });
config({ path: path.join(root, '.env'), quiet: true });
const port = Number(process.env.PORT || 3001);
const maxCalls = Number(process.env.GEMINI_MAX_CALLS_PER_HOUR || 60);
const day = Number(process.env.GEMINI_MAX_CALLS_PER_DAY || 200), accountDay = Number(process.env.ACCOUNT_CALLS_PER_DAY || 24);
if (![day, accountDay].every(value => Number.isInteger(value) && value > 0)) throw new Error('Topes diarios inválidos');
const concurrent = Number(process.env.GEMINI_MAX_CONCURRENT || 4);
if (!Number.isInteger(concurrent) || concurrent < 1 || concurrent > 20) throw new Error('GEMINI_MAX_CONCURRENT debe ser un entero entre 1 y 20');
if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(maxCalls) || maxCalls < 1) throw new Error('PORT o límite horario inválido');
if (!['postgres', 'file'].includes(process.env.STORE_DRIVER || 'postgres')) throw new Error('STORE_DRIVER inválido');
if (production && process.env.STORE_DRIVER === 'file') throw new Error('Producción requiere PostgreSQL');
const network = publicationSettings(process.env);
const store = process.env.STORE_DRIVER === 'file'
  ? await FileStore.open(path.resolve(root, process.env.DATA_DIR || 'data'))
  : new PostgresStore(process.env.DATABASE_URL || (() => { throw new Error('Configurá DATABASE_URL. Para prueba local sin PostgreSQL: STORE_DRIVER=file'); })());
if (store instanceof PostgresStore) await store.migrate();
const service = new ResearchService(store, new GeminiProvider({
  apiKey: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL, maxCallsPerHour: maxCalls, concurrent,
}), () => Date.now(), { hour: maxCalls, day, accountDay: network.google ? accountDay : undefined, concurrent });
// La retención corre siempre (solo PostgreSQL guarda tareas). La actualización automática gasta cuota: es opt-in.
const refresh = process.env.BACKGROUND_REFRESH === 'true' && !!process.env.GEMINI_API_KEY && !!store.jobs;
const { batch, intervalMs } = backgroundSettings(process.env);
const worker = new BackgroundWorker(service, { refresh, batch });
const app = createApp(service, {
  staticDir: production ? path.join(root, 'dist') : undefined,
  allowedOrigins: network.origins, secureCookies: network.secure, google: network.google && new GoogleLogin(network.google), trustProxy: network.trustProxy, admins: adminEmails(process.env.ADMIN_EMAILS),
});
const server = app.listen(port, network.host, () => {
  console.log('Monitor: http://' + network.host + ':' + port + (network.google ? ' · cuentas con Google' : ' · sin cuentas, solo este equipo'));
  worker.start(intervalMs);
  if (refresh) console.log('Actualización automática de secciones vencidas activa.');
  if (!process.env.GEMINI_API_KEY) console.log('Sin clave Gemini: podés consultar datos guardados; la investigación externa queda deshabilitada.');
});
let closing = false;
async function close() {
  if (closing) return; closing = true;
  server.close(async () => { await worker.stop(); await service.idle(); await store.close(); });
}
process.on('SIGINT', close);
process.on('SIGTERM', close);
server.on('error', async error => { console.error('No se pudo iniciar el servidor:', error.message); await store.close(); process.exitCode = 1; });
