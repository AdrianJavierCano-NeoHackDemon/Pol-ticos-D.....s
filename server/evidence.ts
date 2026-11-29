import { ResearchError } from './errors.js';
import { contentSchema, sourceSchema, type ProviderResult, type Source } from '../shared/contracts.js';

export function canonicalUrl(raw: string): string {
  const u = new URL(raw); u.hash = '';
  for (const key of [...u.searchParams.keys()]) {
    if (/^(utm_.+|gclid|fbclid)$/i.test(key)) u.searchParams.delete(key);
  }
  u.searchParams.sort();
  return u.toString();
}
export function deduplicateSources(sources: Source[]): Source[] {
  const map = new Map<string, Source>();
  for (const source of sources) {
    const valid = sourceSchema.parse(source);
    const url = canonicalUrl(valid.url);
    const previous = map.get(url);
    map.set(url, { ...valid, url, publishedAt: valid.publishedAt ?? previous?.publishedAt ?? null });
  }
  return [...map.values()];
}
export function validateResult(result: ProviderResult): ProviderResult {
  const content = contentSchema.parse(result.content);
  if (!content.identityConfirmed) throw new ResearchError('EVIDENCE_IDENTITY', { stage: 'identity' });
  const grounded = deduplicateSources(result.grounding.sources);
  const sources = deduplicateSources([...grounded, ...content.sources]);
  const known = new Set(sources.map(s => s.url));
  const verifiedBySearch = new Set(grounded.map(s => s.url));
  for (const finding of content.findings) {
    finding.sourceUrls = [...new Set(finding.sourceUrls.map(canonicalUrl))];
    if (finding.sourceUrls.some(url => !known.has(url))) throw new ResearchError('EVIDENCE_REFERENCE', { stage: 'validation' });
    if (finding.status !== 'unverified' &&
        (!finding.sourceUrls.length || finding.sourceUrls.some(url => !verifiedBySearch.has(url))))
      throw new ResearchError('EVIDENCE_GROUNDING', { stage: 'grounding' });
  }
  if (content.evidence !== 'insufficient' &&
      (!content.findings.length || !content.findings.some(f => f.status !== 'unverified')))
    throw new ResearchError('EVIDENCE_INSUFFICIENT', { stage: 'validation' });
  content.sources = sources;
  return { content, model: result.model, grounding: { ...result.grounding, sources: grounded } };
}
