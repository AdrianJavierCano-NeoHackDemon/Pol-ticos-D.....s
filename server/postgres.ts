import { Pool, type PoolClient } from 'pg';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_ROOT } from './paths.js';
import { identitySchema, type Identity, type Person, type SectionId, type Snapshot } from '../shared/contracts.js';
import { identityId } from './store.js';
import type { Store } from './storage.js';
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class PostgresStore implements Store {
  readonly pool: Pool;
  private lockPool: Pool;
  constructor(url: string) {
    this.pool = new Pool({ connectionString: url, max: 24, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 });
    this.lockPool = new Pool({ connectionString: url, max: 8, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 });
    this.lockPool.on('error', () => console.error('Conexión de coordinación PostgreSQL interrumpida.'));
    this.pool.on('error', () => console.error('Conexión PostgreSQL interrumpida; revisar disponibilidad del servidor.'));
  }
  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('integrity:migrate', 0))");
      await client.query(await readFile(path.join(PROJECT_ROOT, 'migrations', '001_initial.sql'), 'utf8'));
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }
  private async read(client: Pick<PoolClient, 'query'>, id: string, owner?: string): Promise<Person | undefined> {
    const result = await client.query('SELECT * FROM people WHERE id=$1', [id]);
    const row = result.rows[0]; if (!row) return undefined;
    const person: Person = { id, identity: identitySchema.parse(row.identity), createdAt: new Date(row.created_at).toISOString(),
      version: Number(row.version), sections: {}, questions: {}, lastErrors: {} };
    const sections = await client.query('SELECT section, snapshot FROM section_versions WHERE person_id=$1 ORDER BY sequence', [id]);
    for (const entry of sections.rows) (person.sections[entry.section as SectionId] ??= []).push(entry.snapshot as Snapshot);
    const questions = owner ? await client.query('SELECT * FROM questions WHERE person_id=$1 AND owner_id=$2', [id, owner]) : { rows: [] };
    for (const q of questions.rows) person.questions[q.owner_id + ':' + q.question_key] = { question: q.question, versions: [] };
    const versions = owner ? await client.query('SELECT * FROM question_versions WHERE person_id=$1 AND owner_id=$2 ORDER BY sequence', [id, owner]) : { rows: [] };
    for (const v of versions.rows) person.questions[v.owner_id + ':' + v.question_key]!.versions.push(v.snapshot as Snapshot);
    const errors = await client.query('SELECT section,error FROM section_errors WHERE person_id=$1', [id]);
    for (const e of errors.rows) person.lastErrors[e.section as SectionId] = e.error;
    const qerrors = owner ? await client.query('SELECT * FROM question_errors WHERE person_id=$1 AND owner_id=$2', [id, owner]) : { rows: [] };
    for (const e of qerrors.rows) person.questions[e.owner_id + ':' + e.question_key]!.lastError = e.error;
    return person;
  }
  async get(id: string, owner?: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const result = await this.read(client, id, owner);
      await client.query('COMMIT'); return result;
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }
  async isSaved(id: string, owner: string) {
    return (await this.pool.query('SELECT 1 FROM saved_people WHERE owner_id=$1 AND person_id=$2', [owner, id])).rowCount === 1;
  }
  async list(owner: string): Promise<Person[]> {
    const ids = await this.pool.query('SELECT person_id FROM saved_people WHERE owner_id=$1', [owner]);
    const people: Person[] = [];
    for (const row of ids.rows) {
      const person = await this.get(row.person_id, owner);
      if (person) people.push(person);
    }
    return people;
  }
  async summaries(owner: string) {
    const result = await this.pool.query(`
      SELECT p.id, p.identity, GREATEST(
        (SELECT max(updated_at) FROM section_versions WHERE person_id=p.id),
        (SELECT max(updated_at) FROM question_versions WHERE person_id=p.id AND owner_id=$1)
      ) AS updated_at
      FROM saved_people saved JOIN people p ON p.id=saved.person_id WHERE saved.owner_id=$1
      ORDER BY p.identity->>'fullName', p.id
    `, [owner]);
    return result.rows.map(row => ({
      id: row.id as string, identity: identitySchema.parse(row.identity),
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    }));
  }
  async create(input: Identity, at: string, owner?: string): Promise<Person> {
    if (!owner) throw new Error('Se requiere sesión');
    const identity = identitySchema.parse(input), id = identityId(identity);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO people(id,identity,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [id, identity, at]);
      await client.query('INSERT INTO saved_people(owner_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [owner, id]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    return (await this.get(id))!;
  }
  async update(id: string, change: (person: Person) => void, owner?: string): Promise<Person> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM people WHERE id=$1 FOR UPDATE', [id]);
      const person = await this.read(client, id, owner);
      if (!person) throw new Error('Identidad no encontrada');
      const existing = new Set([...Object.values(person.sections).flat(), ...Object.values(person.questions).flatMap(q => q.versions)].map(s => s.revision));
      change(person); person.version++;
      // Snapshots are append-only. Never overwrite history on retry.
      for (const [section, versions] of Object.entries(person.sections)) {
        for (const snapshot of (versions ?? []).filter(s => !existing.has(s.revision))) await client.query(
          'INSERT INTO section_versions(person_id,section,revision,updated_at,snapshot) VALUES($1,$2,$3,$4,$5) ON CONFLICT(revision) DO NOTHING',
          [id, section, snapshot.revision, snapshot.updatedAt, snapshot]);
      }
      for (const [key, entry] of Object.entries(person.questions)) {
        const separator = key.indexOf(':'), owner = key.slice(0, separator), qkey = key.slice(separator + 1);
        await client.query('INSERT INTO questions(person_id,owner_id,question_key,question) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [id, owner, qkey, entry.question]);
        for (const snapshot of entry.versions.filter(s => !existing.has(s.revision))) await client.query(
          'INSERT INTO question_versions(person_id,owner_id,question_key,revision,updated_at,snapshot) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(revision) DO NOTHING',
          [id, owner, qkey, snapshot.revision, snapshot.updatedAt, snapshot]);
        if (entry.lastError) await client.query('INSERT INTO question_errors(person_id,owner_id,question_key,error) VALUES($1,$2,$3,$4) ON CONFLICT(person_id,owner_id,question_key) DO UPDATE SET error=EXCLUDED.error', [id, owner, qkey, entry.lastError]);
        else await client.query('DELETE FROM question_errors WHERE person_id=$1 AND owner_id=$2 AND question_key=$3', [id, owner, qkey]);
      }
      await client.query('DELETE FROM section_errors WHERE person_id=$1', [id]);
      for (const [section, error] of Object.entries(person.lastErrors)) await client.query('INSERT INTO section_errors(person_id,section,error) VALUES($1,$2,$3)', [id, section, error]);
      await client.query('UPDATE people SET version=$2 WHERE id=$1', [id, person.version]);
      await client.query('COMMIT'); return person;
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }
  async session(token?: string) {
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    if (token && /^[a-f0-9]{64}$/.test(token)) {
      const result = await this.pool.query('SELECT owner_id FROM sessions WHERE token_hash=$1 AND expires_at>now()', [hash(token)]);
      if (result.rows[0]) return { owner: result.rows[0].owner_id as string };
    }
    const fresh = randomBytes(32).toString('hex'), owner = randomUUID();
    await this.pool.query("INSERT INTO sessions(token_hash,owner_id,expires_at) VALUES($1,$2,now()+interval '90 days')", [hash(fresh), owner]);
    return { owner, token: fresh };
  }
  async withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      const client = await this.lockPool.connect();
      let locked = false;
      try {
        locked = (await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked', ['integrity:' + key])).rows[0].locked;
        if (locked) {
          const result = await task(); return result;
        }
      } finally {
        if (locked) await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', ['integrity:' + key]).catch(() => {});
        client.release();
      }
      await pause(200);
    }
    throw new Error('Tiempo de espera de actualización agotado');
  }
  async withProviderPermit<T>(owner: string, limit: number, task: () => Promise<T>): Promise<T> {
    const lease = randomUUID(), deadline = Date.now() + 90000;
    let acquired = false;
    while (!acquired && Date.now() < deadline) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('integrity:budget',0))");
        await client.query('DELETE FROM provider_leases WHERE expires_at<=now()');
        await client.query("DELETE FROM provider_calls WHERE started_at < now()-interval '1 hour'");
        const budget = (await client.query('SELECT count(*)::int AS total, count(*) FILTER(WHERE owner_id=$1)::int AS personal FROM provider_calls', [owner])).rows[0];
        if (budget.total >= limit || budget.personal >= Math.min(20, limit)) throw new Error('Límite horario de consumo alcanzado');
        const count = (await client.query('SELECT count(*)::int AS count FROM provider_leases')).rows[0].count;
        if (count < 2) {
          await client.query("INSERT INTO provider_leases(id,expires_at) VALUES($1,now()+interval '90 seconds')", [lease]);
          await client.query('INSERT INTO provider_calls(owner_id) VALUES($1)', [owner]); acquired = true;
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
      if (!acquired) await pause(250);
    }
    if (!acquired) throw new Error('Proveedor ocupado; intentá nuevamente');
    try { return await task(); }
    finally { await this.pool.query('DELETE FROM provider_leases WHERE id=$1', [lease]); }
  }
  async close() { await Promise.all([this.pool.end(), this.lockPool.end()]); }
}
