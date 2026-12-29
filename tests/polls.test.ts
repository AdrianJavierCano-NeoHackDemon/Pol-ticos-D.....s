import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { GoogleLogin } from '../server/google.js';
import { adminEmails, PollService } from '../server/polls.js';
import { PostgresStore } from '../server/postgres.js';
import { FileStore } from '../server/store.js';
import { ResearchService } from '../server/research.js';
import { BackgroundWorker } from '../server/background.js';
import { compare, measure } from '../shared/meter.js';
import { blackout, BATCH } from '../shared/polls.js';
import type { Store } from '../server/storage.js';
import { embeddedDatabase, FakeProvider, identity, ownerA, source, validResult } from './helpers.js';

const NOW = Date.parse('2026-11-01T12:00:00Z');
const input = { office: 'Intendencia ficticia', jurisdiction: 'Mendoza', closesOn: '2026-11-20', options: [{ name: 'Alba Ficticia', party: 'Partido Rojo' }, { name: 'Bruno Ficticio', party: null }] };
const json = { 'Content-Type': 'application/json', 'X-Requested-With': 'integrity-monitor' };
const fileStore = async (t: TestContext) => {
  await mkdir('.test-data', { recursive: true });
  const store = await FileStore.open(await mkdtemp(path.resolve('.test-data/polls-'))); t.after(() => store.close()); return store;
};
async function scenario(store: Store) {
  let now = NOW; const polls = new PollService(store, () => now), voters = Array.from({ length: BATCH + 1 }, () => randomUUID());
  const page = async (owner = voters[0]) => (await polls.page(owner, false)).polls[0];
  await polls.create(input);
  const first = await page(), alba = first.options.find(o => o.name === 'Alba Ficticia')!.id, bruno = first.options.find(o => o.name !== 'Alba Ficticia')!.id;
  assert.equal(first.open, true); assert.deepEqual(first.options.map(o => o.votes), [null, null]);
  await assert.rejects(polls.vote(first.id, randomUUID(), voters[0]), { status: 404 });
  assert.equal((await page()).voted, false, 'una opción inválida no consume el voto');
  // Votos simultáneos de la misma cuenta: entra uno solo.
  const twice = await Promise.allSettled([1, 2, 3, 4].map(() => polls.vote(first.id, alba, voters[0])));
  assert.equal(twice.filter(r => r.status === 'fulfilled').length, 1); assert.equal((await page()).voted, true);
  await Promise.all(voters.slice(1, BATCH - 1).map(v => polls.vote(first.id, alba, v)));
  assert.equal((await page()).total, 0); assert.equal((await page()).options[0].votes, null, 'con pocos votos no hay resultado');
  await polls.vote(first.id, bruno, voters[BATCH - 1]);
  assert.deepEqual((await page()).options.map(o => [o.name, o.votes]), [['Alba Ficticia', BATCH - 1], ['Bruno Ficticio', 1]]);
  assert.equal((await page(voters[BATCH])).options[0].votes, null, 'quien no votó no ve el resultado mientras está abierta');
  // Borrar la cuenta no devuelve el voto.
  await store.deleteOwnerData(voters[0]); await assert.rejects(polls.vote(first.id, alba, voters[0]), { status: 409 });
  // Veda: ni resultados ni votos; después vuelve todo.
  await polls.addElection({ name: 'Elección ficticia', date: '2026-11-08' });
  assert.equal((await polls.page(voters[0], false)).blackout?.election, 'Elección ficticia'); assert.equal((await page()).options[0].votes, null);
  await assert.rejects(polls.vote(first.id, alba, voters[BATCH]), { status: 409 });
  assert.equal((await polls.page(voters[0], false)).elections.length, 0); const [election] = (await polls.page(voters[0], true)).elections;
  now = Date.parse('2026-11-09T00:00:01Z'); assert.equal((await page()).options[0].votes, BATCH - 1);
  await polls.removeElection(election.id); await assert.rejects(polls.removeElection(election.id), { status: 404 });
  now = Date.parse('2026-11-21T03:00:00Z'); assert.equal((await page(voters[BATCH])).open, false); assert.equal((await page(voters[BATCH])).options[0].votes, BATCH - 1);
  await assert.rejects(polls.vote(first.id, alba, voters[BATCH]), { status: 409 }); await assert.rejects(polls.close(first.id), { status: 404 });
  await assert.rejects(polls.create(input), { status: 400 }, 'fecha pasada');
  await polls.create({ ...input, closesOn: '2026-11-30' }); const second = await page(); await polls.close(second.id); assert.equal((await page()).open, false);
  assert.equal((await page()).total, 0);
  // De a tandas: lo visible no se mueve entre una y otra; al cerrar entra la última si no es muy chica.
  await polls.remove(second.id);
  for (const [extra, final] of [[4, BATCH], [5, BATCH + 5]]) {
    await polls.create({ ...input, closesOn: '2026-11-30' }); const p = await page(), who = Array.from({ length: BATCH + extra }, () => randomUUID());
    for (const v of who.slice(0, BATCH)) await polls.vote(p.id, p.options[0].id, v);
    const before = await page(who[0]); assert.equal(before.total, BATCH);
    for (const v of who.slice(BATCH)) { await polls.vote(p.id, p.options[1].id, v); assert.deepEqual(await page(who[0]), before); }
    await polls.close(p.id); assert.equal((await page(who[0])).total, final); await polls.remove(p.id);
  } await assert.rejects(polls.remove(second.id), { status: 404 });
  return { voters, ids: [alba, bruno] };
}
test('encuestas propias en archivo: un voto por cuenta, secreto, veda y cierre', async t => {
  const store = await fileStore(t), { voters } = await scenario(store);
  const raw = await readFile(path.join(store.directory, 'reports.json'), 'utf8');
  for (const voter of voters) assert(!raw.includes(voter), 'no queda la cuenta de quien votó');
  assert.equal(raw.match(/"votes"/g)!.length, 2);
});
test('encuestas propias en PostgreSQL: mismas reglas y ninguna columna une cuenta y voto', { timeout: 120000 }, async t => {
  const db = await embeddedDatabase('polls-'), store = new PostgresStore(db.url); t.after(async () => { await store.close(); await db.pg.stop(); });
  await store.migrate(); await store.migrate(); const { voters } = await scenario(store);
  const columns = (await store.pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='poll_voters' ORDER BY 1")).rows.map(r => r.column_name);
  assert.deepEqual(columns, ['mark', 'poll_id']);
  const marks = (await store.pool.query('SELECT mark FROM poll_voters')).rows; assert.equal(marks.length, BATCH); assert(!marks.some(m => voters.includes(m.mark)));
  // La sección nueva se guarda, y la actualización automática la saltea durante la veda.
  let now = NOW; const service = new ResearchService(store, new FakeProvider(), () => now), p = await service.create(identity, ownerA);
  assert.deepEqual((await service.research(p.id, ['polls'], false, ownerA)).updated, ['polls']);
  now += 3 * 86400000; const worker = new BackgroundWorker(service, { refresh: true });
  await store.polls.addElection({ id: randomUUID(), name: 'Elección ficticia', date: '2026-11-08' }); assert.equal(await worker.enqueueStale(), 0);
  now = Date.parse('2026-11-09T00:00:01Z'); assert.equal(await worker.enqueueStale(), 1); assert.equal((await worker.runDue()).done, 1);
});
test('veda: ocho días antes hasta las 21 del día de la elección, hora argentina', () => {
  const at = (iso: string) => !!blackout([{ id: 'x', name: 'E', date: '2027-10-24' }], Date.parse(iso));
  assert.equal(at('2027-10-15T23:59:59-03:00'), false); assert.equal(at('2027-10-16T00:00:00-03:00'), true);
  assert.equal(at('2027-10-24T20:59:59-03:00'), true); assert.equal(at('2027-10-24T21:00:00-03:00'), false);
});
test('encuestas publicadas: la veda las retira de informe e historial y no gasta consultas', async t => {
  const store = await fileStore(t), provider = new FakeProvider(); let now = NOW;
  provider.result = () => { const r = validResult(); r.content.findings[0].poll = { pollster: 'Consultora ficticia', sponsor: null, fieldwork: null, sample: 800, margin: 3.5, results: [{ name: 'Lucía Ejemplo', percent: 40 }] }; return r; };
  const service = new ResearchService(store, provider, () => now), p = await service.create(identity);
  const before = (await service.research(p.id, ['legal', 'transparency'])).person, after = (await service.research(p.id, ['polls'])).person;
  assert.equal(after.sections.polls?.at(-1)?.content.findings[0].poll?.sample, 800);
  assert.deepEqual(measure(after), measure(before), 'las encuestas no cambian el medidor');
  const verdict = (x: typeof before) => compare([{ name: 'Lucía', meter: measure(x) }, { name: 'Otra', meter: measure(before) }]); assert.deepEqual(verdict(after), verdict(before));
  await store.polls.addElection({ id: randomUUID(), name: 'Elección ficticia', date: '2026-11-08' });
  const calls = provider.calls.length, veda = await service.view(p.id);
  assert.equal(veda.sections.polls, undefined); assert(!JSON.stringify(veda).includes('Consultora ficticia')); assert.equal(veda.pollBlackout?.election, 'Elección ficticia');
  assert.deepEqual(await service.versions(p.id, 'polls', 'local'), { versions: [], hasMore: false });
  for (const force of [false, true]) { const r = await service.research(p.id, ['polls'], force); assert.equal(r.errors[0].code, 'POLL_BLACKOUT'); assert(!JSON.stringify(r.person).includes('Consultora ficticia')); }
  assert.equal(provider.calls.length, calls);
  await service.ask(p.id, '¿Cómo viene en las encuestas?'); assert.equal(provider.calls.at(-1)!.pollBlackout, true);
  now = Date.parse('2026-11-09T00:00:01Z'); assert((await service.view(p.id)).sections.polls?.length);
});
test('administración: solo los correos configurados crean, cierran, borran o cambian fechas', async t => {
  const store = await fileStore(t), service = new ResearchService(store, new FakeProvider());
  const google = new GoogleLogin({ clientId: 'x', clientSecret: 'y', origin: 'https://monitor.example' });
  const server = createApp(service, { google, admins: adminEmails(' Admin@Example.org , otra@example.org'), rateLimit: 100 }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve)); t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api';
  const headers = async (email: string) => ({ ...json, Cookie: 'integrity_session=' + await store.openAccount({ owner: randomUUID(), email }, 1) });
  const user = await headers('lucia@example.org'), admin = await headers('admin@example.org');
  const send = (method: string, route: string, h: Record<string, string>, body: unknown = {}) => fetch(url + route, { method, headers: h, body: JSON.stringify(body) });
  const id = randomUUID(), poll = { ...input, closesOn: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10) };
  const actions: [string, string, unknown?][] = [['POST', '/polls', poll], ['POST', `/polls/${id}/close`], ['DELETE', '/polls/' + id], ['POST', '/elections', { name: 'Elección', date: '2027-10-24' }], ['DELETE', '/elections/' + id]];
  for (const [method, route, body] of actions) { assert.equal((await send(method, route, user, body)).status, 403, route); assert.equal((await send(method, route, json, body)).status, 401, route); }
  assert.equal((await fetch(url + '/polls')).status, 401); assert.equal((await send('POST', `/polls/${id}/vote`, json, { option: id })).status, 401);
  assert.equal((await store.polls.list()).length, 0); assert.equal((await store.polls.elections()).length, 0);
  assert.equal((await send('POST', '/polls', admin, poll)).status, 204);
  for (const bad of [{ ...poll, options: poll.options.slice(1) }, { ...poll, options: [poll.options[0], poll.options[0]] }, { ...poll, closesOn: '2026-02-31' }, { ...poll, votes: 9 }]) assert.equal((await send('POST', '/polls', admin, bad)).status, 400);
  const page = await (await fetch(url + '/polls', { headers: user })).json(); assert.equal(page.admin, false); assert.equal((await (await fetch(url + '/polls', { headers: admin })).json()).admin, true);
  const vote = () => send('POST', `/polls/${page.polls[0].id}/vote`, user, { option: page.polls[0].options[0].id });
  assert.equal((await vote()).status, 204); const again = await vote(); assert.equal(again.status, 409); assert.match((await again.json()).error, /Ya votaste/);
  assert.equal((await send('POST', '/polls/no-es-id/vote', user, { option: id })).status, 404);
  assert.throws(() => adminEmails('no-es-correo')); assert.equal(adminEmails(undefined).size, 0);
});
