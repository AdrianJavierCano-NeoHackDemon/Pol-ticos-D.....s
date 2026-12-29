import { createHash, randomUUID } from 'node:crypto';
import {
  SECTION_IDS, PROMPT_VERSION, HISTORY_PAGE, cleanText, matchingWithdrawals, nameKey, normalize, type SectionId, type Identity, type Person,
  type PersonView, type Snapshot, type ProviderResult, type Freshness, type ResearchResult, type VersionsPage,
} from '../shared/contracts.js';
import { blackout } from '../shared/polls.js';
import type { CallBudget, Store } from './storage.js';
import { identityId } from './store.js';
import { validateResult } from './evidence.js';
import { diagnosticFrom, DEFERRABLE_CODES } from './errors.js';

export interface ProviderRequest {
  identity: Identity; section?: SectionId; question?: string;
  previous?: Snapshot; since: string | null; pollBlackout?: boolean;
}
export interface Provider { model: string; research(request: ProviderRequest): Promise<ProviderResult> }
export const TTL_MS: Record<SectionId, number> = {
  profile: 30 * 86400000, assets: 7 * 86400000, legal: 86400000,
  transparency: 7 * 86400000, interests: 7 * 86400000, funding: 7 * 86400000, decisions: 7 * 86400000, polls: 2 * 86400000,
};
const QUESTION_TTL = 86400000;
const MAX_SAVED = 200;

