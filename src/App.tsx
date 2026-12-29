import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Shield, Search, RefreshCw, BookOpen, AlertCircle, Plus, Send, Layers3, FileText, Download, MessageSquare, Trash2 } from 'lucide-react';
import {
  BASE_SECTIONS, EXTRA_SECTIONS, SECTION_IDS, SECTION_LABELS, LEGAL_LABELS, normalize,
  type Identity, type PersonSummary, type PersonView, type Snapshot, type SectionId, type Freshness,
} from '../shared/contracts';
import { listPeople, createPerson, getPerson, researchPerson, askQuestion, getVersions, forgetPerson, forgetEverything } from './services/geminiService';
import { SelectionGuard } from './selection';

const date = (value: string) => new Date(value).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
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
export default function App({ email, onLogout }: { email?: string; onLogout?: () => void }) {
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
  const [view, setView] = useState<'library' | 'dossier'>('library');
  const [reportTab, setReportTab] = useState<'report' | 'sources' | 'questions'>('report');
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
    listPeople().then(p => { if (active && epoch === listEpoch.current) setPeople(p); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; listEpoch.current++; };
  }, []);
  async function select(id: string) {
    setView('dossier'); setReportTab('report'); setActiveSection('profile');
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
        if (gate.current.accept(loaded, p)) { setIdentityOpen(false); setView('dossier'); setReportTab('report'); setActiveSection('profile'); setSelectedId(p.id); setPerson(p); setNotice('Identidad guardada. Investigar consultará únicamente las secciones faltantes o vencidas.'); }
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
    if (!window.confirm('¿Quitar "' + person.identity.fullName + '" de tu biblioteca? Se borran tus preguntas privadas sobre esta persona. El informe público guardado no se elimina.')) return;
    try {
      await forgetPerson(person.id);
      gate.current.select('forgotten'); setPerson(null); setSelectedId(''); setView('library'); setNotice('Identidad quitada de tu biblioteca.');
      await refreshList();
    } catch (e) { setError((e as Error).message); }
  }
  async function forgetAll() {
    if (!window.confirm((onLogout ? '¿Borrar tu cuenta y todo tu historial?' : '¿Borrar todo tu historial en este navegador?') + ' Se eliminan tu biblioteca, tus preguntas privadas y tu sesión. No se puede deshacer.')) return;
    try {
      await forgetEverything();
      if (onLogout) return onLogout();
      gate.current.select('forgotten'); setPerson(null); setSelectedId(''); setPeople([]); setView('library'); setShowMethod(false);
      setNotice('Tu historial y tu sesión fueron borrados.'); await refreshList();
    } catch (e) { setError((e as Error).message); }
  }
  const requested: SectionId[] = person ? SECTION_IDS.filter(s => BASE_SECTIONS.includes(s) || !!person.sections[s]?.length) : BASE_SECTIONS;
  const visiblePeople = people.filter(p => normalize([p.identity.fullName, p.identity.jurisdiction, p.identity.discriminator].join(' ')).includes(normalize(filter)) && (libraryStatus === 'all' || (libraryStatus === 'saved' ? !!p.updatedAt : !p.updatedAt)));
  const availableSections = SECTION_IDS.filter(s => BASE_SECTIONS.includes(s) || person?.sections[s] || person?.lastErrors[s]);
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
    const lines = [`# ${person.identity.fullName}`, person.identity.discriminator, person.identity.jurisdiction, '', 'Síntesis asistida por IA. Revisar fuentes y distinguir denuncia, investigación y sentencia. No es una certificación de integridad.', ''];
    for (const section of SECTION_IDS) {
      const snapshot = person.sections[section]?.at(-1);
      if (!snapshot) continue;
      lines.push(`## ${SECTION_LABELS[section]}`, `Consultado: ${date(snapshot.updatedAt)}. ${evidenceLabel[snapshot.content.evidence]}.`, '', snapshot.content.summary, '');
      for (const finding of snapshot.content.findings) lines.push(`- [${LEGAL_LABELS[finding.status]}] ${finding.text}`, ...finding.sourceUrls.map(url => `  Fuente: ${url}`));
      lines.push('', 'Límites:', ...snapshot.content.limitations.map(item => `- ${item}`), '', 'Fuentes:', ...snapshot.content.sources.map(item => `- ${item.title}: ${item.url}`), '');
    }
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `informe-${normalize(person.identity.fullName).replace(/[^a-z0-9]+/g, '-').slice(0, 70)}.md`;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const currentSection = availableSections.includes(activeSection) ? activeSection : 'profile';
  const versions = person?.sections[currentSection] ?? [];
  const latest = versions.at(-1);
  return <div className="app-shell">
    <aside className="app-rail">
      <div className="brand"><span className="brand-mark"><Layers3 size={22} aria-hidden="true" /></span><div>Monitor de Integridad<small>MENDOZA · INVESTIGACIÓN</small></div></div>
      <p className="rail-label">ESPACIO DE TRABAJO</p>
      <nav aria-label="Navegación principal">
        <button className={view === 'library' ? 'nav-item active' : 'nav-item'} onClick={() => setView('library')}><Search size={18} /> Investigaciones</button>
        <button className={view === 'dossier' && reportTab === 'report' ? 'nav-item active' : 'nav-item'} disabled={!person} onClick={() => { setView('dossier'); setReportTab('report'); }}><FileText size={18} /> Expediente</button>
        <button className={view === 'dossier' && reportTab === 'sources' ? 'nav-item active' : 'nav-item'} disabled={!person} onClick={() => { setView('dossier'); setReportTab('sources'); }}><BookOpen size={18} /> Fuentes documentales</button>
      </nav>
      <div className="recent-heading"><p className="rail-label">RECIENTES</p><span>{people.length}</span></div>
      <div className="saved-list">{people.slice(0, 8).map(p => <button key={p.id} className={'saved-person ' + (selectedId === p.id ? 'selected' : '')} onClick={() => void select(p.id)}>
        <span className="person-initial">{p.identity.fullName.slice(0, 1)}</span><span><strong>{p.identity.fullName}</strong><small>{p.identity.discriminator}</small></span>
      </button>)}</div>
      {!people.length && <p className="rail-empty">Las identidades que guardes aparecerán aquí.</p>}
      <div className="rail-bottom"><Shield size={17} />{onLogout ? <div className="account"><span title={email}>{email}</span><button className="text-button logout" onClick={onLogout}>Cerrar sesión</button></div> : <div>Sesión de este navegador<small>Historial privado · sin sincronización</small></div>}</div>
    </aside>
    <div className="main-shell">
      <header className="topbar"><div>Espacio de trabajo <span>/</span> <strong>{view === 'library' ? 'Investigaciones' : 'Expediente'}</strong></div><button className="text-button" onClick={() => setShowMethod(v => !v)} aria-expanded={showMethod}><BookOpen size={16} /> Metodología y privacidad</button></header>
      <main>
        <div className="page-heading"><div><p className="eyebrow">REGISTROS PÚBLICOS</p><h1>{view === 'library' ? 'Investigaciones' : 'Expediente de investigación'}</h1><p>{view === 'library' ? 'Encontrá una identidad, retomá su expediente y revisá sus fuentes.' : 'Hechos, documentos y versiones, en un mismo lugar.'}</p></div><button onClick={() => { setIdentityOpen(value => !value); }} aria-expanded={identityOpen}><Plus size={17} /> Nueva investigación</button></div>
        {showMethod && <section className="card method"><div className="section-title"><h2>Cómo se construye un informe</h2><button className="text-button" onClick={() => setShowMethod(false)}>Cerrar</button></div>
          <p>La IA sintetiza búsquedas por sección. Las fuentes y fechas permiten revisar el respaldo; su presencia no garantiza exactitud. No se asignan porcentajes de integridad ni se certifica cumplimiento de metodologías externas.</p>
          <p>Denuncia, investigación y sentencia son estados distintos. La evidencia insuficiente no demuestra integridad ni culpabilidad. Las versiones anteriores se conservan; los errores no reemplazan resultados válidos.</p>
          <p>Guardar una identidad y abrir datos guardados no consulta Gemini. Investigar envía a Google la identidad y, al actualizar, la versión anterior de la sección. Una pregunta envía su texto y su respuesta previa. No ingreses información sensible.</p>
          {onLogout ? <p>Tu biblioteca y tus preguntas se guardan en el servidor y son las mismas en cualquier dispositivo donde entres con tu cuenta de Google. De Google solo recibimos y guardamos tu correo y un identificador de cuenta. Hay un tope diario de consultas por cuenta.</p> : <p>El historial y las preguntas pertenecen a la sesión de este navegador; los informes de registros públicos se comparten como caché. La sesión no es una cuenta recuperable: no se sincroniza y se pierde al borrar la cookie.</p>}
          <p>Trayectoria: 30 días de vigencia. Situación judicial y preguntas: 1 día. Otras secciones: 7 días. Si el servidor tiene activada la actualización automática, renueva en segundo plano las secciones vencidas de las identidades guardadas; no hace seguimiento de documentos nuevos y el proveedor puede volver a buscar toda una sección.</p>
          <p>{onLogout ? 'Tus datos se conservan hasta que los borres: ' : 'Tu historial privado se elimina solo al vencer tu sesión (90 días). Podés borrarlo antes: '}<button className="text-button" onClick={() => void forgetAll()}><Trash2 size={14} /> {onLogout ? 'Borrar mi cuenta y mis datos' : 'Borrar todo mi historial'}</button></p>
        </section>}
        {error && <div className="alert error" role="alert"><AlertCircle size={19} /><span>{error}</span></div>}
        {notice && <div className="alert notice" role="status">{notice}</div>}
        {identityOpen && <form className="card identity-form" onSubmit={create}>
          <div className="section-title"><div><h2>Nueva identidad</h2><p className="muted">Identificá a la persona antes de consultar fuentes. Este paso solo guarda el registro.</p></div><button type="button" className="text-button" onClick={() => setIdentityOpen(false)}>Cerrar formulario</button></div>
          <div className="identity-fields"><div><label htmlFor="name">Nombre completo</label><input id="name" required minLength={3} maxLength={120} value={identity.fullName} onChange={e => setIdentity({ ...identity, fullName: e.target.value })} placeholder="Nombre y apellido" /></div>
            <div><label htmlFor="jurisdiction">Jurisdicción</label><input id="jurisdiction" required minLength={3} maxLength={120} value={identity.jurisdiction} onChange={e => setIdentity({ ...identity, jurisdiction: e.target.value })} /></div>
            <div><label htmlFor="discriminator">Cargo y período u otro dato distintivo</label><input id="discriminator" required minLength={5} maxLength={240} value={identity.discriminator} onChange={e => setIdentity({ ...identity, discriminator: e.target.value })} placeholder="Ej.: concejala, período 2023–2027" /></div></div>
          <div className="form-footer"><span className="muted">La combinación de estos datos evita mezclar homónimos.</span><button disabled={creating} type="submit">{creating ? 'Guardando…' : 'Guardar / abrir identidad'}</button></div>
        </form>}
        {view === 'library' && <section className="card library">
          <div className="library-heading"><h2>Biblioteca de investigaciones <span className="count-label">{people.length}</span></h2><span className="muted">Lectura local · sin consulta externa</span></div>
          <div className="search-toolbar"><div className="search-field"><label htmlFor="saved-filter">Filtrar por nombre o cargo</label><div><Search size={18} aria-hidden="true" /><input id="saved-filter" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Nombre, cargo o jurisdicción…" /></div></div>
            <div><label htmlFor="library-status">Estado del expediente</label><select id="library-status" value={libraryStatus} onChange={e => setLibraryStatus(e.target.value as 'all' | 'saved' | 'empty')}><option value="all">Todos los registros</option><option value="saved">Con informe guardado</option><option value="empty">Sin informe</option></select></div></div>
          {visiblePeople.length > 0 ? <div className="table-scroll"><table className="people-table"><thead><tr><th>Persona</th><th>Cargo / período</th><th>Última consulta</th><th><span className="sr-only">Acción</span></th></tr></thead><tbody>{visiblePeople.map(p => <tr key={p.id}><td><strong>{p.identity.fullName}</strong><small>{p.identity.jurisdiction}</small></td><td>{p.identity.discriminator}</td><td>{p.updatedAt ? date(p.updatedAt) : 'Sin informe'}</td><td><button className="secondary" aria-label={`Abrir expediente de ${p.identity.fullName}: ${p.identity.discriminator}`} onClick={() => void select(p.id)}>Abrir expediente</button></td></tr>)}</tbody></table></div> : <div className="empty"><Search size={28} /><h2>{people.length ? 'No hay coincidencias guardadas' : 'Elegí una identidad para comenzar'}</h2><p>{people.length ? 'Probá otro nombre, cargo, jurisdicción o estado. Este filtro no busca en internet.' : 'Registrá una identidad para abrir su expediente. La investigación de fuentes se inicia por separado.'}</p>{!people.length && <button className="secondary" onClick={() => setIdentityOpen(true)}>Registrar primera identidad</button>}</div>}
          <div className="library-footer"><span>{visiblePeople.length} de {people.length} registros</span><span>{onLogout ? 'Tu biblioteca está disponible en todos tus dispositivos.' : 'El historial pertenece a esta sesión del navegador.'}</span></div>
        </section>}
        {view === 'dossier' && <div className="reports" aria-busy={loading || busy}>
          {loading && <section className="card" role="status">Cargando el expediente guardado…</section>}
          {person && <>
            <section className="person-header card"><div className="person-heading"><div><span className="eyebrow">IDENTIDAD SELECCIONADA</span><h2>{person.identity.fullName}</h2><p>{person.identity.discriminator}<br /><span className="muted">{person.identity.jurisdiction}</span></p></div><div className="header-actions"><button className="secondary" onClick={downloadReport} disabled={!completedSections}><Download size={16} /> Descargar informe</button><button className="secondary" onClick={() => void forget()} disabled={busy}><Trash2 size={16} /> Quitar de mi biblioteca</button></div></div>
              <div className="record-summary"><span><strong>{completedSections}</strong> de {SECTION_IDS.length} secciones consultadas</span><span><strong>{sources.size}</strong> {sources.size === 1 ? 'fuente registrada' : 'fuentes registradas'}</span><span>Sin puntajes de integridad</span></div>
              <div className="actions"><button disabled={busy} onClick={() => void research(requested)}><RefreshCw size={16} /> Investigar / actualizar vencidas</button><button className="secondary" disabled={busy} onClick={() => void research(EXTRA_SECTIONS)}>Ampliar investigación</button><span className="muted">Estas acciones consultan al proveedor configurado.</span></div>
              {busy && <p role="status" className="muted">Consultando las secciones solicitadas. Podés abrir otra identidad sin mezclar resultados.</p>}
            </section>
            <nav className="report-tabs" aria-label="Vistas del expediente"><button aria-pressed={reportTab === 'report'} onClick={() => setReportTab('report')}><FileText size={17} /> Informe</button><button aria-pressed={reportTab === 'sources'} onClick={() => setReportTab('sources')}><BookOpen size={17} /> Fuentes documentales <span>{sources.size}</span></button><button aria-pressed={reportTab === 'questions'} onClick={() => setReportTab('questions')}><MessageSquare size={17} /> Preguntas privadas</button></nav>
            {reportTab === 'report' && <div className="dossier-grid"><nav className="section-index" aria-label="Secciones del informe"><p className="rail-label">CONTENIDO DEL INFORME</p>{availableSections.map(section => <button key={section} aria-pressed={currentSection === section} onClick={() => setActiveSection(section)}><span>{SECTION_LABELS[section]}</span><small>{activeSections.includes(section) ? 'Actualizando…' : freshnessLabel[person.freshness[section]]}</small></button>)}</nav>
              <section className="card section"><div className="section-title"><h2>{SECTION_LABELS[currentSection]}</h2><span className={'badge ' + person.freshness[currentSection]}>{activeSections.includes(currentSection) ? 'Actualizando…' : freshnessLabel[person.freshness[currentSection]]}</span></div>
                {person.lastErrors[currentSection] && <p className="inline-error">Último intento ({date(person.lastErrors[currentSection]!.at)}): {person.lastErrors[currentSection]!.message}</p>}
                {latest ? <Evidence snapshot={latest} /> : <div className="section-empty"><FileText size={24} /><h3>Esta sección todavía no fue consultada</h3><p>Iniciá su investigación para reunir evidencia y fuentes. La ausencia de datos no demuestra integridad ni culpabilidad.</p></div>}
                <History versions={versions} total={person.historyTotals?.[currentSection]} onMore={() => void loadOlder(currentSection)} loadingMore={loadingOlder} /><button className="text-button refresh-section" disabled={busy} onClick={() => void research([currentSection], !!latest)}><RefreshCw size={15} /> {latest ? 'Reconsultar sección ahora (usa Gemini)' : 'Investigar esta sección'}</button>
              </section></div>}
            {reportTab === 'sources' && <section className="card source-register"><div className="section-title"><div><h2>Registro de fuentes</h2><p className="muted">Referencias únicas de las últimas versiones; su presencia no certifica el respaldo de cada afirmación.</p></div></div>{sources.size ? <div className="table-scroll"><table><thead><tr><th>Documento</th><th>Secciones</th><th>Procedencia</th></tr></thead><tbody>{[...sources.values()].map(source => <tr key={source.url}><td><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a><small>{new URL(source.url).hostname}</small></td><td>{source.sections.join(' · ')}</td><td>{source.grounded ? 'Devuelta por búsqueda' : 'Propuesta por el modelo; verificar'}</td></tr>)}</tbody></table></div> : <p className="muted">Todavía no hay fuentes guardadas. Investigá una sección del expediente.</p>}</section>}
            {reportTab === 'questions' && <section className="card"><div className="section-title"><div><h2>Preguntas sobre fuentes oficiales</h2><p className="muted">Son privadas para la sesión de este navegador y no se incluyen en la descarga del informe público.</p></div></div><form className="question-form" onSubmit={e => void ask(e)}><label htmlFor="question">Pregunta para {person.identity.fullName}</label><textarea id="question" required minLength={3} maxLength={1000} value={question} onChange={e => setQuestion(e.target.value)} placeholder="¿Qué documento oficial respalda este dato?" /><button disabled={busy || question.trim().length < 3}><Send size={16} /> Consultar / reutilizar respuesta</button></form>
              {Object.entries(person.questions).map(([key, q]) => <article className="question-entry" key={key}><h3>{q.question}</h3><span className={'badge ' + person.questionFreshness[key]}>{freshnessLabel[person.questionFreshness[key]]}</span>{q.lastError && <p className="inline-error">{q.lastError.message}</p>}{q.versions.at(-1) && <Evidence snapshot={q.versions.at(-1)!} />}<History versions={q.versions} /><button className="text-button" disabled={busy} onClick={() => void ask(undefined, q.question, true)}>Actualizar esta respuesta (usa Gemini)</button></article>)}</section>}
          </>}
        </div>}
        <footer><span>Monitor de Integridad Pública · Mendoza</span><span>Síntesis asistida · Fuentes y revisión humana</span></footer>
      </main>
    </div>
  </div>;
}
