import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { identitySchema, normalize, type Identity, type Person } from '../shared/contracts.js';

import type { Store } from './storage.js';
interface Database { schemaVersion: 1; people: Record<string, Person>; saved: Record<string, string[]>; sessions: Record<string, { owner: string; expiresAt: number }> }
export const identityId = (identity: Identity) => createHash('sha256')
  .update(JSON.stringify([identity.fullName, identity.jurisdiction, identity.discriminator].map(normalize))).digest('hex');

export class FileStore implements Store {
  private db: Database = { schemaVersion: 1, people: {}, saved: {}, sessions: {} };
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
      store.db = { ...parsed, saved: parsed.saved ?? {}, sessions: parsed.sessions ?? {} };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { await store.close(); throw error; }
    }
    return store;
  }
  private get file() { return path.join(this.directory, 'reports.json'); }
  async get(id: string): Promise<Person | undefined> { const value = this.db.people[id]; return value ? structuredClone(value) : undefined; }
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
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const previous = token && this.db.sessions[hash(token)];
    if (previous && previous.expiresAt > Date.now()) return { owner: previous.owner };
    const fresh = randomBytes(32).toString('hex'), owner = randomUUID();
    await this.mutate(db => { db.sessions[hash(fresh)] = { owner, expiresAt: Date.now() + 90 * 86400000 }; });
    return { owner, token: fresh };
  }
  private locks = new Map<string, Promise<unknown>>();
  async withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const pending = this.locks.get(key) ?? Promise.resolve();
    const operation = pending.catch(() => {}).then(task);
    this.locks.set(key, operation);
    try { return await operation; } finally { if (this.locks.get(key) === operation) this.locks.delete(key); }
  }
  async withProviderPermit<T>(_owner: string, _limit: number, task: () => Promise<T>) { return task(); }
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
  async update(id: string, change: (person: Person) => void): Promise<Person> {
    return this.mutate(db => {
      const person = db.people[id];
      if (!person) throw new Error('Identidad no encontrada');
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
  async close() {
    await this.queue;
    if (this.lock) {
      await this.lock.close(); this.lock = undefined;
      await unlink(path.join(this.directory, 'store.lock'));
    }
  }
}
