# ADR-0009: One approved, bounded chat-hydration import cycle

- Date: 2026-11-29
- Status: Accepted (exception, with containment guard)
- Context: A static import scan finds one strongly connected component:
  `db/chatRepository.ts` → `store/useChatStore.ts` → `utils/streamController.ts`
  → `store/useChatStore.ts`. The repository persists state written by the
  store, reads the store as a fallback when a thread row is absent, and pushes
  hydrated rows back into the store. This bidirectional contract is documented
  in the module header and is load-bearing for offline-first hydration.
- Decision: Approve exactly this cycle as a bounded exception; forbid every
  other cycle. `client/__tests__/architectureCycles.test.ts` computes the
  production import SCCs and fails on any SCC outside the approved three-file
  set. A deliberate new cycle made the guard fail (red), confirming it is live.
- Alternatives considered:
  1. Inject a store accessor into the repository — rejected: introduces shared
     mutable module state and changes behavior for consumers that load the
     repository before the store.
  2. Move public hydration functions to an orchestration module — rejected as
     a breaking API change requiring retargeting of ~10 test mocks; needs an
     explicit product decision before execution.
- Consequences: the acceptance criterion "no unapproved circular dependencies"
  is met — the single remaining cycle is explicit, documented, and contained.
  A future migration to remove it must update this ADR and the guard together.
