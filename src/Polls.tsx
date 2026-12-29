import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { PublishedPoll } from '../shared/contracts';
import { BATCH, MAX_OPTIONS, type Blackout, type NewPoll, type PollsPage, type PollView } from '../shared/polls';
import { addElection, castVote, closePoll, createPoll, deletePoll, getPolls, removeElection } from './services/geminiService';
import { date, day, plainDate } from './format';

function Bars({ items }: { items: { name: string; note?: string | null; percent: number; detail?: string }[] }) {
  return <ul className="bars">{items.map((item, i) => <li key={i}>
    <div className="case-head"><span>{item.name}{item.note && <small> {item.note}</small>}</span><strong>{item.percent.toLocaleString('es-AR', { maximumFractionDigits: 1 })} %{item.detail && <small> {item.detail}</small>}</strong></div>
    <svg className="gauge-bar" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="4" className="track" /><rect width={item.percent} height="4" className="fill" /></svg>
  </li>)}</ul>;
}
const unknown = 'No informado';
/** Ficha de una encuesta publicada: la ley pide citar la fuente y el detalle técnico del trabajo. */
export function PublishedPollCard({ poll }: { poll: PublishedPoll }) {
  const missing = !poll.sponsor || !poll.fieldwork || !poll.sample || poll.margin === null;
  return <div className="published-poll"><h4>{poll.pollster}</h4>
    <Bars items={poll.results} />
    <dl><div><dt>Fechas</dt><dd>{poll.fieldwork ?? unknown}</dd></div><div><dt>Casos</dt><dd>{poll.sample?.toLocaleString('es-AR') ?? unknown}</dd></div>
      <div><dt>Margen de error</dt><dd>{poll.margin === null ? unknown : '± ' + poll.margin.toLocaleString('es-AR') + ' puntos'}</dd></div><div><dt>Quién la encargó</dt><dd>{poll.sponsor ?? unknown}</dd></div></dl>
    {missing && <p className="muted">Ficha incompleta: tomala con más cuidado.</p>}
  </div>;
}
export const PollsNote = () => <p className="muted">Una encuesta mide opiniones en un momento, no conducta. No cambia el medidor ni el veredicto.</p>;
export function BlackoutNote({ blackout }: { blackout: Blackout }) {
  return <div className="alert notice"><span><strong>Veda electoral ({blackout.election}).</strong> No mostramos encuestas hasta el {date(blackout.until)}.</span></div>;
}

