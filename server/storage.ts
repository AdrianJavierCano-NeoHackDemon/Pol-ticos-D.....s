import type { Identity, Person, PersonSummary, SectionId, Snapshot, VersionsPage } from '../shared/contracts.js';

export interface PurgeResult { sessions: number; savedPeople: number; questions: number; jobs: number }
export interface ForgetResult { savedPeople: number; questions: number }
export interface Job { id: string; personId: string; section: SectionId; attempts: number }
export interface StaleQuery { nowIso: string; errorCutoffIso: string; failedCutoffIso: string; promptVersion: string; model: string; limit: number }

/** Cola duradera de tareas de actualización. Solo la implementa PostgreSQL. */
export interface JobStore {
  /** Secciones vencidas de identidades guardadas, las más guardadas primero, sin tarea activa, error reciente ni tarea fallida reciente. */
  staleSections(query: StaleQuery): Promise<{ personId: string; section: SectionId }[]>;
  enqueue(items: { personId: string; section: SectionId }[], nowIso: string): Promise<number>;
  /** Toma una tarea vencida o con lease expirado (proceso interrumpido) y cuenta el intento. */
  claim(nowIso: string, leaseMs: number): Promise<Job | undefined>;
  complete(id: string, nowIso: string): Promise<void>;
  /** Reprograma la tarea; si `countAttempt` es falso el intento no se descuenta del máximo. */
  retry(id: string, runAtIso: string, countAttempt: boolean, message: string, nowIso: string): Promise<void>;
  fail(id: string, message: string, nowIso: string): Promise<void>;
}

export interface Store {
  /** `historyLimit` acota las versiones por sección a las más recientes y completa `historyTotals`. */
  get(id: string, owner?: string, historyLimit?: number): Promise<Person | undefined>;
  list(owner: string): Promise<Person[]>;
  summaries(owner: string): Promise<PersonSummary[]>;
  isSaved(id: string, owner: string): Promise<boolean>;
  create(identity: Identity, at: string, owner?: string): Promise<Person>;
  /** Con `owner` es una escritura privada: falla si ese dueño ya no guarda la identidad. */
  update(id: string, change: (person: Person) => void, owner?: string): Promise<Person>;
  /** Versiones de una sección anteriores a `before` (o las últimas), en orden cronológico. */
  versions(id: string, section: SectionId, before: string | undefined, limit: number): Promise<VersionsPage>;
  session(token?: string): Promise<{ owner: string; token?: string }>;
  /** Quita de la biblioteca de `owner` una identidad y sus preguntas; sin `personId`, todo su historial y su sesión. */
  deleteOwnerData(owner: string, personId?: string): Promise<ForgetResult>;
  /** Retención: elimina sesiones vencidas con su historial privado y tareas antiguas. */
  purgeExpired(nowIso: string): Promise<PurgeResult>;
  withLock<T>(key: string, task: () => Promise<T>): Promise<T>;
  withProviderPermit<T>(owner: string, limit: number, task: () => Promise<T>): Promise<T>;
  readonly jobs?: JobStore;
  close(): Promise<void>;
}
export type { Snapshot };
