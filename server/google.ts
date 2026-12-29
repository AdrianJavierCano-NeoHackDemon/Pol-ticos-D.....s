import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth', TOKEN = 'https://oauth2.googleapis.com/token';
export const CALLBACK_PATH = '/api/login/callback';
export interface GoogleSettings { clientId: string; clientSecret: string; origin: string }
export interface Account { owner: string; email: string }

const claimsSchema = z.object({
  iss: z.enum(['https://accounts.google.com', 'accounts.google.com']), aud: z.string(), exp: z.number(), nonce: z.string(),
  sub: z.string().min(1).max(255), email: z.string().min(3).max(320), email_verified: z.literal(true),
});
const random = () => randomBytes(32).toString('base64url');
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
/** Mismo dueño siempre para la misma cuenta de Google: borrar la cuenta y volver a entrar no reinicia su tope diario. */
export function ownerFor(subject: string) {
  const h = createHash('sha256').update('google:' + subject).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Inicio de sesión con Google (OpenID Connect, código de autorización con PKCE). */
export class GoogleLogin {
  constructor(private readonly settings: GoogleSettings, private readonly request: typeof fetch = fetch) {}
  private get redirectUri() { return this.settings.origin + CALLBACK_PATH; }
  begin() {
    const state = random(), nonce = random(), verifier = random();
    const url = new URL(AUTHORIZE);
    url.search = new URLSearchParams({
      client_id: this.settings.clientId, redirect_uri: this.redirectUri, response_type: 'code', scope: 'openid email', state, nonce,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'select_account',
    }).toString();
    return { url: url.toString(), cookie: [state, nonce, verifier].join('.') };
  }
  /** `cookie` prueba que la vuelta corresponde a un ingreso iniciado en este mismo navegador. */
  async finish(cookie: string | undefined, state: unknown, code: unknown): Promise<Account> {
    const [expected, nonce, verifier] = cookie?.split('.') ?? [];
    if (!expected || !nonce || !verifier || typeof state !== 'string' || typeof code !== 'string' || !same(expected, state)) throw new Error('Ingreso inválido');
    const response = await this.request(TOKEN, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: this.redirectUri,
        client_id: this.settings.clientId, client_secret: this.settings.clientSecret }),
    });
    if (!response.ok) throw new Error('Google rechazó el ingreso');
    // El token llega directamente de Google por TLS: según OpenID Connect no hace falta volver a verificar su firma.
    const { id_token: token } = z.object({ id_token: z.string() }).parse(await response.json());
    const claims = claimsSchema.parse(JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')));
    if (claims.aud !== this.settings.clientId || !same(claims.nonce, nonce) || claims.exp * 1000 <= Date.now()) throw new Error('Ingreso inválido');
    return { owner: ownerFor(claims.sub), email: claims.email };
  }
}
