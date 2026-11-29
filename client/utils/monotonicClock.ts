/**
 * Module intent: single authoritative monotonic clock for all client metrics.
 * `performance.now()` is used when available (stable across wall-clock changes),
 * with `Date.now()` as the fallback for runtimes that lack it.
 */

// eslint-disable-next-line no-restricted-syntax -- canonical owner (ADR-0006..0011)
export function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}
