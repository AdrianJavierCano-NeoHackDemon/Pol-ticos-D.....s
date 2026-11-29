import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { embeddedDatabase, availablePort, identity } from './helpers.js';

test('servidor de producción compilado: inicia con node, migra PostgreSQL y sirve cliente y API sin tsx', { timeout: 60000 }, async t => {
  const db = await embeddedDatabase('production-');
  const port = await availablePort();
  const child = spawn(process.execPath, [path.resolve('dist-server/server/index.js')], {
    cwd: process.cwd(), windowsHide: true,
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: db.url, STORE_DRIVER: 'postgres',
      GEMINI_API_KEY: '', PORT: String(port), APP_ORIGIN: 'http://127.0.0.1:' + port },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', data => { stderr += String(data); });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await new Promise<void>(resolve => child.once('exit', () => resolve()));
    }
    await db.pg.stop();
  });
  const base = 'http://127.0.0.1:' + port;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) assert.fail('El servidor compilado terminó antes de iniciar: ' + stderr);
    try { if ((await fetch(base + '/api/health')).ok) { ready = true; break; } } catch { /* wait for startup */ }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert(ready, 'El servidor compilado no inició a tiempo');
  const page = await fetch(base); assert.equal(page.status, 200);
  assert((await page.text()).includes('Monitor de Integridad'));
  const initial = await fetch(base + '/api/people');
  const cookie = initial.headers.get('set-cookie')!.split(';')[0];
  const response = await fetch(base + '/api/people', {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'integrity-monitor' },
    body: JSON.stringify(identity),
  });
  assert.equal(response.status, 200);
  const p = await response.json() as { id: string };
  const missingKey = await fetch(base + '/api/people/' + p.id + '/research', {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'integrity-monitor' },
    body: JSON.stringify({ sections: ['profile'] }),
  });
  const result = await missingKey.json() as any;
  assert.equal(result.errors.length, 1); assert(result.errors[0].message.includes('Falta configurar'));
  assert.deepEqual(result.person.sections, {});
});
