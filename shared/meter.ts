import { PROMPT_VERSION, normalize, type CaseMatter, type CaseStage, type PersonView, type SectionId } from './contracts.js';

/**
 * Medidor de transparencia: cuenta fija, igual para todos, sobre antecedentes con fuente.
 * La IA extrae y clasifica los datos; nunca propone el puntaje. Es una regla propia de esta aplicación:
 * no existe una medición oficial de personas. Su orden sigue la presunción de inocencia y, como la ley de
 * ficha limpia de Mendoza, da peso decisivo a una condena aunque no esté firme.
 */
export const MATTERS: Record<CaseMatter, string> = {
  corruption: 'Fraude y corrupción', criminal: 'Otras causas penales', performance: 'Desempeño en el cargo',
};
export const STAGES: Record<CaseStage, string> = {
  reported: 'Denuncia', investigated: 'Investigación en curso', charged: 'Acusación formal', sanctioned: 'Condena o sanción no firme',
  final: 'Condena o sanción firme', closed: 'Cerrada sin condena',
};
export const POINTS: Record<CaseMatter, Record<CaseStage, number>> = {
  corruption: { reported: 5, investigated: 15, charged: 30, sanctioned: 60, final: 80, closed: 0 },
  criminal: { reported: 5, investigated: 15, charged: 30, sanctioned: 60, final: 80, closed: 0 },
  performance: { reported: 2, investigated: 5, charged: 15, sanctioned: 25, final: 40, closed: 0 },
};
/** Denunciar es gratis: muchas denuncias sin avance no pueden pesar como una investigación. */
export const MAX_REPORTED = 10;
/** Diferencias menores no alcanzan para afirmar que una persona tiene menos antecedentes. */
export const TIE_MARGIN = 5;
export const METER_SECTIONS: SectionId[] = ['legal', 'transparency'];

export interface MeterCase { name: string; matter: CaseMatter; stage: CaseStage; date: string | null; text: string; sourceUrls: string[]; points: number }
export type Meter =
  | { kind: 'pending'; sections: SectionId[] }
  | { kind: 'insufficient'; updatedAt: string }
  | { kind: 'measured'; score: number; cases: MeterCase[]; totals: Record<CaseMatter, number>; updatedAt: string; stale: boolean;
    /** Antecedentes informados sin respaldo coherente: no restan, pero se avisan. */ ignored: number };

const SEVERITY: CaseStage[] = ['reported', 'investigated', 'charged', 'sanctioned', 'final', 'closed'];
/** La etapa tiene que coincidir con el tipo de evidencia: una alegación no puede contarse como condena. */
const COHERENT: Record<CaseStage, readonly string[]> = {
  reported: ['allegation'], investigated: ['investigation'], charged: ['investigation'],
  sanctioned: ['judgment', 'public_record'], final: ['judgment', 'public_record'], closed: ['judgment', 'public_record', 'investigation'],
};

export function measure(person: Pick<PersonView, 'sections' | 'freshness'>): Meter {
  const latest = METER_SECTIONS.map(section => ({ section, snapshot: person.sections[section]?.at(-1) }));
  const pending = latest.filter(({ snapshot }) => !snapshot || snapshot.promptVersion !== PROMPT_VERSION).map(({ section }) => section);
  if (pending.length) return { kind: 'pending', sections: pending };
  const updatedAt = latest.map(({ snapshot }) => snapshot!.updatedAt).sort()[0];
  const cases = new Map<string, MeterCase>();
  let ignored = 0;
  for (const { snapshot } of latest) for (const { record, status, text, eventDate, sourceUrls } of snapshot!.content.findings) {
    if (!record) continue;
    if (!sourceUrls.length || !COHERENT[record.stage].includes(status)) { ignored++; continue; }
    const key = normalize(record.caseName).replace(/[^a-z0-9]+/g, ' ').trim(), previous = cases.get(key);
    const current: MeterCase = { name: record.caseName, matter: record.matter, stage: record.stage, date: eventDate, text, sourceUrls, points: 0 };
    // Una causa cuenta una sola vez, por su etapa más reciente. Sin fechas comparables vale el cierre y, si no, la etapa más avanzada.
    const newer = !previous || (eventDate && previous.date && eventDate !== previous.date
      ? eventDate > previous.date : SEVERITY.indexOf(record.stage) > SEVERITY.indexOf(previous.stage));
    if (newer) cases.set(key, current);
  }
  // Sin antecedentes y con poca información no hay nada que medir: no es lo mismo que no tenerlos.
  if (!cases.size && (ignored || latest.some(({ section, snapshot }) => section === 'legal' && snapshot!.content.evidence === 'insufficient'))) return { kind: 'insufficient', updatedAt };
  const totals: Record<CaseMatter, number> = { corruption: 0, criminal: 0, performance: 0 };
  let reported = 0;
  const list = [...cases.values()].sort((a, b) => POINTS[b.matter][b.stage] - POINTS[a.matter][a.stage] || a.name.localeCompare(b.name));
  for (const item of list) {
    item.points = POINTS[item.matter][item.stage];
    if (item.stage === 'reported') { item.points = Math.min(item.points, MAX_REPORTED - reported); reported += item.points; }
    totals[item.matter] += item.points;
  }
  return { kind: 'measured', score: Math.max(0, 100 - totals.corruption - totals.criminal - totals.performance), cases: list, totals, ignored, updatedAt,
    stale: METER_SECTIONS.some(section => person.freshness[section] !== 'fresh') };
}

export interface Verdict { kind: 'incomplete' | 'tie' | 'difference'; text: string; criteria: { label: string; text: string }[] }
const names = (list: string[]) => list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' y ' + list.at(-1);

/** Veredicto por reglas: la misma vara, criterio por criterio. No evalúa ideas, gestión ni a quién votar. */
export function compare(people: { name: string; meter: Meter }[]): Verdict {
  const missing = people.filter(p => p.meter.kind !== 'measured');
  if (missing.length) return { kind: 'incomplete', criteria: [],
    text: 'Todavía no se puede comparar: ' + (missing.length === 1 ? 'falta información suficiente de ' : 'faltan datos suficientes de ') + names(missing.map(p => p.name)) + '.' };
  const measured = people.map(p => ({ name: p.name, meter: p.meter as Extract<Meter, { kind: 'measured' }> }));
  const criteria = (Object.keys(MATTERS) as CaseMatter[]).map(matter => {
    const lowest = Math.min(...measured.map(p => p.meter.totals[matter])), best = measured.filter(p => p.meter.totals[matter] === lowest);
    const text = best.length === measured.length ? (lowest ? 'Los mismos puntos en contra.' : 'No se encontraron antecedentes que resten puntos.')
      : names(best.map(p => p.name)) + (best.length > 1 ? ' tienen' : ' tiene') + ' menos puntos en contra.';
    return { label: MATTERS[matter], text };
  });
  const highest = Math.max(...measured.map(p => p.meter.score));
  const top = measured.filter(p => highest - p.meter.score < TIE_MARGIN), rest = measured.filter(p => !top.includes(p));
  if (!rest.length) return { kind: 'tie', criteria, text: 'Con las fuentes encontradas, no hay una diferencia relevante de antecedentes entre ' + names(measured.map(p => p.name)) + '.' };
  return { kind: 'difference', criteria, text: 'Con las fuentes encontradas, ' + names(top.map(p => p.name)) + (top.length > 1 ? ' registran' : ' registra') + ' menos antecedentes que ' + names(rest.map(p => p.name)) + '.' };
}
