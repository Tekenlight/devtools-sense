import type { Checker } from '../types.js';
import { now } from '../util.js';

export function debuggerChecker(opts: { threshold?: number } = {}): Checker {
  const threshold = opts.threshold ?? 100;
  let fn: (() => void) | undefined;
  return {
    name: 'debugger',
    // An open DevTools pauses on `debugger`, so the call takes human time.
    // Built with new Function so minifiers keep the statement, and lazily
    // (once, on first check) so a strict CSP only makes check() throw, never
    // the constructor.
    check(): boolean {
      fn ??= new Function('debugger') as () => void;
      const t = now();
      fn();
      return now() - t > threshold;
    },
  };
}
