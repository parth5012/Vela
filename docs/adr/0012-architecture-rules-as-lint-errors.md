# ADR-0012: Enforce architecture invariants at lint time

- Date: 2026-11-29
- Status: Accepted
- Context: Rounds 1–11 added Jest/pytest guards plus dependency-cruiser and
  boundary tests. Those checks run in CI, but feedback arrives only after the
  test runner starts. Some invariants (single UUID generator, single env-flag
  reader, canonical helper declarations, no direct settings reads) are simple
  enough to check while editing.
- Decision:
  - Client ESLint gains `no-restricted-syntax` rules for the single-owner
    patterns, with one combined rule object (ESLint merges repeated rule names,
    so separate blocks would shadow each other). Canonical owner files carry a
    documented inline exception; tests and e2e fixtures are excluded.
  - Backend Ruff gains `TID251` `banned-api` for `os.getenv` and
    `os.environ.get`, with `utils/config.py` exempt (ADR-0011).
  - `npm run lint:arch` runs dependency-cruiser, ESLint and the two architecture
    guard suites as one developer command.
- Consequences: violations now fail at lint time, before the slower test suite.
  The deeper cross-file checks (cycles, import graph, duplicate helpers across
  strings) remain in the guard tests. Both layers run in the existing CI gate.
