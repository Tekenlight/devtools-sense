// A function, not a constant, so tests can stub window/document after import.
export function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

export function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
