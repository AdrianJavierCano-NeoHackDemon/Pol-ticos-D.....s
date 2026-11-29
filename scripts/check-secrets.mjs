import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { parse } from 'dotenv';

const staged = process.argv.includes('--staged');
const args = staged ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']
  : ['ls-files', '--cached', '--others', '--exclude-standard', '-z'];
const files = [...new Set(execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean))];
const configured = [];
for (const file of ['.env.local', '.env']) {
  if (!existsSync(file)) continue;
  for (const [name, value] of Object.entries(parse(readFileSync(file)))) {
    if (/(?:KEY|TOKEN|PASSWORD|SECRET|DATABASE_URL)$/i.test(name) && value.length >= 8 && !/^(MY_|REEMPLAZAR|client-secret-sentinel)/i.test(value)) configured.push(value);
  }
}
if (existsSync('data/demo/database.json')) {
  const settings = JSON.parse(readFileSync('data/demo/database.json', 'utf8'));
  if (typeof settings.password === 'string' && settings.password.length >= 8) configured.push(settings.password);
}
const patterns = [
  /AIza[0-9A-Za-z_-]{35}/,
  /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{50,}/,
  /sk-proj-[A-Za-z0-9_-]{30,}/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
];
const rejected = [];
for (const file of files) {
  if (/^(?:data|node_modules|dist|dist-server|\.test-data|outputs|test-results|playwright-report)\//.test(file) ||
      /(?:^|\/)\.env(?:\.|$)/.test(file) && file !== '.env.example') {
    rejected.push({ file, reason: 'runtime-or-private-path' }); continue;
  }
  const content = readFileSync(file, 'utf8');
  if (patterns.some(pattern => pattern.test(content)) || configured.some(value => content.includes(value)))
    rejected.push({ file, reason: 'possible-secret' });
}
if (rejected.length) {
  console.error(JSON.stringify({ ok: false, rejected })); process.exitCode = 1;
} else console.log(JSON.stringify({ ok: true, checkedFiles: files.length, staged, secretsReported: 0 }));
