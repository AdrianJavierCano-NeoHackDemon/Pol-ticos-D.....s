import { z } from 'zod';

/** Con menos votos no se muestran resultados: en un grupo chico permitirían deducir qué votó alguien. */
export const MIN_VOTES = 10;
export const MAX_OPTIONS = 10;
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => { const d = new Date(v + 'T00:00:00Z'); return !Number.isNaN(+d) && d.toISOString().startsWith(v); });
export const newPollSchema = z.object({
  office: text(3, 120), jurisdiction: text(3, 120), closesOn: dateSchema,
  options: z.array(z.object({ name: text(3, 120), party: text(2, 120).nullable() }).strict()).min(2).max(MAX_OPTIONS),
}).strict().refine(p => new Set(p.options.map(o => o.name.toLowerCase())).size === p.options.length, 'Candidatos repetidos');
export type NewPoll = z.infer<typeof newPollSchema>;
export const voteSchema = z.object({ option: z.string().uuid() }).strict();
export const newElectionSchema = z.object({ name: text(3, 120), date: dateSchema }).strict();
export interface Election { id: string; name: string; date: string }

export interface StoredPoll { id: string; office: string; jurisdiction: string; createdAt: string; closesAt: string; options: { id: string; name: string; party: string | null; votes: number }[] }
export interface PollView {
  id: string; office: string; jurisdiction: string; closesAt: string; open: boolean; voted: boolean; total: number;
  /** `votes` es nulo hasta votar o cerrar, con menos de MIN_VOTES o durante la veda. */
  options: { id: string; name: string; party: string | null; votes: number | null }[];
}
export interface Blackout { election: string; until: string }
export interface PollsPage { admin: boolean; blackout: Blackout | null; polls: PollView[]; elections: Election[] }

/**
 * Veda de encuestas. Ley 26.215, art. 44 quáter: nada en los ocho días previos a la elección general; Código Electoral
 * Nacional, art. 71 inc. h: tampoco proyecciones hasta tres horas después del cierre (18 h). Se aplica a toda elección cargada.
 */
export function blackout(elections: Election[], now: number): Blackout | null {
  const active = elections.map(e => {
    const day = Date.parse(e.date + 'T00:00:00-03:00');
    return { election: e.name, start: day - 8 * 86400000, end: day + 21 * 3600000 };
  }).filter(e => now >= e.start && now < e.end).sort((a, b) => b.end - a.end)[0];
  return active ? { election: active.election, until: new Date(active.end).toISOString() } : null;
}
export const endOfDay = (date: string) => new Date(date + 'T23:59:59-03:00').toISOString();
