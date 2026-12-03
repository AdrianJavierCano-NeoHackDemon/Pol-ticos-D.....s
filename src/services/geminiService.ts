import type { Identity, PersonView, PersonSummary, SectionId, ResearchResult, VersionsPage } from '../../shared/contracts';
async function api<T>(url: string, data?: unknown, signal?: AbortSignal, method?: 'DELETE'): Promise<T> {
  const write = data !== undefined || method === 'DELETE';
  const response = await fetch('/api' + url, {
    method: method ?? (data === undefined ? 'GET' : 'POST'), signal,
    headers: write ? { 'Content-Type': 'application/json', 'X-Requested-With': 'integrity-monitor' } : undefined,
    body: write ? JSON.stringify(data ?? {}) : undefined,
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'No se pudo completar la solicitud');
  return result as T;
}
export const listPeople = () => api<PersonSummary[]>('/people');
export const createPerson = (identity: Identity) => api<PersonView>('/people', identity);
export const getPerson = (id: string, signal?: AbortSignal) => api<PersonView>('/people/' + encodeURIComponent(id), undefined, signal);
export const researchPerson = (id: string, sections: SectionId[], force = false) =>
  api<ResearchResult>('/people/' + encodeURIComponent(id) + '/research', { sections, force });
export const askQuestion = (id: string, question: string, force = false) =>
  api<{ person: PersonView; questionKey: string; reused: boolean }>('/people/' + encodeURIComponent(id) + '/questions', { question, force });
export const getVersions = (id: string, section: SectionId, before?: string) =>
  api<VersionsPage>('/people/' + encodeURIComponent(id) + '/sections/' + section + '/versions' + (before ? '?before=' + encodeURIComponent(before) : ''));
export const forgetPerson = (id: string) => api<void>('/people/' + encodeURIComponent(id), undefined, undefined, 'DELETE');
export const forgetEverything = () => api<void>('/session', undefined, undefined, 'DELETE');
