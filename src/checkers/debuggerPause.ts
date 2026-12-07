import type { Checker } from '../types.js';
import { now } from '../util.js';

export function debuggerChecker(opts: { threshold?: number } = {}): Checker {
  const threshold = opts.threshold ?? 100;
  // null = new Function is blocked (strict CSP). Don't retry: every attempt
  // fires a CSP violation event, and possibly a report-uri request, per poll.
  let fn: (() => void) | null | undefined;
  return {
    name: 'debugger',
    // An open DevTools pauses on `debugger`, so the call takes human time.
    // Built with new Function so minifiers keep the statement, and lazily
    // (once, on first check) so a strict CSP can't crash the constructor; it
    // only makes this checker report "can't tell" (false).
    check(): boolean {
      if (fn === undefined) {
        try {
          fn = new Function('debugger') as () => void;
        } catch {
          fn = null;
        }
      }
      if (fn === null) return false; // can't tell
      const t = now();
      fn();
      return now() - t > threshold;
    },
  };
}
