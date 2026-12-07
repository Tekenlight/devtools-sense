# CLAUDE.md: devtools-sense

This file tells Claude how to build, test, and publish `devtools-sense` to npm.
`devtools-sense` is a small TypeScript library that detects whether browser
DevTools is open **without looking at window size** (no `outerWidth - innerWidth`).

## Goal

Ship an ESM package with types and no runtime dependencies that:
- detects DevTools open or closed, docked or undocked
- polls on an interval and fires `onChange` only when the state flips
- is safe to import during SSR (does nothing outside a browser)

## Hard rules

- **Never use window size** (`outerWidth`, `innerWidth`, `resize` events) for detection. It's the whole point of the package.
- **Don't add the Error `stack`/`message` getter trick.** Real-browser tests showed that the `stack` getter no longer fires in current Chromium even with DevTools open, and a `message` getter fires even with DevTools *closed* (false positives).
- **Relative imports in `src/` must end in `.js`** (`from './detector.js'`). Without the extension, the compiled ESM fails to load in browsers and Node. This bug was hit once already.
- No runtime `dependencies`. Dev dependencies only.
- **Don't run `npm publish` until the user explicitly confirms.** Publishing can't be fully undone.

## Detection methods

| Checker | Default | How it works |
|---|---|---|
| `console-timing` | **on** | Log a large array (30 references to one 300-key object, so 9,000 cells but only a few KB) with `console.log`, then with `console.table`. Keep the last 5 `log` times. If the `table` time is greater than `max(lowerMedian(logTimes) * 5, 2ms)`, DevTools is open (was 10× / 1 ms; Firefox's 1 ms timer and cheaper confirmation `table` made that miss ~half of opens). Then `console.clear()` (configurable). **Don't use the all-time max log time:** one slow log (e.g. a GC pause) would raise the bar forever and DevTools would never be detected again. This bug was hit once already. Use the *lower* median, so with 2 samples a single spike can't dominate. **Confirm before switching to open:** if the previous result was closed and `table` is over the bar, run `table` once more and report open only if that's over the bar too. A GC pause during `table` otherwise gives ~1 false alarm per 500 probes under memory churn. Confirm only on the closed→open transition, so the steady-state cost while open doesn't double. **First probe uses only the 2 ms floor** (one `log` sample can't tell Firefox's 8–171 ms warm-up from typical). **Once open, report closed only when `table` ≤ 2 ms**, not by the ratio: closed `table` is ≤ 1 ms and open ≥ 6 ms everywhere measured, and the ratio made Firefox's undocked window flicker open/closed while `log` was noisy. |
| `debugger` | opt-in | Time a `new Function('debugger')` call. If it takes more than 100 ms, DevTools paused it, so it's open. This freezes the page, so it's never on by default. Build it with `new Function` so minifiers don't strip the `debugger` statement. Create that function **lazily inside `check()`**, never at creation: under a strict CSP `new Function` throws, and it must not crash the detector's constructor. |

Checkers run in order, and the first one that returns `true` wins. A checker that throws counts as "can't tell" (`false`).
Each `onChange` listener is called in its own try/catch, and its error is rethrown with `setTimeout`. A throwing listener must not skip other listeners or kill the polling loop.

Verified with the current rule, no automation attached (`test/browser/chrome-auto.sh`, `test/browser/firefox-auto.sh`, judged by `test/browser/check-results.mjs`): Chrome 156 closed 0/640 false alarms, open (docked Console/Elements, undocked, one-off) 160/160, also under `xvfb-run`; Firefox 159 closed 0/640, open (docked Console/Inspector, undocked, one-off) 160/160. `.github/workflows/browser-check.yml` re-runs this weekly in CI.

Earlier, in Chromium 14x with the 10× / 1 ms rule:
- closed: 6 of 6 checks returned false
- docked (Elements or Console panel) and undocked: 6 of 6 checks returned true
- closed, 3 × 500 checks under heavy GC churn: **0** false alarms with the confirmation step, vs 3 in 1,500 without it (the probe's data shape, shared row vs separate rows, made no difference)
- open, after one artificially slow `console.log`: 6 of 6 detected
- probe cost: under 1 ms with DevTools closed, ~14 ms with it open, about 40× a `log` and ~4× clear of the bar (50×500 cost ~40 ms; 20×200 left only ~2× margin)

## Project layout

```
devtools-sense/
├── src/
│   ├── index.ts              # public exports
│   ├── types.ts              # CheckerName, Checker, CheckResult, DetectorOptions, ChangeListener
│   ├── util.ts               # isBrowser, now()
│   ├── detector.ts           # DevtoolsDetector class + isDevtoolsOpen()
│   └── checkers/
│       ├── consoleTiming.ts  # consoleTimingChecker({ clearConsole })
│       └── debuggerPause.ts  # debuggerChecker({ threshold })
├── test/detector.test.ts     # vitest
├── demo/index.html           # manual browser test, imports ../dist/index.js
├── README.md
├── docs/how-it-works.md      # full explanation; keep in sync with the code
├── LICENSE                   # MIT
├── package.json
└── tsconfig.json
```

## Public API (keep stable)

```ts
type CheckerName = 'console-timing' | 'debugger';

interface Checker { readonly name: CheckerName; check(): boolean }
interface CheckResult { open: boolean; by: CheckerName | null }
interface DetectorOptions {
  checkers?: CheckerName[];      // default ['console-timing']
  interval?: number;             // default 1000 ms, poll delay while closed
  openInterval?: number;         // default 5000 ms, poll delay while open (each poll clears the console)
  once?: boolean;                // default false, stop polling after first "open"
  pauseWhenHidden?: boolean;     // default true (skip checks while document.hidden)
  clearConsole?: boolean;        // default true
  debuggerThreshold?: number;    // default 100 ms
}
type ChangeListener = (r: CheckResult) => void;

class DevtoolsDetector {
  constructor(opts?: DetectorOptions);
  get isOpen(): boolean;
  check(): CheckResult;                      // runs checkers, notifies on change
  onChange(fn: ChangeListener): () => void;  // returns unsubscribe
  get isRunning(): boolean;
  start(): this;                             // no-op outside a browser or if already running
  stop(): this;                              // safe to call from an onChange listener
}
function isDevtoolsOpen(opts?: DetectorOptions): boolean; // false outside a browser
export { consoleTimingChecker, debuggerChecker };
```

## Config files

`package.json` must include:
```json
{
  "name": "devtools-sense",
  "version": "0.1.0",
  "type": "module",
  "main": "./dist/index.js",
  "module": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": { ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" } },
  "files": ["dist"],
  "sideEffects": false,
  "license": "MIT",
  "scripts": {
    "prebuild": "node -e \"require('node:fs').rmSync('dist',{recursive:true,force:true})\"",
    "build": "tsc -p tsconfig.json",
    "test": "vitest run",
    "prepublishOnly": "npm run build && npm test"
  },
  "devDependencies": { "typescript": "^5.9.3", "vitest": "^5.1.2" }
}
```
Also fill in `description`, `keywords`, `author`, `repository`, `homepage`, and `bugs` (ask the user for their name and GitHub URL). Put the same name in `LICENSE` in place of `YOUR NAME`.

`tsconfig.json`: `target ES2019`, `module ESNext`, `moduleResolution Bundler`, `lib ["ES2019","DOM"]`, `declaration true`, `strict true`, `rootDir src`, `outDir dist`, `include ["src"]`.

## Tests to keep passing

Mock `console.log` / `console.table` / `console.clear` with `vi.spyOn`, and use a busy-wait to make `table` slow. Cover these cases:
1. timing: log and table both fast → `false`
2. timing: table 20 ms slower → `true`
3. `clearConsole` defaults on, and `false` disables it
4. debugger: no pause → `false`
5. detector: `onChange` fires only on flips (closed→open→open→closed gives 2 events) and reports `by`
6. detector: a checker that throws → `{ open: false, by: null }`
7. polling (fake timers, stub `window`/`document`): probes every `interval` while closed and every `openInterval` while open
8. `once: true` stops after the first "open"
9. `stop()` from inside an `onChange` listener ends polling
10. no probes while `document.visibilityState === 'hidden'`
11. timing recovers after one slow `console.log` (the next check with a slow `table` returns `true`)
12. `checkers: ['debugger']` with `globalThis.Function` stubbed to throw: the constructor doesn't throw, and `check()` returns closed
13. a throwing listener: other listeners still run, polling continues, and the error surfaces asynchronously
14. one slow `table` followed by a fast confirmation → `false`, with `table` called twice
15. confirmation runs only on closed→open: already open → one `table` per check; re-opening confirms again
16. outside a browser, `check()` returns closed and never touches the console (SSR)
17. `stop()` then `start()` inside a listener leaves exactly one polling chain
18. negative or `NaN` `interval` / `openInterval` fall back to the defaults
19. `table` 7.5× a 2 ms `log` → `true` (the 5× ratio, not 10×)
20. `table` of 1.5 ms over a ~0 ms `log` → `false` (the 2 ms floor)
21. first check with a slow warm-up `log` (30 ms) and a 20 ms `table` → `true` (floor-only first probe)
22. from the second check on, the 5× ratio applies again
23. once open, slow `log`s don't flip it closed; a `table` under 2 ms does
Also: test 12 must count `Function` calls (exactly 1 over several checks, so a CSP block isn't retried) and stub it with a regular `function`: `new` on an arrow throws before its body runs, which once made the test pass without exercising anything.

In polling tests, count probes with `console.log` calls (exactly one per probe), **not** `console.table` calls: a confirmed opening calls `table` twice.

Use vitest 5+ (vitest 2 pulls in tinypool with critical advisories) and TypeScript 5.x (the TS 7 `tsc` hung on build here).
In vitest 5, `vi.useFakeTimers()` also freezes `performance.now()`, which makes the busy-wait in tests loop forever. Always pass
`{ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }`.
Run `npm audit` before publishing; it must report 0 vulnerabilities.

Scheduling uses a `setTimeout` chain (not `setInterval`) so the delay follows the state.
`isBrowser` is a function (checked at call time), so tests can stub globals.

## Commands

```bash
npm install
npm run build        # tsc → dist/
npm test             # vitest
npm pack --dry-run   # check the tarball has only dist/, README, LICENSE, package.json
```

CI: `.github/workflows/ci.yml` runs build, tests, `npm audit`, the `.js` import rule and the tarball-contents check on every push to `main` and every PR. `.github/workflows/browser-check.yml` runs the real-browser suite weekly. `npm run build` empties `dist/` first (`prebuild`), so renamed or deleted sources can't leave stale files in the package.

Optional real-browser check: `npx serve .`, open `/demo/index.html`, and toggle DevTools (docked and undocked).
For a full measured run (closed, GC churn, docked, undocked, closed again, with raw `log`/`table` timings), `node test/browser/server.mjs` and open `/test/browser/run.html`; results land in the git-ignored `test/browser/results/`. For Chrome (or any Chromium browser via `BROWSER=`), `bash test/browser/chrome-auto.sh` does the same unattended, with `--auto-open-devtools-for-tabs` and a pre-written profile `Preferences` for dock state and panel. For Firefox, `bash test/browser/firefox-auto.sh` runs every phase except closed-again unattended (DevTools opened by `--devtools` plus profile prefs, so no automation is attached). The snap build refuses `kill` from here, so the test windows stay open until closed by hand; each run uses fresh profile folders so leftover windows can't take over a launch. Snap Firefox can't use `xvfb-run` (the page never loads), so locally run Firefox on the real display; CI's non-snap Firefox is fine under xvfb. Chrome works under `env -u WAYLAND_DISPLAY xvfb-run -a bash test/browser/chrome-auto.sh` with no windows on screen. **Reload `run.html` after every rebuild**: an open page keeps the old module (the page shows the loaded rule, e.g. `rule 5x/2ms`).
Playwright and Puppeteer always attach the debugging protocol, so they read as "open". To test the *closed* state, launch the plain browser binary with no automation, and have the page `fetch()` POST its results to a local server.

## Publish to npm

Follow these steps in order, and stop to ask the user where noted.

1. **Name check:** run `npm view devtools-sense`. If it returns a package, the name is taken. Ask the user to pick another, or use a scope (`@<user>/devtools-sense`, which then needs `--access public`).
2. **Clean state:** `git status` is clean, and `npm run build && npm test` passes.
3. **Tarball check:** run `npm pack --dry-run`. It should contain only `dist/**`, `README.md`, `LICENSE`, and `package.json`, with no `src/`, tests, or `node_modules/`.
4. **Login:** run `npm whoami`. If that fails, ask the user to run `npm login` themselves, since it's interactive and may need 2FA. Never ask for or handle their password or OTP.
5. **Version:** first release is `0.1.0`. For later releases use `npm version patch|minor|major`, which commits and tags.
6. **Confirm with the user**, then publish:
   - unscoped: `npm publish`
   - scoped: `npm publish --access public`
   - If 2FA is on, the user supplies `--otp=<code>` themselves.
7. **Verify:** `npm view <name> version` matches, then `git push --follow-tags`.

### Optional: publish from GitHub Actions with provenance

Add `.github/workflows/publish.yml`, triggered on `release: published`:
```yaml
name: Publish
on:
  release:
    types: [published]
permissions:
  contents: read
  id-token: write
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          registry-url: https://registry.npmjs.org
      - run: npm ci
      - run: npm test
      - run: npm run build
      - run: npm publish --provenance --access public
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
```
The user creates an npm **granular access token** (publish rights for this package) and saves it as the `NPM_TOKEN` repo secret. Never write a token into a file or commit it.

## README must cover

Install, usage (vanilla and a React `useDevtoolsOpen` hook), the checker table, the tested-results table, options, and these caveats:
- not security: easy to bypass by stubbing `console.table`
- Playwright and Puppeteer read as "open"
- the console is cleared after every probe, **including while DevTools is closed**, which wipes the page's own earlier messages; reduce with production-only use, `openInterval`, `once`, or `clearConsole: false`; "Preserve log" makes the probe output pile up
- Firefox and Safari not yet verified
- browser console internals can change and break the heuristic

## Docs

`docs/how-it-works.md` explains the mechanism, the decision rule, the probe size, the polling loop, rejected approaches, test method and results, performance, and limits.
When you change a constant (probe size, the 5× ratio, the 2 ms floor, sample count, default intervals) or add or remove a checker, update that doc and the README in the same change.
In `package.json`, set `repository` so the README's relative link to the doc works on the npm page.

## Style

- TypeScript `strict` with no `any`, and small single-purpose files.
- Comments explain *why* a heuristic works, not what the code does.
- Keep the bundle tiny. No polyfills, and no dependencies.
