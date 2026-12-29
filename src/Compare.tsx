import { useEffect, useState } from 'react';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { SECTION_IDS, SECTION_LABELS, type PersonSummary, type PersonView } from '../shared/contracts';
import { compare, measure } from '../shared/meter';
import { getPerson, researchPerson } from './services/geminiService';
import { BlackoutNote, PollsNote, PublishedPollCard } from './Polls';
import { CaseList, MeterGauge, MeterRules, WithdrawnNote } from './Meter';
import { day, evidenceLabel, queries } from './format';

const MAX = 3;
export function Compare({ people, onOpen, onAdd }: { people: PersonSummary[]; onOpen: (id: string) => void; onAdd: () => void }) {
  const [ids, setIds] = useState<string[]>([]);
  const [views, setViews] = useState<Record<string, PersonView>>({});
  const [busy, setBusy] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const fail = (id: string, message: string) => setErrors(e => ({ ...e, [id]: message }));
  // Nunca reemplaza un informe por otro más viejo que llegó tarde.
  const keep = (person: PersonView) => setViews(v => (v[person.id]?.version ?? -1) > person.version ? v : { ...v, [person.id]: person });
  useEffect(() => { for (const id of ids) if (!views[id] && !errors[id]) getPerson(id).then(keep, e => fail(id, (e as Error).message)); }, [ids, errors]);
  const toggle = (id: string) => { fail(id, ''); setIds(list => list.includes(id) ? list.filter(x => x !== id) : [...list, id]); };
  async function complete(person: PersonView) {
    const { id } = person; setBusy(b => [...b, id]); fail(id, '');
    try {
      const result = await researchPerson(id, SECTION_IDS.filter(s => person.freshness[s] !== 'fresh')); keep(result.person);
      if (result.errors.length) fail(id, [...new Set(result.errors.map(e => e.message))].join(' '));
    } catch (e) { fail(id, (e as Error).message); } finally { setBusy(b => b.filter(x => x !== id)); }
  }
  const chosen = ids.map(id => views[id]).filter(Boolean);
  // Con el mismo nombre, el cargo distingue a cada persona en el veredicto.
  const label = (p: PersonView) => chosen.some(o => o.id !== p.id && o.identity.fullName === p.identity.fullName) ? p.identity.fullName + ' (' + p.identity.discriminator + ')' : p.identity.fullName;
  const entries = chosen.map(person => ({ person, name: label(person), meter: measure(person) }));
  const ready = chosen.length >= 2 && chosen.length === ids.length, verdict = ready ? compare(entries) : null;
  const veda = chosen.find(p => p.pollBlackout)?.pollBlackout;
  const columns = 'compare-row columns-' + chosen.length;
  return <div className="compare">
    <h1>Comparar candidatos</h1>
    {people.length < 2 ? <div className="empty"><h2>Necesitás al menos dos personas</h2><p>Agregá a los candidatos que querés comparar.</p><button onClick={onAdd}>Agregar persona</button></div> : <fieldset className="picker"><legend>Elegí entre 2 y {MAX} personas de tu lista</legend>
      {people.map(p => <label key={p.id}><input type="checkbox" checked={ids.includes(p.id)} disabled={!ids.includes(p.id) && ids.length >= MAX} onChange={() => toggle(p.id)} /><span><strong>{p.identity.fullName}</strong><small>{p.identity.discriminator}</small></span></label>)}
    </fieldset>}
    {ids.map(id => errors[id] && <div className="alert error" role="alert" key={id}><span><strong>{people.find(p => p.id === id)?.identity.fullName}:</strong> {errors[id]}</span></div>)}
    {ids.length >= 2 && !ready && !ids.some(id => errors[id]) && <p role="status">Cargando informes…</p>}
    {verdict && <>
      <section className="panel verdict" aria-label="Veredicto"><h2>Veredicto</h2><p className="lead">{verdict.text}</p>
        {verdict.criteria.length > 0 && <dl>{verdict.criteria.map(c => <div key={c.label}><dt>{c.label}</dt><dd>{c.text}</dd></div>)}</dl>}
        <p className="muted">Compara solo antecedentes con fuente, con la misma regla para todos. No evalúa propuestas ni gestión, y no dice a quién votar.</p>
        <details><summary>Cómo se calcula</summary><MeterRules /></details></section>
      <section aria-label="Medidor"><h2>Medidor de transparencia</h2><div className={columns}>{entries.map(({ person, name, meter }) => {
        const missing = SECTION_IDS.filter(s => person.freshness[s] !== 'fresh');
        return <div className="panel" key={person.id}><h3>{name}</h3>{person.withdrawnAt ? <WithdrawnNote at={person.withdrawnAt} /> : <MeterGauge meter={meter} />}<CaseList meter={meter} />
          <div className="cell-actions">{missing.length > 0 && <button disabled={busy.includes(person.id)} onClick={() => void complete(person)}><RefreshCw size={16} className={busy.includes(person.id) ? 'spin' : undefined} aria-hidden="true" /> {busy.includes(person.id) ? 'Buscando…' : 'Completar datos (' + queries(missing.length) + ')'}</button>}
            <button className="secondary" onClick={() => onOpen(person.id)}>Ver informe <ArrowRight size={16} aria-hidden="true" /></button></div></div>;
      })}</div></section>
      {SECTION_IDS.map(section => <section key={section} aria-label={SECTION_LABELS[section]}><h2>{SECTION_LABELS[section]}</h2>{section === 'polls' && <PollsNote />}{section === 'polls' && veda ? <BlackoutNote blackout={veda} /> : <div className={columns}>{entries.map(({ person, name }) => {
        const snapshot = person.sections[section]?.at(-1);
        return <div className="panel" key={person.id}><h3>{name}</h3>{snapshot ? <><span className={'badge evidence-' + snapshot.content.evidence}>{evidenceLabel[snapshot.content.evidence]}</span><p className="summary">{snapshot.content.summary}</p>{section === 'polls' && snapshot.content.findings.map((f, i) => f.poll && <PublishedPollCard key={i} poll={f.poll} />)}
          <div className="source-links">{[...new Set(snapshot.content.findings.flatMap(f => f.sourceUrls))].map((url, i) => <a href={url} key={url} target="_blank" rel="noopener noreferrer">Fuente {i + 1}</a>)}</div><p className="muted">Consultado el {day(snapshot.updatedAt)}</p></> : <p className="muted">{person.withdrawnAt ? 'Informe retirado.' : 'Sin consultar.'}</p>}</div>;
      })}</div>}</section>)}
    </>}
  </div>;
}
