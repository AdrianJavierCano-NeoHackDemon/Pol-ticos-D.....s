import type { Account } from './google.js';
import type { Election, StoredPoll } from '../shared/polls.js';
import type { Identity, Person, PersonSummary, SectionId, Snapshot, VersionsPage } from '../shared/contracts.js';

/** Dueño interno de las llamadas en segundo plano: comparte el tope por dueño del presupuesto horario. */
export const SYSTEM_OWNER = '00000000-0000-4000-8000-000000000000';
/** Topes de llamadas al proveedor. Los diarios cuentan las últimas 24 horas. */
export interface CallBudget { hour: number; day?: number; accountDay?: number; /** Consultas simultáneas entre todas las cuentas. */ concurrent?: number }
export interface PurgeResult { sessions: number; savedPeople: number; questions: number; jobs: number }
export interface ForgetResult { savedPeople: number; questions: number }
export interface Job { id: string; personId: string; section: SectionId; attempts: number }
export interface StaleQuery { nowIso: string; errorCutoffIso: string; failedCutoffIso: string; promptVersion: string; model: string; limit: number; /** Durante la veda no se actualizan encuestas. */ skipPolls?: boolean; /** Nombres retirados (`nameKey`). */ withdrawn?: string[] }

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

export interface PollStore {
  list(): Promise<StoredPoll[]>;
  create(poll: StoredPoll): Promise<void>;
  close(id: string, nowIso: string): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  /** De las marcas dadas, las que ya votaron. */
  voted(marks: string[]): Promise<string[]>;
  /** Suma el voto y registra la marca en una sola operación. */
  vote(poll: string, option: string, mark: string, nowIso: string): Promise<'ok' | 'already' | 'closed' | 'missing'>;
  elections(): Promise<Election[]>;
  addElection(election: Election): Promise<void>;
  removeElection(id: string): Promise<boolean>;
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
  /** Cuenta de una sesión vigente. Una sesión anónima no tiene cuenta. */
  findAccount(token: string): Promise<Account | undefined>;
  /** Registra la cuenta si es nueva y abre una sesión; devuelve su token. */
  openAccount(account: Account, days: number): Promise<string>;
  closeSession(token: string): Promise<void>;
  /** Quita de la biblioteca de `owner` una identidad y sus preguntas; sin `personId`, todo su historial y su sesión. */
  deleteOwnerData(owner: string, personId?: string): Promise<ForgetResult>;
  /** Retención: elimina sesiones vencidas con su historial privado y tareas antiguas. */
  purgeExpired(nowIso: string): Promise<PurgeResult>;
  withLock<T>(key: string, task: () => Promise<T>, waitMs?: number): Promise<T>;
  withProviderPermit<T>(owner: string, budget: CallBudget, task: () => Promise<T>): Promise<T>;
  readonly jobs?: JobStore;
  readonly polls: PollStore;
  /** Fecha de retiro por `nameKey`. */
  withdrawals(): Promise<Map<string, string>>;
  withdraw(key: string, nowIso: string): Promise<void>;
  restore(key: string): Promise<void>;
  close(): Promise<void>;
}
export type { Snapshot };
