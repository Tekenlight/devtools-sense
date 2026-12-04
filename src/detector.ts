import { consoleTimingChecker } from './checkers/consoleTiming.js';
import { debuggerChecker } from './checkers/debuggerPause.js';
import type { ChangeListener, Checker, CheckerName, CheckResult, DetectorOptions } from './types.js';
import { isBrowser } from './util.js';

function build(name: CheckerName, o: DetectorOptions): Checker {
  return name === 'debugger'
    ? debuggerChecker({ threshold: o.debuggerThreshold })
    : consoleTimingChecker({ clearConsole: o.clearConsole });
}

export class DevtoolsDetector {
  private readonly checkers: Checker[];
  private readonly interval: number;
  private readonly openInterval: number;
  private readonly once: boolean;
  private readonly pauseWhenHidden: boolean;
  private readonly listeners = new Set<ChangeListener>();
  private open = false;
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: DetectorOptions = {}) {
    this.checkers = (opts.checkers ?? ['console-timing']).map((n) => build(n, opts));
    this.interval = opts.interval ?? 1000;
    this.openInterval = opts.openInterval ?? 5000;
    this.once = opts.once ?? false;
    this.pauseWhenHidden = opts.pauseWhenHidden ?? true;
  }

  get isOpen(): boolean {
    return this.open;
  }

  get isRunning(): boolean {
    return this.running;
  }

  check(): CheckResult {
    let result: CheckResult = { open: false, by: null };
    for (const c of this.checkers) {
      let hit = false;
      try {
        hit = c.check();
      } catch {
        hit = false; // can't tell
      }
      if (hit) {
        result = { open: true, by: c.name };
        break;
      }
    }
    if (result.open !== this.open) {
      this.open = result.open;
      for (const fn of Array.from(this.listeners)) {
        try {
          fn(result);
        } catch (e) {
          // Rethrow later so one bad listener can't skip the rest or kill polling.
          setTimeout(() => {
            throw e;
          }, 0);
        }
      }
    }
    return result;
  }

  onChange(fn: ChangeListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  start(): this {
    if (!isBrowser() || this.running) return this;
    this.running = true;
    this.schedule(0);
    return this;
  }

  stop(): this {
    this.running = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    return this;
  }

  private schedule(delay: number): void {
    // setTimeout chain, not setInterval, so the delay follows the state.
    this.timer = setTimeout(() => this.tick(), delay);
  }

  private tick(): void {
    if (!this.running) return;
    const hidden = this.pauseWhenHidden && (document.hidden || document.visibilityState === 'hidden');
    if (!hidden) {
      this.check();
      if (!this.running) return; // a listener called stop()
      if (this.open && this.once) {
        this.stop();
        return;
      }
    }
    this.schedule(this.open ? this.openInterval : this.interval);
  }
}

export function isDevtoolsOpen(opts?: DetectorOptions): boolean {
  if (!isBrowser()) return false;
  return new DevtoolsDetector(opts).check().open;
}
