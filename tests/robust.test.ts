import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { PostgresStore } from '../server/postgres.js';
import { FileStore } from '../server/store.js';
import { ResearchService } from '../server/research.js';
import { BASE_SECTIONS, SECTION_IDS } from '../shared/contracts.js';
import type { Store } from '../server/storage.js';
import { embeddedDatabase, FakeProvider, identity, validResult } from './helpers.js';

const named = (n: string) => ({ ...identity, discriminator: 'Cargo ficticio ' + n });
async function orphans(store: Store, exists: (id: string) => Promise<boolean>) {
  const service = new ResearchService(store, new FakeProvider()), a = randomUUID(), b = randomUUID();
  const alone = await service.create(named('solo'), a), shared = await service.create(named('compartido'), a), reported = await service.create(named('informe'), a);
  await service.create(named('compartido'), b); await service.research(reported.id, ['profile'], false, a);
  await service.forget(alone.id, a); assert.equal(await exists(alone.id), false, 'quitarla de la lista borra lo que nadie más guarda');
  await service.create(named('solo'), a); await service.forgetAll(a);
  assert.deepEqual([await exists(alone.id), await exists(shared.id), await exists(reported.id)], [false, true, true]);
}
test('PostgreSQL: muchas personas a la vez, reparto del cupo y limpieza de identidades', { timeout: 120000 }, async t => {
  const db = await embeddedDatabase('robust-'), store = new PostgresStore(db.url); t.after(async () => { await store.close(); await db.pg.stop(); }); await store.migrate();
  const provider = new FakeProvider(); provider.delay = 300;
  const service = new ResearchService(store, provider, () => Date.now(), { hour: 1000 });
  // Más temas en espera que conexiones: nadie falla por esperar.
  const results = await Promise.all(Array.from({ length: 8 }, async (_, i) => { const owner = randomUUID(); return service.research((await service.create(named('carga ' + i), owner)).id, BASE_SECTIONS, false, owner); }));
  for (const r of results) assert.deepEqual([r.updated.length, r.errors], [BASE_SECTIONS.length, []]);
  assert.equal((await store.pool.query('SELECT count(*)::int AS n FROM work_locks')).rows[0].n, 0);
  // Un turno abandonado vence; uno vigente se respeta.
  await store.pool.query("INSERT INTO work_locks VALUES('muerto',gen_random_uuid(),now()-interval '1 second'),('vivo',gen_random_uuid(),now()+interval '1 minute')");
  assert.equal(await store.withLock('muerto', async () => 'ok'), 'ok'); await assert.rejects(store.withLock('vivo', async () => {}, 300), { code: 'PROVIDER_BUSY' });
  // Cupo: con la hora a medio usar, cada cuenta conserva lo de una persona y una cuenta nueva puede investigar.
  await store.pool.query('DELETE FROM provider_calls'); const complete = SECTION_IDS.length;
  const spend = (owner: string) => store.withProviderPermit(owner, { hour: 60 }, async () => {}), fill = (owner: string, n: number) => store.pool.query('INSERT INTO provider_calls(owner_id) SELECT $1::uuid FROM generate_series(1,$2::int)', [owner, n]);
  const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
  await fill(first, complete * 3 - 1); await spend(first); await assert.rejects(spend(first), { code: 'ACCOUNT_HOURLY_BUDGET' });
  await fill(second, 30 - complete * 3 + complete); await assert.rejects(spend(second), { code: 'ACCOUNT_HOURLY_BUDGET' }); await spend(third);
  await orphans(store, async id => (await store.pool.query('SELECT 1 FROM people WHERE id=$1', [id])).rowCount === 1);
  // Altas y bajas simultáneas de la misma identidad: ninguna alta se pierde ni falla.
  const keepers = Array.from({ length: 12 }, () => randomUUID());
  await Promise.all(keepers.flatMap((owner, i) => { const leaving = randomUUID(); return [service.create(named('carrera'), owner), service.create(named('carrera'), leaving).then(p => service.forget(p.id, leaving))]; }));
  for (const owner of keepers) assert.equal((await service.list(owner)).length, 1);
  await store.pool.query("INSERT INTO people(id,identity,created_at) VALUES(repeat('a',64),$1,now())", [identity]); await store.purgeExpired(new Date().toISOString());
  assert.equal((await store.pool.query("SELECT 1 FROM people WHERE id=repeat('a',64)")).rowCount, 0);
  provider.delay = 0; provider.result = () => { const r = validResult(); r.content.summary = 'Resumen\u0000 con \ud800 restos'; return r; };
  const owner = randomUUID(), p = await service.create(named('texto'), owner); const r = await service.research(p.id, ['profile'], false, owner);
  assert.deepEqual(r.errors, []); assert.equal(r.person.sections.profile!.at(-1)!.content.summary, 'Resumen con  restos');
});
async function files(t: TestContext) {
  await mkdir('.test-data', { recursive: true }); const store = await FileStore.open(await mkdtemp(path.resolve('.test-data/robust-'))); t.after(() => store.close()); return store;
}
test('archivo: al borrar los datos se va la identidad que nadie más guarda', async t => { const store = await files(t); await orphans(store, async id => !!await store.get(id)); });
test('API: solicitudes ilegibles reciben un aviso claro y no gastan consultas', async t => {
  const store = await files(t), provider = new FakeProvider(), service = new ResearchService(store, provider);
  const server = createApp(service, { rateLimit: 100 }).listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve)); t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api', { owner, token } = await store.session(), p = await service.create(identity, owner);
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'integrity-monitor', Cookie: 'integrity_session=' + token };
  const send = async (route: string, body: string, extra = {}) => { const r = await fetch(url + route, { method: 'POST', headers: { ...headers, ...extra }, body }); return [r.status, (await r.json()).error]; };
  for (const bad of ['\u0000', '\ud800']) {
    assert.equal((await send('/people', JSON.stringify({ ...identity, fullName: 'Lucía ' + bad + ' Ejemplo' })))[0], 400);
    assert.equal((await send('/people/' + p.id + '/questions', JSON.stringify({ question: '¿Qué ' + bad + ' dice?' })))[0], 400);
  }
  assert.equal(provider.calls.length, 0);
  assert.deepEqual(await send('/people', '{roto'), [400, 'No se pudo leer la solicitud.']);
  assert.equal((await send('/people', '{}', { 'Content-Type': 'application/json; charset=inventado' }))[0], 415);
  assert.equal((await fetch(url + '/people/%00', { headers })).status, 404); assert.equal((await fetch(url + '/people/%E0%A4%A', { headers })).status, 400);
  assert.equal((await fetch(url + '/health', { method: 'HEAD' })).status, 200);
});
