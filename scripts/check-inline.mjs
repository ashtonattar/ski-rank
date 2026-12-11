// Syntax-check every inline <script> in index.html (and privacy/terms).
// Catches redeclaration / parse errors that leave the app on the boot loader
// (see 2026-12-08 _widgetLastDuel SyntaxError hang). No network, no Firebase.
import { readFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = ['index.html', 'privacy.html', 'terms.html'];
const re = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi;
let failed = 0;
let checked = 0;

for (const file of files) {
  const html = readFileSync(path.join(root, file), 'utf8');
  let m, i = 0;
  while ((m = re.exec(html))) {
    const src = m[1].trim();
    if (!src) continue;
    // Skip type=module / JSON / importmap — node --check is for classic scripts.
    const openTag = m[0].slice(0, m[0].indexOf('>') + 1).toLowerCase();
    if (/\btype\s*=\s*["'](?!text\/javascript|application\/javascript)[^"']*["']/.test(openTag)) continue;
    if (/\bsrc\s*=/.test(openTag)) continue;
    i++;
    checked++;
    const dir = mkdtempSync(path.join(tmpdir(), 'sb-check-'));
    const js = path.join(dir, `${file.replace('.', '_')}_${i}.js`);
    try {
      writeFileSync(js, src);
      execFileSync(process.execPath, ['--check', js], { stdio: ['ignore', 'pipe', 'pipe'] });
      console.log(`  ok - ${file} script #${i} (${src.length} chars)`);
    } catch (err) {
      failed++;
      const detail = (err.stderr || err.stdout || err.message || '').toString().trim();
      console.error(`  FAIL - ${file} script #${i}\n${detail}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

if (!checked) {
  console.error('No inline scripts found — check extractor.');
  process.exit(2);
}
console.log(failed ? `\n${failed} script(s) failed syntax check` : `\n${checked} script(s) ok`);
process.exit(failed ? 1 : 0);
