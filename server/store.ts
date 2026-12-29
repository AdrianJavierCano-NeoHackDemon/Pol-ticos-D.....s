import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { identitySchema, normalize, type Identity, type Person, type SectionId, type VersionsPage } from '../shared/contracts.js';

import type { Account } from './google.js';
import { BATCH, type Election, type StoredPoll } from '../shared/polls.js';
import type { CallBudget, ForgetResult, PollStore, PurgeResult, Store } from './storage.js';
interface Database { schemaVersion: 1; people: Record<string, Person>; saved: Record<string, string[]>; sessions: Record<string, { owner: string; expiresAt: number }>; accounts: Record<string, { email: string }>;
  polls: StoredPoll[]; voters: Record<string, string>; elections: Election[]; withdrawals: Record<string, string> }
export const identityId = (identity: Identity) => createHash('sha256')
  .update(JSON.stringify([identity.fullName, identity.jurisdiction, identity.discriminator].map(normalize))).digest('hex');

export class FileStore implements Store {
  /** Sin cola duradera: las actualizaciones en segundo plano requieren PostgreSQL. */
  readonly jobs = undefined;
  private db: Database = { schemaVersion: 1, people: {}, saved: {}, sessions: {}, accounts: {}, polls: [], voters: {}, elections: [], withdrawals: {} };
  private queue: Promise<unknown> = Promise.resolve();
  private lock?: Awaited<ReturnType<typeof open>>;
  private constructor(readonly directory: string) {}
  static async open(directory: string) {
    const store = new FileStore(path.resolve(directory));
    await mkdir(store.directory, { recursive: true, mode: 0o700 });
    const lockPath = path.join(store.directory, 'store.lock');
    try { store.lock = await open(lockPath, 'wx', 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const owner = Number(await readFile(lockPath, 'utf8'));
      let alive = true;
      if (Number.isInteger(owner) && owner > 0) {
        try { process.kill(owner, 0); }
        catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') alive = false; }
      }
      if (alive) throw new Error('El almacén está en uso por otro servidor. No iniciar dos procesos sobre DATA_DIR.');
      await unlink(lockPath);
      store.lock = await open(lockPath, 'wx', 0o600);
    }
    await store.lock.writeFile(String(process.pid));
    try {
      const parsed = JSON.parse(await readFile(store.file, 'utf8')) as Database;
      if (parsed.schemaVersion !== 1 || !parsed.people || typeof parsed.people !== 'object') throw new Error('Formato de almacén incompatible');
      // Do not silently reset damaged or incompatible data.
      for (const [id, person] of Object.entries(parsed.people)) {
        if (identityId(identitySchema.parse(person.identity)) !== id || person.id !== id ||
            !Number.isInteger(person.version) || !person.sections || !person.questions || !person.lastErrors)
          throw new Error('Identidad o estructura de almacén inválida');
      }
      store.db = { ...parsed, saved: parsed.saved ?? {}, sessions: parsed.sessions ?? {}, accounts: parsed.accounts ?? {}, polls: parsed.polls ?? [], voters: parsed.voters ?? {}, elections: parsed.elections ?? [], withdrawals: parsed.withdrawals ?? {} };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { await store.close(); throw error; }
    }
    return store;
  }
  private get file() { return path.join(this.directory, 'reports.json'); }
  async get(id: string, _owner?: string, historyLimit?: number): Promise<Person | undefined> {
    const value = this.db.people[id]; if (!value) return undefined;
    const person = structuredClone(value);
    if (historyLimit !== undefined) {
      person.historyTotals = {};
      for (const [section, versions] of Object.entries(person.sections) as [SectionId, NonNullable<Person['sections'][SectionId]>][]) {
        person.historyTotals[section] = versions.length;
        person.sections[section] = versions.slice(-historyLimit);
      }
    }
    return person;
  }
  async versions(id: string, section: SectionId, before: string | undefined, limit: number): Promise<VersionsPage> {
    const all = this.db.people[id]?.sections[section] ?? [];
    const end = before === undefined ? all.length : all.findIndex(s => s.revision === before);
    if (end < 0) return { versions: [], hasMore: false };
    const start = Math.max(0, end - limit);
    return { versions: structuredClone(all.slice(start, end)), hasMore: start > 0 };
  }
  private static removeOwner(db: Database, owner: string, personId?: string): ForgetResult {
    const result = { savedPeople: 0, questions: 0 };
    const ids = personId ? [personId] : Object.keys(db.people);
    for (const id of ids) {
      const person = db.people[id]; if (!person) continue;
      for (const key of Object.keys(person.questions)) if (key.startsWith(owner + ':')) { delete person.questions[key]; result.questions++; }
    }
    const saved = db.saved[owner] ?? [];
    const remaining = personId ? saved.filter(id => id !== personId) : [];
    result.savedPeople = saved.length - remaining.length;
    if (remaining.length) db.saved[owner] = remaining; else delete db.saved[owner];
    // Lo que nadie guarda y no llegó a tener informe se borra también.
    for (const id of saved.filter(id => !remaining.includes(id)))
      if (db.people[id] && !Object.values(db.people[id].sections).some(v => v?.length) && !Object.values(db.saved).some(list => list.includes(id))) delete db.people[id];
    return result;
  }
  async deleteOwnerData(owner: string, personId?: string): Promise<ForgetResult> {
    return this.mutate(db => {
      const result = FileStore.removeOwner(db, owner, personId);
      if (!personId) delete db.accounts[owner];
      if (!personId) for (const [hash, session] of Object.entries(db.sessions)) if (session.owner === owner) delete db.sessions[hash];
      return result;
    });
  }
  async purgeExpired(nowIso: string): Promise<PurgeResult> {
    const now = Date.parse(nowIso);
    return this.mutate(db => {
      const result: PurgeResult = { sessions: 0, savedPeople: 0, questions: 0, jobs: 0 };
      for (const [hash, session] of Object.entries(db.sessions)) {
        if (session.expiresAt > now) continue;
        const removed = db.accounts[session.owner] ? { savedPeople: 0, questions: 0 } : FileStore.removeOwner(db, session.owner);
        result.savedPeople += removed.savedPeople; result.questions += removed.questions;
        delete db.sessions[hash]; result.sessions++;
      }
      return result;
    });
  }
  async list(owner: string): Promise<Person[]> { return structuredClone((this.db.saved[owner] ?? []).map(id => this.db.people[id]).filter(Boolean)); }
  async summaries(owner: string) {
    return (await this.list(owner)).map(p => ({
      id: p.id, identity: p.identity,
      updatedAt: [...Object.values(p.sections).flat(), ...Object.entries(p.questions).filter(([key]) => key.startsWith(owner + ':')).flatMap(([, q]) => q.versions)]
        .map(s => s.updatedAt).sort().at(-1) ?? null,
    }));
  }
  async isSaved(id: string, owner: string) { return (this.db.saved[owner] ?? []).includes(id); }
  async session(token?: string) {
    const previous = token && await this.findSession(token);
    if (previous) return { owner: previous };
    const fresh = randomBytes(32).toString('hex'), owner = randomUUID();
    await this.openSession(fresh, owner, 90);
    return { owner, token: fresh };
  }
  private static hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
  private async findSession(token: string) {
    const found = this.db.sessions[FileStore.hash(token)];
    return found && found.expiresAt > Date.now() ? found.owner : undefined;
  }
  private async openSession(token: string, owner: string, days: number) {
    await this.mutate(db => { db.sessions[FileStore.hash(token)] = { owner, expiresAt: Date.now() + days * 86400000 }; });
  }
  async findAccount(token: string) {
    const owner = await this.findSession(token), account = owner && this.db.accounts[owner];
    return owner && account ? { owner, email: account.email } : undefined;
  }
  async openAccount({ owner, email }: Account, days: number) {
    const token = randomBytes(32).toString('hex');
    await this.mutate(db => { db.accounts[owner] = { email }; });
    await this.openSession(token, owner, days);
    return token;
  }
  async closeSession(token: string) { await this.mutate(db => { delete db.sessions[FileStore.hash(token)]; }); }
  private locks = new Map<string, Promise<unknown>>();
  async withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const pending = this.locks.get(key) ?? Promise.resolve();
    const operation = pending.catch(() => {}).then(task);
    this.locks.set(key, operation);
    try { return await operation; } finally { if (this.locks.get(key) === operation) this.locks.delete(key); }
  }
  async withProviderPermit<T>(_owner: string, _budget: CallBudget, task: () => Promise<T>) { return task(); }
  async create(input: Identity, at: string, owner = 'local'): Promise<Person> {
    const identity = identitySchema.parse(input);
    const id = identityId(identity);
    return this.mutate(db => {
      if (!db.people[id]) {
        if (Object.keys(db.people).length >= 1000) throw new Error('Límite local de 1000 identidades alcanzado');
        db.people[id] = { id, identity, createdAt: at, version: 1, sections: {}, questions: {}, lastErrors: {} };
      }
      const saved = db.saved[owner] ??= [];
      if (!saved.includes(id)) saved.push(id);
      return db.people[id];
    });
  }
  async update(id: string, change: (person: Person) => void, owner?: string): Promise<Person> {
    return this.mutate(db => {
      const person = db.people[id];
      if (!person) throw new Error('Identidad no encontrada');
      if (owner && !db.saved[owner]?.includes(id)) throw Object.assign(new Error('Identidad no encontrada'), { status: 404 });
      change(person); person.version++;
      return person;
    });
  }
  private mutate<T>(change: (db: Database) => T): Promise<T> {
    const operation = this.queue.then(async () => {
      const next = structuredClone(this.db);
      const result = change(next);
      const temporary = path.join(this.directory, 'reports.' + randomUUID() + '.tmp');
      const handle = await open(temporary, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(next)); await handle.sync(); }
      finally { await handle.close(); }
      try { await rename(temporary, this.file); }
      catch (error) { await unlink(temporary).catch(() => {}); throw error; }
      this.db = next;
      return structuredClone(result);
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  async withdrawals() { return new Map(Object.entries(this.db.withdrawals)); }
  async withdraw(key: string, nowIso: string) { await this.mutate(db => { db.withdrawals[key] ??= nowIso; }); }
  async restore(key: string) { await this.mutate(db => { delete db.withdrawals[key]; }); }
  readonly polls: PollStore = {
    list: async () => structuredClone(this.db.polls).reverse(),
    create: poll => this.mutate(db => { db.polls.push(poll); }),
    close: (id, nowIso) => this.mutate(db => {
      const poll = db.polls.find(p => p.id === id && p.closesAt > nowIso); if (poll) poll.closesAt = nowIso;
      return !!poll;
    }),
    remove: id => this.mutate(db => {
      const before = db.polls.length; db.polls = db.polls.filter(p => p.id !== id);
      for (const [mark, poll] of Object.entries(db.voters)) if (poll === id) delete db.voters[mark];
      return db.polls.length < before;
    }),
    voted: async marks => marks.filter(mark => mark in this.db.voters),
    vote: (id, option, mark, nowIso) => this.mutate(db => {
      const poll = db.polls.find(p => p.id === id), chosen = poll?.options.find(o => o.id === option);
      if (!poll || !chosen) return 'missing';
      if (poll.closesAt <= nowIso) return 'closed';
      if (mark in db.voters) return 'already';
      db.voters[mark] = id; chosen.votes++;
      if (poll.options.reduce((sum, o) => sum + o.votes, 0) % BATCH === 0) for (const o of poll.options) o.shown = o.votes;
      return 'ok';
    }),
    elections: async () => structuredClone(this.db.elections).sort((a, b) => a.date.localeCompare(b.date)),
    addElection: election => this.mutate(db => { db.elections.push(election); }),
    removeElection: id => this.mutate(db => { const before = db.elections.length; db.elections = db.elections.filter(e => e.id !== id); return db.elections.length < before; }),
  };
  async close() {
    await this.queue;
    if (this.lock) {
      await this.lock.close(); this.lock = undefined;
      await unlink(path.join(this.directory, 'store.lock'));
    }
  }
}
