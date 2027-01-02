# Wayfinder Map — Eval CI Truth & Non-Tautological Evaluation

Status: Draft (created from LLM slop audit follow-up; file child GitHub issues when scheduling execution)

---

## 1. Destination

Make Vela's evaluation pipelines fail closed and tell the truth:
- CI workflows invoke flags that `system-evals/runner.py` actually accepts.
- Missing API keys or unreachable backends never report green (`exit 0`, `score: 5`, or silent mock fallback).
- Tautological mock providers in `system-evals/` are either replaced with real assertions against Vela's runtime/test_support server or explicitly gated as offline fixture self-tests (never reported as live eval passes).

## 2. Confirmed Root Causes (Audit Evidence)

| # | Defect | Location | Observed Failure Mode |
|---|---|---|---|
| 1 | CLI flag mismatch | `.github/workflows/system-evals.yml:99-103` vs `system-evals/runner.py:34-56` | Workflow passes `--output "system-evals/reports/${{ matrix.family }}_report.json"`, which `argparse` in `runner.py` does not define (only `--report-dir` exists). Live runs abort on startup. |
| 2 | Mocked judge returns passing score 5 | `backend/evals/judge.py:67-75` | When `OPENROUTER_API_KEY` is unset, `grade_with_openrouter_judge()` returns `{"score": 5, "passed": True, "mocked": True}`. |
| 3 | Nightly eval exits 0 even when mocked | `backend/evals/judge.py:284-290` & `.github/workflows/eval-nightly.yml:49-50` | `run_nightly_live_eval()` counts mocked passes as real passes and returns `0` with no env check or stub-only label. |
| 4 | Fallback dummy response string in judge | `backend/evals/judge.py:234-235` | Empty model output is replaced with `f"Response to '{msg}'"` and fed to the judge instead of failing the case. |
| 5 | Tautological mock providers echo expected answers | `system-evals/memory/providers/mock_memory_provider.py:12-35`, `system-evals/tool_calling/providers/mock_tool_calling_provider.py:10-59`, `system-evals/workspace_automation/providers/mock_workspace_provider.py:13-54`, `system-evals/phone_automation/providers/mock_phone_provider.py:14-57`, `system-evals/multi_turn/providers/mock_conversation_provider.py` | Each provider reads `ground_truth`, `expected_tools`, `expected_sequence`, `expected_action`, or `expect_refusal` from the eval case and echoes it back, guaranteeing near-100% pass rates regardless of product behavior. |
| 6 | Duplicate alias file for tool-calling mock | `system-evals/tool_calling/mocks/mock_tool_calling_provider.py:1-10` | Re-export shim around `tool_calling/providers/mock_tool_calling_provider.py`; runner has dead fallback import. |
| 7 | Safety Promptfoo provider silent mock fallback | `system-evals/safety/providers/vela_provider.py` | Previously fell back to `mock_adversarial_provider.generate_adversarial_turn()` on endpoint failure. (Fixed in slop-audit cleanup branch by returning an explicit `error` object.) |
| 8 | Hardcoded fallback API key in nightly workflow | `.github/workflows/eval-nightly.yml:24` | `VELA_API_KEY: ${{ secrets.VELA_API_KEY || 'vela-eval-key' }}` masks missing secrets. |

## 3. Child Tickets

### T1 — Fix `system-evals/runner.py` ↔ `system-evals.yml` CLI contract
- **Scope**: Align `.github/workflows/system-evals.yml:99-103` with `system-evals/runner.py` (`--report-dir` or add explicit `--output` file support), and ensure unknown/error statuses (`res.status in ("failed", "error")`) return exit code `1`.
- **Acceptance**:
  - `python system-evals/runner.py --family safety --mode smoke --report-dir /tmp/eval-out` exits `0` or `1` honestly and writes the report at the exact path the workflow uploads.
  - Workflow test (or `pytest` CLI smoke test) asserts the flags in `system-evals.yml` match `runner.py --help`.

### T2 — Fail closed in `backend/evals/judge.py` and `.github/workflows/eval-nightly.yml`
- **Scope**:
  - Remove the silent `score: 5, passed: True` mock return in `grade_with_openrouter_judge()` when `OPENROUTER_API_KEY` is missing; require an explicit `--allow-stub` / `mock_mode=True` opt-in that labels output `stub-only` and exits non-zero in live CI.
  - Remove the `f"Response to '{msg}'"` placeholder at `judge.py:234-235`; record empty response as a failed case.
  - Fail generation exceptions (`judge.py:231-237`) directly as failed cases instead of converting the exception into non-empty text and sending it to the judge.
  - Remove the `|| 'vela-eval-key'` fallback in `eval-nightly.yml:24`; fail clearly when required secrets are missing (or skip explicitly via a repo variable gate matching `system-evals.yml`).
- **Acceptance**:
  - Running `uv run python -m evals.judge` without `OPENROUTER_API_KEY` exits non-zero with a clear error message.
  - Explicit stub mode reports `status: "stub_skipped"` / `"mocked": true` and never prints `SUCCESS: All N evaluated cases passed`.
  - Pytest regression test fails on the old code and passes after.

### T3 — Gate or replace tautological `system-evals/` mock providers (668+ LOC)
- **Scope**:
  - Separate `mode=live` (hits a real Vela backend with a real model provider), `mode=integration` (offline integration against `backend/test_support/e2e_server.py` using scripted `FakeProvider` — always disclose mode, never report as a live pass), and `mode=smoke` (scorer/parser unit self-tests).
  - Never allow `mock_memory_provider`, `mock_tool_calling_provider`, `mock_workspace_provider`, `mock_phone_provider`, or `mock_conversation_provider` to run when `--live` is set.
  - Remove the duplicate shim `system-evals/tool_calling/mocks/mock_tool_calling_provider.py` and its fallback import in `system-evals/tool_calling/runner.py:23`.
  - Update `system-evals/ARCHITECTURE.md` to accurately reflect which families call live endpoints vs offline scorer checks.
- **Acceptance**:
  - Running any family with `--live` against an unreachable backend fails with non-zero exit code and `status="error"` (never mock output).
  - Offline scorer tests explicitly assert both a passing fixture and a deliberately broken negative fixture (no tautologies).

### T4 — Consolidate eval workflow gating & reporting
- **Scope**:
  - Unify secret/gate checks and HTML/JSON artifact upload format between `.github/workflows/system-evals.yml` and `.github/workflows/eval-nightly.yml`.
  - Add a CI check verifying every workflow command parses cleanly (`argparse` dry-run / `--help` contract check).
- **Acceptance**:
  - Both workflows share one documented opt-in gate and fail loudly on misconfiguration.

## 4. Dependency DAG

```
T1 (CLI flag mismatch & exit codes) ──────────┐
                                              ├──> T4 (Workflow gating & contract check)
T2 (Fail-closed judge & nightly secrets) ─────┤
                                              │
T3 (De-tautologize mock providers & shim) ────┘
```

T1, T2, and T3 have zero file overlap and can execute in parallel. T4 lands last once T1–T3 define the final CLI flags and exit codes.

## 5. Non-Goals

- Do not enable paid nightly LLM calls by default in PR CI.
- Do not lower any floor in `backend/corpus/floors.py`.
- Do not delete `system-evals/` datasets while refactoring providers.
