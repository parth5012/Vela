# Model Licensing & Attribution Policy

This policy governs every model hosted in [`parth5012/vela-models`](https://huggingface.co/parth5012/vela-models) per [HF-01 (#647)](../../DECISIONS.md#2026-12-04-self-hosted-huggingface-model-repository-architecture--policy-map-646-hf-01-647) and [HF-02 (#648)](./model-inventory.md).

## Allowed & Excluded Licenses

| Category | Allowed Licenses | Conditions |
|---|---|---|
| **Permissive OSI** | `Apache-2.0`, `MIT` | Bundle verbatim upstream `LICENSE` (and `NOTICE` / `NOTICE.md` when present, e.g., `microsoft/Phi-4-mini-instruct`); preserve upstream repo/commit provenance in `metadata.json` and `README.md`. |
| **Redistributable Community** | `llama3.2` (Llama 3.2 Community License) | Bundle `LICENSE`, `NOTICE`, and `USE_POLICY` in `models/<model-id>/`; set `attributionRequired: true` and `attributionText: "Built with Llama"` in `manifest.json`; display `"Built with Llama"` prominently in UI/docs. |
| **Excluded / Unverified** | Proprietary, non-commercial-only, or inaccessible (`HTTP 401`/`403`/`404`) | **Never** mirror without verified redistribution rights (currently excludes `LiquidAI/LFM-1.7B-GGUF` and `LiquidAI/LFM-D1-GGUF`). |

## Required Artifacts per Hosted Model Directory

Every `models/<model-id>/` directory in `parth5012/vela-models` MUST contain:
1. `README.md` — HuggingFace YAML frontmatter (`license`, `base_model`, `tags`) + provenance table (upstream repo, base model, upstream commit SHA, converter, byte size, SHA-256).
2. `LICENSE` — Verbatim upstream license text (or canonical license + upstream link if upstream quant repo omitted a standalone file).
3. `NOTICE` / `USE_POLICY` — Mandatory for `llama3.2` (`"Llama 3.2 is licensed under the Llama 3.2 Community License, Copyright © Meta Platforms, Inc. All Rights Reserved."`) and whenever upstream provides third-party notices (e.g., `Phi-4 Mini` flash-attention BSD-3-Clause notice).
4. `metadata.json` — Machine-readable provenance snapshot.

## Pipeline & Backend Enforcement

- [`scripts/hf_model_pipeline.py`](../../scripts/hf_model_pipeline.py) fails closed if `license` is outside `{"Apache-2.0", "MIT", "llama3.2"}`, if any declared `licenseFiles` fetch fails during `--publish`, or if `attributionRequired: true` has an empty `attributionText`.
- [`backend/utils/model_manifest.py`](../../backend/utils/model_manifest.py) rejects any manifest entry with `attributionRequired: true` and missing `attributionText`.
- If a model using `Llama 3.2` (`llama-3-2-1b-instruct-q4km`) is surfaced to users, product docs and UI surfaces must retain the `"Built with Llama"` attribution notice (`attributionText`).
