# ADR-0010: One authoritative backend environment-key vocabulary

- Date: 2026-11-29
- Status: Accepted
- Context: 29 distinct environment keys were read via literal strings at 61
  call sites across the backend. Adding a key required no declaration, and
  typos surfaced only at runtime. A full settings-object migration would change
  read timing and break tests that patch `os.environ` mid-test.
- Decision: `backend/utils/env_keys.py` is the sole place an env key literal
  may appear. All production reads use `env_keys.<KEY>`; defaults and read
  timing remain at the call site. A pytest guard fails on any literal read
  outside the registry and on stale registry entries.
- Alternatives considered:
  1. pydantic-settings singleton resolved at import time — rejected: changes
     test/mock semantics and is a breaking migration.
  2. Plain key registry without a guard — rejected: the vocabulary would drift
     again as soon as a new literal read was added.
- Consequences: the key vocabulary has one authoritative source and is
  machine-enforced. Centralising defaults/read timing remains a separate,
  decision-gated follow-up (PC-003).
