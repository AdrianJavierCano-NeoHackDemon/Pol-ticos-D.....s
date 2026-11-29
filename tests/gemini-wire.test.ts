import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GoogleGenAI } from '@google/genai';
import { createServer, type Server } from 'node:http';
import { GeminiProvider } from '../server/gemini.js';
import { validateResult } from '../server/evidence.js';
import { diagnosticFrom, ResearchError } from '../server/errors.js';
import { publicError, ResearchService } from '../server/research.js';
import { FileStore } from '../server/store.js';
import { identity, validResult, source } from './helpers.js';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';

const SENTINEL = 'SYNTHETIC-CREDENTIAL-NEVER-PERSIST';
const content = () => validResult().content;
const response = (text = JSON.stringify(content()), finishReason = 'STOP') => ({
  candidates: [{ finishReason, content: { role: 'model', parts: [{ text }] },
    groundingMetadata: { groundingChunks: [{ web: { title: source.title, uri: source.url } }],
      webSearchQueries: ['consulta sintética'], groundingSupports: [
        { segment: { text: content().findings[0].text }, groundingChunkIndices: [0] },
      ] },
  }],
});
async function wire(body: unknown, status = 200, legacyRetryOptions = false) {
  let requests = 0, observed: any;
  const server = createServer(async (req, res) => {
    requests++;
    let text = ''; for await (const part of req) text += String(part);
    observed = JSON.parse(text);
    res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body));
  }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const client = new GoogleGenAI({ apiKey: SENTINEL, httpOptions: { baseUrl, timeout: 1500, ...(legacyRetryOptions ? { retryOptions: { attempts: 1 } } : {}) } });
  const provider = new GeminiProvider({ apiKey: SENTINEL, client, maxCallsPerHour: 10 });
  return { provider, requests: () => requests, observed: () => observed,
    close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}
