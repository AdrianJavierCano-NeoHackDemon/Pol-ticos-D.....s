import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { PostgresStore } from '../server/postgres.js';
import { ResearchService } from '../server/research.js';
import { createApp } from '../server/app.js';
import { embeddedDatabase, FakeProvider, identity, otherIdentity, source } from './helpers.js';

test('UI real con PostgreSQL y Gemini simulado: guardar, cachear, cambiar identidad, historial y móvil', { timeout: 120000 }, async t => {
  const db = await embeddedDatabase('browser-');
  const store = new PostgresStore(db.url); await store.migrate();
  const provider = new FakeProvider(), service = new ResearchService(store, provider);
  const server = createApp(service, { staticDir: path.resolve('dist'), rateLimit: 150 }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const port = (server.address() as { port: number }).port;
  // Test server is on an ephemeral port; same-origin Origin allowlist must match it.
  await new Promise<void>(resolve => server.close(() => resolve()));
  const app = createApp(service, { staticDir: path.resolve('dist'), rateLimit: 150, allowedOrigins: ['http://127.0.0.1:' + port] });
  const running = app.listen(port, '127.0.0.1');
  await new Promise<void>(resolve => running.once('listening', resolve));
  let browser: Browser | undefined;
  t.after(async () => {
    await browser?.close(); await service.idle();
    await new Promise<void>(resolve => running.close(() => resolve()));
    await store.close(); await db.pg.stop();
  });
  browser = await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, reducedMotion: 'reduce' });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + port);
  await page.getByRole('heading', { name: 'Elegí una identidad para comenzar' }).waitFor();
  const register = async (discriminator: string) => {
    await page.getByLabel('Nombre completo', { exact: true }).fill(identity.fullName);
    await page.getByLabel('Cargo y período u otro dato distintivo', { exact: true }).fill(discriminator);
    await page.getByRole('button', { name: 'Guardar / abrir identidad' }).click();
    await page.locator('.person-header').getByText(discriminator, { exact: false }).waitFor();
  };
  await register(identity.discriminator);
  assert.equal(provider.calls.length, 0);
  await page.getByRole('button', { name: 'Investigar / actualizar vencidas' }).click();
  await page.getByRole('status').filter({ hasText: '4 secciones actualizadas' }).waitFor();
  assert.equal(provider.calls.length, 4);
  assert(await page.getByText('DATOS DE PRUEBA', { exact: false }).count() > 0);
  const profile = page.locator('.section').filter({ has: page.getByRole('heading', { name: 'Trayectoria pública', exact: true }) });
  await profile.getByText('Fuentes y referencias (1)', { exact: true }).click();
  assert.equal(await profile.getByRole('link', { name: 'Documento de prueba' }).getAttribute('href'), source.url);
  await page.getByRole('button', { name: 'Investigar / actualizar vencidas' }).click();
  await page.getByRole('status').filter({ hasText: '0 secciones actualizadas; 4 reutilizadas' }).waitFor();
  assert.equal(provider.calls.length, 4);
  await page.reload();
  await page.locator('.saved-person').filter({ hasText: identity.discriminator }).click();
  await page.locator('.person-header').getByRole('heading', { name: identity.fullName }).waitFor();
  assert.equal(provider.calls.length, 4);
  // Editing the identity form must not rename the selected report.
  await page.getByLabel('Nombre completo', { exact: true }).fill('Otro nombre ficticio');
  assert.equal(await page.locator('.person-header h2').textContent(), identity.fullName);
  await register(otherIdentity.discriminator);
  const selected = page.locator('.person-header');
  await selected.getByText(otherIdentity.discriminator, { exact: false }).waitFor();
  provider.delay = 250;
  await page.getByRole('button', { name: 'Investigar / actualizar vencidas' }).click();
  await page.locator('.saved-person').filter({ hasText: identity.discriminator }).click();
  await selected.getByText(identity.discriminator, { exact: false }).waitFor();
  await service.idle();
  assert(await selected.textContent().then(text => text!.includes(identity.discriminator)));
  assert(!await selected.textContent().then(text => text!.includes(otherIdentity.discriminator)));
  provider.delay = 0;
  // Source history remains visible after an explicit refresh.
  await profile.getByRole('button', { name: 'Reconsultar sección ahora' }).click();
  await page.getByRole('status').filter({ hasText: '1 sección actualizada' }).waitFor();
  await profile.getByText('Historial: 1 versión anterior').waitFor();
  const output = path.resolve(process.env.UI_OUTPUT_DIR || 'outputs');
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: path.join(output, 'politicos-perfil.png'), fullPage: false });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(output, 'politicos-redisenado.png'), fullPage: false });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(output, 'politicos-movil.png'), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'sin desborde horizontal');
  const contextB = await browser.newContext();
  const privatePage = await contextB.newPage(); await privatePage.goto('http://127.0.0.1:' + port);
  await privatePage.getByRole('heading', { name: 'Elegí una identidad para comenzar' }).waitFor();
  assert.equal(await privatePage.locator('.saved-person').count(), 0);
  await contextB.close();
  assert.deepEqual(errors, []);
  console.log('Capturas reales guardadas en ' + output + ' (persona y proveedor ficticios; PostgreSQL real).');
});
