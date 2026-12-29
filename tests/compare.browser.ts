import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createApp } from '../server/app.js';
import { FileStore } from '../server/store.js';
import { ResearchService } from '../server/research.js';
import type { ProviderRequest } from '../server/research.js';
import { availablePort, FakeProvider, source, validResult } from './helpers.js';

test('UI del medidor y la comparación: completa datos, muestra veredicto, fuentes y móvil', { timeout: 60000 }, async t => {
  await mkdir('.test-data', { recursive: true });
  const store = await FileStore.open(await mkdtemp(path.resolve('.test-data/compare-')));
  const provider = new FakeProvider(), service = new ResearchService(store, provider);
  let request: ProviderRequest | undefined; const research = provider.research.bind(provider);
  provider.research = async r => { request = r; return research(r); };
  provider.result = () => {
    const r = validResult(), accused = request!.identity.fullName === 'Bruno Ficticio';
    r.content.summary = 'DATOS DE PRUEBA. Resumen ficticio para comparar.';
    if (accused && request!.section === 'legal') r.content.findings.push({ text: 'Fue imputado en una causa ficticia.', status: 'investigation', sourceUrls: [source.url], eventDate: '2026-02-03', record: { caseName: 'Causa ficticia 123', matter: 'corruption', stage: 'charged' }, poll: null });
    return r;
  };
  const port = await availablePort(), url = 'http://127.0.0.1:' + port;
  const server = createApp(service, { staticDir: path.resolve('dist'), allowedOrigins: [url], rateLimit: 100 }).listen(port, '127.0.0.1');
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: true });
  t.after(async () => { await browser.close(); await service.idle(); await new Promise<void>(resolve => server.close(() => resolve())); await store.close(); });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); page.setDefaultTimeout(8000);
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  const nav = (name: string) => page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('button', { name }).click();
  await page.goto(url); await nav('Comparar'); await page.getByRole('heading', { name: 'Necesitás al menos dos personas' }).waitFor();
  for (const [i, name] of ['Alba Ficticia', 'Bruno Ficticio'].entries()) {
    await nav('Mis personas'); if (i) await page.getByRole('button', { name: 'Agregar persona' }).click();
    await page.getByLabel('Nombre completo').fill(name); await page.getByLabel('Cargo y período').fill('Candidatura ficticia 2027');
    await page.getByRole('button', { name: 'Continuar' }).click(); await page.locator('.person-header').getByText(name).waitFor();
  }
  await nav('Comparar'); await page.getByLabel('Alba Ficticia').check(); await page.getByLabel('Bruno Ficticio').check();
  const verdict = page.getByRole('region', { name: 'Veredicto' });
  await verdict.getByText('faltan datos suficientes de Alba Ficticia y Bruno Ficticio', { exact: false }).waitFor();
  assert.equal(provider.calls.length, 0, 'comparar no gasta consultas por sí solo');
  for (let left = 2; left; left--) { await page.getByRole('button', { name: 'Completar datos (8 consultas)' }).first().click(); await page.waitForFunction(n => [...document.querySelectorAll('button')].filter(b => /Completar datos|Buscando/.test(b.textContent!)).length === n, left - 1); }
  await verdict.getByText('Alba Ficticia registra menos antecedentes que Bruno Ficticio', { exact: false }).waitFor();
  const meter = page.getByRole('region', { name: 'Medidor', exact: true });
  await meter.getByText('70 de 100').waitFor(); await meter.getByText('Causa ficticia 123').waitFor();
  assert.equal(await meter.locator('.cases').getByRole('link').getAttribute('href'), source.url);
  const output = process.env.UI_OUTPUT_DIR || 'outputs'; await mkdir(output, { recursive: true });
  await page.screenshot({ path: path.join(output, 'comparar.png') });
  await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: path.join(output, 'comparar-movil.png'), fullPage: true });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.equal(await fits(), true, 'comparación sin desborde');
  await meter.getByRole('button', { name: 'Ver informe' }).last().click();
  await page.getByRole('button', { name: /^Medidor/ }).click(); await page.getByText('Cómo se calcula').click(); await page.getByText('Acusación formal', { exact: true }).waitFor();
  assert.equal(await fits(), true, 'medidor sin desborde'); await page.setViewportSize({ width: 1280, height: 900 }); await page.screenshot({ path: path.join(output, 'medidor.png'), fullPage: true });
  page.on('dialog', d => void d.accept());
  await page.getByRole('button', { name: 'Retirar informe' }).click(); await page.getByText('Este informe fue retirado', { exact: false }).waitFor(); assert.equal(await page.locator('.report-tabs').count(), 0);
  await page.screenshot({ path: path.join(output, 'retirado.png') });
  await nav('Comparar'); await page.getByLabel('Alba Ficticia').check(); await page.getByLabel('Bruno Ficticio').check(); await page.getByText('Este informe fue retirado', { exact: false }).waitFor(); assert.equal(await page.getByText('Causa ficticia 123').count(), 0);
  await nav('Mis personas'); await page.locator('.person-row').filter({ hasText: 'Bruno' }).click(); await page.getByRole('button', { name: 'Reponer informe' }).click(); await page.locator('.report-tabs').waitFor();
  await page.getByRole('contentinfo').getByRole('button', { name: 'Responsabilidad e imparcialidad' }).click();
  await page.getByRole('heading', { name: 'Descargo de responsabilidad' }).waitFor(); await page.getByRole('heading', { name: 'Sin sesgo político' }).waitFor();
  assert.equal(await page.evaluate(() => window.scrollY), 0); await page.screenshot({ path: path.join(output, 'descargo.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await fits(), true, 'descargo sin desborde'); await page.screenshot({ path: path.join(output, 'descargo-movil.png'), fullPage: true });
  assert.deepEqual(errors, []);
});