test('SDK real contra HTTP local: solicitud completa, respuesta estructurada y grounding', async t => {
  const fixture = await wire(response()); t.after(fixture.close);
  const result = await fixture.provider.research({ identity, section: 'profile', since: null });
  assert.equal(fixture.requests(), 1);
  const payload = fixture.observed();
  assert.equal(payload.generationConfig.responseMimeType, 'application/json');
  assert(payload.generationConfig.responseJsonSchema);
  assert(payload.tools[0].googleSearch);
  assert(payload.systemInstruction);
  assert.deepEqual(validateResult(result).content.findings[0].sourceUrls, [source.url]);
  assert.deepEqual(result.grounding.supports[0].sourceUrls, [source.url]);
});
test('SDK real: distingue autenticación, permisos, modelo, cuota, solicitud y fallo 5xx sin retry', async t => {
  for (const [status, category] of [[400, 'GEMINI_REQUEST'], [401, 'GEMINI_AUTH'], [403, 'GEMINI_ACCESS'], [404, 'GEMINI_MODEL'], [429, 'GEMINI_QUOTA'], [500, 'GEMINI_SERVER'], [503, 'GEMINI_SERVER']] as const) {
    const fixture = await wire({ error: { code: status, status: 'SYNTHETIC', message: 'Mensaje con ' + SENTINEL } }, status);
    try {
      await assert.rejects(fixture.provider.research({ identity, section: 'profile', since: null }), error => {
        const diagnostic = diagnosticFrom(error);
        assert.equal(diagnostic?.category, category); assert.equal(diagnostic?.stage, 'request');
        assert.equal(diagnostic?.status, status);
        assert.equal(JSON.stringify(error).includes(SENTINEL), false);
        assert.equal(publicError(error).includes(SENTINEL), false);
        return true;
      });
      assert.equal(fixture.requests(), 1, 'no reintenta errores del proveedor');
    } finally { await fixture.close(); }
  }
});
test('SDK real: separa bloqueo, truncamiento, respuesta vacía, JSON inválido y esquema inválido', async () => {
  const cases = [
    { body: { candidates: [] }, code: 'GEMINI_RESPONSE_INCOMPLETE', stage: 'response' },
    { body: response('{}', 'SAFETY'), code: 'GEMINI_RESPONSE_INCOMPLETE', stage: 'response' },
    { body: response('{}', 'MAX_TOKENS'), code: 'GEMINI_RESPONSE_INCOMPLETE', stage: 'response' },
    { body: response(''), code: 'GEMINI_RESPONSE_EMPTY', stage: 'response' },
    { body: response('No es JSON: ' + SENTINEL), code: 'GEMINI_OUTPUT_JSON', stage: 'json' },
    { body: response(JSON.stringify({ ...content(), summary: 3 })), code: 'GEMINI_OUTPUT_SCHEMA', stage: 'schema' },
  ];
  for (const example of cases) {
    const fixture = await wire(example.body);
    try {
      await assert.rejects(fixture.provider.research({ identity, section: 'profile', since: null }), error => {
        assert.equal(diagnosticFrom(error)?.category, example.code);
        assert.equal(diagnosticFrom(error)?.stage, example.stage);
        assert.equal(JSON.stringify(error).includes(SENTINEL), false); return true;
      });
      assert.equal(fixture.requests(), 1);
    } finally { await fixture.close(); }
  }
});
test('validación interna: distingue identidad, referencia, grounding y evidencia insuficiente', () => {
  const cases: { change: (r: ReturnType<typeof validResult>) => void; code: string; stage: string }[] = [
    { change: r => { r.content.identityConfirmed = false; }, code: 'EVIDENCE_IDENTITY', stage: 'identity' },
    { change: r => { r.content.findings[0].sourceUrls = ['https://example.org/no-existe']; }, code: 'EVIDENCE_REFERENCE', stage: 'validation' },
    { change: r => { r.grounding.sources = []; }, code: 'EVIDENCE_GROUNDING', stage: 'grounding' },
    { change: r => { r.content.findings = []; }, code: 'EVIDENCE_INSUFFICIENT', stage: 'validation' },
  ];
  for (const example of cases) {
    const result = validResult(); example.change(result);
    assert.throws(() => validateResult(result), error => {
      assert.equal(diagnosticFrom(error)?.category, example.code);
      assert.equal(diagnosticFrom(error)?.stage, example.stage); return true;
    });
  }
});
test('diagnóstico seguro persiste tras reinicio sin borrar el último informe ni guardar secretos', async t => {
  await mkdir('.test-data', { recursive: true });
  const directory = await mkdtemp(path.resolve('.test-data/diagnostic-'));
  const store = await FileStore.open(directory); t.after(() => store.close());
  const successful = await wire(response()); t.after(successful.close);
  const good = new ResearchService(store, successful.provider);
  const person = await good.create(identity); await good.research(person.id, ['profile']);
  const previous = (await good.view(person.id)).sections.profile?.at(-1);
  const failed = await wire({ error: { code: 503, message: SENTINEL } }, 503); t.after(failed.close);
  const service = new ResearchService(store, failed.provider);
  const result = await service.research(person.id, ['profile'], true);
  assert.equal(result.errors.length, 1);
  assert.equal(result.person.lastErrors.profile?.diagnostic?.status, 503);
  assert.equal(result.person.lastErrors.profile?.diagnostic?.category, 'GEMINI_SERVER');
  assert.deepEqual(result.person.sections.profile?.at(-1), previous);
  assert.equal((await readFile(path.join(directory, 'reports.json'), 'utf8')).includes(SENTINEL), false);
  await store.close();
  const reopened = await FileStore.open(directory);
  try {
    assert.equal((await reopened.get(person.id))?.lastErrors.profile?.diagnostic?.status, 503);
  } finally { await reopened.close(); }
});
test('diagnóstico de red permite solo códigos de transporte conocidos; descarta causas y mensajes', async () => {
  const { sanitizeProviderError } = await import('../server/errors.js');
  const error = sanitizeProviderError({ name: 'TypeError', message: SENTINEL, cause: { code: 'ECONNRESET', message: SENTINEL } });
  assert.equal(diagnosticFrom(error)?.category, 'GEMINI_NETWORK');
  assert.equal(diagnosticFrom(error)?.transport, 'ECONNRESET');
  assert.equal(JSON.stringify(error).includes(SENTINEL), false);
  const forged = { diagnostic: { stage: 'request', category: 'GEMINI_QUOTA', rawMessage: SENTINEL } };
  assert.equal(diagnosticFrom(forged), undefined);
});

test('regresión del SDK instalado: retryOptions.attempts=1 elimina el estado HTTP; omitir esa capa conserva el estado sin repetir', async () => {
  const legacy = await wire({ error: { code: 503, message: SENTINEL } }, 503, true);
  try {
    await assert.rejects(legacy.provider.research({ identity, section: 'profile', since: null }), error => {
      assert.equal(diagnosticFrom(error)?.category, 'GEMINI_UNAVAILABLE');
      assert.equal(diagnosticFrom(error)?.status, undefined);
      assert.equal(JSON.stringify(error).includes(SENTINEL), false);
      return true;
    });
    assert.equal(legacy.requests(), 1);
  } finally { await legacy.close(); }
  const fixed = await wire({ error: { code: 503, message: SENTINEL } }, 503);
  try {
    await assert.rejects(fixed.provider.research({ identity, section: 'profile', since: null }), error => {
      assert.equal(diagnosticFrom(error)?.category, 'GEMINI_SERVER');
      assert.equal(diagnosticFrom(error)?.status, 503); return true;
    });
    assert.equal(fixed.requests(), 1);
  } finally { await fixed.close(); }
});
