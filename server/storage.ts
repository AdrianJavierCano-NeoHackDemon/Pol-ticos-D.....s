import type { Identity, Person, PersonSummary } from '../shared/contracts.js';
export interface Store {
  get(id: string, owner?: string): Promise<Person | undefined>;
  list(owner: string): Promise<Person[]>;
  summaries(owner: string): Promise<PersonSummary[]>;
  isSaved(id: string, owner: string): Promise<boolean>;
  create(identity: Identity, at: string, owner?: string): Promise<Person>;
  update(id: string, change: (person: Person) => void, owner?: string): Promise<Person>;
  session(token?: string): Promise<{ owner: string; token?: string }>;
  withLock<T>(key: string, task: () => Promise<T>): Promise<T>;
  withProviderPermit<T>(owner: string, limit: number, task: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
