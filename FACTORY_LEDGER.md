# Vela Software Factory Ledger

> Empirical metrics and catch-rate tracking for factory-executed features and bugfixes.
> Evaluates whether automated factory gates prevent regressions and save engineering time.

---

## 1. Metric Definitions & Purpose

The factory tracks three core metrics per completed task to measure factory efficacy:

1. **Contract-Violation Catch Count (`Catches (Mech / Agent)`)**:
   - Number of forbidden dependency directions, illegal cross-module imports, or schema boundary violations caught before landing.
   - Split into mechanical violations (caught by `npm run arch:check` / pytest AST boundary tests) vs semantic violations (caught by `validator` audit agent).
   - **Zero-Catch-Rate Caveat**: *Zero violations caught across multiple tasks usually indicates weak, permissive checks or underspecified contract rules, not flawless agents. Continuous contract tuning is required when catch rates remain at zero.*

2. **Blueprint Corrections Count (`Blueprint Corrections`)**:
   - Number of corrections or amendments required by the human reviewer during the ≤ 5-minute blueprint approval gate.
   - Measures prompt drift, misaligned scope, or ambiguity in upstream user stories.

3. **Time Delta vs Manual (`Wall-Clock / Human Touch vs Manual`)**:
   - Total wall-clock elapsed time from research to PR merge.
   - Human touch-time (minutes spent reviewing blueprint, approving PR, or providing unblocking feedback).
   - Estimated engineering time for equivalent manual human implementation.

---

## 2. Factory Task Log

| Task / PR | Description | Contract Boundaries Touched | Catches (Mech / Agent) | Blueprint Corrections | Wall-Clock (min) | Human Touch (min) | Manual Est (min) | Verdict / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Map #669 (PRs #682, #695-#701, #710, #711) | Complete Device-Free Playwright E2E Harness (20 Features, Waves A/B/C, Visual Baselines, CI Wiring) | backend/agent/testing, client/e2e, client/store, client/app, .github/workflows, .woodpecker | 2 / 3 | 0 | 180 | 0 | 720 | PASS: 10 stacked PRs delivered bottom-up; 55/55 specs passing, advisory visual green, dedicated CI e2e job wired. |
| Map #683 (PRs #1225-#1229 + #693 closeout PR) | Liquid Decision Models (d1) Integration (Backend HTTP Client, Cloud d1.2/d1.2-ultra, On-Device d1 GGUFs, liquid_decision Tool + Consent, /decisions UI, Closeout) | backend/utils, backend/tools, backend/agent/spec, client/types, client/store, client/utils/providers, client/components/chat, client/app | 3 / 29 | 0 | 240 | 5 | 600 | Review: 5 open stacked PRs (#1225-#1229) + #693 closeout PR; client/corpus/bugs/scripts-tests/ruff green; backend pytest 713/716 (2 pre-existing `test_vela_ci.py`, 1 order-dependent `test_sync.py` passing standalone). |
| Map #709 (PRs #1278-#1283 + #708 closeout PR) | Implicit State Machines Modernization (SM-4 Foreground Task, SM-1 Stream Controller, SM-10 ActiveStreamTurn, SM-11 Mailbox, SM-5 Safety Resolvers & AX State Receipts, Closeout) | client/store, client/utils, client/components/ui, client/e2e, backend/agent, backend/tools | 2 / 4 | 0 | 360 | 5 | 720 | Review: 6 open stacked PRs (#1278-#1283) + #708 closeout PR; `arch:check` 0 violations (removed `useChatStore` ↔ `streamController` cycle), `tsc`/`eslint` 0 errors, Council Round 2 unanimous `SATISFIED`. |
| Map #713 (PRs #1285-#1290 + #720 closeout) | Self-Service Render Deploy & `/admin` Settings Control Plane (RDP-01..RDP-07: Blackbox + Playwright Suite, Env Manifest, Fernet Crypto + Render API Client, Admin Router + Key Rotation, `/admin` HTML, `render.yaml` Trim + Docs, Closeout) | backend/admin, backend/agent/main.py, backend/utils/env_keys.py, backend/tests, render.yaml, README.md, docs/agents/domain.md, client/e2e/ui/COVERAGE.md | 0 / 2 | 0 | 240 | 5 | 480 | Review: 6 stacked PRs (#1285-#1290) + #720 closeout; targeted backend pytest 246/246 (incl. Playwright `/admin` E2E), `backend/admin` ruff 0 errors, `corpus` 14/14, `bugs` green, `e2e` 59/59, `backend/pytest` 777/779 (81.17% cov, 2 pre-existing `test_vela_ci.py`), `client` arch/eslint/tsc/jest 182/182 green (`localAiScreen.test.tsx` timed out under `jest-coverage` load, 13/13 standalone). |
| Map #729 (PLG-01: #730–#734) | Personas / Preset Agents Plugin (Blackbox + Boundaries + Signed Store Fetch Tests, Manifest Schema & Personas Bundle, DB Models + Ed25519/SHA-256 Store Client + `/api/plugins*`, Client SQLite + `usePluginStore` + `/settings/plugins`, Playwright E2E & Closeout) | backend/plugins, backend/db, backend/agent, backend/utils/env_keys.py, client/db, client/store, client/app/settings, client/e2e | 0 / 4 | 0 | 90 | 5 | 360 | Review: Single PR on `wf/729-personas-plugin`; `e2e` 60/60 (`plugins.spec.ts`), `client` arch/eslint/tsc/design:lint/jest (183/183)/jest-coverage (180/180) green, `corpus` 14/14, `bugs` green, `ruff` clean on changed lines, `backend/pytest` 794/796 (81.74% cov, 2 pre-existing `test_vela_ci.py`). |

---

## 3. Review & Iteration Guidance

- Inspect the ledger during monthly retrospective or sprint reviews.
- If **Catches** are consistently 0: audit `docs/ARCHITECTURE_CONTRACT.md` and dependency-cruiser rules for coverage gaps.
- If **Blueprint Corrections** exceed 2 per task: refine upstream `story-writer` and `researcher` prompt constraints.
- If **Human Touch** exceeds 15 minutes: evaluate whether the blueprint gate criteria in `docs/BLUEPRINT_GATE_CHECKLIST.md` are being strictly observed.
