import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { createApp, type AppOptions } from '../server/app.js';
import { VisitorLimit, publicationSettings } from '../server/access.js';
import { GoogleLogin, ownerFor } from '../server/google.js';
import { FileStore } from '../server/store.js';
import { ResearchService, publicError } from '../server/research.js';
import { FakeProvider, identity } from './helpers.js';

const settings = { clientId: 'cliente-ficticio', clientSecret: 'secreto-ficticio', origin: 'https://monitor.example' };
const json = { 'Content-Type': 'application/json', 'X-Requested-With': 'integrity-monitor' };
/** Google simulado: responde con las declaraciones pedidas y registra lo recibido. */
function fakeGoogle() {
  const google = { claims: {} as Record<string, unknown>, status: 200, bodies: [] as URLSearchParams[], login: undefined as unknown as GoogleLogin };
  google.login = new GoogleLogin(settings, (async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token'); google.bodies.push(init.body as URLSearchParams);
    const token = ['e30', Buffer.from(JSON.stringify(google.claims)).toString('base64url'), 'firma'].join('.');
    return new Response(JSON.stringify({ id_token: token }), { status: google.status });
  }) as typeof fetch);
  return google;
}
async function start(t: TestContext, options: AppOptions = {}) {
  await mkdir('.test-data', { recursive: true });
  const store = await FileStore.open(await mkdtemp(path.resolve('.test-data/access-')));
  const provider = new FakeProvider(), service = new ResearchService(store, provider), google = fakeGoogle();
  const servers: ReturnType<ReturnType<typeof createApp>['listen']>[] = [];
  const listen = async (extra: AppOptions = {}) => {
    const server = createApp(service, { google: google.login, rateLimit: 100, ...options, ...extra }).listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve)); servers.push(server);
    return 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api';
  };
  t.after(async () => { await service.idle(); for (const s of servers) await new Promise<void>(resolve => s.close(() => resolve())); await store.close(); });
  const url = await listen();
  /** Recorre el ingreso completo; `change` altera las declaraciones y `tamper` la vuelta. */
  const enter = async (sub: string, change: Record<string, unknown> = {}, tamper: { cookie?: string; state?: string } = {}) => {
    const begin = await fetch(url + '/login', { redirect: 'manual' });
    const target = new URL(begin.headers.get('location')!), cookie = begin.headers.get('set-cookie')!.split(';')[0];
    google.claims = { iss: 'https://accounts.google.com', aud: settings.clientId, exp: Date.now() / 1000 + 300, nonce: target.searchParams.get('nonce'), sub, email: sub + '@example.org', email_verified: true, ...change };
    const back = await fetch(url + '/login/callback?code=codigo&state=' + (tamper.state ?? target.searchParams.get('state')), { redirect: 'manual', headers: { Cookie: tamper.cookie ?? cookie } });
    const session = back.headers.getSetCookie().find(c => c.startsWith('integrity_session='));
    return { target, begin, back, session, headers: { ...json, Cookie: session?.split(';')[0] ?? '' } };
  };
  return { url, listen, store, service, provider, google, enter };
}

