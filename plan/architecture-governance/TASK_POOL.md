# Architecture Governance — Optimization Task Pool

> Prioritized, evidence-backed refactor backlog. Each item must close the full loop before
> being marked `done`. Items needing product decisions go to `PENDING CONFIRMATION`.

Priority: P0 (cycle/contract violation) > P1 (duplication/deep-module) > P2 (consistency) > P3 (polish).

| ID | Prio | Item | Evidence | Scope | Status |
|---|---|---|---|---|---|
| ARC-001 | P0 | Extract canonical domain types (`Message`, `Thread`, `ChatAttachment`) into `client/types/chat.ts`; migrate importers; delete old declarations. | `.tmp/arch_report.json` client_cycles | client/types, store, db, utils, callers, tests | **done (R1)** |
| ARC-002 | P0 | Add `no-circular` rule to `client/.dependency-cruiser.cjs` once the intentional runtime `db ↔ store` hydration contract is redesigned. | cycle still present by design | client/.dependency-cruiser.cjs | pending confirmation |
| ARC-003 | P0 | ~~Extend backend boundary test to cron/agent~~ — retired: existing broad test already covers all backend files for client imports and the documented forbidden directions. | `test_architecture_boundaries.py` | — | retired |
| ARC-004 | P1 | Deduplicate `formatTimestamp`: `SyncConflictModal` should use canonical `utils/date.ts`. | duplicate symbol | components/ui, tests | **done (R2)** |
| ARC-005 | P1 | Deduplicate `normalizeBaseUrl` into a single shared utility; migrate `db/checkinRepository.ts` and `utils/journal.ts`. | duplicate symbol | db, utils, tests | **done (R2)** |
| ARC-010 | P1 | Permanent Jest guard asserting one authoritative declaration per shared helper (red→green). | enforceable architecture | `__tests__/architectureDuplication.test.ts` | **done (R2)** |
| ARC-006 | P1 | Extract shared WebView `handleScriptError` and `sendHeight` snippets into `utils/webViewBridge.ts`. `showError` intentionally kept separate (different semantics). | exact clone scan | components/chat, utils | **done (R3)** |
| ARC-007 | P2 | Centralize `EXPO_PUBLIC_E2E` into one config module; eliminate scattered reads. | env scatter | app, db, utils | **done (R6)** |
| ARC-008 | P2 | Audit `client/utils` forwarding modules — `utils/transcription/index.ts` kept: legitimate barrel facade for a 6-file subpackage. | forwarding module | utils | retired (no change) |
| ARC-009 | P2 | Verify `e2e/loader.ts` vs `e2e/ui/e2e.ts` seed helpers — retired: in-app hook vs Playwright wrapper, distinct layers. | duplicate symbols | e2e | retired (no change) |
| ARC-011 | P0 | Reconcile conflicting standards: map vs certified contract. | two authoritative standards disagree | docs | **done (R7)** — certified contract declared authoritative; map aligned; ADR-0008. Residual 42 `utils -> store` edges are permitted by the certified contract. |
| ARC-012 | P0 | Jest cannot transform zod v4 ESM used by `ai`/`@ai-sdk`, making 11 suites (and full CI) red. | full CI red before fix | `client/package.json` jest config | **done (R4)** |
| ARC-013 | P1 | Canonicalize `nowMs` (4 copies across metrics modules) and `fetchWithTimeout` (2 copies) behind red-first guards. | duplicate symbol scan | utils/metrics modules, history, streamController | **done (R5)** |
| ARC-014 | P1 | Authoritative env-key registry: 29 keys / 61 reads migrated to `utils/env_keys.py` with a red-proven CI guard. Defaults and read timing intentionally unchanged. | env scatter audit | backend | **done (R9)** |
| ARC-015 | P1 | Consolidate env *defaults and read timing* into one settings object. Still needs a decision: import-time singleton breaks tests that patch `os.environ` mid-test. | remaining backend config entropy | backend | pending confirmation |
| ARC-016 | P1 | Consolidate four identical UUID v4 generators into `utils/uuid.ts`; delete the unused DrawerContent copy. | UUID template literal in 4 files | app, components, utils | **done (R10)** |

## PENDING CONFIRMATION (needs product/architecture decision)

| ID | Item | Why blocked |
|---|---|---|
| ~~PC-001~~ | Contained by R8: cycle formally approved in ADR-0009 and bounded by a red-proven guard. Full removal still needs a decision between a store-accessor injection (shared mutable state) and an orchestration-module API migration (~10 mocks). | No longer an unapproved cycle; removal remains optional follow-up. |
| ~~PC-002~~ | Resolved by ARC-011/R7: certified contract governs; map no longer asserts a conflicting ban. | No user decision needed. |
| PC-003 | Backend settings consolidation (ARC-015): can a single pydantic-settings object be resolved at import time? That changes tests that patch `os.environ` mid-test; a per-call refresh keeps semantics but is not a singleton. Need a decision. | `backend/agent/main.py`, `utils/llm.py`, `utils/auth_gate.py`, `db/storage.py`, etc. |
