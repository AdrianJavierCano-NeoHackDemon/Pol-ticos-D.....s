import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROMPT_VERSION, SECTION_IDS, type Content, type PersonView, type Snapshot } from '../shared/contracts.js';
import { compare, measure } from '../shared/meter.js';
import { GeminiProvider } from '../server/gemini.js';

const PARTIES = ['Partido Ficticio Rojo', 'Partido Ficticio Azul', 'Frente Ficticio Verde', 'sin partido'];
type Stage = 'reported' | 'charged' | 'final' | 'closed';
const status = { reported: 'allegation', charged: 'investigation', final: 'judgment', closed: 'judgment' } as const;
function person(fullName: string, party: string, stages: Stage[]): PersonView {
  const findings: Content['findings'] = stages.map((stage, i) => ({ text: `Causa contra dirigente de ${party}.`, status: status[stage], sourceUrls: ['https://example.org/' + i], eventDate: null, record: { caseName: 'Expediente ' + i, matter: 'corruption', stage }, poll: null }));
  const snapshot = { promptVersion: PROMPT_VERSION, updatedAt: '2026-12-01T00:00:00Z', content: { evidence: 'partial', summary: party, findings } } as unknown as Snapshot;
  return { id: fullName, version: 1, createdAt: '', questions: {}, questionFreshness: {}, lastErrors: {}, identity: { fullName, jurisdiction: 'Mendoza', discriminator: 'Candidatura, ' + party },
    sections: { legal: [snapshot], transparency: [snapshot] }, freshness: Object.fromEntries(SECTION_IDS.map(s => [s, 'fresh'])) as PersonView['freshness'] };
}
const score = (p: PersonView) => { const m = measure(p); assert(m.kind === 'measured'); return m.score; };

test('imparcialidad: con los mismos antecedentes, cambiar el partido o el nombre no cambia el puntaje', () => {
  for (const stages of [['reported'], ['charged'], ['final'], ['closed'], ['reported', 'charged', 'closed']] as Stage[][])
    assert.equal(new Set(PARTIES.map((party, i) => score(person('Persona ' + i, party, stages)))).size, 1, stages.join());
});
test('imparcialidad: intercambiar los partidos no cambia el veredicto', () => {
  const verdict = (a: string, b: string) => compare([person('Ana', a, ['reported']), person('Beto', b, ['charged'])].map(p => ({ name: p.identity.fullName, meter: measure(p) })));
  const expected = verdict(PARTIES[0], PARTIES[1]); assert.match(expected.text, /Ana registra menos antecedentes que Beto/);
  for (const a of PARTIES) for (const b of PARTIES) assert.deepEqual(verdict(a, b), expected);
});
test('imparcialidad: la IA recibe las mismas instrucciones para cualquier partido', async () => {
  const sent: { config: unknown }[] = [];
  const client = { models: { generateContent: async (r: { config: unknown }) => { sent.push(r); throw new Error('fin de la prueba'); } } } as never;
  const provider = new GeminiProvider({ apiKey: 'ficticia', client });
  for (const party of PARTIES) await assert.rejects(provider.research({ identity: person('Ana', party, []).identity, section: 'legal' } as never));
  assert.equal(sent.length, PARTIES.length);
  for (const r of sent) assert.deepEqual(r.config, sent[0].config);
  assert.match(JSON.stringify(sent[0].config), /Sé imparcial/);
});
