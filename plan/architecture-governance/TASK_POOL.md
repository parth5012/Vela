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
| ARC-006 | P1 | Extract shared WebView bootstrap/error/height HTML (`handleScriptError`, `showError`, `sendHeight`) used by `LatexRenderer` and `MermaidRenderer` into one helper. | duplicate symbol | components/chat | pending |
| ARC-007 | P2 | Centralize `EXPO_PUBLIC_E2E` into one config module; eliminate scattered reads. | env scatter | app, db, utils | pending |
| ARC-008 | P2 | Audit `client/utils` shallow/forwarding modules (`utils/transcription/index.ts`) — keep only if it encapsulates real complexity. | forwarding module | utils | pending |
| ARC-009 | P2 | Verify `e2e/loader.ts` vs `e2e/ui/e2e.ts` seed helpers — dedupe if same semantics. | duplicate symbols | e2e | pending |

## PENDING CONFIRMATION (needs product/architecture decision)

| ID | Item | Why blocked |
|---|---|---|
| PC-001 | Break the intentional bidirectional `db/chatRepository ↔ store/useChatStore` runtime hydration contract (repository currently mutates the store in `hydrateChatFromLocalDb` and reads it as a fallback in `queueMessageForSync`). Requires deciding whether hydration returns data to callers or uses an injected seam; changes a documented design contract. | Root cause of remaining import cycle; deliberate design documented in module header. |
