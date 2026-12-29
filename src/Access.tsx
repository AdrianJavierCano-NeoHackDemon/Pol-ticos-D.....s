import { useEffect, useState } from 'react';
import { AlertCircle, Layers3 } from 'lucide-react';
import App from './App';
import { ACCESS_LOST, getAccess, logout } from './services/geminiService';

type State = { kind: 'loading' | 'open' | 'locked' | 'failed' } | { kind: 'account'; email: string };
const RESULTS: Record<string, string> = {
  cancelado: 'No se completó el ingreso con Google.',
  limite: 'Demasiados ingresos seguidos. Esperá 15 minutos.',
  error: 'No pudimos confirmar tu cuenta con Google. Intentá de nuevo.',
};
export function Access() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [error, setError] = useState(() => RESULTS[new URLSearchParams(window.location.search).get('ingreso') ?? ''] ?? '');
  const check = () => getAccess().then(a => setState(!a.required ? { kind: 'open' } : a.email ? { kind: 'account', email: a.email } : { kind: 'locked' }), () => setState({ kind: 'failed' }));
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
  if (state.kind === 'open') return <App />;
  if (state.kind === 'account') return <App email={state.email} onLogout={() => void leave()} />;
  return <main className="access-page"><div className="card access-card">
    <span className="brand-mark"><Layers3 size={22} aria-hidden="true" /></span>
    <h1>Monitor de Integridad</h1>
    {state.kind === 'loading' && <p role="status" className="muted">Cargando…</p>}
    {state.kind === 'failed' && <><p role="alert">No se pudo conectar con el servidor.</p><button onClick={() => { setState({ kind: 'loading' }); void check(); }}>Reintentar</button></>}
    {state.kind === 'locked' && <>
      <p>Investigá registros públicos de funcionarios de Mendoza, con sus fuentes.</p>
      {error && <div className="alert error" role="alert"><AlertCircle size={19} /><span>{error}</span></div>}
      <a className="button-link" href="/api/login">Entrar con Google</a>
      <p className="muted">Guardamos tu correo y tus búsquedas. Podés borrar tu cuenta cuando quieras.</p>
    </>}
  </div></main>;
}
