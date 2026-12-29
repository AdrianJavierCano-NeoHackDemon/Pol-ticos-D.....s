import { isIPv6 } from 'node:net';
import type { GoogleSettings } from './google.js';

/** Cuenta solicitudes por visitante en ventanas fijas, con memoria acotada. */
export class VisitorLimit {
  private counts = new Map<string, number>();
  private start = Date.now();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  static key(ip = '') {
    const address = ip.replace(/^::ffff:(?=\d+\.)/i, '');
    if (!isIPv6(address)) return address;
    // Un hogar recibe un bloque /64 completo: se cuenta el bloque, no cada dirección.
    const [head, tail] = address.split('%')[0].split('::');
    const left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
    const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
    return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':');
  }
  exceeded(ip?: string) {
    const now = Date.now();
    if (now - this.start >= this.windowMs || this.counts.size > 50000) { this.start = now; this.counts.clear(); }
    const key = VisitorLimit.key(ip), used = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, used);
    return used > this.max;
  }
}

export interface PublicationSettings { host: string; origins?: string[]; google?: GoogleSettings; secure: boolean; trustProxy: number }
/** Valida la configuración de red al arrancar: publicar sin cuentas o sin HTTPS es un error, no un aviso. */
export function publicationSettings(env: Record<string, string | undefined>): PublicationSettings {
  const loopback = (host: string) => ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
  const host = env.BIND_HOST || '127.0.0.1', clientId = env.GOOGLE_CLIENT_ID, clientSecret = env.GOOGLE_CLIENT_SECRET;
  let published = false;
  if (env.APP_ORIGIN) {
    let url: URL;
    try { url = new URL(env.APP_ORIGIN); } catch { throw new Error('APP_ORIGIN inválido: usar por ejemplo https://ejemplo.org'); }
    if (url.origin !== env.APP_ORIGIN) throw new Error('APP_ORIGIN debe ser solo el origen, sin barra final ni ruta: ' + url.origin);
    published = !loopback(url.hostname);
    if (published && url.protocol !== 'https:') throw new Error('APP_ORIGIN debe usar https:// para publicar la aplicación');
  }
  if (!loopback(host) && !published) throw new Error('Para escuchar fuera de este equipo hace falta APP_ORIGIN con https://');
  if (!clientId !== !clientSecret) throw new Error('GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET van juntos');
  if (published && !clientId) throw new Error('Para publicar la aplicación hacen falta GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET');
  if (clientId && !env.APP_ORIGIN) throw new Error('Para entrar con Google hace falta APP_ORIGIN');
  const trustProxy = Number(env.TRUST_PROXY || (published ? 1 : 0));
  if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 5) throw new Error('TRUST_PROXY debe ser un entero entre 0 y 5');
  return { host, trustProxy, google: clientId && clientSecret ? { clientId, clientSecret, origin: env.APP_ORIGIN! } : undefined, origins: env.APP_ORIGIN ? [env.APP_ORIGIN] : undefined, secure: published || env.COOKIE_SECURE === 'true' };
}
