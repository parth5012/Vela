# ADR-0007: Single authoritative E2E flag reader

- Date: 2026-11-27
- Status: Accepted
- Context: `process.env.EXPO_PUBLIC_E2E === '1'` was duplicated in
  `app/_layout.tsx`, `db/e2eAdapter.ts`, and `db/client.ts`. The same rule was
  interpreted in three places, so a change to the activation contract would
  need three synchronized edits.
- Decision: `client/utils/e2eConfig.ts` is the only production module allowed
  to read the env var. It exposes `isE2EEnabled()` (live, call-time) and
  `isE2E` (module-load snapshot for build-time dead-code elimination). All
  three former readers now import from it. A Jest guard asserts the invariant.
- Alternatives considered:
  1. Keep per-module reads for build-time inlining — rejected: three sources
     of truth and the guard would be impossible.
  2. Keep a re-export shim in `db/e2eAdapter.ts` without migrating callers —
     rejected: leaves the interpretation duplicated.
- Consequences: `db/client.ts` retains its live re-check (via `isE2EEnabled()`),
  preserving behavior when tests assign the flag after module load. Existing
  `isE2E` imports from `db/e2eAdapter.ts` and `db/client.ts` remain valid as
  re-exports of the canonical value.
