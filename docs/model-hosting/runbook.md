# Model Hosting Upload & Rollback Runbook

Operational guide for publishing new model releases to [`parth5012/vela-models`](https://huggingface.co/parth5012/vela-models) and rolling back bad releases.

## Prerequisites

- Python 3.12 with `huggingface_hub` installed (available via `backend/.venv/bin/python` or `uv sync` in `backend/`).
- A write-scoped HuggingFace token (`HF_TOKEN` environment variable or passed via `--token-file`).
- For artifacts larger than **1 GiB** (`1,073,741,824` bytes), explicit manual approval (`--approve-large` locally, or `approve_large=true` via the `hf-large-model-approval` GitHub Actions environment).

## 1. Adding or Updating a Model in the Catalog

1. Verify the upstream artifact meets [licensing requirements](./licensing.md) and stays under the **3 GiB** per-artifact hard cap and **10 GiB** repo soft cap.
2. Query the upstream HF repo API (`/api/models/<repo>?blobs=true`) to record exact `upstreamCommit` (40-char hex), `sizeBytes`, and LFS `sha256`.
3. Add or update the entry in [`scripts/hf_models_catalog.json`](../../scripts/hf_models_catalog.json), keeping `name` aligned with [`client/utils/localLlm.ts`](../../client/utils/localLlm.ts) if the model is bundled in `LOCAL_MODELS`.

## 2. Dry-Run Verification (Required Before Publishing)

Run the unit tests and stage a local dry-run without touching HuggingFace:

```bash
python3 -m unittest discover -s scripts/tests -p "test_*.py" -v

# Dry-run metadata & upstream HEAD probe (fast, no multi-GB download):
python3 scripts/hf_model_pipeline.py --dry-run --model <model-id> --tag v1.1.0

# Optional: full binary download + GGUF/cact header check + SHA256SUMS verification:
python3 scripts/hf_model_pipeline.py --dry-run --fetch-weights --model <model-id> --tag v1.1.0
(cd .tmp/hf-repo-stage && sha256sum -c SHA256SUMS)
```

For models `> 1 GiB`, pass `--approve-large` (the pipeline fails closed otherwise).

## 3. Publishing a New Version

### Option A: Local CLI (`scripts/hf-upload-model.sh`)

```bash
# Publish a single model <= 1 GiB:
HF_TOKEN="hf_..." ./scripts/hf-upload-model.sh --model qwen2-5-0-5b-instruct-q4km --tag v1.1.0

# Publish a > 1 GiB model (requires explicit --approve-large):
HF_TOKEN="hf_..." ./scripts/hf-upload-model.sh --model phi-4-mini-instruct-q4km --approve-large --tag v1.2.0
```

What `--publish` does automatically:
1. Refuses to proceed if `--tag` already exists on `parth5012/vela-models`.
2. Downloads and verifies exact byte size, magic header (`GGUF` / `.cact`), and SHA-256 against `scripts/hf_models_catalog.json`.
3. Merges `SHA256SUMS`, root `README.md`, and `manifest.json` with existing remote entries (partial `--model` publishes never wipe previously hosted models).
4. Skips re-uploading any binary whose remote LFS `oid` and `size` already match.
5. Executes the race-free two-commit release: commits `models/**` + `SHA256SUMS` + `README.md` (`C_artifacts`), verifies remote `HEAD` `X-Linked-Size` and `X-Linked-ETag` against `<artifact_sha>`, commits `manifest.json` pinned to `<artifact_sha>` (`C_manifest`), and cuts tag `vX.Y.Z` on `C_manifest`.

### Option B: GitHub Actions Workflow

Trigger [`.github/workflows/hf-model-publish.yml`](../../.github/workflows/hf-model-publish.yml) via **Actions → HuggingFace Model Publish → Run workflow**:
- Set `model_id` (slug or `all`), `release_tag` (`vX.Y.Z`), `dry_run: false`, and `approve_large` (`true` for `> 1 GiB` models, which pauses for manual reviewer approval in `hf-large-model-approval`).
- Requires repository secret `HF_TOKEN`.

## 4. Post-Publish Verification

Verify anonymous client access directly against the new tag:

```bash
curl -sSfL "https://huggingface.co/parth5012/vela-models/resolve/v1.1.0/manifest.json" | jq '{tag, models: [.models[].modelId]}'
```

Confirm the Vela backend picks up the updated manifest:

```bash
curl -sSf -H "Authorization: Bearer $VELA_API_KEY" \
  "https://<your-vela-backend>/api/models/manifest?refresh=true" | jq '{tag, count: (.models | length)}'
```

## 5. Rollback Procedure

Because every `manifest.json` entry pins an immutable 40-char commit SHA (`/resolve/<artifact_sha>/...`) and prior semver tags are never deleted, rollbacks are non-destructive:

### Level 1 — Immediate Backend Pin (Zero HF Mutation)
1. Set `VELA_HF_MODEL_MANIFEST_URL` on the Vela backend to the last known-good tag:
   ```text
   VELA_HF_MODEL_MANIFEST_URL=https://huggingface.co/parth5012/vela-models/resolve/v1.0.0/manifest.json
   ```
2. Trigger cache refresh (`GET /api/models/manifest?refresh=true`) or restart the backend service.
3. Wait/verify clients receive `"tag": "v1.0.0"`.

### Level 2 — Revert `main` Manifest on `parth5012/vela-models`
1. Download the known-good `manifest.json` from the prior tag (`v1.0.0`), bump its `"tag"` to the next patch version (e.g. `v1.1.1`), and commit it to `parth5012/vela-models` `main` via `huggingface_hub` (`HfApi.create_commit` + `create_tag("v1.1.1")`).
2. Because all `downloadUrl`s in the restored manifest point to immutable commit SHAs, active downloads immediately switch back to the known-good artifacts.
3. Clear `VELA_HF_MODEL_MANIFEST_URL` if Level 1 pinning was applied.

### Level 3 — Client Automatic Fallback
- If `parth5012/vela-models` experiences a CDN outage or returns a non-200 response, `downloadResumableWithFallback` in [`client/utils/modelGate.ts`](../../client/utils/modelGate.ts) automatically retries once against `legacyFallbackUrl` and still enforces exact `sizeBytes` + SHA-256 verification before marking the model downloaded.
