# ADR-0008: Certified contract is the single source for dependency rules

- Date: 2026-11-29
- Status: Accepted
- Context: `plan/repo-organization-map.md` asserted two import bans
  (`utils/* -> store/*`, `db/* -> store/*`) that
  `docs/ARCHITECTURE_CONTRACT.md` does not contain and `npm run arch:check`
  does not enforce. Live code has 42 `utils -> store` edges and several
  `db -> store` edges, so two documents claimed authority over the same rules.
- Decision: `docs/ARCHITECTURE_CONTRACT.md` is the sole certified source for
  allowed/forbidden import directions. The placement map now states that
  precedence explicitly, lists only the certified prohibitions, and keeps the
  "pass state as arguments" guidance as a preference rather than a shadow ban.
- Alternatives considered:
  1. Migrate all 42 `utils -> store` edges to satisfy the map — rejected as a
     large breaking refactor that the certified contract does not require.
  2. Add the map's bans to `arch:check` — rejected: it would immediately make
     CI red without a product decision and would elevate a secondary document
     over the certified contract.
- Consequences: one authoritative rule source; no hidden prohibition that can
  silently diverge from the enforced checker. The design preference for
  explicit state arguments remains documented without masquerading as a rule.
