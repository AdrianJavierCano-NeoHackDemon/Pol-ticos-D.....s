import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PostgresStore } from '../server/postgres.js';
import { ResearchService, TTL_MS, type ProviderRequest } from '../server/research.js';
import { BackgroundWorker, backgroundSettings, SYSTEM_OWNER } from '../server/background.js';
import { PROMPT_VERSION } from '../shared/contracts.js';
import { embeddedDatabase, FakeProvider, identity, otherIdentity, ownerA, ownerB } from './helpers.js';

class CodedProvider extends FakeProvider {
  code?: string;
  async research(request: ProviderRequest) {
    if (this.code) { this.calls.push(structuredClone(request)); throw Object.assign(new Error('fallo simulado'), { code: this.code }); }
    return super.research(request);
  }
}
const MINUTE = 60000, DAY = 86400000;

async function setup(t: { after(fn: () => Promise<void>): void }, prefix: string) {
  const db = await embeddedDatabase(prefix);
  const store = new PostgresStore(db.url);
  t.after(async () => { await store.close(); await db.pg.stop(); });
  await store.migrate(); await store.migrate(); // idempotente
  let now = Date.parse('2026-11-01T12:00:00Z');
  const provider = new CodedProvider();
  const service = new ResearchService(store, provider, () => now);
  const jobs = async () => (await store.pool.query('SELECT status, attempts, last_error, run_at FROM research_jobs ORDER BY created_at, id')).rows;
  return { db, store, provider, service, jobs, advance: (ms: number) => { now += ms; }, clock: () => now };
}

test('historial paginado: la vista trae las últimas versiones y el resto se pide por páginas', { timeout: 120000 }, async t => {
  const s = await setup(t, 'history-');
  const person = await s.service.create(identity, ownerA);
  await s.service.research(person.id, ['legal'], false, ownerA);
  for (let i = 0; i < 12; i++) { s.advance(1000); await s.service.research(person.id, ['legal'], true, ownerA); }
  const view = await s.service.view(person.id, ownerA);
  assert.equal(view.sections.legal?.length, 10, 'solo viaja la ventana reciente');
  assert.equal(view.historyTotals?.legal, 13);
  assert.equal(view.freshness.legal, 'fresh');
  const first = view.sections.legal![0].revision;
  const page = await s.service.versions(person.id, 'legal', ownerA, first, 2);
  assert.equal(page.versions.length, 2); assert.equal(page.hasMore, true);
  const rest = await s.service.versions(person.id, 'legal', ownerA, page.versions[0].revision, 10);
  assert.equal(rest.versions.length, 1); assert.equal(rest.hasMore, false);
  const timeline = [...rest.versions, ...page.versions, ...view.sections.legal!].map(v => v.updatedAt);
  assert.deepEqual(timeline, [...timeline].sort(), 'orden cronológico sin repetidos');
  assert.equal(new Set([...rest.versions, ...page.versions, ...view.sections.legal!].map(v => v.revision)).size, 13);
  assert.deepEqual(await s.service.versions(person.id, 'legal', ownerA, '10000000-0000-4000-8000-0000000000ff'), { versions: [], hasMore: false });
  await assert.rejects(s.service.versions(person.id, 'legal', ownerB), /no encontrada/);
  // Una actualización no relee ni reinserta la historia anterior.
  const total = await s.store.pool.query('SELECT count(*)::int AS n FROM section_versions WHERE person_id=$1', [person.id]);
  assert.equal(total.rows[0].n, 13);
});

