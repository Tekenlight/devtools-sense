# devtools-sense

[![npm](https://img.shields.io/npm/v/devtools-sense)](https://www.npmjs.com/package/devtools-sense)
[![license](https://img.shields.io/npm/l/devtools-sense)](https://github.com/Tekenlight/devtools-sense/blob/main/LICENSE)
![types](https://img.shields.io/npm/types/devtools-sense)
![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)

Detect whether browser DevTools is open (docked or undocked) **without looking at window size**.
ESM, typed, zero runtime dependencies, safe to import during SSR.

## Install

```bash
npm install devtools-sense
```

## Usage

```ts
import { DevtoolsDetector, isDevtoolsOpen } from 'devtools-sense';

const d = new DevtoolsDetector({ interval: 1000, openInterval: 5000 });
d.onChange(({ open, by }) => console.info(open ? `open (by ${by})` : 'closed'));
d.start();
// d.stop();

isDevtoolsOpen(); // one-off check; false outside a browser
```

React:

```ts
import { useEffect, useState } from 'react';
import { DevtoolsDetector } from 'devtools-sense';

export function useDevtoolsOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    // Vite; use process.env.NODE_ENV === 'development' for Next.js/webpack.
    // Skipping dev avoids clearing your own console while you work.
    if (import.meta.env.DEV) return;
    const d = new DevtoolsDetector();
    const off = d.onChange((r) => setOpen(r.open));
    d.start();
    return () => { off(); d.stop(); };
  }, []);
  return open;
}
```

## API

```ts
class DevtoolsDetector {
  constructor(opts?: DetectorOptions);
  get isOpen(): boolean;
  get isRunning(): boolean;
  check(): CheckResult;                      // run the checkers now; notifies listeners on a change
  onChange(fn: (r: CheckResult) => void): () => void; // returns an unsubscribe function
  start(): this;                             // no-op outside a browser or if already running
  stop(): this;                              // safe to call from inside an onChange listener
}

function isDevtoolsOpen(opts?: DetectorOptions): boolean; // false outside a browser

interface CheckResult { open: boolean; by: 'console-timing' | 'debugger' | null }
```

- `onChange` fires only when the state flips, never on every poll.
- A listener that throws doesn't stop other listeners or the polling loop. Its error is rethrown asynchronously, so it still shows up in your console.
- Importing the package during SSR does nothing. Nothing touches `window` until you call `start()` or `check()` in a browser.
- `consoleTimingChecker` and `debuggerChecker` are also exported for custom setups.

## Checkers

> 📖 Full explanation, with diagrams, measurements and the approaches that were rejected: **[docs/how-it-works.md](https://github.com/Tekenlight/devtools-sense/blob/main/docs/how-it-works.md)**

| Checker | Default | How it works |
|---|---|---|
| `console-timing` | on | Times `console.log` vs `console.table` on a 30×300 object. With DevTools open, `table` is far slower than `log`. Baseline is the lower median of the last 5 `log` times. Before reporting a change to open, a second `table` must confirm it, so a one-off GC pause can't cause a false alarm. |
| `debugger` | opt-in | Times a `new Function('debugger')` call; DevTools pausing it makes it slow. **Freezes the page while open**, so it is never on by default. |

## Tested results

Chromium 14x, real DevTools window, no automation attached:

| Scenario | Result |
|---|---|
| Closed | 6/6 false |
| Docked (Elements / Console) and undocked | 6/6 true |
| Closed, 1,500 checks under heavy GC churn | 0 false alarms (3 without the confirmation step) |
| Open, after one artificially slow `console.log` | 6/6 detected |

Probe cost: under 1 ms closed, about 14 ms open (only every `openInterval`). The first probe runs just after `start()`, not inside it.

## Options

| Option | Default | Meaning |
|---|---|---|
| `checkers` | `['console-timing']` | Checkers to run, in order; first `true` wins. |
| `interval` | `1000` | Poll delay (ms) while closed. |
| `openInterval` | `5000` | Poll delay (ms) while open. |
| `once` | `false` | Stop polling after first "open". |
| `pauseWhenHidden` | `true` | Skip checks while the document is hidden. |
| `clearConsole` | `true` | `console.clear()` after each probe. |
| `debuggerThreshold` | `100` | ms before the debugger checker reports open. |

## Caveats

- **Not security.** Easily bypassed, e.g. by stubbing `console.table`.
- Playwright and Puppeteer always attach the debugging protocol, so they read as "open".
- The console is cleared on each probe while DevTools is open. Reduce with `openInterval`, `once`, or `clearConsole: false`. With "Preserve log" on, probe output piles up.
- Firefox and Safari are not yet verified.
- Browser console internals can change and break the heuristic.

## Development

```bash
npm install
npm run build
npm test
```

Try it in a browser: serve the project folder (`python3 -m http.server 8000`) and open `http://localhost:8000/demo/index.html`. Opening the file directly (`file://`) won't work, because browsers don't load JavaScript modules from files.

## License

MIT. See [LICENSE](https://github.com/Tekenlight/devtools-sense/blob/main/LICENSE).
