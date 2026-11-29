import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PostgresStore } from '../server/postgres.js';
import { ResearchService, TTL_MS } from '../server/research.js';
import { embeddedDatabase, FakeProvider, identity, otherIdentity, ownerA, ownerB } from './helpers.js';

test('PostgreSQL real: migraciones, persistencia tras reinicio, caché compartida, locks entre servidores, historial y privacidad', { timeout: 120000 }, async t => {
  const db = await embeddedDatabase('postgres-');
  let first: PostgresStore | undefined, second: PostgresStore | undefined;
  t.after(async () => { await first?.close(); await second?.close(); await db.pg.stop(); });
  first = new PostgresStore(db.url); await first.migrate(); await first.migrate();
  second = new PostgresStore(db.url); await second.migrate();
  const provider = new FakeProvider(); provider.delay = 30;
  let now = Date.parse('2026-11-01T12:00:00Z');
  const a = new ResearchService(first, provider, () => now);
  const b = new ResearchService(second, provider, () => now);
  const p = await a.create(identity, ownerA), p2 = await b.create(identity, ownerB);
  assert.equal(p.id, p2.id);
  const other = await a.create(otherIdentity, ownerA);
  await Promise.all([a.research(p.id, ['profile', 'legal'], false, ownerA), b.research(p.id, ['profile', 'legal'], false, ownerB)]);
  assert.equal(provider.calls.length, 2, 'una llamada por sección entre dos instancias');
  await b.research(p.id, ['profile', 'legal'], false, ownerB);
  assert.equal(provider.calls.length, 2);
  await a.research(other.id, ['legal'], false, ownerA);
  now += TTL_MS.legal + 1;
  await a.research(p.id, ['profile', 'legal'], false, ownerA);
  assert.equal(provider.calls.length, 4);
  assert.equal((await a.view(other.id, ownerA)).sections.legal?.length, 1);
  await Promise.all([a.research(p.id, ['legal'], true, ownerA), b.research(p.id, ['legal'], true, ownerB)]);
  assert.equal(provider.calls.length, 5, 'refrescos forzados simultáneos comparten actualización');
  const before = (await a.view(p.id, ownerA)).sections.legal?.at(-1);
  provider.fail = true;
  const failed = await a.research(p.id, ['legal'], true, ownerA);
  assert.equal(failed.errors.length, 1);
  assert.deepEqual(failed.person.sections.legal?.at(-1), before);
  provider.fail = false;
  const question = await a.ask(p.id, 'Pregunta privada de prueba', false, ownerA);
  assert.equal(Object.keys((await b.view(p.id, ownerB)).questions).length, 0);
  assert.equal((await a.view(p.id, ownerA)).questions[question.questionKey].versions.length, 1);
  await assert.rejects(b.view(other.id, ownerB));
  const session = await first.session();
  await first.close(); first = undefined;
  await second.close(); second = undefined;
  await db.pg.stop(); await db.pg.start();
  first = new PostgresStore(db.url); await first.migrate();
  const afterRestart = new ResearchService(first, provider, () => now);
  assert.equal((await first.session(session.token)).owner, session.owner);
  assert.equal((await afterRestart.view(p.id, ownerA)).sections.legal?.length, 3);
  const count = provider.calls.length;
  await afterRestart.research(p.id, ['profile', 'legal'], false, ownerA);
  assert.equal(provider.calls.length, count, 'reinicio conserva la caché vigente');
  assert.equal((await afterRestart.list(ownerB)).length, 1);
  const budgetBefore = await first.pool.query('SELECT count(*)::int AS count FROM provider_calls');
  assert(budgetBefore.rows[0].count > 0);
  // Verify shared quota independently of the mocked external provider.
  const lowBudget = Number(budgetBefore.rows[0].count);
  await assert.rejects(first.withProviderPermit(ownerB, lowBudget, async () => {}), /Límite horario/);
  second = new PostgresStore(db.url);
  let active = 0, peak = 0;
  await Promise.all(Array.from({ length: 6 }, (_, i) =>
    (i % 2 ? first! : second!).withProviderPermit(i % 2 ? ownerA : ownerB, 100, async () => {
      active++; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 40));
      active--;
    })
  ));
  assert.equal(peak, 2, 'el límite simultáneo se comparte entre instancias');
  await assert.rejects(first.withProviderPermit(ownerB, 100, async () => { throw new Error('fallo simulado'); }), /fallo simulado/);
  assert.equal((await first.pool.query('SELECT count(*)::int AS count FROM provider_leases')).rows[0].count, 0, 'un fallo libera su permiso');

});