test('cola duradera: encola vencidas por popularidad, reintenta con espera, respeta cuota y errores permanentes', { timeout: 180000 }, async t => {
  const s = await setup(t, 'queue-');
  const popular = await s.service.create(identity, ownerA); await s.service.create(identity, ownerB);
  const solo = await s.service.create(otherIdentity, ownerA);
  await s.service.research(popular.id, ['profile', 'legal'], false, ownerA);
  await s.service.research(solo.id, ['legal'], false, ownerA);
  const worker = new BackgroundWorker(s.service, { refresh: true, batch: 5, maxAttempts: 3 });
  assert.equal((await worker.tick()).enqueued, 0, 'nada vencido todavía');

  s.advance(TTL_MS.legal + 1);
  const query = (limit: number) => ({ nowIso: new Date(s.clock()).toISOString(), errorCutoffIso: new Date(s.clock() - 60 * MINUTE).toISOString(), failedCutoffIso: new Date(s.clock() - DAY).toISOString(), promptVersion: PROMPT_VERSION, model: s.provider.model, limit });
  assert.deepEqual(await s.store.jobs.staleSections(query(1)), [{ personId: popular.id, section: 'legal' }], 'primero la más guardada; la trayectoria sigue vigente');
  const before = s.provider.calls.length;
  const run = await worker.tick();
  assert.deepEqual([run.enqueued, run.done, run.failed], [2, 2, 0]);
  assert.equal(s.provider.calls.length, before + 2);
  assert.equal((await s.service.view(popular.id, ownerA)).freshness.legal, 'fresh');
  assert.equal((await worker.tick()).enqueued, 0);

  // Fallo transitorio: reintento con espera exponencial; el informe previo se conserva.
  s.advance(TTL_MS.legal + 1); s.provider.code = 'GEMINI_SERVER';
  const previous = (await s.service.view(popular.id, ownerA)).sections.legal?.at(-1);
  let result = await worker.tick();
  assert.deepEqual([result.enqueued, result.retried], [2, 2]);
  assert.deepEqual(await Promise.all([worker.tick()]).then(([r]) => [r.enqueued, r.done, r.retried]), [0, 0, 0], 'antes de la espera no se reintenta');
  s.advance(2 * MINUTE + 1); s.provider.code = undefined; s.provider.fail = false;
  result = await worker.tick();
  assert.equal(result.done, 2, 'tras la espera se completa');
  assert.notEqual((await s.service.view(popular.id, ownerA)).sections.legal?.at(-1)?.revision, previous?.revision);

  // Máximo de intentos.
  s.advance(TTL_MS.legal + 1); s.provider.code = 'GEMINI_SERVER';
  await worker.tick();                       // intento 1
  s.advance(3 * MINUTE); await worker.tick(); // intento 2
  s.advance(5 * MINUTE); result = await worker.tick(); // intento 3 = máximo
  assert.equal(result.failed, 2);
  assert.equal((await s.jobs()).filter(j => j.status === 'failed').length, 2);

  // Enfriamiento: una sección con error reciente no se vuelve a encolar enseguida.
  s.advance(MINUTE);
  assert.equal((await worker.tick()).enqueued, 0);
  s.advance(DAY); s.provider.code = undefined;
  assert.equal((await worker.tick()).done, 2, 'pasado el enfriamiento de un día se reintenta y se recupera');

  // Cuota agotada: se difiere sin consumir intentos y corta el ciclo.
  s.advance(TTL_MS.legal + 1); s.provider.code = 'GEMINI_QUOTA';
  result = await worker.tick();
  assert.equal(result.deferred, 1); assert.equal(result.failed, 0);
  assert.equal((await s.jobs()).filter(j => j.status === 'pending').every(j => j.attempts === 0), true);
  s.provider.code = undefined; s.advance(16 * MINUTE);
  assert.equal((await worker.tick()).done >= 1, true);

  // Configuración inválida: error permanente sin reintentos.
  s.advance(TTL_MS.legal + 1); s.provider.code = 'MISSING_KEY';
  result = await worker.tick();
  assert.equal(result.failed, 2); assert.equal(result.retried, 0);
});

test('cola duradera: una tarea interrumpida se recupera al vencer su lease y nunca la toman dos procesos', { timeout: 120000 }, async t => {
  const s = await setup(t, 'lease-');
  const person = await s.service.create(identity, ownerA);
  await s.service.research(person.id, ['legal'], false, ownerA);
  const iso = (ms = 0) => new Date(s.clock() + ms).toISOString();
  assert.equal(await s.store.jobs.enqueue([{ personId: person.id, section: 'legal' }, { personId: person.id, section: 'legal' }], iso()), 1, 'una sola tarea activa por sección');
  const claims = await Promise.all([s.store.jobs.claim(iso(), 5 * MINUTE), s.store.jobs.claim(iso(), 5 * MINUTE), s.store.jobs.claim(iso(), 5 * MINUTE)]);
  assert.equal(claims.filter(Boolean).length, 1, 'exactamente un proceso la toma');
  assert.equal(await s.store.jobs.claim(iso(4 * MINUTE), 5 * MINUTE), undefined, 'con el lease vigente nadie más la toma');
  const recovered = await s.store.jobs.claim(iso(6 * MINUTE), 5 * MINUTE);   // el proceso murió sin terminar
  assert.equal(recovered?.attempts, 2, 'la recuperación cuenta como intento');
  await s.store.jobs.complete(recovered!.id, iso(6 * MINUTE));
  assert.equal(await s.store.jobs.claim(iso(30 * MINUTE), 5 * MINUTE), undefined);
  // Superado el máximo por interrupciones repetidas, el worker la da por fallida.
  await s.store.jobs.enqueue([{ personId: person.id, section: 'legal' }], iso());
  const worker = new BackgroundWorker(s.service, { maxAttempts: 2, leaseMs: MINUTE });
  for (let i = 0; i < 3; i++) { await s.store.jobs.claim(iso((i + 1) * 2 * MINUTE), MINUTE); }
  s.advance(10 * MINUTE);
  const run = await worker.runDue();
  assert.equal(run.failed, 1);
  assert.equal((await s.jobs()).filter(j => j.status === 'failed').length, 1);
});

