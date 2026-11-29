# ADR-0011: Live settings reads via one authoritative helper

- Date: 2026-11-29
- Status: Accepted (option B chosen by the user)
- Context: Backend environment settings had 61 reads spread across 23 files.
  Key names were already centralised in ADR-0010, but reads still called
  `os.getenv` directly. Six keys intentionally have different fallbacks at
  different call sites, and six test files mutate `os.environ` while tests run.
  A single settings object resolved at import time would freeze those values
  and break those tests.
- Decision: `backend/utils/config.py#get(key, default=None)` is the only read
  path. It reads the live environment on every call and forwards exactly one
  argument when no default is given, preserving existing `patch(...os.getenv)`
  lambdas. Call sites keep their current defaults and read timing unchanged.
  `env_keys.py` owns key names; `config.py` owns the read; the call site owns
  the fallback.
- Alternatives considered:
  1. Import-time pydantic-settings singleton — rejected: changes test/mock
     semantics and requires rewriting six test files.
  2. Leave direct `os.getenv` calls — rejected: no single place to add future
     validation, logging, or coercion.
- Consequences: one authoritative read path with no behavior change. A pytest
  guard fails on any direct `os.getenv`/`os.environ.get` in production code.
  Centralising defaults themselves remains intentionally out of scope.
