import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createApp } from '../server/app.js';
import { GoogleLogin, ownerFor } from '../server/google.js';
import { FileStore } from '../server/store.js';
import { ResearchService } from '../server/research.js';
import { availablePort, FakeProvider, identity, validResult } from './helpers.js';

test('UI con cuentas: entra con Google simulado, muestra el informe sin bloqueos de la política de contenido, sale y borra la cuenta', { timeout: 60000 }, async t => {
  await mkdir('.test-data', { recursive: true });
  const store = await FileStore.open(await mkdtemp(path.resolve('.test-data/access-ui-')));
  const provider = new FakeProvider(), service = new ResearchService(store, provider), owner = ownerFor('lucia');
  provider.result = () => { const r = validResult(); r.grounding.searchSuggestionsHtml = '<style>.chip{color:rgb(1,2,3)}</style><a class="chip" href="https://example.org">Sugerencia ficticia</a>'; return r; };
  const person = await service.create(identity, owner); await service.research(person.id, ['profile'], false, owner);
  const port = await availablePort(), url = 'http://localhost:' + port;
  let nonce = '';
  const google = new GoogleLogin({ clientId: 'cliente', clientSecret: 'secreto', origin: url }, (async () => new Response(JSON.stringify({ id_token: 'e30.' + Buffer.from(JSON.stringify({
    iss: 'https://accounts.google.com', aud: 'cliente', exp: Date.now() / 1000 + 300, nonce, sub: 'lucia', email: 'lucia.ejemplo@example.org', email_verified: true })).toString('base64url') + '.x' }))) as typeof fetch);
  const server = createApp(service, { staticDir: path.resolve('dist'), allowedOrigins: [url], google }).listen(port, '127.0.0.1');
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: true });
  t.after(async () => { await browser.close(); await service.idle(); await new Promise<void>(resolve => server.close(() => resolve())); await store.close(); });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(8000);
  const problems: string[] = [];
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', m => { if (m.text().includes('Content Security Policy')) problems.push(m.text()); });
  page.on('dialog', d => void d.accept());
  // Página ajena que devuelve al usuario con una navegación entre sitios, como hace Google.
  let cancel = true;
  await page.route('https://accounts.google.com/**', async route => {
    const query = new URL(route.request().url()).searchParams; nonce = query.get('nonce')!;
    const back = query.get('redirect_uri') + '?state=' + query.get('state') + (cancel ? '&error=access_denied' : '&code=codigo');
    await route.fulfill({ contentType: 'text/html', body: '<script>location.href=' + JSON.stringify(back) + '</script>' });
  });
  // El navegador no permite interceptar el destino de una redirección del servidor: se convierte en una navegación,
  // para que la prueba nunca salga a internet.
  await page.route(url + '/api/login', async route => {
    const response = await route.fetch({ maxRedirects: 0 }), headers = response.headers();
    assert.equal(response.status(), 303);
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/html', 'set-cookie': headers['set-cookie'] }, body: '<script>location.href=' + JSON.stringify(headers.location) + '</script>' });
  });
  const enter = page.getByRole('link', { name: 'Entrar con Google' });
  await page.goto(url); await page.getByText('Descargo de responsabilidad').click(); await page.getByText('no prueban culpabilidad', { exact: false }).waitFor();
  await enter.click();
  await page.getByRole('alert').filter({ hasText: 'No se completó el ingreso' }).waitFor(); assert.equal(page.url(), url + '/');
  const output = process.env.UI_OUTPUT_DIR || 'outputs'; await mkdir(output, { recursive: true });
  await page.screenshot({ path: path.join(output, 'acceso.png') });
  cancel = false; await enter.click();
  await page.getByText('lucia.ejemplo@example.org').waitFor(); await page.screenshot({ path: path.join(output, 'cuenta.png') });
  await page.getByRole('button', { name: /Lucía Ejemplo/ }).click();
  const chip = page.frameLocator('iframe').getByText('Sugerencia ficticia'); await chip.waitFor();
  assert.equal(await chip.evaluate(e => getComputedStyle(e).color), 'rgb(1, 2, 3)', 'los estilos de las sugerencias funcionan');
  await page.reload(); await page.getByRole('button', { name: 'Cerrar sesión' }).click(); await enter.waitFor();
  await page.reload(); await enter.click();
  await page.getByRole('button', { name: 'Cómo funciona' }).click();
  await page.getByRole('button', { name: 'Borrar mi cuenta y mis datos' }).click(); await enter.waitFor();
  assert.equal((await service.list(owner)).length, 0);
  assert.deepEqual(problems, []);
});
