import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Shield, Search, RefreshCw, BookOpen, AlertCircle, Plus, Send } from 'lucide-react';
import {
  BASE_SECTIONS, EXTRA_SECTIONS, SECTION_IDS, SECTION_LABELS, LEGAL_LABELS,
  type Identity, type PersonSummary, type PersonView, type Snapshot, type SectionId, type Freshness,
} from '../shared/contracts';
import { listPeople, createPerson, getPerson, researchPerson, askQuestion } from './services/geminiService';
import { SelectionGuard } from './selection';

const date = (value: string) => new Date(value).toLocaleString('es-AR');
const freshnessLabel: Record<Freshness, string> = { fresh: 'Vigente', stale: 'Requiere actualización', missing: 'Sin consultar' };
const evidenceLabel = { supported: 'Con respaldo documental', partial: 'Evidencia parcial', insufficient: 'Evidencia insuficiente' };

export function Evidence({ snapshot }: { snapshot: Snapshot }) {
  const { content, grounding } = snapshot;
  return <div className="evidence">
    <div className={'badge evidence-' + content.evidence}>{evidenceLabel[content.evidence]}</div>
    <p className="summary">{content.summary}</p>
    <ul className="findings">{content.findings.map((finding, i) => <li key={i}>
      <span className={'badge status-' + finding.status}>{LEGAL_LABELS[finding.status]}</span>
      {finding.eventDate && <span className="muted"> Hecho: {finding.eventDate}</span>}
      <p>{finding.text}</p>
      <div className="source-links">{finding.sourceUrls.map((url, j) =>
        <a href={url} key={url} target="_blank" rel="noopener noreferrer">Fuente {j + 1}</a>)}</div>
    </li>)}</ul>
    <div className="limitations"><strong>Límites de la evidencia</strong><ul>{content.limitations.map((l, i) => <li key={i}>{l}</li>)}</ul></div>
    <details className="sources"><summary>Fuentes y referencias ({content.sources.length})</summary>
      <ol>{content.sources.map(s => <li key={s.url}>
        <a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a>
        <small>{new URL(s.url).hostname}{s.publishedAt ? ' · Publicada: ' + s.publishedAt : ' · Sin fecha de publicación'}
          {grounding.sources.some(g => g.url === s.url) ? ' · Devuelta por búsqueda' : ' · URL propuesta por el modelo; verificar'}</small>
      </li>)}</ol>
      {grounding.queries.length > 0 && <p className="muted">Consultas del buscador: {grounding.queries.join(' · ')}</p>}
    </details>
    {grounding.searchSuggestionsHtml && <iframe className="search-suggestions" title={'Sugerencias de Google Search ' + snapshot.revision}
      sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer"
      srcDoc={'<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src https:; base-uri &#39;none&#39;; form-action &#39;none&#39;"><base target="_blank">' + grounding.searchSuggestionsHtml} />}
    <p className="muted provenance">Consultado: {date(snapshot.updatedAt)} · Vence: {date(snapshot.expiresAt)} · Modelo: {snapshot.model}</p>
  </div>;
}
function History({ versions }: { versions: Snapshot[] }) {
  if (versions.length < 2) return null;
  return <details className="history"><summary>Historial: {versions.length - 1} {versions.length === 2 ? 'versión anterior' : 'versiones anteriores'}</summary>
    {versions.slice(0, -1).slice().reverse().map(s => <details key={s.revision}>
      <summary>{date(s.updatedAt)} · {evidenceLabel[s.content.evidence]}</summary><Evidence snapshot={s} />
    </details>)}
  </details>;
}
export default function App() {
  const [people, setPeople] = useState<PersonSummary[]>([]);
  const [filter, setFilter] = useState('');
  const [identity, setIdentity] = useState<Identity>({ fullName: '', jurisdiction: 'Mendoza, Argentina', discriminator: '' });
  const [person, setPerson] = useState<PersonView | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [busy, setBusy] = useState(false);
  const [activeSections, setActiveSections] = useState<SectionId[]>([]);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [question, setQuestion] = useState('');
  const [showMethod, setShowMethod] = useState(false);
  const gate = useRef(new SelectionGuard());
  const listEpoch = useRef(0);
  const refreshList = async () => {
    const epoch = ++listEpoch.current;
    const result = await listPeople();
    if (epoch === listEpoch.current) setPeople(result);
  };
  useEffect(() => {
    let active = true;
    const epoch = ++listEpoch.current;
    listPeople().then(p => { if (active && epoch === listEpoch.current) setPeople(p); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; listEpoch.current++; };
  }, []);
  async function select(id: string) {
    gate.current.select(id); const token = gate.current.issue('load');
    setSelectedId(id); setPerson(null); setBusy(false); setActiveSections([]); setLoading(true); setError(''); setNotice(''); setQuestion('');
    try {
      const p = await getPerson(id);
      if (gate.current.accept(token, p)) { setPerson(p); setNotice('Datos guardados. No se realizó ninguna consulta externa.'); }
    } catch (e) { if (gate.current.current(token)) setError((e as Error).message); }
    finally { if (gate.current.current(token)) setLoading(false); }
  }
  async function create(e: FormEvent) {
    e.preventDefault(); if (creating) return;
    setCreating(true); setError('');
    gate.current.select('new'); const token = gate.current.issue('create');
    setSelectedId(''); setPerson(null); setBusy(false); setActiveSections([]); setLoading(false);
    try {
      const p = await createPerson(identity);
      if (gate.current.current(token)) {
        gate.current.select(p.id); const loaded = gate.current.issue('load');
        if (gate.current.accept(loaded, p)) { setSelectedId(p.id); setPerson(p); setNotice('Identidad guardada. Investigar consultará únicamente las secciones faltantes o vencidas.'); }
      }
      await refreshList();
    } catch (e) { if (gate.current.current(token)) setError((e as Error).message); }
    finally { setCreating(false); }
  }
  async function research(sections: SectionId[], force = false) {
    if (!person || busy) return;
    const id = person.id, token = gate.current.issue('research');
    setActiveSections(sections);
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await researchPerson(id, sections, force);
      if (gate.current.accept(token, result.person)) {
        setPerson(result.person);
        setNotice(result.updated.length === 1 ? '1 sección actualizada; ' + result.reused.length + ' reutilizadas.' : result.updated.length + ' secciones actualizadas; ' + result.reused.length + ' reutilizadas.');
        if (result.errors.length) setError(result.errors.map(e => SECTION_LABELS[e.section] + ': ' + e.message).join(' '));
      }
      await refreshList();
    } catch (e) { if (gate.current.current(token)) setError((e as Error).message); }
    finally { if (gate.current.current(token)) { setBusy(false); setActiveSections([]); } }
  }
  async function ask(e?: FormEvent, repeat?: string, force = false) {
    e?.preventDefault(); if (!person || busy) return;
    const value = (repeat ?? question).trim(); if (value.length < 3) return;
    const id = person.id, token = gate.current.issue('question');
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await askQuestion(id, value, force);
      if (gate.current.accept(token, result.person)) {
        setPerson(result.person); setQuestion('');
        setNotice(result.reused ? 'Respuesta guardada reutilizada, sin consulta externa.' : 'Respuesta actualizada y guardada.');
      }
      await refreshList();
    } catch (e) {
      if (gate.current.current(token)) {
        setError((e as Error).message);
        try { const p = await getPerson(id); if (gate.current.accept(token, p)) setPerson(p); } catch { /* Keep the last visible report. */ }
      }
    } finally { if (gate.current.current(token)) setBusy(false); }
  }
  const requested: SectionId[] = person ? SECTION_IDS.filter(s => BASE_SECTIONS.includes(s) || !!person.sections[s]?.length) : BASE_SECTIONS;
  const visiblePeople = people.filter(p => [p.identity.fullName, p.identity.jurisdiction, p.identity.discriminator].join(' ').toLowerCase().includes(filter.toLowerCase()));
  return <div>
    <header><div className="brand"><Shield aria-hidden="true" /><span>Monitor de Integridad <b>Mendoza</b></span></div>
      <button className="text-button" onClick={() => setShowMethod(v => !v)}><BookOpen size={17} /> Metodología y privacidad</button>
    </header>
    <main>
      <section className="intro"><span className="eyebrow">REGISTROS PÚBLICOS · EVIDENCIA · HISTORIAL</span>
        <h1>Información pública.<br /><em>Contexto para entenderla.</em></h1>
        <p>Explorá trayectorias, documentos y decisiones con sus fuentes a la vista. Guardá una búsqueda y retomá la investigación desde donde quedó.</p>
      </section>
      {showMethod && <section className="card method">
        <h2>Cómo se construye un informe</h2>
        <p>La IA sintetiza búsquedas web por sección. Las fuentes y fechas permiten revisar el respaldo; su presencia no garantiza que una afirmación sea correcta. No se asignan porcentajes de integridad ni se certifica cumplimiento de OCDE, Banco Mundial o Transparency International.</p>
        <p>Denuncia, investigación y sentencia son estados distintos. La falta de información se marca como evidencia insuficiente; nunca se interpreta como prueba de integridad o culpabilidad.</p>
        <p>Vigencia: trayectoria 30 días; situación judicial y preguntas 1 día; otras secciones 7 días. Abrir un informe guardado no usa Gemini. “Investigar / actualizar vencidas” consulta solo secciones faltantes o vencidas. “Reconsultar sección” fuerza esa sección; la ampliación cubre tres secciones adicionales.</p>
        <p>El proveedor puede volver a buscar toda una sección: no hay un seguimiento automático de documentos nuevos ni consultas periódicas. Las versiones anteriores se conservan. La identidad combina nombre, jurisdicción y cargo/período u otro dato distintivo; no se fusionan homónimos automáticamente.</p>
        <p>Tu historial de búsquedas y preguntas se vincula a una sesión privada de este navegador. Los informes de registros públicos se comparten como caché entre visitantes. Investigar envía a Google la identidad seleccionada y, para actualizar, la versión anterior de esa sección; una pregunta envía su texto y su respuesta previa si existe. No ingreses datos personales privados. No se envían informes de otras personas. La sesión no es una cuenta con inicio de sesión: no se sincroniza entre dispositivos y se pierde al borrar la cookie. No ingreses información sensible.</p>
      </section>}
      {error && <div className="alert error" role="alert"><AlertCircle size={20} /><span>{error}</span></div>}
      {notice && <div className="alert notice" role="status">{notice}</div>}
      <div className="workspace">
        <aside>
          <section className="card"><h2><Search size={19} /> Búsquedas guardadas</h2>
            <label htmlFor="saved-filter">Filtrar por nombre o cargo</label>
            <input id="saved-filter" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Buscar en el historial local" />
            <div className="saved-list">{visiblePeople.map(p => <button key={p.id} className={'saved-person ' + (selectedId === p.id ? 'selected' : '')} onClick={() => void select(p.id)}>
              <strong>{p.identity.fullName}</strong><span>{p.identity.discriminator}</span><small>{p.identity.jurisdiction}</small>
              <small>{p.updatedAt ? 'Última consulta: ' + date(p.updatedAt) : 'Todavía sin informe'}</small>
            </button>)}</div>
            {!people.length && <p className="muted">Tu biblioteca empieza con una persona. Guardá su identidad para volver a consultar sin repetir la investigación.</p>}
            {!!people.length && !visiblePeople.length && <p className="muted">No hay coincidencias guardadas.</p>}
          </section>
          <form className="card identity-form" onSubmit={create}><h2><Plus size={19} /> Identificar persona</h2>
            <label htmlFor="name">Nombre completo</label>
            <input id="name" required minLength={3} maxLength={120} value={identity.fullName} onChange={e => setIdentity({ ...identity, fullName: e.target.value })} />
            <label htmlFor="jurisdiction">Jurisdicción</label>
            <input id="jurisdiction" required minLength={3} maxLength={120} value={identity.jurisdiction} onChange={e => setIdentity({ ...identity, jurisdiction: e.target.value })} />
            <label htmlFor="discriminator">Cargo y período u otro dato distintivo</label>
            <input id="discriminator" required minLength={5} maxLength={240} value={identity.discriminator} onChange={e => setIdentity({ ...identity, discriminator: e.target.value })} placeholder="Ej.: gobernador, período 2023–2027" />
            <p className="muted">Confirmá estos datos para evitar homónimos. Reutilizamos el registro cuando coinciden nombre, jurisdicción y dato distintivo.</p>
            <button disabled={creating} type="submit">{creating ? 'Guardando…' : 'Guardar / abrir identidad'}</button>
          </form>
        </aside>
        <div className="reports" aria-busy={loading || busy}>
          {loading && <section className="card">Cargando datos guardados…</section>}
          {!person && !loading && <section className="card empty"><Shield size={42} /><h2>Elegí una identidad para comenzar</h2>
            <p>Abrí una búsqueda guardada o registrá una persona con datos que permitan distinguirla. Guardar una identidad no consulta fuentes externas.</p></section>}
          {person && <>
            <section className="card person-header">
              <span className="eyebrow">IDENTIDAD SELECCIONADA</span><h2>{person.identity.fullName}</h2>
              <p>{person.identity.discriminator}<br /><span className="muted">{person.identity.jurisdiction}</span></p>
              <div className="actions"><button disabled={busy} onClick={() => void research(requested)}><RefreshCw size={17} /> Investigar / actualizar vencidas</button>
                <button className="secondary" disabled={busy} onClick={() => void research(EXTRA_SECTIONS)}>Ampliar investigación</button></div>
              {busy && <p role="status" className="muted">Consultando las secciones solicitadas. Podés abrir otra persona; no se mezclarán los resultados.</p>}
            </section>
            {SECTION_IDS.filter(s => BASE_SECTIONS.includes(s) || person.sections[s] || person.lastErrors[s]).map(section => {
              const versions = person.sections[section] ?? [], latest = versions.at(-1);
              return <section className="card section" key={section}>
                <div className="section-title"><h2>{SECTION_LABELS[section]}</h2><span className={'badge ' + person.freshness[section]}>{activeSections.includes(section) ? 'Actualizando…' : freshnessLabel[person.freshness[section]]}</span></div>
                {person.lastErrors[section] && <p className="inline-error">Último intento ({date(person.lastErrors[section]!.at)}): {person.lastErrors[section]!.message}</p>}
                {latest ? <Evidence snapshot={latest} /> : <p className="muted">Todavía no hay evidencia guardada para esta sección.</p>}
                <History versions={versions} />
                <button className="text-button" disabled={busy} onClick={() => void research([section], !!latest)}>
                  <RefreshCw size={15} /> {latest ? 'Reconsultar sección ahora (usa Gemini)' : 'Investigar esta sección'}
                </button>
              </section>;
            })}
            <section className="card"><h2>Preguntas sobre fuentes oficiales</h2>
              <form className="question-form" onSubmit={e => void ask(e)}>
                <label htmlFor="question">Pregunta para {person.identity.fullName}</label>
                <textarea id="question" required minLength={3} maxLength={1000} value={question} onChange={e => setQuestion(e.target.value)} placeholder="¿Qué información oficial respalda este dato?" />
                <button disabled={busy || question.trim().length < 3}><Send size={16} /> Consultar / reutilizar respuesta</button>
              </form>
              {Object.entries(person.questions).map(([key, q]) => <article className="question-entry" key={key}><h3>{q.question}</h3>
                <span className={'badge ' + person.questionFreshness[key]}>{freshnessLabel[person.questionFreshness[key]]}</span>
                {q.lastError && <p className="inline-error">{q.lastError.message}</p>}
                {q.versions.at(-1) && <Evidence snapshot={q.versions.at(-1)!} />}
                <History versions={q.versions} />
                <button className="text-button" disabled={busy} onClick={() => void ask(undefined, q.question, true)}>Actualizar esta respuesta (usa Gemini)</button>
              </article>)}
            </section>
          </>}
        </div>
      </div>
    </main>
    <footer>Monitor de Integridad Pública · Mendoza · Síntesis asistida por IA, sujeta a verificación de fuentes.</footer>
  </div>;
}
