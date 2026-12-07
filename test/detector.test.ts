import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DevtoolsDetector, consoleTimingChecker, debuggerChecker } from '../src/index.js';

function busy(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    /* spin */
  }
}

let slowTable = 0;
let slowLog = 0;
let tableSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
let clearSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  slowTable = 0;
  slowLog = 0;
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {
    if (slowLog) busy(slowLog);
  });
  tableSpy = vi.spyOn(console, 'table').mockImplementation(() => {
    if (slowTable) busy(slowTable);
  });
  clearSpy = vi.spyOn(console, 'clear').mockImplementation(() => {});
});

// Detector.check() does nothing outside a browser, so give it one.
function stubBrowser(isHidden: () => boolean = () => false): void {
  vi.stubGlobal('window', {});
  vi.stubGlobal('document', {
    get hidden() {
      return isHidden();
    },
    get visibilityState() {
      return isHidden() ? 'hidden' : 'visible';
    },
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('console-timing', () => {
  it('1: fast log and table -> false', () => {
    expect(consoleTimingChecker().check()).toBe(false);
  });
  it('2: table 20ms slower -> true', () => {
    slowTable = 20;
    expect(consoleTimingChecker().check()).toBe(true);
  });
  it('3: clearConsole defaults on; false disables', () => {
    consoleTimingChecker().check();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    consoleTimingChecker({ clearConsole: false }).check();
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });
  it('11: recovers after one slow console.log', () => {
    const c = consoleTimingChecker();
    slowLog = 50;
    expect(c.check()).toBe(false);
    slowLog = 0;
    slowTable = 20;
    expect(c.check()).toBe(true);
  });
  it('14: a single slow table (GC pause) is not reported as open', () => {
    const c = consoleTimingChecker();
    let calls = 0;
    tableSpy.mockImplementation(() => {
      if (calls++ === 0) busy(20); // first table slow, the confirmation is fast
    });
    expect(c.check()).toBe(false);
    expect(tableSpy).toHaveBeenCalledTimes(2);
  });
  it('15: confirms only on the closed -> open transition', () => {
    const c = consoleTimingChecker();
    slowTable = 20;
    expect(c.check()).toBe(true);
    expect(tableSpy).toHaveBeenCalledTimes(2); // probe + confirmation
    expect(c.check()).toBe(true);
    expect(tableSpy).toHaveBeenCalledTimes(3); // already open: no extra table
    slowTable = 0;
    expect(c.check()).toBe(false);
    slowTable = 20;
    expect(c.check()).toBe(true);
    expect(tableSpy).toHaveBeenCalledTimes(6); // re-opening confirms again
  });
});

describe('console-timing thresholds (5x log, 2 ms floor)', () => {
  it('19: table 7.5x a 2 ms log -> true (the old 10x rule missed this)', () => {
    slowLog = 2;
    slowTable = 15;
    expect(consoleTimingChecker().check()).toBe(true);
  });
  it('20: table of 1.5 ms over a ~0 ms log -> false (below the 2 ms floor)', () => {
    slowTable = 1.5;
    expect(consoleTimingChecker().check()).toBe(false);
  });
  it('21: first check ignores a slow warm-up log (DevTools already open)', () => {
    slowLog = 30; // 5x would put the bar at 150 ms
    slowTable = 20;
    expect(consoleTimingChecker().check()).toBe(true);
  });
  it('23: once open, noisy log times do not flip it closed; a fast table does', () => {
    const c = consoleTimingChecker();
    slowTable = 20;
    expect(c.check()).toBe(true);
    slowLog = 15; // would lift a 5x bar to 75 ms
    expect(c.check()).toBe(true);
    expect(c.check()).toBe(true);
    slowLog = 0;
    slowTable = 0; // DevTools closed: table back under the 2 ms floor
    expect(c.check()).toBe(false);
  });
  it('22: from the second check on, the 5x log ratio applies again', () => {
    const c = consoleTimingChecker();
    slowLog = 10;
    expect(c.check()).toBe(false);
    expect(c.check()).toBe(false);
    slowTable = 20; // under 5 x 10 ms
    expect(c.check()).toBe(false);
  });
});

describe('debugger', () => {
  it('4: no pause -> false', () => {
    expect(debuggerChecker().check()).toBe(false);
  });
  it('12: Function throwing does not crash constructor; check() is closed', () => {
    stubBrowser();
    const real = globalThis.Function;
    let attempts = 0;
    const results = (() => {
      // A regular function: `new` on an arrow throws before its body runs.
      vi.stubGlobal('Function', function () {
        attempts++;
        throw new Error('CSP');
      });
      try {
        const det = new DevtoolsDetector({ checkers: ['debugger'] });
        return [det.check(), det.check(), det.check()];
      } finally {
        globalThis.Function = real;
      }
    })();
    for (const r of results) expect(r).toEqual({ open: false, by: null });
    // Not retried: each attempt would fire another CSP violation report.
    expect(attempts).toBe(1);
  });
});

describe('detector', () => {
  beforeEach(() => stubBrowser());
  it('5: onChange fires only on flips and reports by', () => {
    const d = new DevtoolsDetector();
    const events: unknown[] = [];
    d.onChange((r) => events.push(r));
    d.check();
    slowTable = 20;
    d.check();
    d.check();
    slowTable = 0;
    d.check();
    expect(events).toEqual([
      { open: true, by: 'console-timing' },
      { open: false, by: null },
    ]);
  });
  it('6: throwing checker -> closed', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {
      throw new Error('x');
    });
    expect(new DevtoolsDetector().check()).toEqual({ open: false, by: null });
  });
  it('16: outside a browser check() is closed and never probes', () => {
    vi.unstubAllGlobals();
    slowTable = 20;
    expect(new DevtoolsDetector().check()).toEqual({ open: false, by: null });
    expect(logSpy).not.toHaveBeenCalled();
    expect(tableSpy).not.toHaveBeenCalled();
  });
});

describe('polling', () => {
  let hidden = false;
  // One console.log per probe. (console.table can run twice on the
  // closed -> open transition, because of the confirmation step.)
  beforeEach(() => {
    hidden = false;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    stubBrowser(() => hidden);
  });

  it('7: probes every interval while closed, openInterval while open', () => {
    const d = new DevtoolsDetector({ interval: 1000, openInterval: 5000 }).start();
    vi.advanceTimersByTime(0);
    expect(logSpy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(logSpy).toHaveBeenCalledTimes(2);
    slowTable = 20;
    vi.advanceTimersByTime(1000);
    expect(logSpy).toHaveBeenCalledTimes(3);
    expect(d.isOpen).toBe(true);
    vi.advanceTimersByTime(4999);
    expect(logSpy).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(1);
    expect(logSpy).toHaveBeenCalledTimes(4);
    d.stop();
  });

  it('8: once stops after first open', () => {
    slowTable = 20;
    const d = new DevtoolsDetector({ once: true }).start();
    vi.advanceTimersByTime(60000);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(d.isRunning).toBe(false);
  });

  it('9: stop() inside a listener ends polling', () => {
    slowTable = 20;
    const d = new DevtoolsDetector();
    d.onChange(() => d.stop());
    d.start();
    vi.advanceTimersByTime(60000);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(d.isRunning).toBe(false);
  });

  it('10: no probes while hidden', () => {
    hidden = true;
    const d = new DevtoolsDetector().start();
    vi.advanceTimersByTime(10000);
    expect(logSpy).not.toHaveBeenCalled();
    hidden = false;
    vi.advanceTimersByTime(1000);
    expect(logSpy).toHaveBeenCalled();
    d.stop();
  });

  it('13: throwing listener does not block others or polling; error is async', () => {
    slowTable = 20;
    const d = new DevtoolsDetector({ openInterval: 5000 });
    const other = vi.fn();
    d.onChange(() => {
      throw new Error('boom');
    });
    d.onChange(other);
    d.start();
    vi.advanceTimersByTime(0); // tick runs; listener error is deferred, not thrown here
    expect(other).toHaveBeenCalledTimes(1);
    expect(() => vi.advanceTimersByTime(1)).toThrow('boom'); // surfaces asynchronously
    vi.advanceTimersByTime(5000);
    expect(logSpy).toHaveBeenCalledTimes(2);
    d.stop();
  });

  it('17: stop() then start() inside a listener keeps a single polling chain', () => {
    slowTable = 20;
    const d = new DevtoolsDetector({ openInterval: 5000 });
    let restarted = false;
    d.onChange(() => {
      if (restarted) return;
      restarted = true;
      d.stop();
      d.start();
    });
    d.start();
    vi.advanceTimersByTime(0); // probe 1 flips to open; the listener restarts
    // The restart's 0 ms timer, scheduled during a fake-timer tick, is due at 1 ms.
    vi.advanceTimersByTime(1);
    expect(logSpy).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(5000);
    expect(logSpy).toHaveBeenCalledTimes(3); // one chain, not two
    vi.advanceTimersByTime(5000);
    expect(logSpy).toHaveBeenCalledTimes(4);
    d.stop();
  });

  it('18: invalid intervals fall back to the defaults', () => {
    const d = new DevtoolsDetector({ interval: -1, openInterval: Number.NaN }).start();
    vi.advanceTimersByTime(0);
    expect(logSpy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(999);
    expect(logSpy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(logSpy).toHaveBeenCalledTimes(2);
    slowTable = 20;
    vi.advanceTimersByTime(1000); // flips to open
    vi.advanceTimersByTime(4999);
    expect(logSpy).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(1);
    expect(logSpy).toHaveBeenCalledTimes(4);
    d.stop();
  });
});
