/**
 * Module intent: the single authoritative interpretation of the E2E activation
 * flag. No other production module may read `process.env.EXPO_PUBLIC_E2E`.
 *
 * Two access shapes are exposed deliberately:
 *  - `isE2EEnabled()` is a live check for callers that must observe a flag set
 *    after module load (tests, `initializeDatabase`).
 *  - `isE2E` is the module-load snapshot used by build-time dead-code branches.
 * Both derive from the same literal below, so the rule has one source.
 */

export function isE2EEnabled(): boolean {
  // eslint-disable-next-line no-restricted-syntax -- canonical owner (ADR-0006..0011)
  return process.env.EXPO_PUBLIC_E2E === '1';
}

export const isE2E = isE2EEnabled();
