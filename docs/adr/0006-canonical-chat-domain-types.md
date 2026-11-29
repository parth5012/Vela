# ADR-0006: Canonical chat domain types in `client/types/chat.ts`

- Date: 2026-11-27
- Status: Accepted
- Context: `Message`, `Thread`, and `ChatAttachment` were declared inside
  `client/store/useChatStore.ts`. Every consumer — including the persistence
  layer `client/db/chatRepository.ts` — imported them from the store, creating
  an upward dependency from `db/` to `store/` and forcing a type-only cycle.
- Decision: Move the three interfaces to a dependency-free module
  `client/types/chat.ts`. Migrate every importer to the canonical source and
  delete the declarations from the store. No re-export shim is kept.
- Alternatives considered:
  1. Keep re-exports in `useChatStore.ts` for compatibility — rejected: leaves
     two sources of truth and does not remove the `db → store` edge.
  2. Invert runtime repository/store hydration immediately — rejected as a
     major architectural change requiring a product decision; recorded as
     pending confirmation instead.
- Consequences: `types/` is now the authoritative home for chat domain shapes;
  `db/` no longer depends on the store for types. Runtime hydration coupling
  remains and is tracked separately. Verified by `tsc --noEmit`,
  `npm run arch:check`, and 91 passing Jest tests.
