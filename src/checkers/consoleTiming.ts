import type { Checker } from '../types.js';
import { now } from '../util.js';

const ROWS = 30;
const COLS = 300;
const SAMPLES = 5;
// table must beat RATIO × a typical log, and never less than FLOOR_MS.
// Firefox (1 ms timer) measured open as log ≈ 1 ms, table 7–27 ms, and the
// back-to-back confirmation table only 6–10 ms, so 10× / 1 ms missed half the
// opens. Closed, table stays ≤ 1 ms there and ≈ 0 in Chromium, so 2 ms keeps a
// one-off hiccup from counting while 5× leaves room for real DevTools.
const RATIO = 5;
const FLOOR_MS = 2;

// 30 references to one 300-key object: console.table still has 9,000 cells to
// handle (~14 ms with DevTools open on a desktop, ~40× a log), while the data
// costs only a few KB of memory.
function makeData(): Record<string, number>[] {
  const row: Record<string, number> = {};
  for (let c = 0; c < COLS; c++) row['k' + c] = c;
  return Array.from({ length: ROWS }, () => row);
}

// Lower median: with 2 samples a single spike can't become the baseline.
function lowerMedian(xs: number[]): number {
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
}

export function consoleTimingChecker(opts: { clearConsole?: boolean } = {}): Checker {
  const clearConsole = opts.clearConsole !== false;
  const data = makeData();
  const logTimes: number[] = [];
  let wasOpen = false;

  const timeTable = (): number => {
    const t = now();
    console.table(data);
    return now() - t;
  };

  return {
    name: 'console-timing',
    // With DevTools closed, nothing is listening, so log and table are both
    // ~free. With it open, table must send the whole 30x300 grid to DevTools,
    // which is far slower than log's small preview. The baseline is a recent
    // lower median (not an all-time max) so one GC-slowed log can't blind us
    // permanently.
    check(): boolean {
      const t0 = now();
      console.log(data);
      logTimes.push(now() - t0);
      if (logTimes.length > SAMPLES) logTimes.shift();
      const bar = Math.max(lowerMedian(logTimes) * RATIO, FLOOR_MS);

      let open = timeTable() > bar;
      // A GC pause during table() looks just like DevTools rendering it
      // (~1 in 500 probes under heavy memory churn). Before switching from
      // closed to open, confirm with a second table(): real DevTools is slow
      // every time, two GC pauses in a row practically never happen. Only on
      // the transition, so the steady-state cost while open is unchanged.
      if (open && !wasOpen) open = timeTable() > bar;

      if (clearConsole) console.clear();
      wasOpen = open;
      return open;
    },
  };
}