export class ResearchService {
  private flights = new Map<string, Promise<void>>();
  constructor(readonly store: Store, readonly provider: Provider, readonly now = () => Date.now(), private budget: CallBudget = { hour: 60 }) {}
  private freshness(snapshot?: Snapshot): Freshness {
    if (!snapshot) return 'missing';
    return snapshot.promptVersion === PROMPT_VERSION && snapshot.model === this.provider.model &&
      Date.parse(snapshot.expiresAt) > this.now() ? 'fresh' : 'stale';
  }
  async pollBlackout() { return blackout(await this.store.polls.elections(), this.now()); }
  private async withdrawnAt(identity: Identity): Promise<string | undefined> {
    const all = await this.store.withdrawals();
    return matchingWithdrawals(identity.fullName, all.keys()).map(key => all.get(key)!).sort()[0];
  }
  private assertAvailable(person: PersonView) {
    if (person.withdrawnAt) throw Object.assign(new Error('Informe retirado'), { status: 409, code: 'REPORT_WITHDRAWN' });
  }
  /** Retira o repone el informe de una persona para todas las cuentas. No borra nada: reponerlo lo vuelve a mostrar. */
  async setWithdrawn(id: string, withdrawn: boolean, owner = 'local') {
    const { fullName } = (await this.view(id, owner)).identity;
    if (withdrawn) await this.store.withdraw(nameKey(fullName), new Date(this.now()).toISOString());
    else for (const key of matchingWithdrawals(fullName, (await this.store.withdrawals()).keys())) await this.store.restore(key);
    return this.view(id, owner);
  }
  /** `skipSaved` es para el proceso interno de actualización, que opera sobre la caché pública sin sesión. */
  async view(id: string, owner = 'local', options: { historyLimit?: number; skipSaved?: boolean } = {}): Promise<PersonView> {
    if (!options.skipSaved && !await this.store.isSaved(id, owner)) throw Object.assign(new Error('Identidad no encontrada'), { status: 404 });
    const p = await this.store.get(id, owner, options.historyLimit ?? HISTORY_PAGE);
    if (!p) throw Object.assign(new Error('Identidad no encontrada'), { status: 404 });
    p.questions = Object.fromEntries(Object.entries(p.questions).filter(([key]) => key.startsWith(owner + ':')).map(([key, value]) => [key.slice(owner.length + 1), value]));
    const withdrawnAt = await this.withdrawnAt(p.identity);
    if (withdrawnAt) return { ...p, withdrawnAt, sections: {}, questions: {}, lastErrors: {}, historyTotals: {}, questionFreshness: {},
      freshness: Object.fromEntries(SECTION_IDS.map(s => [s, 'fresh'])) as PersonView['freshness'] };
    const veda = await this.pollBlackout();
    if (veda) { delete p.sections.polls; delete p.historyTotals?.polls; delete p.lastErrors.polls; }
    return { ...p, pollBlackout: veda,
      // Durante la veda la sección figura al día para que nadie gaste una consulta que se va a rechazar.
      freshness: Object.fromEntries(SECTION_IDS.map(s => [s, veda && s === 'polls' ? 'fresh' : this.freshness(p.sections[s]?.at(-1))])) as PersonView['freshness'],
      questionFreshness: Object.fromEntries(Object.entries(p.questions).map(([key, q]) => [key, this.freshness(q.versions.at(-1))])),
    };
  }
  async create(identity: Identity, owner = 'local') {
    if ((await this.store.summaries(owner)).length >= MAX_SAVED && !await this.store.isSaved(identityId(identity), owner))
      throw Object.assign(new Error('Biblioteca llena'), { status: 400, code: 'LIBRARY_FULL' });
    const p = await this.store.create(identity, new Date(this.now()).toISOString(), owner);
    return this.view(p.id, owner);
  }
  async list(owner = 'local') {
    return (await this.store.summaries(owner)).sort((a, b) => a.identity.fullName.localeCompare(b.identity.fullName));
  }
  private snapshot(result: ProviderResult, ttl: number, section?: SectionId): Snapshot {
    const validated = validateResult(cleanText(result));
    // La veda retira la sección de encuestas entera: una ficha en otro tema quedaría a la vista.
    if (section !== 'polls') for (const finding of validated.content.findings) finding.poll = null;
    return { ...validated, revision: randomUUID(), updatedAt: new Date(this.now()).toISOString(),
      expiresAt: new Date(this.now() + ttl).toISOString(), promptVersion: PROMPT_VERSION };
  }
  private once(key: string, task: () => Promise<void>): Promise<void> {
    const previous = this.flights.get(key);
    if (previous) return previous;
    const operation = Promise.resolve().then(task).finally(() => this.flights.delete(key));
    this.flights.set(key, operation);
    return operation;
  }
  async research(id: string, sections: SectionId[], force = false, owner = 'local', system = false): Promise<ResearchResult> {
    const view = () => this.view(id, owner, { skipSaved: system });
    const initial = await view(); this.assertAvailable(initial);
    const updated: SectionId[] = [], reused: SectionId[] = [], errors: ResearchResult['errors'] = [];
    await Promise.all([...new Set(sections)].map(async section => {
      try {
        // Cada dueño tiene su propio vuelo: el tope agotado de uno no se informa como error de otro.
        // El bloqueo del almacén sigue evitando consultas simultáneas de la misma sección.
        await this.once(owner + ':' + id + ':' + section, () => this.store.withLock(id + ':' + section, async () => {
          const current = await view();
          this.assertAvailable(current);
          if (section === 'polls' && current.pollBlackout) throw Object.assign(new Error('Veda electoral'), { code: 'POLL_BLACKOUT' });
          const changedWhileWaiting = current.sections[section]?.at(-1)?.revision !== initial.sections[section]?.at(-1)?.revision;
          if ((!force || changedWhileWaiting) && current.freshness[section] === 'fresh') { reused.push(section); return; }
          const previous = current.sections[section]?.at(-1);
          try {
            const result = await this.store.withProviderPermit(owner, this.budget, () => this.provider.research({
              identity: current.identity, section, previous, since: previous?.updatedAt ?? null,
            }));
            const snapshot = this.snapshot(result, TTL_MS[section], section);
            await this.store.update(id, p => {
              (p.sections[section] ??= []).push(snapshot); delete p.lastErrors[section];
            });
          } catch (error) {
            // Quedarse sin cupo no es un dato del informe, que es compartido entre cuentas.
            if (DEFERRABLE_CODES.has((error as { code?: string })?.code ?? '')) throw error;
            await this.store.update(id, p => { p.lastErrors[section] = {
              at: new Date(this.now()).toISOString(), message: publicError(error), diagnostic: diagnosticFrom(error),
            }; });
            throw error;
          }
        }, system ? 60000 : undefined));
        const after = await view();
        if (after.sections[section]?.at(-1)?.revision !== initial.sections[section]?.at(-1)?.revision) updated.push(section);
        else if (!reused.includes(section)) reused.push(section);
      } catch (error) { errors.push({ section, message: publicError(error), code: (error as { code?: string })?.code }); }
    }));
    return { person: await view(), updated, reused, errors };
  }
  async ask(id: string, question: string, force = false, owner = 'local') {
    const initial = await this.view(id, owner); this.assertAvailable(initial);
    const key = createHash('sha256').update(normalize(question)).digest('hex');
    let reused = false;
    await this.once(id + ':q:' + owner + ':' + key, () => this.store.withLock(id + ':q:' + owner + ':' + key, async () => {
      const current = await this.view(id, owner); this.assertAvailable(current);
      const changedWhileWaiting = current.questions[key]?.versions.at(-1)?.revision !== initial.questions[key]?.versions.at(-1)?.revision;
      if ((!force || changedWhileWaiting) && current.questionFreshness[key] === 'fresh') { reused = true; return; }
      if (!current.questions[key] && Object.keys(current.questions).length >= 100)
        throw Object.assign(new Error('Límite de 100 preguntas guardadas por identidad alcanzado'), { status: 400 });
      const previous = current.questions[key]?.versions.at(-1);
      try {
        const result = await this.store.withProviderPermit(owner, this.budget, () => this.provider.research({ identity: current.identity, question, previous, since: previous?.updatedAt ?? null, pollBlackout: !!current.pollBlackout }));
        const snapshot = this.snapshot(result, QUESTION_TTL);
        await this.store.update(id, p => {
          const entry = p.questions[owner + ':' + key] ??= { question, versions: [] };
          entry.versions.push(snapshot); delete entry.lastError;
        }, owner);
      } catch (error) {
        await this.store.update(id, p => {
          const entry = p.questions[owner + ':' + key] ??= { question, versions: [] };
          entry.lastError = { at: new Date(this.now()).toISOString(), message: publicError(error), diagnostic: diagnosticFrom(error) };
        }, owner);
        throw error;
      }
    }));
    return { person: await this.view(id, owner), questionKey: key, reused };
  }
  /** Versiones anteriores de una sección, por páginas. Solo para identidades guardadas por la sesión. */
  async versions(id: string, section: SectionId, owner: string, before?: string, limit = HISTORY_PAGE): Promise<VersionsPage> {
    if (!await this.store.isSaved(id, owner)) throw Object.assign(new Error('Identidad no encontrada'), { status: 404 });
    const person = await this.store.get(id, owner, 1);
    if ((person && await this.withdrawnAt(person.identity)) || (section === 'polls' && await this.pollBlackout())) return { versions: [], hasMore: false };
    return this.store.versions(id, section, before, limit);
  }
  /** Quita una identidad de la biblioteca de la sesión junto con sus preguntas privadas. */
  async forget(id: string, owner: string) {
    if (!await this.store.isSaved(id, owner)) throw Object.assign(new Error('Identidad no encontrada'), { status: 404 });
    return this.store.deleteOwnerData(owner, id);
  }
  /** Borra todo el historial privado de la sesión y la propia sesión. */
  forgetAll(owner: string) { return this.store.deleteOwnerData(owner); }
  /** Retención: sesiones vencidas con su historial privado y tareas viejas. */
  purge() { return this.store.purgeExpired(new Date(this.now()).toISOString()); }
  async idle() { await Promise.allSettled([...this.flights.values()]); }
}
export function publicError(error: unknown): string {
  const code = (error as { code?: string })?.code;
  const messages: Record<string, string> = {
    GEMINI_NETWORK: 'No se pudo completar la conexión con Gemini. El diagnóstico conserva el código de transporte sin datos sensibles.',
    GEMINI_SERVER: 'Gemini devolvió un error de servidor (HTTP 5xx). No se reintentó automáticamente.',
    GEMINI_UNAVAILABLE: 'No se pudo completar la consulta a Gemini. La etapa quedó registrada; la causa específica no pudo clasificarse.',
    GEMINI_RESPONSE_INCOMPLETE: 'Gemini no entregó una respuesta final completa: pudo quedar bloqueada o truncada. Se registró el motivo de finalización.',
    GEMINI_RESPONSE_EMPTY: 'Gemini devolvió una respuesta vacía o fuera de los límites de tamaño permitidos.',
    GEMINI_OUTPUT_JSON: 'Gemini respondió con texto que no es JSON válido. No se guardó como informe.',
    GEMINI_OUTPUT_SCHEMA: 'La respuesta de Gemini no cumple la estructura requerida. No se guardó como informe.',
    GEMINI_LOCAL_QUEUE: 'La cola local del proveedor está llena. No se envió esta consulta.',
    REPORT_WITHDRAWN: 'Este informe fue retirado por un reclamo. No se puede consultar ni volver a generar.',
    POLL_BLACKOUT: 'Durante la veda electoral no se buscan ni se muestran encuestas.',
    PROVIDER_BUSY: 'Hay mucha gente investigando en este momento. Probá de nuevo en unos minutos; lo que ya se encontró quedó guardado.',
    ACCOUNT_HOURLY_BUDGET: 'Usaste tu parte de consultas de esta hora. Los informes guardados siguen disponibles; probá de nuevo en un rato.',
    LIBRARY_FULL: 'Tu biblioteca llegó al máximo de ' + MAX_SAVED + ' personas. Quitá alguna para agregar otra.',
    ACCOUNT_DAILY_BUDGET: 'Usaste todas tus consultas de hoy. Los informes guardados siguen disponibles; probá de nuevo mañana.',
    GEMINI_LOCAL_BUDGET: 'Se alcanzó el límite local de consultas. No se envió esta consulta.',
    EVIDENCE_IDENTITY: 'El proveedor no pudo confirmar la identidad seleccionada. Se conserva el informe anterior.',
    EVIDENCE_REFERENCE: 'La respuesta cita referencias que no aparecen entre sus fuentes. No se guardó como informe válido.',
    EVIDENCE_GROUNDING: 'Hay hallazgos sin respaldo en las fuentes devueltas por la búsqueda. No se guardó como informe válido.',
    EVIDENCE_INSUFFICIENT: 'La respuesta declara respaldo sin aportar hallazgos verificables. No se guardó como informe válido.',
    GEMINI_AUTH: 'Gemini rechazó la clave configurada. Revisá su vigencia sin compartirla en el chat.',
    GEMINI_ACCESS: 'Gemini rechazó el acceso: la clave o el proyecto no tienen permisos para esta solicitud.',
    GEMINI_MODEL: 'El modelo Gemini configurado no está disponible o no admite esta operación para esta cuenta.',
    GEMINI_QUOTA: 'Gemini rechazó la solicitud por cuota, límite de consumo o disponibilidad del nivel de acceso.',
    GEMINI_REQUEST: 'Gemini rechazó la configuración de la solicitud; hay que revisar la compatibilidad del modelo, búsqueda y salida JSON.',
    GEMINI_TIMEOUT: 'La única consulta a Gemini agotó el tiempo de espera. No se reintentó.',
    GEMINI_OUTPUT: 'Gemini respondió, pero la salida no pasó la validación estructurada. No se guardó como informe válido.',
    LIVE_CHECK_BLOCKED: 'La prueba real está limitada a una sola consulta de trayectoria pública de Alfredo Cornejo. No se harán consultas adicionales.',
  };
  if (code && messages[code]) return messages[code];
  if (code === 'MISSING_KEY') return 'Falta configurar GEMINI_API_KEY en el servidor. Los datos guardados siguen disponibles.';
  if (error instanceof Error && error.message.includes('identidad seleccionada')) return 'No se pudo confirmar la identidad; se conservó el informe anterior.';
  return 'No se pudo obtener y validar la actualización. Se conserva el último resultado válido; revisá configuración, modelo y cuota del proveedor.';
}
