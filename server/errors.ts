import { z } from 'zod';
import type { SafeDiagnostic } from '../shared/contracts.js';

const codes = [
  'MISSING_KEY', 'GEMINI_AUTH', 'GEMINI_ACCESS', 'GEMINI_MODEL', 'GEMINI_QUOTA',
  'GEMINI_REQUEST', 'GEMINI_TIMEOUT', 'GEMINI_NETWORK', 'GEMINI_SERVER',
  'GEMINI_UNAVAILABLE', 'GEMINI_RESPONSE_INCOMPLETE', 'GEMINI_RESPONSE_EMPTY',
  'GEMINI_OUTPUT_JSON', 'GEMINI_OUTPUT_SCHEMA', 'GEMINI_LOCAL_QUEUE', 'GEMINI_LOCAL_BUDGET', 'ACCOUNT_DAILY_BUDGET',
  'ACCOUNT_HOURLY_BUDGET', 'PROVIDER_BUSY',
  'EVIDENCE_IDENTITY', 'EVIDENCE_REFERENCE', 'EVIDENCE_GROUNDING', 'EVIDENCE_INSUFFICIENT',
  'LIVE_CHECK_BLOCKED',
] as const;
export type DiagnosticCode = typeof codes[number];
/** Presupuesto, cola o cuota agotados: no dicen nada sobre la sección consultada. */
export const DEFERRABLE_CODES: ReadonlySet<string> = new Set<DiagnosticCode>(['PROVIDER_BUSY', 'ACCOUNT_HOURLY_BUDGET', 'GEMINI_LOCAL_BUDGET', 'ACCOUNT_DAILY_BUDGET', 'GEMINI_LOCAL_QUEUE', 'GEMINI_QUOTA']);
export const TRANSPORT_CODES = [
  'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID',
] as const;
const finishReasons = [
  'STOP', 'MAX_TOKENS', 'SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII',
  'MALFORMED_FUNCTION_CALL', 'OTHER', 'NO_CANDIDATES', 'UNKNOWN',
] as const;
const diagnosticSchema = z.object({
  category: z.enum(codes),
  stage: z.enum(['preflight', 'request', 'response', 'json', 'schema', 'grounding', 'identity', 'validation', 'unknown']),
  status: z.number().int().min(100).max(599).optional(),
  transport: z.enum(TRANSPORT_CODES).optional(),
  finishReason: z.enum(finishReasons).optional(),
  issueCount: z.number().int().min(0).max(1000).optional(),
}).strict();

export class ResearchError extends Error {
  readonly code: DiagnosticCode;
  readonly status?: number;
  readonly diagnostic: SafeDiagnostic;
  constructor(code: DiagnosticCode, diagnostic: Omit<SafeDiagnostic, 'category'>) {
    super('No se pudo completar la investigación; el diagnóstico conservado excluye datos sensibles.');
    this.name = 'ResearchError'; this.code = code;
    this.diagnostic = diagnosticSchema.parse({ ...diagnostic, category: code });
    this.status = this.diagnostic.status;
  }
}
export function safeFinishReason(reason: unknown) {
  return finishReasons.includes(reason as typeof finishReasons[number]) ? reason as typeof finishReasons[number] : 'UNKNOWN';
}
export function diagnosticFrom(error: unknown): SafeDiagnostic | undefined {
  const result = diagnosticSchema.safeParse((error as { diagnostic?: unknown })?.diagnostic);
  return result.success ? result.data : undefined;
}
export function sanitizeProviderError(error: unknown, stage: SafeDiagnostic['stage'] = 'request'): ResearchError {
  if (error instanceof ResearchError) return error;
  const candidate = error as { status?: unknown; message?: unknown; name?: unknown; code?: unknown; cause?: { code?: unknown } };
  const status = typeof candidate?.status === 'number' && Number.isInteger(candidate.status) &&
    candidate.status >= 100 && candidate.status <= 599 ? candidate.status : undefined;
  // Inspect in memory only. Never retain the raw message, stack, cause, response, headers, or prompt.
  const detail = typeof candidate?.message === 'string' ? candidate.message : '';
  const transportCandidate = candidate?.cause?.code ?? candidate?.code;
  const transport = TRANSPORT_CODES.includes(transportCandidate as typeof TRANSPORT_CODES[number])
    ? transportCandidate as typeof TRANSPORT_CODES[number] : undefined;
  let code: DiagnosticCode = 'GEMINI_UNAVAILABLE';
  if (status === 401 || /API_KEY_INVALID|API key not valid|API_KEY_EXPIRED|reported as leaked/i.test(detail)) code = 'GEMINI_AUTH';
  else if (status === 403) code = 'GEMINI_ACCESS';
  else if (status === 404) code = 'GEMINI_MODEL';
  else if (status === 429) code = 'GEMINI_QUOTA';
  else if (status === 400) code = 'GEMINI_REQUEST';
  else if (status && status >= 500) code = 'GEMINI_SERVER';
  else if (candidate?.name === 'AbortError' || candidate?.name === 'TimeoutError' || /timed out|timeout/i.test(detail)) code = 'GEMINI_TIMEOUT';
  else if (transport) code = 'GEMINI_NETWORK';
  else if (error instanceof z.ZodError) return new ResearchError('GEMINI_OUTPUT_SCHEMA', { stage: 'schema', issueCount: Math.min(error.issues.length, 1000) });
  else if (error instanceof SyntaxError) return new ResearchError('GEMINI_OUTPUT_JSON', { stage: 'json' });
  return new ResearchError(code, { stage, ...(status ? { status } : {}), ...(transport ? { transport } : {}) });
}
