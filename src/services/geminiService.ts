import type { Election, NewPoll, PollsPage } from '../../shared/polls';
import type { Identity, PersonView, PersonSummary, SectionId, ResearchResult, VersionsPage } from '../../shared/contracts';
export const ACCESS_LOST = 'access-lost';
async function api<T>(url: string, data?: unknown, signal?: AbortSignal, method?: 'DELETE'): Promise<T> {
  const write = data !== undefined || method === 'DELETE';
  const response = await fetch('/api' + url, {
    method: method ?? (data === undefined ? 'GET' : 'POST'), signal,
    headers: write ? { 'Content-Type': 'application/json', 'X-Requested-With': 'integrity-monitor' } : undefined,
    body: write ? JSON.stringify(data ?? {}) : undefined,
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json();
  // La sesión venció o se cerró en otro lado: la pantalla de acceso vuelve a aparecer.
  if (response.status === 401) window.dispatchEvent(new Event(ACCESS_LOST));
  if (!response.ok) throw new Error(result.error || 'No se pudo completar la solicitud');
  return result as T;
}
export const getAccess = () => api<{ required: boolean; email: string | null; admin: boolean }>('/access');
export const logout = () => api<void>('/logout', {});
export const listPeople = () => api<PersonSummary[]>('/people');
export const createPerson = (identity: Identity) => api<PersonView>('/people', identity);
export const getPerson = (id: string, signal?: AbortSignal) => api<PersonView>('/people/' + encodeURIComponent(id), undefined, signal);
export const researchPerson = (id: string, sections: SectionId[], force = false) =>
  api<ResearchResult>('/people/' + encodeURIComponent(id) + '/research', { sections, force });
export const askQuestion = (id: string, question: string, force = false) =>
  api<{ person: PersonView; questionKey: string; reused: boolean }>('/people/' + encodeURIComponent(id) + '/questions', { question, force });
export const getVersions = (id: string, section: SectionId, before?: string) =>
  api<VersionsPage>('/people/' + encodeURIComponent(id) + '/sections/' + section + '/versions' + (before ? '?before=' + encodeURIComponent(before) : ''));
export const setWithdrawn = (id: string, withdrawn: boolean) => api<PersonView>('/people/' + encodeURIComponent(id) + (withdrawn ? '/withdraw' : '/restore'), {});
export const forgetPerson = (id: string) => api<void>('/people/' + encodeURIComponent(id), undefined, undefined, 'DELETE');
export const forgetEverything = () => api<void>('/session', undefined, undefined, 'DELETE');
export const getPolls = () => api<PollsPage>('/polls');
export const castVote = (id: string, option: string) => api<void>('/polls/' + id + '/vote', { option });
export const createPoll = (poll: NewPoll) => api<void>('/polls', poll);
export const closePoll = (id: string) => api<void>('/polls/' + id + '/close', {});
export const deletePoll = (id: string) => api<void>('/polls/' + id, undefined, undefined, 'DELETE');
export const addElection = (election: Omit<Election, 'id'>) => api<void>('/elections', election);
export const removeElection = (id: string) => api<void>('/elections/' + id, undefined, undefined, 'DELETE');
