import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { FileStore, identityId } from '../server/store.js';
import { ResearchService, TTL_MS } from '../server/research.js';
import { validateResult, deduplicateSources } from '../server/evidence.js';
import { GeminiProvider, groundingFrom } from '../server/gemini.js';
import { SelectionGuard } from '../src/selection.js';
import { identitySchema, contentSchema } from '../shared/contracts.js';
import { FakeProvider, identity, otherIdentity, validResult, source } from './helpers.js';

async function setup() {
  await mkdir('.test-data', { recursive: true });
  const directory = await mkdtemp(path.resolve('.test-data/file-'));
  const store = await FileStore.open(directory), provider = new FakeProvider();
  let now = Date.parse('2026-11-01T12:00:00Z');
  return { store, provider, service: new ResearchService(store, provider, () => now), directory, advance: (ms: number) => { now += ms; } };
}
test('persiste tras reinicio, reutiliza consultas vigentes y expira solo una sección de una persona', async t => {
  const s = await setup(); t.after(async () => { await s.service.idle(); await s.store.close(); });
  const a = await s.service.create(identity), b = await s.service.create(otherIdentity);
  await s.service.research(a.id, ['profile', 'legal']);
  await s.service.research(b.id, ['profile', 'legal']);
  assert.equal(s.provider.calls.length, 4);
  await s.service.research(a.id, ['profile', 'legal']);
  assert.equal(s.provider.calls.length, 4);
  s.advance(TTL_MS.legal + 1);
  const result = await s.service.research(a.id, ['profile', 'legal']);
  assert.deepEqual(result.updated, ['legal']); assert.deepEqual(result.reused, ['profile']);
  assert.equal(s.provider.calls.length, 5);
  assert.equal(s.provider.calls.at(-1)?.since, '2026-11-01T12:00:00.000Z');
  assert.equal(s.provider.calls.at(-1)?.section, 'legal');
  assert.equal((await s.service.view(b.id)).sections.legal?.length, 1);
  assert.equal((await s.service.view(a.id)).sections.legal?.length, 2);
  await s.store.close();
  const reopened = await FileStore.open(s.directory);
  try {
    const provider = new FakeProvider(), service = new ResearchService(reopened, provider, () => Date.parse('2026-11-02T12:00:00Z') + 2);
    const cached = await service.research(a.id, ['profile', 'legal']);
    assert.equal(provider.calls.length, 0);
    assert.equal(cached.person.sections.legal?.length, 2);
    assert.deepEqual(cached.person.sections.legal?.at(-1)?.grounding.supports[0].sourceUrls, [source.url]);
  } finally { await reopened.close(); }
});
test('deduplica consultas idénticas concurrentes y refrescos forzados entre servicios', async t => {
  const s = await setup(); t.after(() => s.store.close()); s.provider.delay = 30;
  const a = await s.service.create(identity), second = new ResearchService(s.store, s.provider, () => Date.parse('2026-11-01T12:00:00Z'));
  await Promise.all(Array.from({ length: 8 }, () => s.service.research(a.id, ['profile'])));
  assert.equal(s.provider.calls.length, 1);
  await Promise.all([s.service.research(a.id, ['profile'], true), second.research(a.id, ['profile'], true)]);
  assert.equal(s.provider.calls.length, 2);
});
test('un error o una salida inválida conserva el último informe válido y el historial', async t => {
  const s = await setup(); t.after(() => s.store.close());
  const a = await s.service.create(identity); await s.service.research(a.id, ['legal']);
  const before = (await s.service.view(a.id)).sections.legal?.at(-1);
  s.provider.fail = true;
  const failed = await s.service.research(a.id, ['legal'], true);
  assert.equal(failed.errors.length, 1); assert.deepEqual(failed.person.sections.legal?.at(-1), before);
  assert(failed.person.lastErrors.legal);
  s.provider.fail = false; s.provider.result = () => ({ ...validResult(), content: { ...validResult().content, identityConfirmed: false } });
  const invalid = await s.service.research(a.id, ['legal'], true);
  assert.equal(invalid.errors.length, 1); assert.equal(invalid.person.sections.legal?.length, 1);
});
test('preguntas privadas, caché por sesión, fallos y reinicio de sesión', async t => {
  const s = await setup(); t.after(() => s.store.close());
  const sessionA = await s.store.session(), sessionB = await s.store.session();
  assert(sessionA.token); assert.equal((await s.store.session(sessionA.token)).owner, sessionA.owner);
  const a = await s.service.create(identity, sessionA.owner);
  await s.service.create(identity, sessionB.owner);
  const first = await s.service.ask(a.id, '¿Qué documento existe?', false, sessionA.owner);
  await s.service.ask(a.id, '  ¿QUÉ documento existe?  ', false, sessionA.owner);
  assert.equal(s.provider.calls.length, 1);
  assert.equal(Object.keys((await s.service.view(a.id, sessionB.owner)).questions).length, 0);
  await assert.rejects(s.service.view(a.id, 'otra-sesion'));
  s.provider.fail = true;
  await assert.rejects(s.service.ask(a.id, '¿Qué documento existe?', true, sessionA.owner));
  const latest = (await s.service.view(a.id, sessionA.owner)).questions[first.questionKey];
  assert.equal(latest.versions.length, 1); assert(latest.lastError);
});
test('identidades estables sin fusionar homónimos ni aceptar entradas incompletas', () => {
  assert.equal(identityId(identity), identityId({ ...identity, fullName: ' LUCIA  EJEMPLO ' }));
  assert.notEqual(identityId(identity), identityId(otherIdentity));
  assert.equal(identitySchema.safeParse({ fullName: 'Lucía Ejemplo' }).success, false);
});
test('salidas estructuradas: sin puntajes arbitrarios, referencias válidas y evidencia insuficiente', () => {
  assert.equal(contentSchema.safeParse({ ...validResult().content, score: 90 }).success, false);
  const bad = validResult(); bad.content.findings[0].sourceUrls = ['https://example.org/inexistente'];
  assert.throws(() => validateResult(bad));
  const ungrounded = validResult(); ungrounded.grounding.sources = [];
  assert.throws(() => validateResult(ungrounded));
  const unsafe = validResult(); unsafe.content.sources[0].url = 'javascript:alert(1)';
  assert.throws(() => validateResult(unsafe));
  const insufficient = validResult();
  insufficient.content = { ...insufficient.content, evidence: 'insufficient', findings: [], sources: [] };
  insufficient.grounding.sources = [];
  assert.equal(validateResult(insufficient).content.evidence, 'insufficient');
  const duplicates = deduplicateSources([source, { ...source, url: source.url + '?utm_source=test#fragment' }]);
  assert.equal(duplicates.length, 1);
});
test('conserva metadatos de grounding, consultas, referencias y sugerencias', () => {
  const grounding = groundingFrom({ candidates: [{ groundingMetadata: {
    groundingChunks: [{ web: { title: 'Documento', uri: source.url } }],
    webSearchQueries: ['consulta'],
    groundingSupports: [{ segment: { text: 'hecho', startIndex: 0, endIndex: 5 }, groundingChunkIndices: [0] }],
    searchEntryPoint: { renderedContent: '<p>Sugerencia</p>' },
  } }] } as any);
  assert.deepEqual(grounding.supports[0].sourceUrls, [source.url]);
  assert.deepEqual(grounding.queries, ['consulta']); assert(grounding.searchSuggestionsHtml);
});
test('una respuesta antigua o de otra identidad no cambia el perfil visible', () => {
  const guard = new SelectionGuard();
  guard.select('persona-a'); const old = guard.issue('research');
  guard.select('persona-b'); const current = guard.issue('research');
  assert.equal(guard.accept(old, { id: 'persona-a', version: 100 }), false);
  assert.equal(guard.accept(current, { id: 'persona-a', version: 1 }), false);
  assert.equal(guard.accept(current, { id: 'persona-b', version: 3 }), true);
  const lateRead = guard.issue('load');
  assert.equal(guard.accept(lateRead, { id: 'persona-b', version: 2 }), false);
  guard.select('persona-a'); assert.equal(guard.current(old), false);
});
test('sin clave no se llama al proveedor externo', async () => {
  await assert.rejects(new GeminiProvider().research({ identity, section: 'profile', since: null }), { code: 'MISSING_KEY' });
});
test('no permite dos escritores del almacén de desarrollo', async t => {
  const s = await setup(); t.after(() => s.store.close());
  await assert.rejects(FileStore.open(s.directory), /otro servidor/);
});