function Poll({ poll, blackout, admin, act }: { poll: PollView; blackout: boolean; admin: boolean; act: (task: () => Promise<void>, done: string) => Promise<void> }) {
  const [choice, setChoice] = useState('');
  const voting = poll.open && !poll.voted && !blackout, shown = poll.options.every(o => o.votes !== null);
  return <article className="panel poll" aria-label={poll.office}><h2>{poll.office}</h2>
    <p className="muted">{poll.jurisdiction} · {poll.open ? 'Cierra el ' + day(poll.closesAt) : 'Cerró el ' + day(poll.closesAt)} · {poll.total ? poll.total + ' votos contados' : 'Menos de ' + BATCH + ' votos'}</p>
    {voting ? <form onSubmit={e => { e.preventDefault(); void act(() => castVote(poll.id, choice), 'Tu voto quedó registrado.'); }}>
      <fieldset className="picker"><legend>Si la elección fuera hoy, ¿a quién votarías?</legend>
        {poll.options.map(o => <label key={o.id}><input type="radio" name={poll.id} required value={o.id} checked={choice === o.id} onChange={() => setChoice(o.id)} /><span><strong>{o.name}</strong>{o.party && <small>{o.party}</small>}</span></label>)}
      </fieldset>
      <div className="form-footer"><button disabled={!choice}>Votar</button><span className="muted">Un voto por cuenta. No se puede cambiar y no guardamos a quién elegiste.</span></div>
    </form> : <>
      {poll.voted && <p>Ya votaste en esta encuesta.</p>}
      {shown ? <><Bars items={poll.options.map(o => ({ name: o.name, note: o.party, percent: o.votes! / poll.total * 100, detail: '(' + o.votes + ')' }))} /><p className="muted">{poll.open ? 'Se actualiza cada ' + BATCH + ' votos, para cuidar el secreto.' : 'Pueden faltar hasta cuatro votos finales, para cuidar el secreto.'}</p></>
        : <><p>{poll.options.map(o => o.name).join(', ')}</p>{!blackout && <p className="muted">{poll.open || poll.total ? 'Los resultados aparecen a partir de ' + BATCH + ' votos.' : 'Cerró con menos de ' + BATCH + ' votos: no mostramos el resultado para cuidar el secreto del voto.'}</p>}</>}
    </>}
    {admin && <div className="cell-actions">{poll.open && <button className="secondary" onClick={() => { if (window.confirm('¿Cerrar la votación ahora? No se puede volver a abrir.')) void act(() => closePoll(poll.id), 'Encuesta cerrada.'); }}>Cerrar votación</button>}
      <button className="danger" onClick={() => { if (window.confirm('¿Borrar esta encuesta y todos sus votos? No se puede deshacer.')) void act(() => deletePoll(poll.id), 'Encuesta borrada.'); }}><Trash2 size={16} aria-hidden="true" /> Borrar</button></div>}
  </article>;
}
const emptyPoll = () => ({ office: '', jurisdiction: 'Mendoza', closesOn: '', options: [{ name: '', party: '' }, { name: '', party: '' }] });
function Admin({ page, act }: { page: PollsPage; act: (task: () => Promise<void>, done: string) => Promise<void> }) {
  const [form, setForm] = useState(emptyPoll), [election, setElection] = useState({ name: '', date: '' });
  const setOption = (i: number, change: Partial<{ name: string; party: string }>) => setForm(f => ({ ...f, options: f.options.map((o, j) => j === i ? { ...o, ...change } : o) }));
  function create(e: FormEvent) {
    e.preventDefault();
    const input: NewPoll = { ...form, options: form.options.map(o => ({ name: o.name, party: o.party.trim() || null })) };
    void act(async () => { await createPoll(input); setForm(emptyPoll()); }, 'Encuesta creada.');
  }
  return <section className="panel poll-admin" aria-label="Administración"><h2>Administración</h2>
    <details><summary>Crear una encuesta</summary><form onSubmit={create}>
      <div className="identity-fields">
        <div><label htmlFor="poll-office">Cargo en disputa</label><input id="poll-office" required minLength={3} maxLength={120} value={form.office} onChange={e => setForm({ ...form, office: e.target.value })} placeholder="Ej.: Intendencia" /></div>
        <div><label htmlFor="poll-place">Lugar</label><input id="poll-place" required minLength={3} maxLength={120} value={form.jurisdiction} onChange={e => setForm({ ...form, jurisdiction: e.target.value })} /></div>
        <div><label htmlFor="poll-close">Último día para votar</label><input id="poll-close" type="date" required value={form.closesOn} onChange={e => setForm({ ...form, closesOn: e.target.value })} /></div>
      </div>
      {form.options.map((o, i) => <div className="poll-option" key={i}>
        <div><label htmlFor={'option-' + i}>Candidato {i + 1}</label><input id={'option-' + i} required minLength={3} maxLength={120} value={o.name} onChange={e => setOption(i, { name: e.target.value })} /></div>
        <div><label htmlFor={'party-' + i}>Partido de candidato {i + 1} (opcional)</label><input id={'party-' + i} minLength={2} maxLength={120} value={o.party} onChange={e => setOption(i, { party: e.target.value })} /></div>
        {form.options.length > 2 && <button type="button" className="secondary" aria-label={'Quitar candidato ' + (i + 1)} onClick={() => setForm(f => ({ ...f, options: f.options.filter((_, j) => j !== i) }))}><Trash2 size={16} aria-hidden="true" /></button>}
      </div>)}
      <div className="form-footer"><button>Publicar encuesta</button>{form.options.length < MAX_OPTIONS && <button type="button" className="secondary" onClick={() => setForm(f => ({ ...f, options: [...f.options, { name: '', party: '' }] }))}><Plus size={16} aria-hidden="true" /> Agregar candidato</button>}<span className="muted">Los candidatos no se pueden cambiar después de publicar.</span></div>
    </form></details>
    <details><summary>Fechas de elecciones ({page.elections.length})</summary>
      <p>Ocho días antes de cada fecha cargada, la app oculta las encuestas y frena la votación. Vuelve a las 21 del día de la elección.</p>
      {page.elections.length > 0 && <ul className="cases">{page.elections.map(e => <li key={e.id}><div className="case-head"><span>{e.name} · {plainDate(e.date)}</span><button className="text-button" onClick={() => { if (window.confirm('¿Quitar esta fecha? Las encuestas dejarán de ocultarse por esa elección.')) void act(() => removeElection(e.id), 'Fecha quitada.'); }}>Quitar</button></div></li>)}</ul>}
      <form onSubmit={e => { e.preventDefault(); void act(async () => { await addElection(election); setElection({ name: '', date: '' }); }, 'Fecha cargada.'); }}><div className="poll-option">
        <div><label htmlFor="election-name">Elección</label><input id="election-name" required minLength={3} maxLength={120} value={election.name} onChange={e => setElection({ ...election, name: e.target.value })} /></div>
        <div><label htmlFor="election-date">Fecha</label><input id="election-date" type="date" required value={election.date} onChange={e => setElection({ ...election, date: e.target.value })} /></div></div>
        <div className="form-footer"><button className="secondary">Cargar fecha</button></div></form>
    </details>
    {!page.elections.length && <p className="inline-error">No hay fechas de elecciones cargadas: la veda no se va a aplicar sola.</p>}
  </section>;
}
export function Polls() {
  const [page, setPage] = useState<PollsPage | null>(null), [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const load = () => getPolls().then(setPage, e => setError((e as Error).message));
  useEffect(() => { void load(); }, []);
  async function act(task: () => Promise<void>, done: string) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await task(); setNotice(done); } catch (e) { setError((e as Error).message); }
    await load(); setBusy(false);
  }
  return <div className="polls" aria-busy={busy}><h1>Encuestas</h1>
    <p className="lead">Votan quienes usan esta app y quieren participar. No es una muestra representativa: no sirve para saber quién va a ganar.</p>
    {error && <div className="alert error" role="alert"><span>{error}</span></div>}{notice && <div className="alert notice" role="status">{notice}</div>}
    {!page && !error && <p role="status">Cargando…</p>}
    {page && <>{page.blackout && <BlackoutNote blackout={page.blackout} />}
      {page.admin && <Admin page={page} act={act} />}
      {page.polls.map(p => <Poll key={p.id} poll={p} blackout={!!page.blackout} admin={page.admin} act={act} />)}
      {!page.polls.length && <div className="empty"><h2>Todavía no hay encuestas</h2><p>{page.admin ? 'Creá la primera desde Administración.' : 'Cuando se publique una, vas a poder votar acá.'}</p></div>}
      <p className="muted">Las encuestas de consultoras y medios sobre cada persona están en su informe, en “Encuestas y sondeos”.</p></>}
  </div>;
}
