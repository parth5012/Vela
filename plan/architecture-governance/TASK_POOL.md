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
| ARC-011 | P0 | Reconcile conflicting standards: `plan/repo-organization-map.md` bans `utils/* -> store/*` (42 edges) while certified `ARCHITECTURE_CONTRACT.md` and depcruise config do not. Needs a decision; do not silently weaken the ban. | two authoritative standards disagree | docs, utils, store | pending confirmation |
| ARC-012 | P0 | Jest cannot transform zod v4 ESM used by `ai`/`@ai-sdk`, making 11 suites (and full CI) red. | full CI red before fix | `client/package.json` jest config | **done (R4)** |
| ARC-013 | P1 | Canonicalize `nowMs` (4 copies across metrics modules) and `fetchWithTimeout` (2 copies) behind red-first guards. | duplicate symbol scan | utils/metrics modules, history, streamController | **done (R5)** |
| ARC-014 | P1 | Consolidate backend `os.getenv` reads (~30 sites, 15+ keys) into one pydantic-settings source. Needs decision on read-time vs import-time semantics. | env scatter audit | backend | pending confirmation |

## PENDING CONFIRMATION (needs product/architecture decision)

| ID | Item | Why blocked |
|---|---|---|
| PC-001 | Break the intentional bidirectional `db/chatRepository ↔ store/useChatStore` runtime hydration contract (repository currently mutates the store in `hydrateChatFromLocalDb` and reads it as a fallback in `queueMessageForSync`). Requires deciding whether hydration returns data to callers or uses an injected seam; changes a documented design contract. | Root cause of remaining import cycle; deliberate design documented in module header. |
| PC-002 | Resolve `utils/* -> store/*` (42 edges) vs placement-contract ban. Options: (a) keep ban and migrate 42 call sites to callback args, (b) amend the non-certified map to match the certified contract. (b) weakens a documented standard, so needs product/architecture decision. | `plan/repo-organization-map.md` vs `docs/ARCHITECTURE_CONTRACT.md`. |
| PC-003 | Backend settings consolidation: ~30 `os.getenv` reads across 15+ modules, often at call time. Need to decide whether a single pydantic-settings object may be read at import time (changes test/mock semantics) or must be refreshed per call. | `backend/agent/main.py`, `utils/llm.py`, `utils/auth_gate.py`, `db/storage.py`, etc. |
