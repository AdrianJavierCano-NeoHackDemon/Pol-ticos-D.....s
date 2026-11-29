import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]))).flat();
}
const files = (await walk('dist')).filter(f => /\.(js|html|map)$/.test(f));
assert(files.length > 0, 'Primero ejecutar npm run build');
const content = (await Promise.all(files.map(f => readFile(f, 'utf8')))).join('\n');
for (const forbidden of ['GEMINI_API_KEY', 'generativelanguage.googleapis.com', 'GoogleGenAI', 'client-secret-sentinel-DO-NOT-SHIP']) {
  assert(!content.includes(forbidden), 'El bundle cliente contiene: ' + forbidden);
}
console.log('Cliente verificado: sin clave, SDK ni endpoint directo de Gemini.');