test('borrado y retención: quitar una identidad, borrar todo, orfandad y sesiones vencidas', { timeout: 120000 }, async t => {
  const s = await setup(t, 'retention-');
  const a = await s.store.session(), b = await s.store.session();
  const person = await s.service.create(identity, a.owner); await s.service.create(identity, b.owner);
  const other = await s.service.create(otherIdentity, a.owner);
  await s.service.research(person.id, ['legal'], false, a.owner);
  const question = await s.service.ask(person.id, 'Pregunta privada de A', false, a.owner);
  await s.service.ask(person.id, 'Pregunta privada de B', false, b.owner);
  assert.equal(Object.keys((await s.service.view(person.id, a.owner)).questions).length, 1);

  const removed = await s.service.forget(person.id, a.owner);
  assert.deepEqual(removed, { savedPeople: 1, questions: 1 });
  await assert.rejects(s.service.view(person.id, a.owner), /no encontrada/);
  assert.equal((await s.service.list(a.owner)).length, 1, 'conserva sus otras identidades');
  assert.equal(Object.keys((await s.service.view(person.id, b.owner)).questions).length, 1, 'no toca a otras sesiones');
  assert.equal((await s.service.view(person.id, b.owner)).sections.legal?.length, 1, 'la caché pública se conserva');
  await assert.rejects(s.service.forget(person.id, a.owner), /no encontrada/);
  assert.equal(question.questionKey.length, 64);

  // Sin guardados, una identidad deja de actualizarse en segundo plano.
  s.advance(TTL_MS.legal + 1);
  const stale = () => s.store.jobs.staleSections({ nowIso: new Date(s.clock()).toISOString(), errorCutoffIso: new Date(s.clock() - 3600000).toISOString(), failedCutoffIso: new Date(s.clock() - DAY).toISOString(), promptVersion: PROMPT_VERSION, model: s.provider.model, limit: 10 });
  assert.equal((await stale()).length, 1);
  await s.service.forget(person.id, b.owner);
  assert.equal((await stale()).length, 0);

  const all = await s.service.forgetAll(a.owner);
  assert.equal(all.savedPeople, 1);
  assert.equal((await s.service.list(a.owner)).length, 0);
  assert.notEqual((await s.store.session(a.token)).owner, a.owner, 'la sesión borrada ya no es válida');
  await assert.rejects(s.service.view(other.id, a.owner), /no encontrada/);

  // Retención: al vencer la sesión se elimina su historial privado.
  const c = await s.store.session();
  const mine = await s.service.create(identity, c.owner);
  await s.service.ask(mine.id, 'Pregunta de C', false, c.owner);
  await s.store.jobs.enqueue([{ personId: mine.id, section: 'legal' }], new Date(s.clock()).toISOString());
  const job = await s.store.jobs.claim(new Date(s.clock()).toISOString(), MINUTE);
  await s.store.jobs.complete(job!.id, new Date(s.clock()).toISOString());
  assert.deepEqual(await s.store.purgeExpired(new Date(s.clock()).toISOString()), { sessions: 0, savedPeople: 0, questions: 0, jobs: 0 }, 'nada vence hoy');
  const later = new Date(Date.now() + 91 * DAY).toISOString();
  const purged = await s.store.purgeExpired(later);
  // b, c y la sesión nueva que creó la comprobación de invalidación de a.
  assert.deepEqual(purged, { sessions: 3, savedPeople: 1, questions: 1, jobs: 1 });
  for (const table of ['saved_people', 'questions', 'question_versions']) assert.equal((await s.store.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, table);
  assert.equal((await s.store.pool.query('SELECT count(*)::int AS n FROM section_versions')).rows[0].n > 0, true, 'el informe público no se borra');
});

/** Proveedor que se detiene hasta que el test lo libera, para borrar datos con una consulta en curso. */
class GatedProvider extends CodedProvider {
  private gate?: Promise<void>;
  private entered?: () => void;
  failOnce?: string;
  hold() {
    let release!: () => void;
    this.gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { this.entered = resolve; });
    return { started, release: () => { this.gate = undefined; release(); } };
  }
  async research(request: ProviderRequest) {
    const gate = this.gate;
    if (gate) { this.entered?.(); await gate; }
    if (this.failOnce) {
      const code = this.failOnce; this.failOnce = undefined;
      throw Object.assign(new Error('fallo simulado'), { code });
    }
    return super.research(request);
  }
}
const privateRows = async (store: PostgresStore) => {
  let total = 0;
  for (const table of ['questions', 'question_versions', 'question_errors'])
    total += (await store.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
  return total;
};

test('una pregunta en curso no revive datos ya borrados', { timeout: 120000 }, async t => {
  const s = await setup(t, 'inflight-');
  const provider = new GatedProvider(), service = new ResearchService(s.store, provider, s.clock);
  for (const code of [undefined, 'GEMINI_SERVER']) {
    const session = await s.store.session();
    const person = await service.create(identity, session.owner);
    provider.code = code;
    const held = provider.hold();
    const asking = service.ask(person.id, 'Pregunta privada en curso', false, session.owner);
    const rejected = assert.rejects(asking, /no encontrada/);
    await held.started;
    await service.forgetAll(session.owner);
    held.release();
    await rejected;
    assert.equal(await privateRows(s.store), 0, code ? 'ni siquiera el error' : 'ni la respuesta');
  }
});

test('las tareas pendientes de una identidad que nadie guarda no se ejecutan', { timeout: 120000 }, async t => {
  const s = await setup(t, 'orphan-');
  const person = await s.service.create(identity, ownerA);
  await s.service.research(person.id, ['legal'], false, ownerA);
  await s.store.jobs.enqueue([{ personId: person.id, section: 'legal' }], new Date(s.clock()).toISOString());
  await s.service.forget(person.id, ownerA);
  s.advance(TTL_MS.legal + 1);
  const before = s.provider.calls.length;
  const run = await new BackgroundWorker(s.service, { refresh: true }).runDue();
  assert.equal(s.provider.calls.length, before, 'no se envía la identidad al proveedor');
  assert.equal(run.done, 0);
  assert.equal((await s.jobs()).length, 0);
});

test('una sección que agotó sus intentos no se reencola cada hora', { timeout: 120000 }, async t => {
  const s = await setup(t, 'broken-');
  const person = await s.service.create(identity, ownerA);
  await s.service.research(person.id, ['legal'], false, ownerA);
  const worker = new BackgroundWorker(s.service, { refresh: true, maxAttempts: 1 });
  s.advance(TTL_MS.legal + 1); s.provider.code = 'EVIDENCE_IDENTITY';
  assert.equal((await worker.tick()).failed, 1);
  const calls = s.provider.calls.length;
  for (let hour = 0; hour < 5; hour++) { s.advance(61 * MINUTE); assert.equal((await worker.tick()).enqueued, 0); }
  assert.equal(s.provider.calls.length, calls, 'sin llamadas nuevas dentro del día');
  s.advance(DAY);
  assert.equal((await worker.tick()).enqueued, 1, 'pasado un día se vuelve a probar');
});

test('quedarse sin cupo en segundo plano no ensucia el informe público', { timeout: 120000 }, async t => {
  const s = await setup(t, 'public-');
  const person = await s.service.create(identity, ownerA);
  await s.service.research(person.id, ['legal'], false, ownerA);
  const worker = new BackgroundWorker(s.service, { refresh: true });
  s.advance(TTL_MS.legal + 1); s.provider.code = 'GEMINI_LOCAL_BUDGET';
  assert.equal((await worker.tick()).deferred, 1);
  assert.deepEqual((await s.service.view(person.id, ownerA)).lastErrors, {});
});

test('un visitante no hereda el fallo de la actualización en segundo plano', { timeout: 120000 }, async t => {
  const s = await setup(t, 'flight-');
  const provider = new GatedProvider(), service = new ResearchService(s.store, provider, s.clock);
  const person = await service.create(identity, ownerA);
  provider.failOnce = 'GEMINI_QUOTA'; // falla solo la primera llamada: la del sistema
  const held = provider.hold();
  const background = service.research(person.id, ['legal'], false, SYSTEM_OWNER, true);
  await held.started;
  const visitor = service.research(person.id, ['legal'], false, ownerA);
  await new Promise(resolve => setTimeout(resolve, 100));
  held.release();
  assert.equal((await background).errors.length, 1);
  assert.deepEqual((await visitor).errors, []);
});

test('la configuración del segundo plano se valida al arrancar', () => {
  assert.deepEqual(backgroundSettings({}), { batch: 5, intervalMs: 300000 });
  assert.deepEqual(backgroundSettings({ BACKGROUND_BATCH: '3', BACKGROUND_INTERVAL_SECONDS: '10' }), { batch: 3, intervalMs: 30000 });
  for (const value of ['5m', '-1', '0', '1.5', '999999999'])
    assert.throws(() => backgroundSettings({ BACKGROUND_INTERVAL_SECONDS: value }), /BACKGROUND_INTERVAL_SECONDS/, value);
  for (const value of ['abc', '0', '-2', '2.5', '1000'])
    assert.throws(() => backgroundSettings({ BACKGROUND_BATCH: value }), /BACKGROUND_BATCH/, value);
});
