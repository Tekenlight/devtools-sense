export type CheckerName = 'console-timing' | 'debugger';

export interface Checker {
  readonly name: CheckerName;
  check(): boolean;
}

export interface CheckResult {
  open: boolean;
  by: CheckerName | null;
}

export interface DetectorOptions {
  /** Checkers to run, in order. Default ['console-timing']. */
  checkers?: CheckerName[];
  /** Poll delay in ms while closed. Default 1000. */
  interval?: number;
  /** Poll delay in ms while open (each poll clears the console). Default 5000. */
  openInterval?: number;
  /** Stop polling after the first "open". Default false. */
  once?: boolean;
  /** Skip checks while the document is hidden. Default true. */
  pauseWhenHidden?: boolean;
  /** Call console.clear() after each console-timing probe. Default true. */
  clearConsole?: boolean;
  /** Debugger checker pause threshold in ms. Default 100. */
  debuggerThreshold?: number;
}

export type ChangeListener = (r: CheckResult) => void;
