import { PROMPT_VERSION, type SectionId } from '../shared/contracts.js';
import type { ResearchService } from './research.js';
import { SYSTEM_OWNER, type PurgeResult } from './storage.js';
import { DEFERRABLE_CODES } from './errors.js';

export { SYSTEM_OWNER };
const HOUR = 3600000;
// Errores sin sentido reintentar: la configuración debe corregirse primero.
const PERMANENT = new Set(['MISSING_KEY', 'GEMINI_AUTH', 'GEMINI_ACCESS', 'GEMINI_MODEL', 'GEMINI_REQUEST']);

function integerSetting(env: Record<string, string | undefined>, name: string, fallback: number, max: number) {
  const value = Number(env[name] || fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(name + ' debe ser un entero entre 1 y ' + max);
  return value;
}
/** Valida la configuración al arrancar. Un intervalo no numérico haría correr el ciclo sin pausa. */
export function backgroundSettings(env: Record<string, string | undefined>) {
  return {
    batch: integerSetting(env, 'BACKGROUND_BATCH', 5, 100),
    intervalMs: Math.max(30, integerSetting(env, 'BACKGROUND_INTERVAL_SECONDS', 300, 86400)) * 1000,
  };
}

export interface BackgroundOptions {
  /** Actualizar secciones vencidas. La retención corre siempre. */
  refresh?: boolean;
  /** Tareas procesadas y encoladas por ciclo. */
  batch?: number;
  maxAttempts?: number;
  leaseMs?: number;
  /** Una sección que falló no se vuelve a encolar durante este tiempo. */
  errorCooldownMs?: number;
  /** Espera tras una tarea dada por fallida, para que una sección rota no consuma cuota sin fin. */
  failedCooldownMs?: number;
  deferMs?: number;
  purgeEveryMs?: number;
}
export interface TickResult { enqueued: number; done: number; retried: number; deferred: number; failed: number; purged?: PurgeResult }

export class BackgroundWorker {
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;
  private started = false;
  private stopRequested = false;
  private lastPurge = -Infinity;
  private readonly o: Required<BackgroundOptions>;
  constructor(private service: ResearchService, options: BackgroundOptions = {}) {
    this.o = { refresh: false, batch: 5, maxAttempts: 5, leaseMs: 5 * 60000, errorCooldownMs: HOUR, failedCooldownMs: 24 * HOUR, deferMs: 15 * 60000, purgeEveryMs: 24 * HOUR, ...options };
  }
  private get iso() { return new Date(this.service.now()).toISOString(); }
  /** Espera exponencial: 2, 4, 8… minutos, con tope de una hora. */
  private backoff(attempts: number) { return Math.min(HOUR, 2 ** attempts * 60000); }

  async enqueueStale(): Promise<number> {
    const jobs = this.service.store.jobs; if (!jobs) return 0;
    const now = this.service.now();
    const stale = await jobs.staleSections({
      nowIso: new Date(now).toISOString(), errorCutoffIso: new Date(now - this.o.errorCooldownMs).toISOString(),
      failedCutoffIso: new Date(now - this.o.failedCooldownMs).toISOString(),
      promptVersion: PROMPT_VERSION, model: this.service.provider.model, limit: this.o.batch,
      skipPolls: !!await this.service.pollBlackout(), withdrawn: [...(await this.service.store.withdrawals()).keys()],
    });
    return jobs.enqueue(stale, new Date(now).toISOString());
  }

  async runDue(max = this.o.batch): Promise<Pick<TickResult, 'done' | 'retried' | 'deferred' | 'failed'>> {
    const jobs = this.service.store.jobs, result = { done: 0, retried: 0, deferred: 0, failed: 0 };
    if (!jobs) return result;
    for (let i = 0; i < max && !this.stopRequested; i++) {
      const job = await jobs.claim(this.iso, this.o.leaseMs);
      if (!job) break;
      // Un proceso interrumpido deja la tarea "running"; al recuperarla cuenta como intento.
      if (job.attempts > this.o.maxAttempts) { await jobs.fail(job.id, 'Se superó el máximo de intentos', this.iso); result.failed++; continue; }
      let failure: { code?: string; message: string } | undefined;
      try {
        const run = await this.service.research(job.personId, [job.section as SectionId], false, SYSTEM_OWNER, true);
        failure = run.errors[0];
      } catch (error) { failure = { code: (error as { code?: string })?.code, message: error instanceof Error ? error.message : 'Error desconocido' }; }
      if (!failure || ['POLL_BLACKOUT', 'REPORT_WITHDRAWN'].includes(failure.code ?? '')) { await jobs.complete(job.id, this.iso); result.done++; }
      else if (failure.code && PERMANENT.has(failure.code)) { await jobs.fail(job.id, failure.message, this.iso); result.failed++; }
      else if (failure.code && DEFERRABLE_CODES.has(failure.code)) {
        await jobs.retry(job.id, new Date(this.service.now() + this.o.deferMs).toISOString(), false, failure.message, this.iso); result.deferred++;
        break; // sin presupuesto: no tiene sentido seguir en este ciclo
      } else if (job.attempts >= this.o.maxAttempts) { await jobs.fail(job.id, failure.message, this.iso); result.failed++; }
      else { await jobs.retry(job.id, new Date(this.service.now() + this.backoff(job.attempts)).toISOString(), true, failure.message, this.iso); result.retried++; }
    }
    return result;
  }

  /** Un ciclo: retención diaria, encolar vencidas y procesar tareas debidas. */
  async tick(): Promise<TickResult> {
    const result: TickResult = { enqueued: 0, done: 0, retried: 0, deferred: 0, failed: 0 };
    if (this.service.now() - this.lastPurge >= this.o.purgeEveryMs) { result.purged = await this.service.purge(); this.lastPurge = this.service.now(); }
    if (this.o.refresh && this.service.store.jobs) {
      result.enqueued = await this.enqueueStale();
      Object.assign(result, await this.runDue());
    }
    return result;
  }

  start(intervalMs: number, log: (message: string) => void = console.log) {
    if (this.started) return;
    this.started = true; this.stopRequested = false;
    const loop = () => {
      this.running = this.tick().then(r => {
        if (r.enqueued || r.done || r.failed || r.retried || r.deferred || r.purged?.sessions) log('Segundo plano: ' + JSON.stringify(r));
      }).catch(() => console.error('Falló un ciclo en segundo plano; se reintentará.'))
        .finally(() => { if (!this.stopRequested) { this.timer = setTimeout(loop, intervalMs); this.timer.unref(); } });
    };
    loop();
  }
  async stop() {
    this.stopRequested = true; if (this.timer) clearTimeout(this.timer);
    await this.running?.catch(() => {});
    this.started = false;
  }
}
