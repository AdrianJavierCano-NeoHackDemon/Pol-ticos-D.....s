import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, ArrowLeft, Check, ChevronRight, CircleHelp, Download, FileText, Gavel, Layers3, LogOut, Megaphone, Plus, RefreshCw, Scale, Search, Send, Trash2 } from 'lucide-react';
import {
  BASE_SECTIONS, EXTRA_SECTIONS, SECTION_IDS, SECTION_LABELS, LEGAL_LABELS, normalize,
  type Identity, type PersonSummary, type PersonView, type Snapshot, type SectionId, type Freshness,
} from '../shared/contracts';
import { listPeople, createPerson, getPerson, researchPerson, askQuestion, getVersions, forgetPerson, forgetEverything, setWithdrawn } from './services/geminiService';
import { SelectionGuard } from './selection';
import { measure, STAGES } from '../shared/meter';
import { Compare } from './Compare';
import { LegalPage, NOTICE } from './Legal';
import { MeterPanel, MeterRules, WithdrawnNote } from './Meter';
import { BlackoutNote, Polls, PollsNote, PublishedPollCard } from './Polls';
import { date, day, evidenceLabel, plainDate, queries } from './format';

const freshnessLabel: Record<Freshness, string> = { fresh: 'Al día', stale: 'Desactualizada', missing: 'Sin consultar' };
const statusIcon = { public_record: FileText, allegation: Megaphone, investigation: Scale, judgment: Gavel, unverified: CircleHelp };
/** Denuncia, investigación y sentencia se distinguen por texto e ícono, no solo por color. */
export function Status({ status }: { status: keyof typeof LEGAL_LABELS }) {
  const Icon = statusIcon[status];
  return <span className={'badge status-' + status}><Icon size={14} aria-hidden="true" /> {LEGAL_LABELS[status]}</span>;
}

