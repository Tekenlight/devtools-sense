// Judge a real-browser run: exits non-zero if a closed phase raised false
// alarms or an open phase missed too many probes, or if a phase is missing.
//
//   node test/browser/check-results.mjs [--since <epoch ms>] [--expect Chrome,Firefox]
//
// --since ignores older result files (file names end in -<epoch ms>.json).
// --expect lists browser-name prefixes that must each have every phase.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('./results', import.meta.url));
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};
const since = Number(arg('--since') ?? 0);
const expect = (arg('--expect') ?? '').split(',').filter(Boolean);

// Closed: a false alarm makes onChange fire for a user with DevTools shut, so
// none are allowed. Open: CI machines are noisy, so allow a few misses.
const CLOSED = ['closed', 'closed-churn', 'oneshot-closed'];
const OPEN = ['docked', 'docked-inspector', 'docked-elements', 'undocked', 'oneshot-open'];
const MIN_OPEN_RATE = 0.9;

let files = [];
try {
  files = readdirSync(dir).filter((f) => f.endsWith('.json'));
} catch {
  /* no results yet */
}
const runs = files
  .filter((f) => Number(f.match(/-(\d+)\.json$/)?.[1] ?? 0) >= since)
  .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));

let failed = false;
const fail = (msg) => {
  failed = true;
  console.log(`FAIL  ${msg}`);
};

for (const r of runs) {
  const n = r.checks.length;
  const open = r.checks.filter((c) => c.open).length;
  const tag = `${r.browser} ${r.rule ?? ''} ${r.phase}: ${open}/${n} open`;
  if (CLOSED.includes(r.phase)) {
    if (open > 0) fail(`${tag} (expected 0 false alarms)`);
    else console.log(`ok    ${tag}`);
  } else if (OPEN.includes(r.phase)) {
    if (open / n < MIN_OPEN_RATE) fail(`${tag} (expected ≥ ${MIN_OPEN_RATE * 100}%)`);
    else console.log(`ok    ${tag}`);
  }
}

for (const b of expect) {
  const phases = new Set(runs.filter((r) => r.browser.startsWith(b)).map((r) => r.phase));
  for (const p of ['closed', 'closed-churn', 'oneshot-closed', 'docked', 'undocked', 'oneshot-open']) {
    if (!phases.has(p)) fail(`${b}: no result for phase "${p}"`);
  }
}

if (!runs.length) fail('no results found');
process.exit(failed ? 1 : 0);
