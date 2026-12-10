// Boot guard: syntax-check every inline <script> in index.html so a SyntaxError
// (e.g. the 2026-12-07 duplicate `_widgetLastDuel`) can't ship and brick web + iOS.
//   node scripts/check-boot.mjs [path/to/index.html]
// Pure Node built-ins, no node_modules. Exits 1 on any failure.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.resolve(process.argv[2] || path.join(root, 'index.html'));
const html = readFileSync(file, 'utf8');

const JS_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'module', 'text/babel-none']);
const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
let m, n = 0, bad = 0;
while ((m = re.exec(html))) {
  const attrs = m[1];
  if (/\bsrc\s*=/i.test(attrs)) continue;
  const type = (/\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1] || '').toLowerCase();
  if (!JS_TYPES.has(type)) continue; // json, importmap, templates...
  const code = m[2];
  if (!code.trim()) continue;
  n++;
  const startLine = html.slice(0, m.index + m[0].indexOf('>') + 1).split('\n').length; // line of code start
  const label = `inline script #${n} (index.html line ${startLine}, ${(code.length / 1024).toFixed(0)}KB)`;
  try {
    if (type === 'module') {
      if (!vm.SourceTextModule) { console.log(`SKIP ${label}: module syntax check needs --experimental-vm-modules`); continue; }
      new vm.SourceTextModule(code, { identifier: file });
    } else {
      new vm.Script(code, { filename: file, lineOffset: startLine - 1 });
    }
    console.log(`ok   ${label}`);
  } catch (e) {
    bad++;
    const at = /:(\d+)\b/.exec(e.stack || '')?.[1];
    console.error(`FAIL ${label}\n     ${e.name}: ${e.message}${at ? `\n     at index.html:${at}` : ''}`);
  }
}
if (!n) { console.error('FAIL no inline scripts found in ' + file); process.exit(1); }
if (bad) { console.error(`\nBoot check FAILED: ${bad} script block(s) have syntax errors. The app would not load.`); process.exit(1); }
console.log(`Boot check passed (${n} inline script block${n > 1 ? 's' : ''}).`);