test('cambiar modelo o versión de prompt invalida solo lo solicitado', async t => {
  const s = await setup(); t.after(() => s.store.close());
  const p = await s.service.create(identity);
  await s.service.research(p.id, ['profile', 'legal']);
  s.provider.model = 'fake-test-v2';
  s.provider.result = () => ({ ...validResult(), model: 'fake-test-v2' });
  assert.equal((await s.service.view(p.id)).freshness.profile, 'stale');
  await s.service.research(p.id, ['profile']);
  assert.equal(s.provider.calls.length, 3);
  assert.equal((await s.service.view(p.id)).sections.legal?.length, 1);
  assert.equal((await s.service.view(p.id)).freshness.legal, 'stale');
  await s.store.update(p.id, person => { person.sections.profile!.at(-1)!.promptVersion = 'anterior'; });
  assert.equal((await s.service.view(p.id)).freshness.profile, 'stale');
  await s.service.research(p.id, ['profile']);
  assert.equal(s.provider.calls.length, 4);
});

test('los errores de Gemini exponen solo categorías sanitizadas, sin credenciales', async () => {
  const { sanitizeGeminiError } = await import('../server/gemini.js');
  const { publicError } = await import('../server/research.js');
  for (const [status, code] of [[401, 'GEMINI_AUTH'], [403, 'GEMINI_ACCESS'], [404, 'GEMINI_MODEL'], [429, 'GEMINI_QUOTA'], [400, 'GEMINI_REQUEST']] as const) {
    const error = sanitizeGeminiError({ status, message: 'Detalle con credencial ficticia NEVER-PRINT-THIS' });
    assert.equal(error.code, code);
    assert.equal(error.message.includes('NEVER-PRINT-THIS'), false);
    assert.equal(publicError(error).includes('NEVER-PRINT-THIS'), false);
  }
});
test('almacén de archivos: versiones acotadas, páginas, borrado por dueño y retención', async t => {
  const s = await setup(); t.after(() => s.store.close());
  const a = await s.service.create(identity, 'dueño-a'); await s.service.create(identity, 'dueño-b');
  for (let i = 0; i < 12; i++) { s.advance(1000); await s.service.research(a.id, ['legal'], true, 'dueño-a'); }
  const view = await s.service.view(a.id, 'dueño-a');
  assert.equal(view.sections.legal?.length, 10); assert.equal(view.historyTotals?.legal, 12);
  const older = await s.service.versions(a.id, 'legal', 'dueño-a', view.sections.legal![0].revision, 10);
  assert.equal(older.versions.length, 2); assert.equal(older.hasMore, false);
  assert.equal((await s.service.versions(a.id, 'legal', 'dueño-a', undefined, 4)).hasMore, true);
  await s.service.ask(a.id, 'Pregunta privada', false, 'dueño-a');
  assert.deepEqual(await s.service.forget(a.id, 'dueño-a'), { savedPeople: 1, questions: 1 });
  await assert.rejects(s.service.view(a.id, 'dueño-a'), /no encontrada/);
  assert.equal((await s.service.view(a.id, 'dueño-b')).sections.legal?.length, 10, 'la caché pública queda para otros');
  const expired = await s.store.session();
  await s.service.create(otherIdentity, expired.owner);
  assert.deepEqual(await s.service.purge(), { sessions: 0, savedPeople: 0, questions: 0, jobs: 0 });
  s.advance(91 * 86400000 + 1);
  // El almacén de archivos usa el reloj real para vencer sesiones: se compara con el reloj del servicio.
  const purged = await s.store.purgeExpired(new Date(Date.now() + 91 * 86400000).toISOString());
  assert.equal(purged.sessions, 1); assert.equal(purged.savedPeople, 1);
  assert.equal((await s.service.list(expired.owner)).length, 0);
});