test('cuentas: sin ingresar no se lee, no se escribe, no se consulta al proveedor ni se crean sesiones', async t => {
  const { url, store, service, provider } = await start(t);
  const anonymous = await store.session(), p = await service.create(identity, anonymous.owner);
  for (const cookie of ['', 'integrity_session=' + 'a'.repeat(64), 'integrity_session=x', 'integrity_session=' + anonymous.token]) {
    const headers = { ...json, Cookie: cookie };
    for (const [method, route] of [['GET', '/people'], ['GET', '/people/' + p.id], ['GET', '/people/' + p.id + '/sections/legal/versions'], ['POST', '/people'],
      ['POST', '/people/' + p.id + '/research'], ['POST', '/people/' + p.id + '/questions'], ['DELETE', '/people/' + p.id], ['DELETE', '/session']]) {
      const response = await fetch(url + route, { method, headers, body: method === 'GET' ? undefined : JSON.stringify({ sections: ['profile'], question: 'Pregunta' }) });
      assert.equal(response.status, 401, method + ' ' + route); assert.equal(response.headers.get('set-cookie'), null);
    }
  }
  assert.equal(provider.calls.length, 0);
  assert.equal((await store.purgeExpired('2999-01-01T00:00:00Z')).sessions, 1);
  assert.deepEqual(await (await fetch(url + '/access')).json(), { required: true, email: null, admin: false });
});
test('cuentas: ingreso con Google usa estado, nonce y PKCE, y crea una sesión protegida', async t => {
  const { enter, google, url } = await start(t, { secureCookies: true });
  const { target, begin, back, session, headers } = await enter('lucia');
  assert.equal(target.origin + target.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(target.searchParams.get('redirect_uri'), 'https://monitor.example/api/login/callback');
  assert.equal(target.searchParams.get('scope'), 'openid email');
  assert.equal(target.searchParams.get('code_challenge'), createHash('sha256').update(google.bodies[0].get('code_verifier')!).digest('base64url'));
  assert(!target.search.includes(settings.clientSecret));
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax']) assert(begin.headers.get('set-cookie')!.includes(flag), flag);
  assert.equal(back.headers.get('location'), '/');
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert(session!.includes(flag), flag);
  assert.deepEqual(await (await fetch(url + '/access', { headers })).json(), { required: true, email: 'lucia@example.org', admin: false });
});
test('cuentas: rechaza vueltas alteradas y declaraciones que no corresponden', async t => {
  const { enter, google } = await start(t);
  const attempts: [Record<string, unknown>, { cookie?: string; state?: string }][] = [
    [{}, { state: 'otro' }], [{}, { cookie: '' }], [{}, { cookie: 'integrity_login=a.b.c' }], [{ aud: 'otra-app' }, {}], [{ iss: 'https://malicioso.example' }, {}],
    [{ nonce: 'otro' }, {}], [{ exp: 1 }, {}], [{ email_verified: false }, {}], [{ sub: '' }, {}],
  ];
  for (const [change, tamper] of attempts) {
    const { back, session } = await enter('lucia', change, tamper);
    assert.equal(session, undefined, JSON.stringify([change, tamper])); assert.equal(back.headers.get('location'), '/?ingreso=error');
  }
  google.status = 400; assert.equal((await enter('lucia')).session, undefined);
});
test('cuentas: bibliotecas separadas, misma cuenta en dos dispositivos, salida y borrado', async t => {
  const { url, enter, store } = await start(t);
  const phone = await enter('lucia'), computer = await enter('lucia', { email: 'nuevo@example.org' }), other = await enter('mario');
  const list = async (headers: Record<string, string>) => { const r = await fetch(url + '/people', { headers }); return r.status === 200 ? (await r.json() as unknown[]).length : r.status; };
  const p = await (await fetch(url + '/people', { method: 'POST', headers: phone.headers, body: JSON.stringify(identity) })).json() as { id: string };
  assert.deepEqual([await list(phone.headers), await list(computer.headers), await list(other.headers)], [1, 1, 0]);
  assert.equal((await fetch(url + '/people/' + p.id, { headers: other.headers })).status, 404);
  assert.equal((await fetch(url + '/logout', { method: 'POST', headers: phone.headers, body: '{}' })).status, 204);
  assert.deepEqual([await list(phone.headers), await list(computer.headers)], [401, 1]);
  await store.purgeExpired('2999-01-01T00:00:00Z');
  const again = await enter('lucia'); assert.equal(await list(again.headers), 1, 'vencer la sesión no borra la biblioteca');
  const mario = await enter('mario');
  assert.equal((await fetch(url + '/session', { method: 'DELETE', headers: again.headers, body: '{}' })).status, 204);
  assert.deepEqual([await list(again.headers), await list(mario.headers)], [401, 0]);
  assert.equal(await list((await enter('lucia')).headers), 0, 'borrar la cuenta borra sus datos');
  assert.equal(ownerFor('lucia'), ownerFor('lucia')); assert.notEqual(ownerFor('lucia'), ownerFor('mario'));
  assert.match(ownerFor('lucia'), /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
});
test('cuentas: el tope agotado de una no aparece como error en el informe que ven otras', async t => {
  const { url, enter, store } = await start(t);
  const a = await enter('lucia'), b = await enter('mario');
  const original = store.withProviderPermit.bind(store);
  store.withProviderPermit = async (owner, budget, task) => { if (owner === ownerFor('lucia')) throw Object.assign(new Error('tope'), { code: 'ACCOUNT_DAILY_BUDGET' }); return original(owner, budget, task); };
  const create = (headers: Record<string, string>) => fetch(url + '/people', { method: 'POST', headers, body: JSON.stringify(identity) });
  const p = await (await create(a.headers)).json() as { id: string }; await create(b.headers);
  const research = async (headers: Record<string, string>) => await (await fetch(url + '/people/' + p.id + '/research', { method: 'POST', headers, body: JSON.stringify({ sections: ['profile'] }) })).json() as any;
  const [mine, theirs] = await Promise.all([research(a.headers), research(b.headers)]);
  assert.equal(theirs.errors.length, 0); assert.deepEqual(theirs.person.lastErrors, {});
  if (mine.errors.length) assert.equal(mine.errors[0].message, publicError({ code: 'ACCOUNT_DAILY_BUDGET' }));
  assert.equal(theirs.person.sections.profile.length, 1);
});
test('límites por visitante: uno no bloquea a otro y la dirección solo se cree si hay proxy propio', async t => {
  const { listen } = await start(t);
  const from = (ip: string) => ({ 'X-Forwarded-For': ip });
  const back = async (url: string, ip: string) => (await fetch(url + '/login/callback', { redirect: 'manual', headers: from(ip) })).headers.get('location');
  const proxied = await listen({ loginLimit: 2, trustProxy: 1 });
  for (let i = 0; i < 2; i++) assert.equal(await back(proxied, '203.0.113.1'), '/?ingreso=error');
  assert.equal(await back(proxied, '203.0.113.1'), '/?ingreso=limite');
  assert.equal(await back(proxied, '198.51.100.7, 203.0.113.1'), '/?ingreso=limite', 'agregar direcciones no elude el límite');
  assert.equal(await back(proxied, '203.0.113.2'), '/?ingreso=error');
  const reads = await listen({ readLimit: 2, trustProxy: 1 });
  for (const status of [200, 200, 429]) assert.equal((await fetch(reads + '/access', { headers: from('203.0.113.1') })).status, status);
  assert.equal((await fetch(reads + '/health', { headers: from('203.0.113.1') })).status, 200);
  const direct = await listen({ loginLimit: 1 });
  assert.equal(await back(direct, '203.0.113.1'), '/?ingreso=error');
  assert.equal(await back(direct, '203.0.113.2'), '/?ingreso=limite', 'sin proxy se ignora la cabecera');
  assert.equal(VisitorLimit.key('::ffff:203.0.113.1'), '203.0.113.1');
  assert.equal(VisitorLimit.key('2001:db8:0:1::5'), VisitorLimit.key('2001:db8:0:1:9:9:9:9'));
  assert.notEqual(VisitorLimit.key('2001:db8:0:1::5'), VisitorLimit.key('2001:db8:0:2::5'));
});
test('cabeceras de protección en la API', async t => {
  const { url, listen } = await start(t);
  const plain = await fetch(url + '/health');
  assert.match(plain.headers.get('content-security-policy')!, /script-src 'self';.*frame-ancestors 'none'/);
  assert.equal(plain.headers.get('x-frame-options'), 'DENY'); assert.equal(plain.headers.get('strict-transport-security'), null);
  assert((await fetch(await listen({ secureCookies: true }) + '/health')).headers.get('strict-transport-security'));
});
test('configuración: no arranca publicada sin HTTPS o sin cuentas', () => {
  const origin = 'https://monitor.example', google = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secreto' };
  assert.deepEqual(publicationSettings({}), { host: '127.0.0.1', google: undefined, trustProxy: 0, origins: undefined, secure: false });
  assert.deepEqual(publicationSettings({ APP_ORIGIN: origin, BIND_HOST: '0.0.0.0', ...google }), { host: '0.0.0.0', google: { clientId: 'id', clientSecret: 'secreto', origin }, trustProxy: 1, origins: [origin], secure: true });
  for (const env of [
    { BIND_HOST: '0.0.0.0' }, { BIND_HOST: '0.0.0.0', ...google }, { APP_ORIGIN: origin }, { APP_ORIGIN: origin, GOOGLE_CLIENT_ID: 'id' }, google,
    { APP_ORIGIN: 'http://monitor.example', ...google }, { APP_ORIGIN: origin + '/', ...google }, { APP_ORIGIN: 'monitor.example', ...google },
    { BIND_HOST: '0.0.0.0', APP_ORIGIN: 'http://127.0.0.1:3001', ...google }, { TRUST_PROXY: 'true' },
  ]) assert.throws(() => publicationSettings(env), Error, JSON.stringify(env));
});
