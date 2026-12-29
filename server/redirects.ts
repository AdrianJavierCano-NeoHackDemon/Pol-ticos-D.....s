import { safeUrlSchema } from '../shared/contracts.js';

const TIMEOUT_MS = 5000;
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Google Search no devuelve la dirección del documento, sino un enlace intermedio propio. */
export function isGoogleRedirect(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.host === 'vertexaisearch.cloud.google.com' && u.pathname.startsWith('/grounding-api-redirect/');
  } catch { return false; }
}
/**
 * Averigua el destino de los enlaces intermedios leyendo solo la cabecera Location:
 * nunca visita el sitio de destino. Un enlace que no se puede resolver queda sin traducir,
 * de modo que la validación de fuentes sigue rechazando lo que no puede comprobar.
 */
export async function resolveGoogleRedirects(urls: string[], request: Fetch = fetch): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  await Promise.all([...new Set(urls)].filter(isGoogleRedirect).map(async url => {
    try {
      const response = await request(url, { method: 'HEAD', redirect: 'manual', signal });
      const target = safeUrlSchema.safeParse(response.headers.get('location'));
      if (response.status >= 300 && response.status < 400 && target.success && !isGoogleRedirect(target.data)) resolved.set(url, target.data);
    } catch { /* Sin destino comprobado: se conserva el enlace original. */ }
  }));
  return resolved;
}
