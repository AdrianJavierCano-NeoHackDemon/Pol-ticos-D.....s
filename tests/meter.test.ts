import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROMPT_VERSION, SECTION_IDS, contentSchema, type CaseMatter, type CaseStage, type Content, type PersonView, type Snapshot } from '../shared/contracts.js';
import { compare, measure, MAX_REPORTED, POINTS, type Meter } from '../shared/meter.js';

type Finding = Content['findings'][number];
const statusFor: Record<CaseStage, Finding['status']> = { reported: 'allegation', investigated: 'investigation', charged: 'investigation', sanctioned: 'judgment', final: 'judgment', closed: 'judgment' };
const entry = (caseName: string, stage: CaseStage, options: { matter?: CaseMatter; date?: string | null; status?: Finding['status']; urls?: string[] } = {}): Finding => ({
  text: 'Hallazgo ficticio.', status: options.status ?? statusFor[stage], sourceUrls: options.urls ?? ['https://example.org/' + stage], eventDate: options.date ?? null,
  record: { caseName, matter: options.matter ?? 'corruption', stage }, poll: null,
});
const plain: Finding = { text: 'Las fuentes no registran causas.', status: 'public_record', sourceUrls: ['https://example.org/x'], eventDate: null, record: null, poll: null };
function person(legal: Finding[] | null, transparency: Finding[] | null = [plain], evidence: Content['evidence'] = 'partial', promptVersion = PROMPT_VERSION) {
  const snapshot = (findings: Finding[], level: Content['evidence']) => ({ promptVersion, updatedAt: '2026-12-01T00:00:00Z', content: { evidence: level, findings } }) as unknown as Snapshot;
  return { sections: { ...(legal && { legal: [snapshot(legal, evidence)] }), ...(transparency && { transparency: [snapshot(transparency, 'partial')] }) },
    freshness: Object.fromEntries(SECTION_IDS.map(s => [s, 'fresh'])) as PersonView['freshness'] };
}
const score = (...findings: Finding[]) => { const m = measure(person(findings)); assert.equal(m.kind, 'measured'); return (m as Extract<Meter, { kind: 'measured' }>).score; };

test('medidor: sin datos no hay puntaje y nunca aparece como limpio', () => {
  assert.deepEqual(measure(person(null)), { kind: 'pending', sections: ['legal'] });
  assert.deepEqual(measure(person(null, null)), { kind: 'pending', sections: ['legal', 'transparency'] });
  assert.equal(measure(person([], [plain], 'insufficient')).kind, 'insufficient');
  assert.equal(measure(person([plain], [plain], 'partial', 'evidence-v1')).kind, 'pending', 'los informes viejos no tenían antecedentes clasificados');
  assert.equal(score(plain), 100);
});
test('medidor: cada etapa pesa más que la anterior y una causa cerrada no resta', () => {
  for (const matter of ['corruption', 'criminal', 'performance'] as const) {
    const values = (['reported', 'investigated', 'charged', 'sanctioned', 'final'] as const).map(s => POINTS[matter][s]);
    assert.deepEqual(values, [...values].sort((a, b) => a - b)); assert.equal(new Set(values).size, 5); assert.equal(POINTS[matter].closed, 0);
  }
  assert.equal(score(entry('Causa A', 'closed')), 100);
  assert.equal(score(entry('Causa A', 'final')), 20);
  assert.equal(score(entry('Causa A', 'final'), entry('Causa B', 'final')), 0, 'no baja de cero');
});
test('medidor: muchas denuncias sin avance pesan menos que una investigación', () => {
  const many = Array.from({ length: 20 }, (_, i) => entry('Denuncia ' + i, 'reported'));
  assert.equal(score(...many), 100 - MAX_REPORTED); assert(score(...many) > score(entry('Causa', 'investigated')));
});
test('medidor: una causa cuenta una vez, por su última etapa', () => {
  assert.equal(score(entry('Causa Ñandú', 'charged', { date: '2020-01-01' }), entry('CAUSA  ñandu.', 'closed', { date: '2024-01-01' })), 100, 'imputado y después absuelto');
  assert.equal(score(entry('Causa', 'closed', { date: '2020-01-01' }), entry('Causa', 'charged', { date: '2024-01-01' })), 70, 'causa reabierta');
  assert.equal(score(entry('Causa', 'final'), entry('Causa', 'closed', { date: '2024-01-01' })), 100, 'sin fechas comparables vale el cierre');
  assert.equal(score(entry('Causa', 'investigated'), entry('Causa', 'sanctioned')), 40);
  const both = measure(person([entry('Causa', 'investigated')], [entry('Causa', 'investigated')])); assert.equal(both.kind === 'measured' && both.score, 85, 'no se duplica entre secciones');
});
test('medidor: una alegación no se cuenta como condena, pero se avisa', () => {
  const result = measure(person([entry('Causa', 'final', { status: 'allegation' }), entry('Otra', 'investigated', { urls: [] }), entry('Tercera', 'reported', { status: 'unverified' }), entry('Cuarta', 'investigated')]));
  assert(result.kind === 'measured'); assert.equal(result.score, 85); assert.equal(result.ignored, 3);
  assert.equal(measure(person([entry('Causa', 'final', { status: 'allegation' })])).kind, 'insufficient', 'con todo dudoso no muestra 100');
});
test('veredicto: exige datos de todos, admite empate y no depende del orden', () => {
  const a = { name: 'Ana', meter: measure(person([plain])) }, b = { name: 'Beto', meter: measure(person([entry('Causa', 'charged')])) }, c = { name: 'Caro', meter: measure(person([entry('Denuncia', 'reported', { matter: 'performance' })])) };
  const unknown = { name: 'Dora', meter: measure(person(null)) };
  assert.equal(compare([a, unknown]).kind, 'incomplete'); assert.match(compare([a, unknown]).text, /Dora/); assert.doesNotMatch(compare([a, unknown]).text, /Ana/);
  assert.equal(compare([a, c]).kind, 'tie', 'dos puntos no son una diferencia');
  assert.equal(compare([a, b]).text, compare([b, a]).text); assert.match(compare([a, b]).text, /Ana registra menos antecedentes que Beto/);
  const three = compare([a, b, c]); assert.match(three.text, /Ana y Caro registran menos antecedentes que Beto/); assert.equal(three.criteria.length, 3);
});
test('contrato: el antecedente es opcional al leer y no admite puntajes propuestos por la IA', () => {
  const base = { identityConfirmed: true, summary: 'x', evidence: 'partial', limitations: ['x'], sources: [] };
  const { record: _, poll: __, ...old } = plain;
  assert.equal(contentSchema.parse({ ...base, findings: [old] }).findings[0].record, null);
  assert.throws(() => contentSchema.parse({ ...base, findings: [{ ...plain, record: { caseName: 'Causa', matter: 'corruption', stage: 'final', points: 5 } }] }));
  assert.throws(() => contentSchema.parse({ ...base, score: 90, findings: [plain] }));
});
