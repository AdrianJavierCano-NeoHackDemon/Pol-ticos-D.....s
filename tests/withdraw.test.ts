import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { BackgroundWorker } from '../server/background.js';
import { GoogleLogin } from '../server/google.js';
import { PostgresStore } from '../server/postgres.js';
import { ResearchService } from '../server/research.js';
import { FileStore } from '../server/store.js';
import type { Store } from '../server/storage.js';
import { matchingWithdrawals, nameKey, newIdentitySchema } from '../shared/contracts.js';
import { embeddedDatabase, FakeProvider, identity, otherIdentity } from './helpers.js';

const SECRET = 'DATOS DE PRUEBA';
async function scenario(store: Store) {
  let now = Date.parse('2026-11-01T12:00:00Z'); const provider = new FakeProvider(), service = new ResearchService(store, provider, () => now), admin = randomUUID(), user = randomUUID();
  const p = await service.create(identity, admin); await service.create(identity, user);
  await service.research(p.id, ['profile', 'legal'], false, user); await service.research(p.id, ['legal'], true, user); await service.ask(p.id, 'Pregunta privada', false, user);
  // Una búsqueda en curso al momento del retiro no lo deja a la vista.
  provider.delay = 300; const running = service.research(p.id, ['assets'], false, user); await new Promise(r => setTimeout(r, 100));
  assert((await service.setWithdrawn(p.id, true, admin)).withdrawnAt); assert(!JSON.stringify((await running).person).includes(SECRET)); provider.delay = 0;
  const calls = provider.calls.length, blocked = { code: 'REPORT_WITHDRAWN' };
  const alias = await service.create({ ...otherIdentity, fullName: 'Dra. EJEMPLO, Lu\u200bcia M.' }, user), other = await service.create({ ...identity, fullName: 'Lucía Ejemplar' }, user);
  for (const id of [p.id, alias.id]) {
    const view = await service.view(id, user); assert(view.withdrawnAt); assert(!JSON.stringify(view).includes(SECRET)); assert.deepEqual([view.sections, view.questions], [{}, {}]);
    assert.deepEqual(await service.versions(id, 'legal', user), { versions: [], hasMore: false });
    for (const force of [false, true]) { await assert.rejects(service.research(id, ['legal'], force, user), blocked); await assert.rejects(service.ask(id, 'Pregunta privada', force, user), blocked); }
  }
  assert.equal(provider.calls.length, calls); assert.equal(other.withdrawnAt, undefined);
  now += 40 * 86400000;
  if (store.jobs) {
    const worker = new BackgroundWorker(service, { refresh: true }); assert.equal(await worker.enqueueStale(), 0);
    await store.jobs.enqueue([{ personId: alias.id, section: 'legal' }], new Date(now).toISOString()); assert.equal((await worker.runDue()).done, 1); assert.equal(provider.calls.length, calls);
  }
  // Reponer desde cualquiera de las dos fichas devuelve todo.
  await service.setWithdrawn(alias.id, false, user); const back = await service.view(p.id, user);
  assert.equal(back.withdrawnAt, undefined); assert.equal(back.sections.legal?.length, 2); assert.equal(Object.keys(back.questions).length, 1);
  if (store.jobs) assert((await new BackgroundWorker(service, { refresh: true }).enqueueStale()) > 0);
}
const files = async (t: TestContext) => { await mkdir('.test-data', { recursive: true }); const store = await FileStore.open(await mkdtemp(path.resolve('.test-data/withdraw-'))); t.after(() => store.close()); return store; };
test('retiro en archivo: oculta y bloquea para todas las cuentas, y se puede reponer', async t => scenario(await files(t)));
test('retiro en PostgreSQL: también frena la actualización automática', { timeout: 120000 }, async t => {
  const db = await embeddedDatabase('withdraw-'), store = new PostgresStore(db.url); t.after(async () => { await store.close(); await db.pg.stop(); });
  await store.migrate(); await store.migrate(); await scenario(store);
});
test('retiro: compara el nombre sin tildes, signos ni orden', () => {
  assert.equal(nameKey('Pérez, Juan  A.'), nameKey('juan a perez')); assert.notEqual(nameKey('Juan Pérez'), nameKey('Juana Pérez'));
  const hits = (name: string, ...withdrawn: string[]) => matchingWithdrawals(name, withdrawn.map(nameKey)).length;
  for (const name of ['Dra. Lucía Ejemplo', 'Lucía Ejemplo concejala', 'Lucía M. Ejemplo', 'Lucía Lucía Ejemplo', 'Lu\u200bcía Ejemplo', 'Luc\u00adía Ejemplo', 'Lu\u20ddcía Ejemplo', 'Ｌucía Ejemplo']) assert.equal(hits(name, 'Lucía Ejemplo'), 1, name);
  for (const name of ['Lucía', 'Lucía Ejemplar', 'Luciana Ejemplo']) assert.equal(hits(name, 'Lucía Ejemplo'), 0, name);
  assert.equal(hits('Lucía Ejemplo', 'Lucía'), 0); assert.equal(hits('LUCIA', 'Lucía'), 1); assert.equal(hits('Ana María Paz', 'Ana Paz', 'María Paz', 'Ana Sol'), 2);
  const valid = (fullName: string) => newIdentitySchema.safeParse({ ...identity, fullName }).success;
  for (const name of ['Lu\u0441ía Ejemplo', 'Lucía Ejempl\u03bf']) assert.equal(valid(name), false); for (const name of ["Íñigo D'Ángelo Güemes-Ñu", 'M.ª José Łuk 2.º', 'Иван Петров']) assert.equal(valid(name), true, name);
});
test('retiro: solo administración, y el resto recibe un aviso claro', async t => {
  const store = await files(t), service = new ResearchService(store, new FakeProvider()), google = new GoogleLogin({ clientId: 'x', clientSecret: 'y', origin: 'https://monitor.example' });
  const server = createApp(service, { google, admins: new Set(['admin@example.org']), rateLimit: 100 }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve)); t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api', json = { 'Content-Type': 'application/json', 'X-Requested-With': 'integrity-monitor' };
  const enter = async (email: string) => { const owner = randomUUID(); return { ...json, Cookie: 'integrity_session=' + await store.openAccount({ owner, email }, 1) }; };
  const user = await enter('lucia@example.org'), admin = await enter('Admin@example.org'), post = (route: string, headers: Record<string, string>, body: unknown = {}) => fetch(url + route, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await post('/people', user, { ...identity, fullName: 'Lu\u0441ía Ejemplo' })).status, 400);
  const { id } = await (await post('/people', user, identity)).json(); await post('/people', admin, identity);
  for (const action of ['withdraw', 'restore']) { assert.equal((await post(`/people/${id}/${action}`, user)).status, 403); assert.equal((await post(`/people/${id}/${action}`, json)).status, 401); }
  assert.equal((await store.withdrawals()).size, 0);
  assert.equal((await (await fetch(url + '/access', { headers: admin })).json()).admin, true);
  assert.equal((await post(`/people/${id}/withdraw`, admin)).status, 200);
  const refused = await post(`/people/${id}/research`, user, { sections: ['legal'] }); assert.equal(refused.status, 409); assert.match((await refused.json()).error, /fue retirado/);
  assert.equal((await post(`/people/${id}/restore`, admin)).status, 200); assert.equal((await post(`/people/${id}/research`, user, { sections: ['legal'] })).status, 200);
});
