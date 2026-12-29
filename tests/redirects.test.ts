import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiProvider } from '../server/gemini.js';
import { validateResult } from '../server/evidence.js';
import { isGoogleRedirect, resolveGoogleRedirects, type Fetch } from '../server/redirects.js';
import { identity, validResult, source } from './helpers.js';

const REDIRECT = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/ficticio';
const redirectTo = (location: string, status = 302): Fetch => async () => new Response(null, { status, headers: { location } });
function provider(fetchRedirect: Fetch, cited = source.url) {
  const content = validResult().content;
  content.sources = [{ ...source, url: cited }];
  for (const finding of content.findings) finding.sourceUrls = [cited];
  const response = { text: JSON.stringify(content), candidates: [{ finishReason: 'STOP', groundingMetadata: {
    groundingChunks: [{ web: { title: 'example.org', uri: REDIRECT } }],
    groundingSupports: [{ segment: { text: 'hecho' }, groundingChunkIndices: [0] }],
  } }] };
  return new GeminiProvider({ apiKey: 'ficticia', client: { models: { generateContent: async () => response } } as never, fetchRedirect });
}
const request = { identity, section: 'profile' as const, since: null };

test('enlaces intermedios de Google: guarda la dirección real y acepta el hallazgo', async () => {
  for (const cited of [source.url, REDIRECT]) {
    const result = validateResult(await provider(redirectTo(source.url), cited).research(request));
    assert.deepEqual(result.content.findings[0].sourceUrls, [source.url]);
    assert.deepEqual(result.content.sources.map(s => s.url), [source.url]);
    assert.deepEqual(result.grounding.supports[0].sourceUrls, [source.url]);
  }
});
test('enlaces intermedios: si el destino es otro o no se puede averiguar, rechaza el hallazgo', async () => {
  const failing: Fetch = async () => { throw new Error('sin red'); };
  for (const fetchRedirect of [redirectTo('https://example.org/otro-documento'), failing]) {
    const result = await provider(fetchRedirect).research(request);
    assert.throws(() => validateResult(result), { code: 'EVIDENCE_GROUNDING' });
  }
});
test('enlaces intermedios: solo consulta a Google, una vez por enlace y sin seguir el destino', async () => {
  const seen: [string, RequestInit][] = [];
  const spy: Fetch = async (url, init) => { seen.push([url, init]); return new Response(null, { status: 302, headers: { location: source.url } }); };
  await resolveGoogleRedirects([REDIRECT, REDIRECT, source.url, 'http://127.0.0.1/grounding-api-redirect/x'], spy);
  assert.equal(seen.length, 1); assert.equal(seen[0][0], REDIRECT); assert.equal(seen[0][1].redirect, 'manual');
  assert.equal(isGoogleRedirect('https://vertexaisearch.cloud.google.com.example.org/grounding-api-redirect/x'), false);
  assert.equal((await resolveGoogleRedirects([REDIRECT], redirectTo('javascript:alert(1)'))).size, 0);
  assert.equal((await resolveGoogleRedirects([REDIRECT], redirectTo(source.url, 200))).size, 0);
});
