import type { Identity, PersonView, PersonSummary, SectionId, ResearchResult } from '../../shared/contracts';
async function api<T>(url: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api' + url, {
    method: data === undefined ? 'GET' : 'POST', signal,
    headers: data === undefined ? undefined : { 'Content-Type': 'application/json', 'X-Requested-With': 'integrity-monitor' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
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
