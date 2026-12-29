import { z } from 'zod';
import type { Blackout } from './polls.js';

export const SECTION_IDS = ['profile', 'assets', 'legal', 'transparency', 'interests', 'funding', 'decisions', 'polls'] as const;
export const sectionIdSchema = z.enum(SECTION_IDS);
export type SectionId = z.infer<typeof sectionIdSchema>;
export const BASE_SECTIONS: SectionId[] = ['profile', 'assets', 'legal', 'transparency'];
export const EXTRA_SECTIONS: SectionId[] = ['interests', 'funding', 'decisions', 'polls'];
export const SECTION_LABELS: Record<SectionId, string> = {
  profile: 'Trayectoria pública', assets: 'Patrimonio y declaraciones',
  legal: 'Situación judicial', transparency: 'Transparencia y rendición de cuentas',
  interests: 'Vínculos y conflictos de interés', funding: 'Financiamiento electoral',
  decisions: 'Decisiones y compromisos públicos', polls: 'Encuestas y sondeos',
};
export const PROMPT_VERSION = 'evidence-v2';
/** Caracteres que PostgreSQL no puede guardar: el nulo y medio par sustituto. */
const UNSTORABLE = /[\u0000\p{Surrogate}]/u;
export const plainText = (min: number, max: number) => z.string().trim().min(min).max(max).refine(value => !UNSTORABLE.test(value), 'Caracteres no admitidos');
/** Limpia todos los textos de una respuesta externa. */
export const cleanText = <T>(value: T): T => JSON.parse(JSON.stringify(value), (_key, v) => typeof v === 'string' ? v.replace(new RegExp(UNSTORABLE, 'gu'), '') : v) as T;
export const identitySchema = z.object({
  fullName: plainText(3, 120),
  jurisdiction: plainText(3, 120),
  discriminator: plainText(5, 240),
}).strict();
export type Identity = z.infer<typeof identitySchema>;
export const normalize = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Palabras del nombre, sin importar tildes, signos, orden, repeticiones ni caracteres invisibles. */
export const nameKey = (fullName: string) => [...new Set(normalize(fullName).replace(/[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' '))].sort().join(' ');
/** Retiros que alcanzan a un nombre: los que tienen todas sus palabras en él. Uno de una sola palabra exige el nombre exacto. */
export const matchingWithdrawals = (fullName: string, keys: Iterable<string>) => {
  const own = nameKey(fullName), words = new Set(own.split(' '));
  return [...keys].filter(key => key === own || (key.includes(' ') && key.split(' ').every(word => words.has(word))));
};
/** Solo para altas: las letras de otro alfabeto que imitan a las latinas harían pasar un nombre por otro. */
export const newIdentitySchema = identitySchema.refine(({ fullName }) => {
  const letters = fullName.normalize('NFKD').match(/\p{L}/gu) ?? [], latin = letters.filter(letter => /\p{Script=Latin}/u.test(letter));
  return !latin.length || latin.length === letters.length;
}, 'El nombre mezcla alfabetos');

export const safeUrlSchema = z.string().max(2048).refine(value => {
  try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; }
  catch { return false; }
}, 'URL pública HTTP/HTTPS inválida');
export const sourceSchema = z.object({
  title: z.string().trim().min(1).max(500),
  url: safeUrlSchema,
  publishedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
}).strict();
export type Source = z.infer<typeof sourceSchema>;
export const LEGAL_LABELS = {
  public_record: 'Registro público', allegation: 'Denuncia o alegación',
  investigation: 'Investigación judicial', judgment: 'Sentencia',
  unverified: 'No verificado',
} as const;
export const caseMatterSchema = z.enum(['corruption', 'criminal', 'performance']);
export type CaseMatter = z.infer<typeof caseMatterSchema>;
export const caseStageSchema = z.enum(['reported', 'investigated', 'charged', 'sanctioned', 'final', 'closed']);
export type CaseStage = z.infer<typeof caseStageSchema>;
/** Ficha de una encuesta publicada. Lo que la fuente no informa queda nulo y se muestra como faltante. */
export const publishedPollSchema = z.object({
  pollster: z.string().trim().min(2).max(200), sponsor: z.string().trim().min(2).max(200).nullable(),
  fieldwork: z.string().trim().min(4).max(100).nullable(), sample: z.number().int().positive().nullable(), margin: z.number().min(0).max(100).nullable(),
  results: z.array(z.object({ name: z.string().trim().min(1).max(120), percent: z.number().min(0).max(100) }).strict()).min(1).max(20),
}).strict();
export type PublishedPoll = z.infer<typeof publishedPollSchema>;
export const findingSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  status: z.enum(['public_record', 'allegation', 'investigation', 'judgment', 'unverified']),
  sourceUrls: z.array(safeUrlSchema).max(20),
  eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  /** Antecedente que alimenta el medidor. Nulo si el hallazgo no es una causa o sanción contra esta persona. */
  record: z.object({ caseName: z.string().trim().min(3).max(200), matter: caseMatterSchema, stage: caseStageSchema }).strict().nullable().default(null),
  poll: publishedPollSchema.nullable().default(null),
}).strict();
export const contentSchema = z.object({
  identityConfirmed: z.boolean(),
  summary: z.string().trim().min(1).max(8000),
  evidence: z.enum(['supported', 'partial', 'insufficient']),
  findings: z.array(findingSchema).max(30),
  limitations: z.array(z.string().trim().min(1).max(1000)).min(1).max(20),
  sources: z.array(sourceSchema).max(50),
}).strict();
export type Content = z.infer<typeof contentSchema>;
export interface Grounding {
  queries: string[];
  sources: Source[];
  supports: { text: string; startIndex: number | null; endIndex: number | null; sourceUrls: string[] }[];
  searchSuggestionsHtml: string | null;
}
export interface ProviderResult { content: Content; grounding: Grounding; model: string }
export interface Snapshot extends ProviderResult {
  revision: string; updatedAt: string; expiresAt: string; promptVersion: string;
}
export interface QuestionEntry { question: string; versions: Snapshot[]; lastError?: AttemptError }
export interface SafeDiagnostic {
  category: string;
  stage: 'preflight' | 'request' | 'response' | 'json' | 'schema' | 'grounding' | 'identity' | 'validation' | 'unknown';
  status?: number; transport?: string; finishReason?: string; issueCount?: number;
}
export interface AttemptError { at: string; message: string; diagnostic?: SafeDiagnostic }
export interface Person {
  id: string; identity: Identity; createdAt: string; version: number;
  sections: Partial<Record<SectionId, Snapshot[]>>;
  questions: Record<string, QuestionEntry>;
  lastErrors: Partial<Record<SectionId, AttemptError>>;
  /** Total de versiones guardadas por sección; `sections` puede contener solo las más recientes. */
  historyTotals?: Partial<Record<SectionId, number>>;
}
export type Freshness = 'missing' | 'fresh' | 'stale';
export interface PersonView extends Person {
  freshness: Record<SectionId, Freshness>;
  questionFreshness: Record<string, Freshness>;
  /** Si hay veda, la sección de encuestas no viaja. */
  pollBlackout?: Blackout | null;
  /** Fecha en que se retiró el informe. Si está, no viajan ni los temas ni las respuestas. */
  withdrawnAt?: string;
}
export interface PersonSummary { id: string; identity: Identity; updatedAt: string | null }
export interface ResearchResult { person: PersonView; updated: SectionId[]; reused: SectionId[]; errors: { section: SectionId; message: string; code?: string }[] }
/** Versiones de una sección que se devuelven por defecto; el resto se pide por páginas. */
export const HISTORY_PAGE = 10;
export interface VersionsPage { versions: Snapshot[]; hasMore: boolean }
export const versionsQuerySchema = z.object({
  before: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(HISTORY_PAGE),
}).strict();
export const researchSchema = z.object({
  sections: z.array(sectionIdSchema).min(1).max(SECTION_IDS.length),
  force: z.boolean().default(false),
}).strict();
export const questionSchema = z.object({ question: plainText(3, 1000), force: z.boolean().default(false) }).strict();
