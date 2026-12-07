// Real-browser test harness. Serves the repo (so the page can import
// /dist/index.js) and collects results the page POSTs to /results.
// Browser automation (Playwright, Puppeteer, WebDriver) always reads as
// "DevTools open", so launch a plain browser at the printed URL instead.
//
//   npm run build && node test/browser/server.mjs
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const outDir = join(root, 'test/browser/results');
const port = Number(process.env.PORT) || 8787;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json' };

const median = (xs) => {
  if (!xs.length) return NaN;
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};
const fmt = (x) => (Number.isFinite(x) ? x.toFixed(2) : '-');

createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/results') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        const r = JSON.parse(body);
        mkdirSync(outDir, { recursive: true });
        const file = join(outDir, `${r.browser}-${r.phase}-${Date.now()}.json`.replace(/[^\w.-]/g, '_'));
        writeFileSync(file, JSON.stringify(r, null, 2));
        const checks = r.checks;
        const open = checks.filter((c) => c.open).length;
        const logs = checks.map((c) => c.logMs);
        const tables = checks.flatMap((c) => c.tableMs);
        console.log(
          `[${r.browser} ${r.rule ?? '?'}] ${r.phase.padEnd(16)} open ${String(open).padStart(3)}/${checks.length}` +
            `  log median ${fmt(median(logs))} ms  table median ${fmt(median(tables))} ms` +
            `  table max ${fmt(Math.max(...tables))} ms  timer res ~${fmt(r.timerResolutionMs)} ms`,
        );
        res.writeHead(204).end();
      } catch (e) {
        res.writeHead(400).end(String(e));
      }
    });
    return;
  }
  const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0]));
  const file = join(root, path);
  if (!file.startsWith(root + '/')) return res.writeHead(403).end();
  try {
    const data = readFileSync(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`Open http://127.0.0.1:${port}/test/browser/run.html in a browser started WITHOUT automation.`);
  console.log(`Results are saved to ${outDir}\n`);
});
