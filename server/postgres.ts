import { Pool, type PoolClient } from 'pg';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_ROOT } from './paths.js';
import { identitySchema, matchingWithdrawals, SECTION_IDS, type Identity, type Person, type SectionId, type Snapshot, type VersionsPage } from '../shared/contracts.js';
import { BATCH } from '../shared/polls.js';
import { identityId } from './store.js';
import { SYSTEM_OWNER } from './storage.js';
import type { Account } from './google.js';
import type { CallBudget, ForgetResult, Job, JobStore, PollStore, PurgeResult, StaleQuery, Store } from './storage.js';
/** Consultas simultáneas a la IA, en total y por cuenta: una sola persona no ocupa todos los lugares. */
const CONCURRENT = 4, OWNER_CONCURRENT = 2;
/** Alcanza para completar todos los temas de una persona aunque la IA responda lento. */
const PERMIT_WAIT = 5 * 60000, LOCK_WAIT = 6 * 60000;
/** Consultas para completar una persona. Con la hora a medio usar, es lo máximo por cuenta. */
const COMPLETE = SECTION_IDS.length;
const busy = () => Object.assign(new Error('Demasiadas consultas en espera'), { code: 'PROVIDER_BUSY' });
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class PostgresStore implements Store {
  readonly pool: Pool;
  constructor(url: string) {
    this.pool = new Pool({ connectionString: url, max: 24, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 });
    this.pool.on('error', () => console.error('Conexión PostgreSQL interrumpida; revisar disponibilidad del servidor.'));
  }
  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('integrity:migrate', 0))");
      const directory = path.join(PROJECT_ROOT, 'migrations');
      // Cada archivo es idempotente; se aplican en orden alfabético bajo el mismo bloqueo.
      for (const file of (await readdir(directory)).filter(name => /^\d{3}_.+\.sql$/.test(name)).sort())
        await client.query(await readFile(path.join(directory, file), 'utf8'));
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }
  private async read(client: Pick<PoolClient, 'query'>, id: string, owner?: string, historyLimit?: number): Promise<Person | undefined> {
    const result = await client.query('SELECT * FROM people WHERE id=$1', [id]);
    const row = result.rows[0]; if (!row) return undefined;
    const person: Person = { id, identity: identitySchema.parse(row.identity), createdAt: new Date(row.created_at).toISOString(),
      version: Number(row.version), sections: {}, questions: {}, lastErrors: {} };
    // Con límite, solo viaja la ventana más reciente de cada sección; el total permite pedir el resto por páginas.
    const sections = await client.query(`
      SELECT section, snapshot, total FROM (
        SELECT section, snapshot, sequence,
          row_number() OVER (PARTITION BY section ORDER BY sequence DESC) AS position,
          count(*) OVER (PARTITION BY section) AS total
        FROM section_versions WHERE person_id=$1
      ) versions WHERE $2::int IS NULL OR position <= $2::int ORDER BY sequence`, [id, historyLimit ?? null]);
    if (historyLimit !== undefined) person.historyTotals = {};
    for (const entry of sections.rows) {
      (person.sections[entry.section as SectionId] ??= []).push(entry.snapshot as Snapshot);
      if (person.historyTotals) person.historyTotals[entry.section as SectionId] = Number(entry.total);
    }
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
  async get(id: string, owner?: string, historyLimit?: number) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const result = await this.read(client, id, owner, historyLimit);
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
      // Actualizar en vez de ignorar bloquea la fila: una limpieza simultánea no puede borrarla antes de guardarla.
      await client.query('INSERT INTO people(id,identity,created_at) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET id=EXCLUDED.id', [id, identity, at]);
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
      // Escritura privada: si la identidad ya se borró no se escribe nada. El bloqueo de fila hace
      // esperar a un borrado simultáneo hasta el COMMIT.
      if (owner && !(await client.query('SELECT 1 FROM saved_people WHERE owner_id=$1 AND person_id=$2 FOR SHARE', [owner, id])).rowCount)
        throw Object.assign(new Error('Identidad no encontrada'), { status: 404 });
      const person = await this.read(client, id, owner, 1);
      if (!person) throw new Error('Identidad no encontrada');
      delete person.historyTotals;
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
    const previous = token && await this.findSession(token);
    if (previous) return { owner: previous };
    const fresh = randomBytes(32).toString('hex'), owner = randomUUID();
    await this.openSession(fresh, owner, 90);
    return { owner, token: fresh };
  }
  private static hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
  private async findSession(token: string) {
    if (!/^[a-f0-9]{64}$/.test(token)) return undefined;
    const result = await this.pool.query('SELECT owner_id FROM sessions WHERE token_hash=$1 AND expires_at>now()', [PostgresStore.hash(token)]);
    return result.rows[0]?.owner_id as string | undefined;
  }
  private async openSession(token: string, owner: string, days: number) {
    await this.pool.query("INSERT INTO sessions(token_hash,owner_id,expires_at) VALUES($1,$2,now()+make_interval(days => $3::int))", [PostgresStore.hash(token), owner, days]);
  }
  async findAccount(token: string) {
    if (!/^[a-f0-9]{64}$/.test(token)) return undefined;
    const result = await this.pool.query('SELECT a.owner_id, a.email FROM sessions s JOIN accounts a USING(owner_id) WHERE s.token_hash=$1 AND s.expires_at>now()', [PostgresStore.hash(token)]);
    const row = result.rows[0];
    return row ? { owner: row.owner_id as string, email: row.email as string } : undefined;
  }
  async openAccount({ owner, email }: Account, days: number) {
    const token = randomBytes(32).toString('hex');
    await this.pool.query('INSERT INTO accounts(owner_id,email) VALUES($1,$2) ON CONFLICT(owner_id) DO UPDATE SET email=EXCLUDED.email, last_login_at=now()', [owner, email]);
    await this.openSession(token, owner, days);
    return token;
  }
  async closeSession(token: string) { await this.pool.query('DELETE FROM sessions WHERE token_hash=$1', [PostgresStore.hash(token)]); }
  async withLock<T>(key: string, task: () => Promise<T>, waitMs = LOCK_WAIT): Promise<T> {
    const token = randomUUID(), deadline = Date.now() + waitMs;
    while (!(await this.pool.query(`INSERT INTO work_locks(key,token,expires_at) VALUES($1,$2,now()+interval '60 seconds')
      ON CONFLICT(key) DO UPDATE SET token=EXCLUDED.token, expires_at=EXCLUDED.expires_at WHERE work_locks.expires_at<=now()`, [key, token])).rowCount) {
      if (Date.now() >= deadline) throw busy();
      await pause(200 + Math.random() * 300);
    }
    // El turno se renueva mientras se trabaja; si el proceso se corta, vence solo.
    const renew = setInterval(() => { this.pool.query("UPDATE work_locks SET expires_at=now()+interval '60 seconds' WHERE key=$1 AND token=$2", [key, token]).catch(() => {}); }, 15000);
    renew.unref();
    try { return await task(); }
    finally { clearInterval(renew); await this.pool.query('DELETE FROM work_locks WHERE key=$1 AND token=$2', [key, token]).catch(() => {}); }
  }
  async withProviderPermit<T>(owner: string, limits: CallBudget, task: () => Promise<T>): Promise<T> {
    const lease = randomUUID(), deadline = Date.now() + (owner === SYSTEM_OWNER ? 60000 : PERMIT_WAIT), concurrent = limits.concurrent ?? CONCURRENT;
    let acquired = false;
    while (!acquired && Date.now() < deadline) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('integrity:budget',0))");
        await client.query('DELETE FROM provider_leases WHERE expires_at<=now()');
        await client.query("DELETE FROM provider_calls WHERE started_at < now()-interval '1 day'");
        const budget = (await client.query(`SELECT count(*)::int AS day, count(*) FILTER(WHERE owner_id=$1)::int AS personal_day,
          count(*) FILTER(WHERE started_at >= now()-interval '1 hour')::int AS hour,
          count(*) FILTER(WHERE started_at >= now()-interval '1 hour' AND owner_id=$1)::int AS personal_hour FROM provider_calls`, [owner])).rows[0];
        if (budget.personal_day >= (limits.accountDay ?? Infinity) && owner !== SYSTEM_OWNER)
          throw Object.assign(new Error('Tope diario de la cuenta alcanzado'), { code: 'ACCOUNT_DAILY_BUDGET' });
        if (budget.day >= (limits.day ?? Infinity) || budget.hour >= limits.hour)
          throw Object.assign(new Error('Límite horario de consumo alcanzado'), { code: 'GEMINI_LOCAL_BUDGET' });
        // Con lugar de sobra se pueden comparar tres personas en una hora; cuando escasea, a cada cuenta le queda una.
        if (budget.personal_hour >= (budget.hour * 2 >= limits.hour ? COMPLETE : COMPLETE * 3))
          throw Object.assign(new Error('Parte horaria de la cuenta alcanzada'), { code: 'ACCOUNT_HOURLY_BUDGET' });
        const active = (await client.query('SELECT count(*)::int AS total, count(*) FILTER(WHERE owner_id=$1)::int AS own FROM provider_leases', [owner])).rows[0];
        if (active.total < concurrent && active.own < Math.min(OWNER_CONCURRENT, concurrent)) {
          await client.query("INSERT INTO provider_leases(id,owner_id,expires_at) VALUES($1,$2,now()+interval '90 seconds')", [lease, owner]);
          await client.query('INSERT INTO provider_calls(owner_id) VALUES($1)', [owner]); acquired = true;
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
      if (!acquired) await pause(400 + Math.random() * 400);
    }
    if (!acquired) throw busy();
    try { return await task(); }
    finally { await this.pool.query('DELETE FROM provider_leases WHERE id=$1', [lease]); }
  }
  async versions(id: string, section: SectionId, before: string | undefined, limit: number): Promise<VersionsPage> {
    const rows = (await this.pool.query(`
      SELECT snapshot FROM section_versions WHERE person_id=$1 AND section=$2 AND
        ($3::uuid IS NULL OR sequence < (SELECT sequence FROM section_versions WHERE revision=$3::uuid AND person_id=$1 AND section=$2))
      ORDER BY sequence DESC LIMIT $4::int`, [id, section, before ?? null, limit + 1])).rows;
    return { versions: rows.slice(0, limit).reverse().map(row => row.snapshot as Snapshot), hasMore: rows.length > limit };
  }
  private async removeOwners(client: Pick<PoolClient, 'query'>, owners: string[], personId?: string): Promise<ForgetResult> {
    const scope = personId ? 'owner_id = ANY($1::uuid[]) AND person_id=$2' : 'owner_id = ANY($1::uuid[])';
    const args = personId ? [owners, personId] : [owners];
    // Mismo orden de bloqueo que las escrituras: primero la identidad. Espera a las que están en curso.
    await client.query('SELECT id FROM people WHERE id IN (SELECT person_id FROM saved_people WHERE ' + scope + ') ORDER BY id FOR UPDATE', args);
    const saved = await client.query('DELETE FROM saved_people WHERE ' + scope + ' RETURNING person_id', args);
    await client.query('DELETE FROM question_versions WHERE ' + scope, args);
    await client.query('DELETE FROM question_errors WHERE ' + scope, args);
    const questions = await client.query('DELETE FROM questions WHERE ' + scope, args);
    await this.removeOrphans(client, saved.rows.map(row => row.person_id as string));
    return { savedPeople: saved.rowCount ?? 0, questions: questions.rowCount ?? 0 };
  }
  /** Borra identidades que nadie guarda y que no llegaron a tener informe: lo que escribió una persona se va con ella. */
  private async removeOrphans(client: Pick<PoolClient, 'query'>, among?: string[]) {
    const orphan = 'NOT EXISTS (SELECT 1 FROM saved_people s WHERE s.person_id=p.id) AND NOT EXISTS (SELECT 1 FROM section_versions v WHERE v.person_id=p.id)';
    const locked = (await client.query(`SELECT id FROM people p WHERE ($1::text[] IS NULL OR id = ANY($1)) AND ${orphan} ORDER BY id FOR UPDATE`, [among ?? null])).rows.map(row => row.id as string);
    if (!locked.length) return;
    // Con las filas bloqueadas se vuelve a mirar: alguien pudo guardarlas mientras tanto.
    const ids = (await client.query(`SELECT id FROM people p WHERE id = ANY($1::text[]) AND ${orphan}`, [locked])).rows.map(row => row.id as string);
    for (const table of ['research_jobs', 'section_errors']) await client.query(`DELETE FROM ${table} WHERE person_id = ANY($1::text[])`, [ids]);
    await client.query('DELETE FROM people WHERE id = ANY($1::text[])', [ids]);
  }
  async deleteOwnerData(owner: string, personId?: string): Promise<ForgetResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.removeOwners(client, [owner], personId);
      if (!personId) {
        await client.query('DELETE FROM sessions WHERE owner_id=$1', [owner]);
        await client.query('DELETE FROM accounts WHERE owner_id=$1', [owner]);
      }
      await client.query('COMMIT'); return result;
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }
  async purgeExpired(nowIso: string): Promise<PurgeResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const gone = await client.query('DELETE FROM sessions WHERE expires_at <= $1::timestamptz RETURNING owner_id', [nowIso]);
      // Los datos de una cuenta no dependen de una sesión: vencer una no los borra.
      const expired = [...new Set(gone.rows.map(row => row.owner_id as string))];
      const accounts = new Set((await client.query('SELECT owner_id FROM accounts WHERE owner_id = ANY($1::uuid[])', [expired])).rows.map(row => row.owner_id as string));
      const owners = expired.filter(owner => !accounts.has(owner));
      const removed = owners.length ? await this.removeOwners(client, owners) : { savedPeople: 0, questions: 0 };
      await this.removeOrphans(client);
      await client.query('DELETE FROM work_locks WHERE expires_at < now()');
      const jobs = await client.query("DELETE FROM research_jobs WHERE status IN ('done','failed') AND updated_at < $1::timestamptz - interval '7 days'", [nowIso]);
      await client.query('COMMIT');
      return { sessions: gone.rowCount ?? 0, ...removed, jobs: jobs.rowCount ?? 0 };
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }
  readonly jobs: JobStore = {
    staleSections: async (query: StaleQuery) => {
      // El nombre se compara en la aplicación, con la misma regla que al leer. Solo hace falta si hay retiros.
      const hidden = query.withdrawn ?? [], skipped = !hidden.length ? [] :
        (await this.pool.query("SELECT id, identity->>'fullName' AS name FROM people")).rows.filter(row => matchingWithdrawals(row.name, hidden).length).map(row => row.id as string);
      return (await this.pool.query(`
      SELECT latest.person_id, latest.section FROM (
        SELECT DISTINCT ON (person_id, section) person_id, section, snapshot
        FROM section_versions ORDER BY person_id, section, sequence DESC
      ) latest
      JOIN saved_people saved ON saved.person_id = latest.person_id
      WHERE ((latest.snapshot->>'expiresAt')::timestamptz <= $1::timestamptz
             OR latest.snapshot->>'promptVersion' IS DISTINCT FROM $3 OR latest.snapshot->>'model' IS DISTINCT FROM $4)
        AND NOT ($7::boolean AND latest.section='polls') AND latest.person_id <> ALL($8::text[])
        AND NOT EXISTS (SELECT 1 FROM section_errors e WHERE e.person_id=latest.person_id AND e.section=latest.section
                        AND (e.error->>'at')::timestamptz > $2::timestamptz)
        AND NOT EXISTS (SELECT 1 FROM research_jobs j WHERE j.person_id=latest.person_id AND j.section=latest.section
                        AND j.status IN ('pending','running'))
        AND NOT EXISTS (SELECT 1 FROM research_jobs f WHERE f.person_id=latest.person_id AND f.section=latest.section
                        AND f.status='failed' AND f.updated_at > $6::timestamptz)
      GROUP BY latest.person_id, latest.section
      ORDER BY count(*) DESC, latest.person_id, latest.section
      LIMIT $5::int`, [query.nowIso, query.errorCutoffIso, query.promptVersion, query.model, query.limit, query.failedCutoffIso, query.skipPolls ?? false, skipped]))
      .rows.map(row => ({ personId: row.person_id as string, section: row.section as SectionId }));
    },
    enqueue: async (items, nowIso) => {
      if (!items.length) return 0;
      const result = await this.pool.query(`
        INSERT INTO research_jobs(id, person_id, section, status, run_at, created_at, updated_at)
        SELECT gen_random_uuid(), t.person_id, t.section, 'pending', $3::timestamptz, $3::timestamptz, $3::timestamptz
        FROM unnest($1::text[], $2::text[]) AS t(person_id, section) ON CONFLICT DO NOTHING`,
        [items.map(i => i.personId), items.map(i => i.section), nowIso]);
      return result.rowCount ?? 0;
    },
    claim: async (nowIso, leaseMs): Promise<Job | undefined> => {
      // Si ya nadie guarda la identidad, la tarea se descarta: no se vuelve a consultar al proveedor.
      await this.pool.query(`DELETE FROM research_jobs j
        WHERE (j.status='pending' OR (j.status='running' AND j.lease_expires_at <= $1::timestamptz))
          AND NOT EXISTS (SELECT 1 FROM saved_people s WHERE s.person_id=j.person_id)`, [nowIso]);
      // Una sola sentencia con SKIP LOCKED: varias instancias nunca toman la misma tarea.
      const row = (await this.pool.query(`
        UPDATE research_jobs SET status='running', attempts=attempts+1, updated_at=$1::timestamptz,
          lease_expires_at=$1::timestamptz + make_interval(secs => $2::double precision)
        WHERE id = (SELECT id FROM research_jobs
          WHERE (status='pending' AND run_at <= $1::timestamptz) OR (status='running' AND lease_expires_at <= $1::timestamptz)
          ORDER BY run_at, created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id, person_id, section, attempts`, [nowIso, leaseMs / 1000])).rows[0];
      return row ? { id: row.id, personId: row.person_id, section: row.section as SectionId, attempts: row.attempts } : undefined;
    },
    complete: async (id, nowIso) => { await this.pool.query("UPDATE research_jobs SET status='done', lease_expires_at=NULL, last_error=NULL, updated_at=$2::timestamptz WHERE id=$1", [id, nowIso]); },
    retry: async (id, runAtIso, countAttempt, message, nowIso) => {
      await this.pool.query(`UPDATE research_jobs SET status='pending', lease_expires_at=NULL, run_at=$2::timestamptz, last_error=$3,
        attempts = GREATEST(0, attempts - CASE WHEN $4 THEN 0 ELSE 1 END), updated_at=$5::timestamptz WHERE id=$1`, [id, runAtIso, message.slice(0, 500), countAttempt, nowIso]);
    },
    fail: async (id, message, nowIso) => { await this.pool.query("UPDATE research_jobs SET status='failed', lease_expires_at=NULL, last_error=$2, updated_at=$3::timestamptz WHERE id=$1", [id, message.slice(0, 500), nowIso]); },
  };
  async withdrawals() { return new Map((await this.pool.query('SELECT name_key, created_at FROM withdrawals')).rows.map(r => [r.name_key as string, (r.created_at as Date).toISOString()])); }
  async withdraw(key: string, nowIso: string) { await this.pool.query('INSERT INTO withdrawals(name_key,created_at) VALUES($1,$2) ON CONFLICT DO NOTHING', [key, nowIso]); }
  async restore(key: string) { await this.pool.query('DELETE FROM withdrawals WHERE name_key=$1', [key]); }
  readonly polls: PollStore = {
    list: async () => (await this.pool.query(`
      SELECT p.id, p.office, p.jurisdiction, p.created_at, p.closes_at,
        json_agg(json_build_object('id',o.id,'name',o.name,'party',o.party,'votes',o.votes,'shown',o.shown) ORDER BY o.position) AS options
      FROM polls p JOIN poll_options o ON o.poll_id=p.id GROUP BY p.id ORDER BY p.created_at DESC, p.id`)).rows
      .map(r => ({ id: r.id, office: r.office, jurisdiction: r.jurisdiction, createdAt: r.created_at.toISOString(), closesAt: r.closes_at.toISOString(), options: r.options })),
    create: async poll => { await this.pool.query(`
      WITH created AS (INSERT INTO polls(id,office,jurisdiction,created_at,closes_at) VALUES($1,$2,$3,$4,$5) RETURNING id)
      INSERT INTO poll_options(id,poll_id,position,name,party)
      SELECT o.id, created.id, o.position, o.name, o.party FROM created, unnest($6::uuid[],$7::text[],$8::text[]) WITH ORDINALITY AS o(id,name,party,position)`,
      [poll.id, poll.office, poll.jurisdiction, poll.createdAt, poll.closesAt, poll.options.map(o => o.id), poll.options.map(o => o.name), poll.options.map(o => o.party)]); },
    close: async (id, nowIso) => (await this.pool.query('UPDATE polls SET closes_at=$2 WHERE id=$1 AND closes_at>$2::timestamptz', [id, nowIso])).rowCount === 1,
    remove: async id => (await this.pool.query('DELETE FROM polls WHERE id=$1', [id])).rowCount === 1,
    voted: async marks => (await this.pool.query('SELECT mark FROM poll_voters WHERE mark = ANY($1::text[])', [marks])).rows.map(r => r.mark as string),
    vote: async (id, option, mark, nowIso) => {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        // Bloquea la fila: un cierre simultáneo espera, y ningún voto entra después de cerrar.
        const poll = (await client.query('SELECT closes_at > $2::timestamptz AS open FROM polls WHERE id=$1 FOR UPDATE', [id, nowIso])).rows[0];
        let result: 'ok' | 'already' | 'closed' | 'missing' = !poll ? 'missing' : !poll.open ? 'closed' : 'ok';
        if (result === 'ok' && !(await client.query('INSERT INTO poll_voters(mark,poll_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [mark, id])).rowCount) result = 'already';
        if (result === 'ok' && !(await client.query('UPDATE poll_options SET votes=votes+1 WHERE id=$1 AND poll_id=$2', [option, id])).rowCount) result = 'missing';
        if (result === 'ok') await client.query('UPDATE poll_options SET shown=votes WHERE poll_id=$1 AND (SELECT sum(votes) FROM poll_options WHERE poll_id=$1) % $2 = 0', [id, BATCH]);
        await client.query(result === 'ok' ? 'COMMIT' : 'ROLLBACK'); return result;
      } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    },
    elections: async () => (await this.pool.query('SELECT id,name,date FROM elections ORDER BY date,id')).rows,
    addElection: async e => { await this.pool.query('INSERT INTO elections(id,name,date) VALUES($1,$2,$3)', [e.id, e.name, e.date]); },
    removeElection: async id => (await this.pool.query('DELETE FROM elections WHERE id=$1', [id])).rowCount === 1,
  };
  async close() { await this.pool.end(); }
}
