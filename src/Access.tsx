import { useEffect, useState } from 'react';
import { AlertCircle, Layers3 } from 'lucide-react';
import App, { Status } from './App';
import { Disclaimer, Impartiality } from './Legal';
import { ACCESS_LOST, getAccess, logout } from './services/geminiService';

type State = { kind: 'loading' | 'open' | 'locked' | 'failed' } | { kind: 'account'; email: string; admin: boolean };
const RESULTS: Record<string, string> = {
  cancelado: 'No se completó el ingreso con Google.',
  limite: 'Demasiados ingresos seguidos. Esperá 15 minutos.',
  error: 'No pudimos confirmar tu cuenta con Google. Intentá de nuevo.',
};
export function Access() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [error, setError] = useState(() => RESULTS[new URLSearchParams(window.location.search).get('ingreso') ?? ''] ?? '');
  const check = () => getAccess().then(a => setState(!a.required ? { kind: 'open' } : a.email ? { kind: 'account', email: a.email, admin: a.admin } : { kind: 'locked' }), () => setState({ kind: 'failed' }));
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
    const lost = () => { setState({ kind: 'locked' }); setError('Tu sesión terminó. Entrá de nuevo.'); };
    window.addEventListener(ACCESS_LOST, lost); void check();
    return () => window.removeEventListener(ACCESS_LOST, lost);
  }, []);
  async function leave() {
    try { await logout(); setError(''); setState({ kind: 'locked' }); }
    catch { window.alert('No se pudo cerrar la sesión. Revisá tu conexión e intentá de nuevo.'); }
  }
  if (state.kind === 'open') return <App admin />;
  if (state.kind === 'account') return <App email={state.email} admin={state.admin} onLogout={() => void leave()} />;
  return <main className="access-page"><div className="access-content">
    <div className="brand"><Layers3 size={22} aria-hidden="true" /><span>Monitor de Integridad <small>Mendoza</small></span></div>
    <h1>Qué dicen los registros públicos sobre quienes te gobiernan</h1>
    <p className="lead">Escribí el nombre de un funcionario y reunimos lo publicado sobre su trayectoria, su patrimonio y su situación judicial, con el enlace a cada fuente.</p>
    {state.kind === 'loading' && <p role="status" className="muted">Cargando…</p>}
    {state.kind === 'failed' && <><p role="alert">No se pudo conectar con el servidor. Revisá tu conexión.</p><button onClick={() => { setState({ kind: 'loading' }); void check(); }}>Reintentar</button></>}
    {state.kind === 'locked' && <>
      {error && <div className="alert error" role="alert"><AlertCircle size={19} aria-hidden="true" /><span>{error}</span></div>}
      <a className="button-link" href="/api/login">Entrar con Google</a>
      <p className="muted">Guardamos tu correo y tus búsquedas. Podés borrar tu cuenta cuando quieras.</p>
    </>}
    <dl className="legend"><div><dt><Status status="allegation" /></dt><dd>Alguien lo afirma. No está probado.</dd></div><div><dt><Status status="investigation" /></dt><dd>La Justicia lo investiga. No hay decisión.</dd></div><div><dt><Status status="judgment" /></dt><dd>Hay una decisión judicial.</dd></div></dl>
    <p className="muted">No es lo mismo una denuncia que una sentencia: cada dato lleva su etiqueta.</p>
    <div className="access-legal"><details><summary>Descargo de responsabilidad</summary><Disclaimer /></details><details><summary>Sin sesgo político</summary><Impartiality /></details></div>
  </div></main>;
}