export function Evidence({ snapshot }: { snapshot: Snapshot }) {
  const { content, grounding } = snapshot;
  return <div className="evidence">
    <div className={'badge evidence-' + content.evidence}>{evidenceLabel[content.evidence]}</div>
    <p className="summary">{content.summary}</p>
    <ul className="findings">{content.findings.map((finding, i) => <li key={i}>
      {finding.poll ? <PublishedPollCard poll={finding.poll} /> : <Status status={finding.status} />}
      {!finding.poll && finding.eventDate && <span className="muted"> Fecha del hecho: {plainDate(finding.eventDate)}</span>}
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
function History({ versions, total, onMore, loadingMore }: { versions: Snapshot[]; total?: number; onMore?: () => void; loadingMore?: boolean }) {
  const all = Math.max(total ?? versions.length, versions.length), missing = all - versions.length;
  if (all < 2) return null;
  return <details className="history"><summary>Historial: {all - 1} {all === 2 ? 'versión anterior' : 'versiones anteriores'}</summary>
    {versions.slice(0, -1).slice().reverse().map(s => <details key={s.revision}>
      <summary>{date(s.updatedAt)} · {evidenceLabel[s.content.evidence]}</summary><Evidence snapshot={s} />
    </details>)}
    {missing > 0 && onMore && <button className="text-button load-older" disabled={loadingMore} onClick={onMore}>{loadingMore ? 'Cargando…' : 'Cargar versiones anteriores (' + missing + ' más)'}</button>}
  </details>;
}
export default function App({ email, admin, onLogout }: { email?: string; admin?: boolean; onLogout?: () => void }) {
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
  const [loaded, setLoaded] = useState(false);
  const [view, setView] = useState<'library' | 'dossier' | 'about' | 'compare' | 'polls' | 'legal'>('library');
  const [reportTab, setReportTab] = useState<'report' | 'meter' | 'sources' | 'questions'>('report');
  const [activeSection, setActiveSection] = useState<SectionId>('profile');
  const [identityOpen, setIdentityOpen] = useState(false);
  const [libraryStatus, setLibraryStatus] = useState<'all' | 'saved' | 'empty'>('all');
  const [loadingOlder, setLoadingOlder] = useState(false);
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
    listPeople().then(p => { if (active && epoch === listEpoch.current) { setPeople(p); setLoaded(true); } }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; listEpoch.current++; };
  }, []);
  async function select(id: string) {
    setView('dossier'); setReportTab('report'); setActiveSection('profile');
    gate.current.select(id); const token = gate.current.issue('load');
    setSelectedId(id); setPerson(null); setBusy(false); setActiveSections([]); setLoading(true); setError(''); setNotice(''); setQuestion('');
    try {
      const p = await getPerson(id);
      if (gate.current.accept(token, p)) { setPerson(p);  }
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
        if (gate.current.accept(loaded, p)) { setIdentityOpen(false); setIdentity(i => ({ ...i, fullName: '', discriminator: '' })); setView('dossier'); setReportTab('report'); setActiveSection('profile'); setSelectedId(p.id); setPerson(p); setNotice('Persona guardada. Ahora podés investigarla.'); }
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
        setNotice(result.updated.length === 1 ? 'Se actualizó 1 tema.' : result.updated.length ? 'Se actualizaron ' + result.updated.length + ' temas.' : result.errors.length ? '' : 'El informe ya estaba al día.');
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
        setNotice(result.reused ? 'Ya tenías esta respuesta guardada. No gastó consultas.' : 'Respuesta actualizada y guardada.');
      }
      await refreshList();
    } catch (e) {
      if (gate.current.current(token)) {
        setError((e as Error).message);
        try { const p = await getPerson(id); if (gate.current.accept(token, p)) setPerson(p); } catch { /* Keep the last visible report. */ }
      }
    } finally { if (gate.current.current(token)) setBusy(false); }
  }
  async function loadOlder(section: SectionId) {
    const current = person?.sections[section]; if (!person || !current?.length || loadingOlder) return;
    const id = person.id; setLoadingOlder(true); setError('');
    try {
      const page = await getVersions(id, section, current[0].revision);
      // Solo se agrega si sigue abierta la misma identidad y la sección no cambió mientras tanto.
      setPerson(p => p && p.id === id && p.sections[section]?.[0]?.revision === current[0].revision
        ? { ...p, sections: { ...p.sections, [section]: [...page.versions, ...(p.sections[section] ?? [])] } } : p);
    } catch (e) { setError((e as Error).message); } finally { setLoadingOlder(false); }
  }
  async function forget() {
    if (!person || busy) return;
    if (!window.confirm('¿Quitar "' + person.identity.fullName + '" de tu lista? Se borran tus preguntas privadas sobre esta persona. El informe público guardado no se elimina.')) return;
    try {
      await forgetPerson(person.id);
      gate.current.select('forgotten'); setPerson(null); setSelectedId(''); setView('library'); setNotice('Persona quitada de tu lista.');
      await refreshList();
    } catch (e) { setError((e as Error).message); }
  }
  async function withdraw(withdrawn: boolean) {
    if (!person || busy) return;
    if (!window.confirm(withdrawn ? '¿Retirar el informe de "' + person.identity.fullName + '"? Dejan de verlo todas las cuentas y no se puede volver a generar. Alcanza a todo nombre que contenga esas mismas palabras, aunque sea de otra persona. Podés reponerlo después.'
      : '¿Reponer el informe de "' + person.identity.fullName + '"? Vuelve a verse y a poder actualizarse para todas las cuentas, junto con los demás nombres que ocultaba el mismo retiro.')) return;
    const token = gate.current.issue('load'); setError(''); setNotice('');
    try { const p = await setWithdrawn(person.id, withdrawn); if (gate.current.accept(token, p)) { setPerson(p); setReportTab('report'); setNotice(withdrawn ? 'Informe retirado.' : 'Informe repuesto.'); } }
    catch (e) { if (gate.current.current(token)) setError((e as Error).message); }
  }
  async function forgetAll() {
    if (!window.confirm((onLogout ? '¿Borrar tu cuenta y todo tu historial?' : '¿Borrar todo tu historial en este navegador?') + ' Se eliminan tu lista, tus preguntas privadas y tu sesión. No se puede deshacer.')) return;
    try {
      await forgetEverything();
      if (onLogout) return onLogout();
      gate.current.select('forgotten'); setPerson(null); setSelectedId(''); setPeople([]); setView('library');
      setNotice('Tu historial y tu sesión fueron borrados.'); await refreshList();
    } catch (e) { setError((e as Error).message); }
  }
  const requested: SectionId[] = person ? SECTION_IDS.filter(s => BASE_SECTIONS.includes(s) || !!person.sections[s]?.length) : BASE_SECTIONS;
  const visiblePeople = people.filter(p => normalize([p.identity.fullName, p.identity.jurisdiction, p.identity.discriminator].join(' ')).includes(normalize(filter)) && (libraryStatus === 'all' || (libraryStatus === 'saved' ? !!p.updatedAt : !p.updatedAt)));
  const availableSections = SECTION_IDS.filter(s => BASE_SECTIONS.includes(s) || person?.sections[s] || person?.lastErrors[s] || (s === 'polls' && person?.pollBlackout));
  const sources = new Map<string, { title: string; url: string; sections: string[]; grounded: boolean }>();
  if (person) for (const section of SECTION_IDS) {
    const snapshot = person.sections[section]?.at(-1);
    if (snapshot) for (const source of snapshot.content.sources) {
      const existing = sources.get(source.url);
      if (existing) { existing.sections.push(SECTION_LABELS[section]); existing.grounded ||= snapshot.grounding.sources.some(item => item.url === source.url); }
      else sources.set(source.url, { ...source, sections: [SECTION_LABELS[section]], grounded: snapshot.grounding.sources.some(item => item.url === source.url) });
    }
  }
  const completedSections = person ? SECTION_IDS.filter(section => person.sections[section]?.length).length : 0;
  function downloadReport() {
    if (!person) return;
    const lines = [`# ${person.identity.fullName}`, person.identity.discriminator, person.identity.jurisdiction, '', NOTICE + ' No es una certificación de integridad.', ''];
    const result = measure(person);
    if (result.kind === 'measured') lines.push('## Medidor de transparencia', `${result.score} de 100, con datos al ${day(result.updatedAt)}. Regla propia de la aplicación sobre antecedentes con fuente; puede contener errores de clasificación.`, '',
      ...(result.cases.length ? result.cases.map(c => `- ${c.name}: ${STAGES[c.stage]}, resta ${c.points}`) : ['- No se encontraron antecedentes que resten puntos en las fuentes consultadas.']), '');
    for (const section of SECTION_IDS) {
      const snapshot = person.sections[section]?.at(-1);
      if (!snapshot) continue;
      lines.push(`## ${SECTION_LABELS[section]}`, `Consultado: ${date(snapshot.updatedAt)}. ${evidenceLabel[snapshot.content.evidence]}.`, '', snapshot.content.summary, '');
      for (const finding of snapshot.content.findings) lines.push(finding.poll ? `- ${finding.poll.pollster}: ${finding.poll.results.map(r => `${r.name} ${r.percent} %`).join(', ')}. Fechas: ${finding.poll.fieldwork ?? 'no informado'}. Casos: ${finding.poll.sample ?? 'no informado'}. Margen de error: ${finding.poll.margin ?? 'no informado'}. Encargó: ${finding.poll.sponsor ?? 'no informado'}. ${finding.text}` : `- [${LEGAL_LABELS[finding.status]}] ${finding.text}`, ...finding.sourceUrls.map(url => `  Fuente: ${url}`));
      lines.push('', 'Límites:', ...snapshot.content.limitations.map(item => `- ${item}`), '', 'Fuentes:', ...snapshot.content.sources.map(item => `- ${item.title}: ${item.url}`), '');
    }
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `informe-${normalize(person.identity.fullName).replace(/[^a-z0-9]+/g, '-').slice(0, 70)}.md`;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const currentSection = availableSections.includes(activeSection) ? activeSection : 'profile';
  const versions = person?.sections[currentSection] ?? [];
  const latest = versions.at(-1);
  const pendingSections = person ? requested.filter(s => person.freshness[s] !== 'fresh') : [];
  const pendingExtra = person ? EXTRA_SECTIONS.filter(s => person.freshness[s] !== 'fresh') : [];
  const go = (next: 'library' | 'about' | 'compare' | 'polls' | 'legal') => { setView(next); setNotice(''); setError(''); };
  const meter = person ? measure(person) : null;
  const openForm = () => { setView('library'); setIdentityOpen(true); };
  return <div className="app-shell">
    <a className="skip-link" href="#contenido">Ir al contenido</a>
    <header className="topbar"><div className="topbar-inner">
      <div className="brand"><Layers3 size={22} aria-hidden="true" /><span>Monitor de Integridad <small>Mendoza</small></span></div>
      <nav aria-label="Navegación principal">
        <button className="nav-item" aria-current={view === 'library' ? 'page' : undefined} onClick={() => go('library')}>Mis personas</button>
        <button className="nav-item" aria-current={view === 'compare' ? 'page' : undefined} onClick={() => go('compare')}>Comparar</button>
        <button className="nav-item" aria-current={view === 'polls' ? 'page' : undefined} onClick={() => go('polls')}>Encuestas</button>
        <button className="nav-item" aria-current={view === 'about' ? 'page' : undefined} onClick={() => go('about')}>Ayuda</button>
      </nav>
      {onLogout ? <div className="account"><span title={email}>{email}</span><button className="nav-item" onClick={onLogout}><LogOut size={16} aria-hidden="true" /> Cerrar sesión</button></div> : <span className="account">Sesión de este navegador</span>}
    </div></header>
    <main id="contenido">
      {error && <div className="alert error" role="alert"><AlertCircle size={19} aria-hidden="true" /><span>{error}</span></div>}
      {notice && <div className="alert notice" role="status">{notice}</div>}
      {view === 'compare' && <Compare people={people} onOpen={id => void select(id)} onAdd={openForm} />}
      {view === 'polls' && <Polls />}
      {view === 'legal' && <LegalPage />}
      {view === 'about' && <article className="about">
        <h1>Cómo funciona</h1>
        <p className="lead">Buscamos en internet información pública sobre un funcionario y la ordenamos por tema, siempre con el enlace a cada fuente.</p>
        <h2>Qué significa cada etiqueta</h2>
        <dl className="legend">
          <div><dt><Status status="allegation" /></dt><dd>Alguien lo afirma o lo denunció. No está probado.</dd></div>
          <div><dt><Status status="investigation" /></dt><dd>La Justicia lo está investigando. No hay una decisión.</dd></div>
          <div><dt><Status status="judgment" /></dt><dd>Hay una decisión judicial. El texto aclara si todavía se puede apelar.</dd></div>
          <div><dt><Status status="public_record" /></dt><dd>Figura en un registro o documento público.</dd></div>
          <div><dt><Status status="unverified" /></dt><dd>Apareció en la búsqueda, pero ninguna fuente lo respalda.</dd></div>
        </dl>
        <h2>Medidor de transparencia</h2>
        <MeterRules />
        <h2>Qué no hace</h2>
        <p>La IA sintetiza búsquedas por sección. Las fuentes y fechas permiten revisar el respaldo; su presencia no garantiza exactitud. El medidor cuenta antecedentes publicados: no certifica honestidad ni cumplimiento de metodologías externas, y no dice a quién votar.</p>
        <p>La evidencia insuficiente no demuestra integridad ni culpabilidad. Las versiones anteriores se conservan; los errores no reemplazan resultados válidos.</p>
        <h2>Cuándo se actualiza</h2>
        <p>Trayectoria: 30 días de vigencia. Situación judicial y preguntas: 1 día. Encuestas: 2 días. Otras secciones: 7 días. Abrir un informe guardado no gasta consultas. Si el servidor tiene activada la actualización automática, renueva en segundo plano las secciones vencidas; no hace seguimiento de documentos nuevos.</p>
        <h2>Tus datos</h2>
        <p>Investigar envía a Google los datos de la persona y, al actualizar, la versión anterior de la sección. Una pregunta envía su texto y su respuesta previa. No ingreses información sensible.</p>
        {onLogout ? <p>Tu lista y tus preguntas se guardan en el servidor y son las mismas en cualquier dispositivo donde entres con tu cuenta de Google. De Google solo recibimos y guardamos tu correo y un identificador de cuenta. Los informes se comparten: quien carga los mismos datos ve el mismo informe. Hay un tope diario de consultas por cuenta.</p> : <p>Tu lista y tus preguntas pertenecen a la sesión de este navegador; los informes de registros públicos se comparten como caché. La sesión no es una cuenta recuperable: no se sincroniza y se pierde al borrar la cookie.</p>}
        <p>{onLogout ? 'Tus datos se conservan hasta que los borres.' : 'Tu historial privado se elimina solo al vencer tu sesión (90 días). Podés borrarlo antes.'}</p>
        <p>En las encuestas de la app sumamos tu voto a un total y no guardamos a quién elegiste. Queda una marca sin tu correo que impide votar dos veces, incluso si borrás tu cuenta.</p>
        <button className="danger" onClick={() => void forgetAll()}><Trash2 size={16} aria-hidden="true" /> {onLogout ? 'Borrar mi cuenta y mis datos' : 'Borrar todo mi historial'}</button>
      </article>}
      {view === 'library' && <>
        <div className="page-heading"><h1>Mis personas</h1>{!identityOpen && people.length > 0 && <button onClick={openForm}><Plus size={17} aria-hidden="true" /> Agregar persona</button>}</div>
        {(identityOpen || (loaded && !people.length)) && <form className="panel identity-form" onSubmit={create}>
          <h2>¿A quién querés investigar?</h2>
          <div className="identity-fields">
            <div><label htmlFor="name">Nombre completo</label><input id="name" required minLength={3} maxLength={120} value={identity.fullName} onChange={e => setIdentity({ ...identity, fullName: e.target.value })} /></div>
            <div><label htmlFor="discriminator">Cargo y período</label><input id="discriminator" required minLength={5} maxLength={240} aria-describedby="discriminator-help" value={identity.discriminator} onChange={e => setIdentity({ ...identity, discriminator: e.target.value })} placeholder="Ej.: concejala, período 2023–2027" /><p id="discriminator-help" className="hint">Sirve para no confundirla con otra persona del mismo nombre.</p></div>
            <div><label htmlFor="jurisdiction">Lugar</label><input id="jurisdiction" required minLength={3} maxLength={120} value={identity.jurisdiction} onChange={e => setIdentity({ ...identity, jurisdiction: e.target.value })} /></div>
          </div>
          <div className="form-footer"><button disabled={creating} type="submit">{creating ? 'Guardando…' : 'Continuar'}</button>{people.length > 0 && <button type="button" className="secondary" onClick={() => setIdentityOpen(false)}>Cancelar</button>}<span className="muted">Todavía no gasta consultas.</span></div>
        </form>}
        {people.length > 0 && <section className="library" aria-label="Personas guardadas">
          <div className="search-toolbar"><div className="search-field"><label className="sr-only" htmlFor="saved-filter">Buscar en mis personas</label><Search size={18} aria-hidden="true" /><input id="saved-filter" type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Buscar en mis personas" /></div>
            <label className="sr-only" htmlFor="library-status">Mostrar</label><select id="library-status" value={libraryStatus} onChange={e => setLibraryStatus(e.target.value as 'all' | 'saved' | 'empty')}><option value="all">Todas</option><option value="saved">Con informe</option><option value="empty">Sin informe</option></select></div>
          {visiblePeople.length > 0 ? <ul className="people">{visiblePeople.map(p => <li key={p.id}><button className="person-row" onClick={() => void select(p.id)}>
            <span className="person-name"><strong>{p.identity.fullName}</strong><span>{p.identity.discriminator}</span><span>{p.identity.jurisdiction}</span></span>
            <span className="person-date">{p.updatedAt ? 'Consultado el ' + day(p.updatedAt) : 'Sin informe'}</span><ChevronRight size={18} aria-hidden="true" />
          </button></li>)}</ul> : <div className="empty"><h2>Ninguna persona guardada coincide</h2><p>Probá con otro nombre o cargo. Esta búsqueda mira solo tu lista, no internet.</p></div>}
        </section>}
      </>}
      {view === 'dossier' && <div className="reports" aria-busy={loading || busy}>
        <button className="text-button back" onClick={() => go('library')}><ArrowLeft size={16} aria-hidden="true" /> Mis personas</button>
        {loading && <div className="skeleton" role="status"><span className="sr-only">Cargando el informe guardado…</span><i /><i /><i /></div>}
        {person && <>
          <section className="person-header">
            <div className="person-heading"><div><h1>{person.identity.fullName}</h1><p>{person.identity.discriminator}</p><p className="muted">{person.identity.jurisdiction}</p></div>
              <div className="header-actions"><button className="secondary" onClick={downloadReport} disabled={!completedSections}><Download size={16} aria-hidden="true" /> Descargar informe</button><button className="secondary" onClick={() => void forget()} disabled={busy}><Trash2 size={16} aria-hidden="true" /> Quitar de mi lista</button>{admin && <button className="danger" onClick={() => void withdraw(!person.withdrawnAt)} disabled={busy}>{person.withdrawnAt ? 'Reponer informe' : 'Retirar informe'}</button>}</div></div>
            {!person.withdrawnAt && <div className="actions">
              {pendingSections.length > 0 || busy ? <button disabled={busy} onClick={() => void research(requested)}><RefreshCw size={16} className={busy ? 'spin' : undefined} aria-hidden="true" /> {busy ? 'Buscando…' : completedSections ? 'Actualizar informe' : 'Investigar'}</button> : <span className="up-to-date"><Check size={17} aria-hidden="true" /> Informe al día</span>}
              {completedSections > 0 && pendingExtra.length > 0 && <button className="secondary" disabled={busy} onClick={() => void research(pendingExtra)}>Sumar vínculos, financiamiento, decisiones y encuestas</button>}
              <span className="muted">{busy ? 'Puede tardar unos minutos. Podés abrir otra persona mientras tanto.' : [pendingSections.length ? (completedSections ? 'Actualizar' : 'Investigar') + ' usa ' + queries(pendingSections.length) : '', completedSections && pendingExtra.length ? 'sumar temas usa ' + queries(pendingExtra.length) : ''].filter(Boolean).join('; ').replace(/^./, c => c.toUpperCase())}</span>
            </div>}
          </section>
          {person.withdrawnAt ? <WithdrawnNote at={person.withdrawnAt} /> : <>
          <nav className="report-tabs" aria-label="Vistas del informe"><button aria-pressed={reportTab === 'report'} onClick={() => setReportTab('report')}>Informe</button><button aria-pressed={reportTab === 'meter'} onClick={() => setReportTab('meter')}>Medidor{meter?.kind === 'measured' && <span> {meter.score}</span>}</button><button aria-pressed={reportTab === 'sources'} onClick={() => setReportTab('sources')}>Fuentes <span>{sources.size}</span></button><button aria-pressed={reportTab === 'questions'} onClick={() => setReportTab('questions')}>Mis preguntas</button></nav>
          {reportTab === 'report' && <div className="dossier-grid"><nav className="section-index" aria-label="Secciones del informe">{availableSections.map(section => <button key={section} aria-pressed={currentSection === section} onClick={() => setActiveSection(section)}><span>{SECTION_LABELS[section]}</span><small>{activeSections.includes(section) ? 'Buscando…' : freshnessLabel[person.freshness[section]]}</small></button>)}</nav>
            <section className="panel section"><h2>{SECTION_LABELS[currentSection]}</h2>
              {person.lastErrors[currentSection] && <p className="inline-error">El último intento falló ({date(person.lastErrors[currentSection]!.at)}). {person.lastErrors[currentSection]!.message}</p>}
              {currentSection === 'polls' && <PollsNote />}
              {currentSection === 'polls' && person.pollBlackout ? <BlackoutNote blackout={person.pollBlackout} /> : latest ? <Evidence snapshot={latest} /> : <div className="section-empty"><p>Todavía no buscamos información sobre este tema. Que no haya datos no demuestra integridad ni culpabilidad.</p></div>}
              <History versions={versions} total={person.historyTotals?.[currentSection]} onMore={() => void loadOlder(currentSection)} loadingMore={loadingOlder} />
              <button className="secondary refresh-section" disabled={busy || (currentSection === 'polls' && !!person.pollBlackout)} onClick={() => void research([currentSection], !!latest)}><RefreshCw size={15} aria-hidden="true" /> {latest ? 'Volver a buscar este tema' : 'Investigar este tema'} (1 consulta)</button>
            </section></div>}
          {reportTab === 'meter' && meter && <MeterPanel meter={meter} />}
          {reportTab === 'sources' && <section className="panel source-register"><h2>Fuentes del informe</h2><p className="muted">Que una fuente aparezca acá no garantiza que respalde cada afirmación.</p>{sources.size ? <ul>{[...sources.values()].map(source => <li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a><small>{new URL(source.url).hostname} · {source.sections.join(', ')}</small>{!source.grounded && <span className="badge unverified">Propuesta por la IA; verificar</span>}</li>)}</ul> : <p>Todavía no hay fuentes. Investigá a esta persona para reunirlas.</p>}</section>}
          {reportTab === 'questions' && <section className="panel"><h2>Mis preguntas</h2><p className="muted">Solo las ves vos y no se incluyen en el informe que descargás.</p><form className="question-form" onSubmit={e => void ask(e)}><label htmlFor="question">Pregunta sobre {person.identity.fullName}</label><textarea id="question" required minLength={3} maxLength={1000} value={question} onChange={e => setQuestion(e.target.value)} placeholder="¿Qué documento oficial respalda este dato?" /><button disabled={busy || question.trim().length < 3}><Send size={16} aria-hidden="true" /> Preguntar (1 consulta)</button></form>
            {Object.entries(person.questions).map(([key, q]) => <article className="question-entry" key={key}><h3>{q.question}</h3>{q.lastError && <p className="inline-error">{q.lastError.message}</p>}{q.versions.at(-1) && <Evidence snapshot={q.versions.at(-1)!} />}<History versions={q.versions} /><button className="secondary refresh-section" disabled={busy} onClick={() => void ask(undefined, q.question, true)}><RefreshCw size={15} aria-hidden="true" /> Volver a preguntar (1 consulta)</button></article>)}</section>}
          </>}
        </>}
      </div>}
    </main>
    <footer><p>{NOTICE}</p><button className="text-button" onClick={() => { go('legal'); window.scrollTo(0, 0); }}>Responsabilidad e imparcialidad</button></footer>
  </div>;
}
