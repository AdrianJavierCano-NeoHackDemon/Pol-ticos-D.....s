import { SECTION_LABELS, type CaseMatter, type CaseStage } from '../shared/contracts';
import { MATTERS, MAX_REPORTED, POINTS, STAGES, type Meter } from '../shared/meter';
import { day, plainDate } from './format';

const matters = Object.keys(MATTERS) as CaseMatter[], stages = Object.keys(STAGES) as CaseStage[];
const explain = (meter: Meter) => meter.kind === 'pending' ? 'Falta consultar: ' + meter.sections.map(s => SECTION_LABELS[s]).join(' y ') + '.'
  : meter.kind === 'insufficient' ? 'Las fuentes encontradas no alcanzan para medir. No significa que no tenga antecedentes.'
  : meter.cases.some(c => c.points) ? '' : 'No encontramos antecedentes que resten puntos en las fuentes consultadas. Puede haber datos que no estén publicados.';

export const WithdrawnNote = ({ at }: { at: string }) => <p className="panel withdrawn">Este informe fue retirado el {day(at)} por un reclamo. No se puede consultar ni volver a generar.</p>;
export function MeterGauge({ meter }: { meter: Meter }) {
  if (meter.kind !== 'measured') return <div className="gauge"><p className="gauge-value">Sin medir</p><p className="muted">{explain(meter)}</p></div>;
  return <div className="gauge">
    <p className="gauge-value">{meter.score} <span>de 100</span></p>
    <svg className="gauge-bar" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="4" className="track" /><rect width={meter.score} height="4" className="fill" /></svg>
    {explain(meter) && <p className="muted">{explain(meter)}</p>}
    <p className="muted">Datos al {day(meter.updatedAt)}{meter.stale ? '. Conviene actualizar el informe.' : '.'}</p>
  </div>;
}
export function CaseList({ meter }: { meter: Meter }) {
  if (meter.kind !== 'measured' || !meter.cases.length) return null;
  return <ul className="cases">{meter.cases.map(c => <li key={c.name}>
    <div className="case-head"><strong>{c.name}</strong><span className="case-points">{c.points ? '−' + c.points : 'No resta'}</span></div>
    <p className="muted">{MATTERS[c.matter]} · {STAGES[c.stage]}{c.date ? ' · ' + plainDate(c.date) : ''}</p>
    <p>{c.text}</p>
    <div className="source-links">{c.sourceUrls.map((url, i) => <a href={url} key={url} target="_blank" rel="noopener noreferrer">Fuente {i + 1}</a>)}</div>
  </li>)}</ul>;
}
export function MeterRules() {
  return <>
    <p>Todos empiezan con 100 puntos y cada causa o sanción con fuente resta una cantidad fija. La IA busca y clasifica los datos; la cuenta la hace siempre la misma regla.</p>
    <div className="table-scroll"><table className="rules"><thead><tr><th scope="col">Etapa</th>{matters.map(m => <th scope="col" key={m}>{MATTERS[m]}</th>)}</tr></thead>
      <tbody>{stages.map(s => <tr key={s}><th scope="row">{STAGES[s]}</th>{matters.map(m => <td key={m}>{POINTS[m][s] ? '−' + POINTS[m][s] : '0'}</td>)}</tr>)}</tbody></table></div>
    <p>Cada causa cuenta una sola vez, por su última etapa. Las denuncias sin avance restan como máximo {MAX_REPORTED} puntos entre todas, porque cualquiera puede denunciar. Una absolución o un archivo no resta.</p>
    <p>Es una regla propia de esta aplicación, no una certificación oficial: los índices internacionales de corrupción miden países, no personas. Una condena pesa mucho aunque no esté firme, en línea con la ley de ficha limpia de Mendoza. La IA puede equivocarse al clasificar: revisá la fuente.</p>
  </>;
}
export function MeterPanel({ meter }: { meter: Meter }) {
  return <section className="panel meter-panel"><h2>Medidor de transparencia</h2>
    <p className="muted">Mide antecedentes penales, por fraude y por mal desempeño que tengan una fuente. No mide ideas ni gestión.</p>
    <MeterGauge meter={meter} />
    {meter.kind === 'measured' && meter.ignored > 0 && <p className="inline-error">{meter.ignored === 1 ? 'Hay 1 antecedente que no se contó' : 'Hay ' + meter.ignored + ' antecedentes que no se contaron'} porque su respaldo no es claro. Revisalo en Situación judicial y en Transparencia.</p>}
    <CaseList meter={meter} />
    <details><summary>Cómo se calcula</summary><MeterRules /></details>
  </section>;
}
