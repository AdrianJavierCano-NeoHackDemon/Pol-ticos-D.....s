import { createHash, randomUUID } from 'node:crypto';
import { blackout, endOfDay, BATCH, MIN_LAST_BATCH, type Election, type NewPoll, type PollsPage, type StoredPoll } from '../shared/polls.js';
import type { Store } from './storage.js';

export class PollError extends Error { constructor(readonly status: 400 | 403 | 404 | 409, message: string) { super(message); } }
const digest = (...parts: string[]) => createHash('sha256').update(parts.join(':')).digest('hex');
/** Impide votar dos veces sin guardar quién votó: el voto se suma a un total y nunca se asocia a esta marca. */
export const voterMark = (poll: string, owner: string) => digest('voto', poll, owner);

export class PollService {
  constructor(private store: Store, private now = () => Date.now()) {}
  private get iso() { return new Date(this.now()).toISOString(); }
  private async blackout() { return blackout(await this.store.polls.elections(), this.now()); }
  async page(owner: string, admin: boolean): Promise<PollsPage> {
    const [polls, elections] = await Promise.all([this.store.polls.list(), this.store.polls.elections()]);
    const veda = blackout(elections, this.now()), marks = await this.store.polls.voted(polls.map(p => voterMark(p.id, owner)));
    return { admin, blackout: veda, elections: admin ? elections : [], polls: polls.map(p => {
      const open = Date.parse(p.closesAt) > this.now(), voted = marks.includes(voterMark(p.id, owner));
      const sum = (key: 'votes' | 'shown') => p.options.reduce((total, o) => total + o[key], 0);
      const final = !open && sum('votes') >= BATCH && sum('votes') - sum('shown') >= MIN_LAST_BATCH ? 'votes' : 'shown';
      const total = sum(final), visible = !veda && (voted || !open) && total > 0;
      const options = p.options.map(({ id, name, party, ...o }) => ({ id, name, party, votes: visible ? o[final] : null }));
      // Mientras se vota, el orden cambia de una cuenta a otra para no favorecer a quien está primero.
      const order = (id: string) => digest(owner, id);
      options.sort((a, b) => visible ? b.votes! - a.votes! || a.name.localeCompare(b.name) : order(a.id).localeCompare(order(b.id)));
      return { id: p.id, office: p.office, jurisdiction: p.jurisdiction, closesAt: p.closesAt, open, voted, total, options };
    }) };
  }
  async create(input: NewPoll) {
    const closesAt = endOfDay(input.closesOn), left = Date.parse(closesAt) - this.now();
    if (left <= 0 || left > 366 * 86400000) throw new PollError(400, 'La fecha de cierre tiene que ser de hoy en adelante y dentro del próximo año.');
    if ((await this.store.polls.list()).length >= 100) throw new PollError(400, 'Llegaste al máximo de 100 encuestas. Borrá alguna para crear otra.');
    const poll: StoredPoll = { id: randomUUID(), office: input.office, jurisdiction: input.jurisdiction, createdAt: this.iso, closesAt,
      options: input.options.map(o => ({ id: randomUUID(), ...o, votes: 0, shown: 0 })) };
    await this.store.polls.create(poll);
  }
  async vote(id: string, option: string, owner: string) {
    if (await this.blackout()) throw new PollError(409, 'No se puede votar durante la veda electoral.');
    const result = await this.store.polls.vote(id, option, voterMark(id, owner), this.iso);
    if (result === 'missing') throw new PollError(404, 'Esa encuesta ya no existe.');
    if (result === 'closed') throw new PollError(409, 'La encuesta ya cerró.');
    if (result === 'already') throw new PollError(409, 'Ya votaste en esta encuesta.');
  }
  async close(id: string) { if (!await this.store.polls.close(id, this.iso)) throw new PollError(404, 'La encuesta no existe o ya cerró.'); }
  async remove(id: string) { if (!await this.store.polls.remove(id)) throw new PollError(404, 'Esa encuesta ya no existe.'); }
  async addElection(input: Omit<Election, 'id'>) {
    if ((await this.store.polls.elections()).length >= 50) throw new PollError(400, 'Llegaste al máximo de 50 elecciones cargadas.');
    await this.store.polls.addElection({ id: randomUUID(), ...input });
  }
  async removeElection(id: string) { if (!await this.store.polls.removeElection(id)) throw new PollError(404, 'Esa elección ya no está cargada.'); }
}
/** Correos con permiso de administración, separados por comas. */
export function adminEmails(value = '') {
  const list = value.split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
  if (list.some(v => !/^[^\s@]+@[^\s@]+$/.test(v))) throw new Error('ADMIN_EMAILS debe tener correos separados por comas');
  return new Set(list);
}
