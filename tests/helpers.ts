import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import EmbeddedPostgres from 'embedded-postgres';
import type { Provider, ProviderRequest } from '../server/research.js';
import type { ProviderResult } from '../shared/contracts.js';
export const identity = { fullName: 'Lucía Ejemplo', jurisdiction: 'Mendoza, Argentina', discriminator: 'Concejala ficticia, período 2023–2027' };
export const otherIdentity = { ...identity, discriminator: 'Legisladora ficticia, período 2019–2023' };
export const ownerA = '10000000-0000-4000-8000-000000000001';
export const ownerB = '10000000-0000-4000-8000-000000000002';
export const source = { title: 'Documento de prueba', url: 'https://example.org/registro', publishedAt: '2026-01-01' };
export function validResult(): ProviderResult {
  return {
    model: 'fake-test',
    content: { identityConfirmed: true, summary: 'DATOS DE PRUEBA · Persona ficticia. Registro público de ejemplo para verificar la interfaz.',
      evidence: 'partial', findings: [
        { text: 'Ejerció un cargo público ficticio durante el período indicado. Este dato no corresponde a una persona real.',
          status: 'public_record', sourceUrls: [source.url], eventDate: '2026-01-01', record: null, poll: null },
      ], limitations: ['Datos sintéticos: no constituyen una investigación real ni una evaluación de integridad.'], sources: [{ ...source }] },
    grounding: { queries: ['consulta ficticia de prueba'], sources: [{ ...source }],
      supports: [{ text: 'Registro público de ejemplo', startIndex: 0, endIndex: 26, sourceUrls: [source.url] }],
      searchSuggestionsHtml: null },
  };
}
export class FakeProvider implements Provider {
  model = 'fake-test';
  calls: ProviderRequest[] = [];
  delay = 0;
  fail = false;
  result: () => ProviderResult = validResult;
  async research(request: ProviderRequest) {
    this.calls.push(structuredClone(request));
    if (this.delay) await new Promise(resolve => setTimeout(resolve, this.delay));
    if (this.fail) throw new Error('Proveedor de prueba no disponible');
    return this.result();
  }
}
export async function availablePort() {
  const server = createServer(); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
  return port;
}
export async function embeddedDatabase(prefix: string) {
  const root = path.resolve('.test-data');
  const { mkdir } = await import('node:fs/promises'); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, prefix));
  const port = await availablePort();
  // Only an isolated test credential, generated in memory; no user credentials are read.
  const password = randomUUID();
  const pg = new EmbeddedPostgres({
    databaseDir: path.join(directory, 'pg'), user: 'postgres', password, port, persistent: true,
    authMethod: 'scram-sha-256', autoRehydrateSymlinks: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-h', '127.0.0.1'],
    onLog: () => {}, onError: () => {},
  });
  await pg.initialise();
  try { await pg.start(); } catch (e) { await pg.stop().catch(() => {}); throw e; }
  return { pg, url: 'postgresql://postgres:' + password + '@127.0.0.1:' + port + '/postgres', directory };
}
