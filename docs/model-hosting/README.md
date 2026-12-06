# Vela Self-Hosted HuggingFace Model Hosting

Central documentation index for Vela's self-hosted on-device model repository ([`parth5012/vela-models`](https://huggingface.co/parth5012/vela-models)), backend remote config endpoints, and Android client verification flow.

## Index

| Document | Purpose |
|---|---|
| [Model Inventory & License Audit](./model-inventory.md) | Live audit of all 10 `LOCAL_MODELS` entries (sizes, LFS SHA-256s, gated status, licenses, 8 mirrored vs 2 excluded) |
| [Repository Layout & Conventions](./repo-layout.md) | `parth5012/vela-models` directory tree, `manifest.json` v1 schema, model card templates, two-commit tagging, and backend contract |
| [Upload & Rollback Runbook](./runbook.md) | Step-by-step guide for dry-run validation, CLI / GitHub Actions publishing, post-publish smoke checks, and rollbacks |
| [Licensing & Attribution Policy](./licensing.md) | Redistribution rules, per-model `LICENSE` / `NOTICE` / `USE_POLICY` requirements, and `"Built with Llama"` obligations |

## Architecture & Implementation Map

- **Product Decisions**: [DECISIONS.md](../../DECISIONS.md#2026-12-04-self-hosted-huggingface-model-repository-architecture--policy-map-646-hf-01-647)
- **Catalog & Pipeline**: [`scripts/hf_models_catalog.json`](../../scripts/hf_models_catalog.json), [`scripts/hf_model_pipeline.py`](../../scripts/hf_model_pipeline.py), [`scripts/hf-upload-model.sh`](../../scripts/hf-upload-model.sh), [`scripts/tests/test_hf_model_pipeline.py`](../../scripts/tests/test_hf_model_pipeline.py)
- **CI Workflow**: [`.github/workflows/hf-model-publish.yml`](../../.github/workflows/hf-model-publish.yml)
- **Backend Endpoints**: [`backend/utils/model_manifest.py`](../../backend/utils/model_manifest.py), [`backend/agent/main.py`](../../backend/agent/main.py) (`GET /api/models/manifest`, `GET /api/config/models`, `GET /api/config/on-device-model`)
- **Client Integration**: [`client/utils/localLlm.ts`](../../client/utils/localLlm.ts), [`client/utils/modelGate.ts`](../../client/utils/modelGate.ts), [`client/utils/sha256.ts`](../../client/utils/sha256.ts), [`client/hooks/useModelDownload.ts`](../../client/hooks/useModelDownload.ts), [`client/app/index.tsx`](../../client/app/index.tsx)

## Versioning & Retention Policy

1. **Semver Tags (`vX.Y.Z`)**: Every catalog release cuts an immutable annotated/lightweight tag (`v1.0.0`, `v1.1.0`, ...) after verifying all `downloadUrl`s resolve against an immutable 40-char commit SHA (`C_artifacts`).
2. **No Moving URLs**: `manifest.json` never uses `/resolve/main/` for artifact downloads; backend and client validators reject any unpinned `/resolve/main/` artifact URL.
3. **Bump Rules**:
   - `MAJOR` (`vX.0.0`): Breaking `manifest.json` schema change or post-deprecation pruning.
   - `MINOR` (`v1.Y.0`): Adding a model, updating weights, or deprecating a model.
   - `PATCH` (`v1.0.Z`): Model card, RAM hint, or description updates without binary changes.
4. **90-Day Deprecation Retention**: Retired models are marked `deprecated: true` with `deprecatedAt` and `replacedBy` in `manifest.json` and kept reachable on `main` for at least 90 days (one release cycle) before pruning.

## Storage & Bandwidth Budget

| Metric | Current / Target | Policy Limit | Enforcement |
|---|---|---|---|
| **Live Hosted (`v1.0.0`)** | 140.8 MB (2 models: `needle3.cact`, `SmolLM-135M`) | — | Hosted on `parth5012/vela-models` |
| **Full 8-Model Catalog** | 6.37 GiB (`6,835,188,276` bytes) | **10 GiB** soft repo cap | `hf_model_pipeline.py` fails closed above `softRepoCapBytes` |
| **Largest Single Artifact** | 2.32 GiB (`Phi-4-mini-instruct-Q4_K_M.gguf`) | **3 GiB** hard artifact cap | `hf_model_pipeline.py` & `ModelManifestEntry` fail closed `> 3 GiB` |
| **Manual Approval Gate** | 3 models `> 1 GiB` (`Qwen2.5 1.5B`, `DeepSeek-R1 1.5B`, `Phi-4 Mini`) | **> 1 GiB** requires manual approval | `--approve-large` CLI flag / `hf-large-model-approval` GH environment |
| **Backend Bandwidth** | ~3 KB JSON manifest per TTL window | `30s`–`86400s` (`300s` default) L1 + L2 DB cache | Android clients download binaries directly from HF CDN (`gated: false`) |
