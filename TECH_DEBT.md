# Technical Debt

> Track tech debt separately to distinguish deliberate choices from bugs.

> When a decision is made for pragmatic reasons (deadline, scope), log it here.

> When a bug is actually a choice (not a mistake), log it here.

## Active Debt

_None yet — populate as the agent identifies debt during work._

| ID | Date | Description | Rationale | Impact | Effort to Fix |
|----|------|-------------|-----------|--------|---------------|
| TD-669-01 | 2026-11-20 | Native boundary features (Local AI, Device Agent, Offline Sync, FCM) tested via browser fallback/mock badges in Playwright suite | Map #669 contract explicitly mandates device-free Playwright execution on Expo web without requiring ADB or physical Android hardware | Functional UI paths and fallback error handling are fully verified in web E2E; native JNI/C++ execution is verified separately by ADB harness | Low; intentional architectural boundary separation documented in specs and COVERAGE.md |
| TD-480-01 | 2026-10-27 | Client `stopStream` → backend `POST /chat/threads/{id}/stop` is fire-and-forget (3s timeout, errors swallowed) with no delivery guarantee | Ticket #481 spec explicitly requires non-blocking stop (UI must never hang on backend); deepseek-4.1 round-1 finding rejected per spec, recorded here instead | A dropped stop POST lets one turn keep producing tokens until natural completion; generation scoping contains the blast radius to that turn only | Retry/backoff or SSE-side confirm channel; revisit if stop latency telemetry shows up in production |
| TD-LINT-01 | 2026-12-21 | Custom ESLint rules resolve direct AST shapes only; aliases/indirection can bypass them (e.g. `const parse = JSON.parse; parse(s)`, `const m = metrics; m.record(...)`, `(0, db.transaction)(fn)`) | Non-type-aware rules stay fast and simple; chasing every alias is unbounded | A determined author can evade error-severity guards; ordinary code is covered | Medium; add shared scope-resolution helpers or move to type-aware linting |
| TD-E2E-01 | 2026-12-21 | Web E2E SQLite (sql.js) is in-memory, so DB-backed state cannot be verified after a page reload | The E2E adapter models the native SQLite API without disk persistence | Post-reload E2E assertions must target AsyncStorage-backed state; DB persistence is covered by Jest integration tests | Medium; export/import the sql.js database across reloads |
| TD-VIS-01 | 2026-12-21 | `settings-appearance` and `tasks-empty` visual baselines drift ~16px locally, traced to pre-existing `settingsKitStyles.ts` commit 070429da | Canonical baselines are generated in the Linux CI container at 360x640; local drift is advisory | Visual regression checks may be noisy outside CI | Low; regenerate baselines in the canonical container |

## Resolved Debt

_None yet._

| ID | Date Resolved | Description | Resolution |
|----|---------------|-------------|------------|
| —  | —             | —           | —          |
