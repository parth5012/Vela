# HuggingFace Model Repository Layout & Conventions (`parth5012/vela-models`)

> **Ticket**: [HF-03 (#649)](https://github.com/parth5012/Vela/issues/649)  
> **Parent Map**: [Wayfinder Map #646: Self-Hosted HuggingFace Model Repository](https://github.com/parth5012/Vela/issues/646)  
> **Locked Policy**: [DECISIONS.md](../../DECISIONS.md) (HF-01 #647)  
> **Related Client / Backend**: [`client/utils/localLlm.ts`](../../client/utils/localLlm.ts), [`client/utils/modelGate.ts`](../../client/utils/modelGate.ts), [`docs/on-device/model-gate.md`](../on-device/model-gate.md), [`backend/agent/main.py`](../../backend/agent/main.py)

> [!NOTE]
> **Live Repository Status**: `https://huggingface.co/parth5012/vela-models` is live (`v1.0.0`, artifact revision `c70fae661104bab151c0597919a3466cda01ceb8`, manifest commit `9466cb07b0eb364925054eab7333b59b8552f984`), initially hosting `needle3-20layer-cact` (`needle3.cact`) and `smollm-135m-instruct-q4km` (`SmolLM-135M-Instruct.Q4_K_M.gguf`). Remaining catalog entries (`Qwen2.5 0.5B`, `TinyLlama 1.1B`, `Llama 3.2 1B`, `Qwen2.5 1.5B`, `DeepSeek-R1 1.5B`, `Phi-4 Mini`) roll out via `scripts/hf_model_pipeline.py` / `scripts/hf-upload-model.sh`.

---

## 1. Repository Naming, Visibility & URL Conventions

| Property | Convention |
|---|---|
| **HF Repository ID** | `parth5012/vela-models` (single consolidated repo; transferable to a dedicated HF org later if needed) |
| **Repository Web URL** | `https://huggingface.co/parth5012/vela-models` |
| **Visibility & Gating** | Public, ungated (`gated: false` in root `README.md` frontmatter); zero HF auth tokens required on Android clients |
| **Artifact Download URL** | `https://huggingface.co/parth5012/vela-models/resolve/<revision>/models/<model-id>/<filename>` |
| **Manifest Fetch URL** | `https://huggingface.co/parth5012/vela-models/resolve/<tag-or-main>/manifest.json` |
| **Per-Model Card URL** | `https://huggingface.co/parth5012/vela-models/blob/<revision>/models/<model-id>/README.md` |

### Immutability Rule for `downloadUrl`
- Production `manifest.json` entries **MUST** pin `<revision>` to an immutable 40-character Git commit SHA (`[0-9a-f]{40}`) or a semver Git tag (`vX.Y.Z`)—**never** `resolve/main/...`.
- The backend validator (HF-06) and CI validator (HF-05) MUST reject any `downloadUrl` containing `/resolve/main/`.

---

## 2. Concrete Directory Tree

The repository uses a flat root catalog (`README.md`, `manifest.json`, `SHA256SUMS`) paired with one self-contained directory per model under `models/<model-id>/`:

```text
parth5012/vela-models/
├── README.md                                  # Root HF model card (frontmatter, catalog table, verification guide)
├── manifest.json                              # Machine-readable catalog (schema v1) consumed by Vela backend
├── SHA256SUMS                                 # Standard `sha256sum` manifest covering all files under `models/`
└── models/
    ├── needle3-20layer-cact/
    │   ├── README.md                          # Per-model HF card + provenance table
    │   ├── LICENSE                            # Verbatim upstream license text
    │   ├── metadata.json                      # Per-model provenance & hardware metadata
    │   └── needle3.cact                       # Verbatim upstream artifact
    ├── smollm-135m-instruct-q4km/
    │   ├── README.md
    │   ├── LICENSE
    │   ├── metadata.json
    │   └── SmolLM-135M-Instruct.Q4_K_M.gguf
    ├── qwen2-5-0-5b-instruct-q4km/
    │   ├── README.md
    │   ├── LICENSE
    │   ├── metadata.json
    │   └── qwen2.5-0.5b-instruct-q4_k_m.gguf
    ├── tinyllama-1-1b-chat-q4km/
    │   ├── README.md
    │   ├── LICENSE
    │   ├── metadata.json
    │   └── tinyllama-1.1b-chat-v1.0.Q4_K_M.gguf
    ├── qwen2-5-1-5b-instruct-q4km/
    │   ├── README.md
    │   ├── LICENSE
    │   ├── metadata.json
    │   └── qwen2.5-1.5b-instruct-q4_k_m.gguf
    ├── llama-3-2-1b-instruct-q4km/
    │   ├── README.md
    │   ├── LICENSE                            # Llama 3.2 Community License Agreement
    │   ├── USE_POLICY                         # Acceptable Use Policy (required by Llama 3.2 license)
    │   ├── NOTICE                             # Required "Built with Llama" attribution notice
    │   ├── metadata.json
    │   └── Llama-3.2-1B-Instruct-Q4_K_M.gguf
    ├── phi-4-mini-instruct-q4km/
    │   ├── README.md
    │   ├── LICENSE
    │   ├── metadata.json
    │   └── Phi-4-mini-instruct-Q4_K_M.gguf
    └── deepseek-r1-distill-qwen-1-5b-q4km/
        ├── README.md
        ├── LICENSE
        ├── metadata.json
        └── DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf
```

### Excluded Upstream Entries from `LOCAL_MODELS`
Per HF-01 (#647), the following entries present in [`client/utils/localLlm.ts`](../../client/utils/localLlm.ts) are **not mirrored** until redistribution rights are verified:
- `Liquid LFM 1.7B (GGUF)` (`LiquidAI/LFM-1.7B-GGUF`) — upstream returns HTTP 401.
- `Liquid LFM-D1 (GGUF)` (`LiquidAI/LFM-D1-GGUF`) — upstream returns HTTP 401.
- `MiniCPM5-2B (LiteRT)` (`DEFAULT_FALLBACK_MODEL_CONFIG` in [`client/utils/modelGate.ts`](../../client/utils/modelGate.ts)) and `SD_MODELS` remain out of scope for Map #646.

### Required Files per `models/<model-id>/`
1. **`README.md`**: HuggingFace model card with YAML frontmatter and provenance table (see Section 5).
2. **`LICENSE`**: Verbatim upstream license file (`Apache-2.0`, `MIT`, or `Llama 3.2 Community License`).
3. **`NOTICE` / `USE_POLICY`** (conditional): Required whenever the upstream license mandates redistribution notices or acceptable use policies (mandatory for `llama3.2`).
4. **`metadata.json`**: Per-model provenance & hardware JSON (subset of the `manifest.json` entry plus `converter` and `mirroredAt`).
5. **`<artifact>.gguf` / `<artifact>.cact`**: Verbatim upstream binary mirrored via Git LFS.

### Root `SHA256SUMS` Format
Standard GNU `sha256sum` format (64-char lowercase hex, **two spaces**, relative path, LF line endings), sorted lexicographically by path, covering all files under `models/`:

```text
<sha256>  models/deepseek-r1-distill-qwen-1-5b-q4km/DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf
<sha256>  models/deepseek-r1-distill-qwen-1-5b-q4km/LICENSE
...
<sha256>  models/smollm-135m-instruct-q4km/SmolLM-135M-Instruct.Q4_K_M.gguf
```

Because `SHA256SUMS` covers `models/**` (and not `manifest.json` itself), it can be generated and committed alongside the model artifacts without circular hashing.

---

## 3. `<model-id>` Slug & Artifact Filename Conventions

### `<model-id>` Slug Rules
- **Regex**: `^[a-z0-9]+(-[a-z0-9]+)*$` (lowercase ASCII alphanumeric + single hyphen separators; max 64 chars; no dots, underscores, or uppercase).
- **Structure**: `<family>-<size-or-variant>-[<role>-]<quant-or-engine>`
  - Dots in version numbers become hyphens (`qwen2.5` → `qwen2-5`, `0.5b` → `0-5b`, `3.2` → `3-2`).
  - Quantization `Q4_K_M` normalizes to `q4km`; Needle `.cact` artifacts use `cact`.
- **Stability**: Once published, a `<model-id>` is never renamed. It maps directly to:
  - Folder path: `models/<model-id>/`
  - `ModelArtifactConfig.modelId` in [`client/utils/modelGate.ts`](../../client/utils/modelGate.ts)
  - `AsyncStorage` resume/status keys (`download_resume_<modelId>`, `model_status_<modelId>`)

### Artifact Filename Rules
- **Mirror verbatim**: The binary inside `models/<model-id>/` **preserves the exact upstream filename verbatim** (e.g., `SmolLM-135M-Instruct.Q4_K_M.gguf`, `qwen2.5-0.5b-instruct-q4_k_m.gguf`, `needle3.cact`).
  - Preserving verbatim names maintains 1:1 auditability against upstream HuggingFace LFS OIDs and avoids breaking client file-extension engine dispatch (`getModelFileFormat(path)` in [`client/utils/localLlm.ts`](../../client/utils/localLlm.ts#L163-L168)).
- **Basename-only constraint**: `filename` in `manifest.json` MUST be a plain basename (no `/`, `\`, or `..`) and its extension MUST match `format` (`.gguf` ↔ `gguf`, `.cact` ↔ `cact`, `.litertlm` ↔ `litertlm`, `.task` ↔ `task`).

### Mapping Table for the 8 Accessible `LOCAL_MODELS`

> [!IMPORTANT]
> **Exact `name` Preservation**: `client/store/useConfigStore.ts`, `client/utils/ramDetection.ts` (`getModelStatusForRam`), `client/hooks/useModelDownload.ts`, and `client/utils/needleAutomation.ts` match models by `LocalModelSpec.name`. Every entry in `manifest.json` **MUST** keep the exact `name` string from `LOCAL_MODELS`.

| `<model-id>` | Exact `LOCAL_MODELS[].name` | Verbatim `filename` | `format` | `quantization` | `upstreamRepo` |
|---|---|---|---|---|---|
| `needle3-20layer-cact` | `Needle-3 (20-layer)` | `needle3.cact` | `cact` | `null` | `Cactus-Compute/needle3` |
| `smollm-135m-instruct-q4km` | `SmolLM 135M` | `SmolLM-135M-Instruct.Q4_K_M.gguf` | `gguf` | `Q4_K_M` | `QuantFactory/SmolLM-135M-Instruct-GGUF` |
| `qwen2-5-0-5b-instruct-q4km` | `Qwen2.5 0.5B` | `qwen2.5-0.5b-instruct-q4_k_m.gguf` | `gguf` | `Q4_K_M` | `Qwen/Qwen2.5-0.5B-Instruct-GGUF` |
| `tinyllama-1-1b-chat-q4km` | `TinyLlama 1.1B` | `tinyllama-1.1b-chat-v1.0.Q4_K_M.gguf` | `gguf` | `Q4_K_M` | `TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF` |
| `qwen2-5-1-5b-instruct-q4km` | `Qwen2.5 1.5B (GGUF)` | `qwen2.5-1.5b-instruct-q4_k_m.gguf` | `gguf` | `Q4_K_M` | `Qwen/Qwen2.5-1.5B-Instruct-GGUF` |
| `llama-3-2-1b-instruct-q4km` | `Llama 3.2 1B (GGUF)` | `Llama-3.2-1B-Instruct-Q4_K_M.gguf` | `gguf` | `Q4_K_M` | `bartowski/Llama-3.2-1B-Instruct-GGUF` |
| `phi-4-mini-instruct-q4km` | `Phi-4 Mini (GGUF)` | `Phi-4-mini-instruct-Q4_K_M.gguf` | `gguf` | `Q4_K_M` | `unsloth/Phi-4-mini-instruct-GGUF` |
| `deepseek-r1-distill-qwen-1-5b-q4km` | `DeepSeek-R1 1.5B (GGUF)` | `DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf` | `gguf` | `Q4_K_M` | `unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF` |

---

## 4. `manifest.json` Schema (v1)

The root `manifest.json` is the single catalog consumed by the Vela backend (HF-06) and projected to both `LocalModelSpec` ([`client/utils/localLlm.ts`](../../client/utils/localLlm.ts#L185-L199)) and `ModelArtifactConfig` ([`client/utils/modelGate.ts`](../../client/utils/modelGate.ts#L48-L58)).

### Top-Level Fields

| Field | Type | Required | Constraints / Notes |
|---|---|---|---|
| `version` | `integer` | Yes | Must be `1` for this schema version |
| `repo` | `string` | Yes | `"parth5012/vela-models"` |
| `tag` | `string` | Yes | Semver tag (`^v[0-9]+\.[0-9]+\.[0-9]+$`) of the release containing this manifest |
| `generatedAt` | `string` | Yes | ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`) |
| `models` | `array` | Yes | Non-empty array of model entries; `modelId` and `name` must each be unique |

### `models[]` Entry Fields

| Field | Type | Required | Compatible Target | Constraints / Notes |
|---|---|---|---|---|
| `modelId` | `string` | Yes | `ModelArtifactConfig.modelId` | `^[a-z0-9]+(-[a-z0-9]+)*$` |
| `name` | `string` | Yes | `LocalModelSpec.name`, `ModelArtifactConfig.name` | Exact `LOCAL_MODELS[].name` display string |
| `description` | `string` | Yes | `LocalModelSpec.description` | Human-readable picker description |
| `filename` | `string` | Yes | `LocalModelSpec.filename`, `ModelArtifactConfig.filename` | Verbatim artifact basename matching `format` |
| `format` | `string` | Yes | `LocalModelSpec.format`, `ModelArtifactConfig.format` | Enum: `"gguf" \| "cact" \| "litertlm" \| "task"` |
| `quantization` | `string \| null` | Yes | Catalog metadata | e.g. `"Q4_K_M"`, `"INT4"`, or `null` for `.cact` |
| `sizeBytes` | `integer` | Yes | `ModelArtifactConfig.sizeBytes` | Exact byte count; `1 <= sizeBytes <= 3221225472` (3 GiB) |
| `sizeLabel` | `string` | Yes | `LocalModelSpec.size` | Human-readable size string (e.g. `"~0.11 GB"`) |
| `sha256` | `string` | Yes | `ModelArtifactConfig.sha256` | 64-char lowercase hex (`^[a-f0-9]{64}$`); matches HF LFS OID & `SHA256SUMS` |
| `contextSize` | `integer \| null` | Yes | `LocalModelSpec.contextSize` | Native/recommended max context tokens (e.g. `8192`), or `null` if unspecified |
| `minRamGb` | `number` | Yes | `ModelArtifactConfig.minRamGb` | Minimum RAM floor in GiB (`> 0`; see compatibility note below) |
| `minStorageGb` | `number` | Yes | `ModelArtifactConfig.minStorageGb` | Minimum free storage in GiB (`> 0`, recommended `>= round(sizeBytes * 1.2 / GiB, 1)`, minimum `0.5` GiB) |
| `recommendedRamGb` | `number` | Yes | `ramDetection.ts` tiering | Recommended device RAM in GiB (`>= minRamGb`) |
| `license` | `string` | Yes | HF-01 policy | SPDX ID or canonical license key (`"Apache-2.0"`, `"MIT"`, `"llama3.2"`) |
| `attributionRequired` | `boolean` | Yes | HF-01 policy | `true` for licenses with required notice (e.g. Llama 3.2) |
| `attributionText` | `string \| null` | Yes | UI / About attribution | Non-empty string when `attributionRequired: true` (e.g. `"Built with Llama"`), else `null` |
| `upstreamRepo` | `string` | Yes | Provenance | `<owner>/<repo>` on HuggingFace |
| `upstreamCommit` | `string` | Yes | Provenance | 40-char lowercase hex commit SHA at time of mirroring |
| `upstreamUrl` | `string` | Yes | Provenance | `https://huggingface.co/<upstreamRepo>/resolve/<upstreamCommit>/<filename>` |
| `revision` | `string` | Yes | Immutability | 40-char commit SHA (or tag) in `parth5012/vela-models` used in `downloadUrl` |
| `downloadUrl` | `string` | Yes | `LocalModelSpec.downloadUrl`, `ModelArtifactConfig.downloadUrl` | `https://huggingface.co/parth5012/vela-models/resolve/<revision>/models/<modelId>/<filename>` |
| `legacyFallbackUrl` | `string \| null` | Yes | Migration safety | Original upstream URL during rollout, or `null` once retired |
| `deprecated` | `boolean` | Yes | Lifecycle | `false` for active models; `true` during >= 90-day retirement window |
| `deprecatedAt` | `string \| null` | Yes | Lifecycle | ISO-8601 UTC timestamp when `deprecated` became `true`, else `null` |
| `replacedBy` | `string \| null` | Yes | Lifecycle | Target `<modelId>` superseding a deprecated model, or `null` |

> [!WARNING]
> **Client Compatibility Note (`modelGate.ts` Floors)**: `fetchRemoteModelConfig()` in [`client/utils/modelGate.ts`](../../client/utils/modelGate.ts#L243-L250) currently rejects any single-model config with `minRamGb < 6` (`MIN_RAM_FLOOR_GB`) or `minStorageGb < 3` (`MIN_STORAGE_FLOOR_GB`), even though [`client/utils/ramDetection.ts`](../../client/utils/ramDetection.ts#L531-L570) explicitly permits `Needle-3 (20-layer)` and `SmolLM 135M` on `<= 4 GB` devices. `manifest.json` records each model's **true** hardware requirements (`minRamGb`, `minStorageGb`), and HF-06/HF-07 should either parameterize those floors per catalog model or clamp on the compatibility endpoint `/api/config/on-device-model`.

### Concrete Example `manifest.json`

> [!NOTE]
> Placeholder hashes/SHAs below (denoted with `0000...` / `1111...` / `aaaa...`) illustrate exact formatting and field shapes; **HF-04** populates real SHA-256 digests, byte counts, and commit SHAs when mirroring the artifacts.

```json
{
  "version": 1,
  "repo": "parth5012/vela-models",
  "tag": "v1.0.0",
  "generatedAt": "2026-12-04T16:30:00Z",
  "models": [
    {
      "modelId": "needle3-20layer-cact",
      "name": "Needle-3 (20-layer)",
      "description": "On-device device-automation model (Needle Engine, 8192 context). Non-Needle models call it through the run_device_automation tool.",
      "filename": "needle3.cact",
      "format": "cact",
      "quantization": null,
      "sizeBytes": 35335380,
      "sizeLabel": "~0.035 GB",
      "sha256": "0000000000000000000000000000000000000000000000000000000000000001",
      "contextSize": 8192,
      "minRamGb": 2,
      "minStorageGb": 0.5,
      "recommendedRamGb": 4,
      "license": "Apache-2.0",
      "attributionRequired": false,
      "attributionText": null,
      "upstreamRepo": "Cactus-Compute/needle3",
      "upstreamCommit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "upstreamUrl": "https://huggingface.co/Cactus-Compute/needle3/resolve/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/needle3.cact",
      "revision": "1111111111111111111111111111111111111111",
      "downloadUrl": "https://huggingface.co/parth5012/vela-models/resolve/1111111111111111111111111111111111111111/models/needle3-20layer-cact/needle3.cact",
      "legacyFallbackUrl": "https://huggingface.co/Cactus-Compute/needle3/resolve/main/needle3.cact",
      "deprecated": false,
      "deprecatedAt": null,
      "replacedBy": null
    },
    {
      "modelId": "smollm-135m-instruct-q4km",
      "name": "SmolLM 135M",
      "description": "Smallest, for low-end devices, llama.cpp engine",
      "filename": "SmolLM-135M-Instruct.Q4_K_M.gguf",
      "format": "gguf",
      "quantization": "Q4_K_M",
      "sizeBytes": 110000000,
      "sizeLabel": "~0.11 GB",
      "sha256": "0000000000000000000000000000000000000000000000000000000000000002",
      "contextSize": 2048,
      "minRamGb": 2,
      "minStorageGb": 0.5,
      "recommendedRamGb": 4,
      "license": "Apache-2.0",
      "attributionRequired": false,
      "attributionText": null,
      "upstreamRepo": "QuantFactory/SmolLM-135M-Instruct-GGUF",
      "upstreamCommit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "upstreamUrl": "https://huggingface.co/QuantFactory/SmolLM-135M-Instruct-GGUF/resolve/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/SmolLM-135M-Instruct.Q4_K_M.gguf",
      "revision": "1111111111111111111111111111111111111111",
      "downloadUrl": "https://huggingface.co/parth5012/vela-models/resolve/1111111111111111111111111111111111111111/models/smollm-135m-instruct-q4km/SmolLM-135M-Instruct.Q4_K_M.gguf",
      "legacyFallbackUrl": "https://huggingface.co/QuantFactory/SmolLM-135M-Instruct-GGUF/resolve/main/SmolLM-135M-Instruct.Q4_K_M.gguf",
      "deprecated": false,
      "deprecatedAt": null,
      "replacedBy": null
    },
    {
      "modelId": "llama-3-2-1b-instruct-q4km",
      "name": "Llama 3.2 1B (GGUF)",
      "description": "Compact instruct model, llama.cpp engine",
      "filename": "Llama-3.2-1B-Instruct-Q4_K_M.gguf",
      "format": "gguf",
      "quantization": "Q4_K_M",
      "sizeBytes": 808000000,
      "sizeLabel": "~0.81 GB",
      "sha256": "0000000000000000000000000000000000000000000000000000000000000003",
      "contextSize": 8192,
      "minRamGb": 4,
      "minStorageGb": 1.5,
      "recommendedRamGb": 6,
      "license": "llama3.2",
      "attributionRequired": true,
      "attributionText": "Built with Llama",
      "upstreamRepo": "bartowski/Llama-3.2-1B-Instruct-GGUF",
      "upstreamCommit": "cccccccccccccccccccccccccccccccccccccccc",
      "upstreamUrl": "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/cccccccccccccccccccccccccccccccccccccccc/Llama-3.2-1B-Instruct-Q4_K_M.gguf",
      "revision": "1111111111111111111111111111111111111111",
      "downloadUrl": "https://huggingface.co/parth5012/vela-models/resolve/1111111111111111111111111111111111111111/models/llama-3-2-1b-instruct-q4km/Llama-3.2-1B-Instruct-Q4_K_M.gguf",
      "legacyFallbackUrl": "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf",
      "deprecated": false,
      "deprecatedAt": null,
      "replacedBy": null
    }
  ]
}
```

### Per-Model `metadata.json` Schema
Each `models/<model-id>/metadata.json` records local provenance so a model subfolder is self-describing without parsing the root manifest:

```json
{
  "modelId": "llama-3-2-1b-instruct-q4km",
  "name": "Llama 3.2 1B (GGUF)",
  "filename": "Llama-3.2-1B-Instruct-Q4_K_M.gguf",
  "format": "gguf",
  "quantization": "Q4_K_M",
  "sizeBytes": 808000000,
  "sha256": "0000000000000000000000000000000000000000000000000000000000000003",
  "contextSize": 8192,
  "license": "llama3.2",
  "attributionRequired": true,
  "attributionText": "Built with Llama",
  "upstreamRepo": "bartowski/Llama-3.2-1B-Instruct-GGUF",
  "upstreamCommit": "cccccccccccccccccccccccccccccccccccccccc",
  "upstreamUrl": "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/cccccccccccccccccccccccccccccccccccccccc/Llama-3.2-1B-Instruct-Q4_K_M.gguf",
  "converter": "llama.cpp (bartowski imatrix Q4_K_M)",
  "mirroredAt": "2026-12-04T16:30:00Z"
}
```

---

## 5. Sample HuggingFace Model Cards

### Root Model Card (`README.md`)

```markdown
---
license: other
license_name: mixed-osi-and-llama3.2
tags:
  - vela
  - on-device
  - android
  - gguf
  - llama-cpp
  - cactus
  - mobile-ai
gated: false
---

# Vela On-Device Models (`parth5012/vela-models`)

Consolidated, immutable mirror of verified pre-quantized on-device models for the [Vela](https://github.com/parth5012/Vela) mobile assistant.

> **Status**: Public, ungated (`gated: false`). All artifacts are mirrored verbatim from verified upstream repositories with full provenance and SHA-256 verification.

## Catalog Overview

Machine-readable catalog: [`manifest.json`](./manifest.json)  
Cryptographic checksums: [`SHA256SUMS`](./SHA256SUMS)

| Model ID | Display Name | Format | Quant | License | Attribution | Directory |
|---|---|---|---|---|---|---|
| `needle3-20layer-cact` | Needle-3 (20-layer) | `cact` | — | Apache-2.0 | None | [`models/needle3-20layer-cact/`](./models/needle3-20layer-cact/) |
| `smollm-135m-instruct-q4km` | SmolLM 135M | `gguf` | `Q4_K_M` | Apache-2.0 | None | [`models/smollm-135m-instruct-q4km/`](./models/smollm-135m-instruct-q4km/) |
| `llama-3-2-1b-instruct-q4km` | Llama 3.2 1B (GGUF) | `gguf` | `Q4_K_M` | llama3.2 | Built with Llama | [`models/llama-3-2-1b-instruct-q4km/`](./models/llama-3-2-1b-instruct-q4km/) |

## Integrity Verification

Verify every mirrored artifact locally against `SHA256SUMS`:

```bash
sha256sum -c SHA256SUMS
```

## Licensing & Attribution

Each model directory under `models/<model-id>/` ships its own verbatim `LICENSE` file (and `NOTICE` / `USE_POLICY` where required, including `"Built with Llama"` attribution for Llama 3.2 derivatives).
```

### Per-Model Card (`models/<model-id>/README.md`)

Example for `models/llama-3-2-1b-instruct-q4km/README.md` (illustrating community license frontmatter, required attribution, and provenance table):

```markdown
---
license: llama3.2
base_model:
  - meta-llama/Llama-3.2-1B-Instruct
tags:
  - vela
  - on-device
  - gguf
  - Q4_K_M
  - llama-cpp
  - text-generation
library_name: llama.cpp
pipeline_tag: text-generation
---

# Llama 3.2 1B Instruct (GGUF `Q4_K_M`) — Vela Mirror

**Built with Llama.**

Verbatim mirror of [`bartowski/Llama-3.2-1B-Instruct-GGUF`](https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF) for Vela's `llama.rn` (`llama.cpp`) on-device runtime.

## Provenance

| Field | Value |
|---|---|
| **Vela Model ID** | `llama-3-2-1b-instruct-q4km` |
| **Upstream Repo** | [`bartowski/Llama-3.2-1B-Instruct-GGUF`](https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF) |
| **Base Model** | [`meta-llama/Llama-3.2-1B-Instruct`](https://huggingface.co/meta-llama/Llama-3.2-1B-Instruct) |
| **Upstream Commit SHA** | `cccccccccccccccccccccccccccccccccccccccc` |
| **Upstream Artifact URL** | `https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/cccccccccccccccccccccccccccccccccccccccc/Llama-3.2-1B-Instruct-Q4_K_M.gguf` |
| **Converter / Quantizer** | `llama.cpp` (bartowski imatrix `Q4_K_M`) |
| **Engine Format** | `gguf` |
| **Artifact Filename** | `Llama-3.2-1B-Instruct-Q4_K_M.gguf` |
| **Byte Size** | `808000000` (`~0.81 GB`) |
| **SHA-256** | `0000000000000000000000000000000000000000000000000000000000000003` |

## Hardware & Runtime Requirements

- **Minimum RAM**: 4 GB (`recommendedRamGb: 6`)
- **Minimum Free Storage**: 1.5 GB
- **Context Size**: 8192 tokens (capped dynamically by device RAM tier)

## License & Attribution

Governed by the **Llama 3.2 Community License Agreement**. Included verbatim in this folder:
- [`LICENSE`](./LICENSE)
- [`USE_POLICY`](./USE_POLICY)
- [`NOTICE`](./NOTICE) ("Built with Llama")
```

---

## 6. Semver Tagging & Race-Free Immutable Release Workflow

### Why Two Commits Eliminate the Tagging Race
If a single commit pushed `manifest.json` containing `/resolve/v1.0.0/...` before tag `v1.0.0` existed on HuggingFace, any reader fetching `manifest.json` on `main` during the window before `create_tag("v1.0.0")` would receive 404 download URLs. Conversely, creating tag `v1.0.0` before committing `manifest.json` means the tag snapshot lacks `manifest.json` itself.

To guarantee **zero broken windows** and **100% immutable `downloadUrl` resolution**:

1. **Step 1 — Verify & Stage Locally**:
   - Download upstream artifact verbatim, verify `sha256` against upstream HF LFS `oid` / `X-Linked-ETag`, check license files (`LICENSE`, `NOTICE`, `USE_POLICY`), and enforce size caps (Section 7).
   - Write `models/<model-id>/metadata.json`, `models/<model-id>/README.md`, and regenerate root `SHA256SUMS`.
2. **Step 2 — Artifact Commit (`C_artifacts`)**:
   - Push `models/<model-id>/**`, root `SHA256SUMS`, and root `README.md` to `main` via `huggingface_hub` `create_commit` (do **not** update `manifest.json` yet).
   - Capture the returned immutable 40-char commit OID `<artifact_sha>`.
3. **Step 3 — Pre-Flight Immutability Check**:
   - Issue HTTP `HEAD` (or `Range: bytes=0-15`) requests to `https://huggingface.co/parth5012/vela-models/resolve/<artifact_sha>/models/<model-id>/<filename>` for every active model.
   - Verify `200`/`302` resolution, exact `Content-Length == sizeBytes`, and HF LFS `X-Linked-ETag == sha256`.
4. **Step 4 — Manifest Commit (`C_manifest`) + Semver Tag**:
   - Generate `manifest.json` with `"tag": "vX.Y.Z"` and every model's `"revision": "<artifact_sha>"` + `"downloadUrl": "https://huggingface.co/parth5012/vela-models/resolve/<artifact_sha>/models/<model-id>/<filename>"`.
   - Validate `manifest.json` against schema v1 (no `/resolve/main/`, all `sha256` match `SHA256SUMS`).
   - Commit `manifest.json` to `main` (`C_manifest`), then immediately create annotated/immutable semver Git tag `vX.Y.Z` on `C_manifest` (`HfApi.create_tag`).

### Semver Bump Rules
- **MAJOR (`vX.0.0`)**: Breaking `manifest.json` schema changes (`version` bump) or hard removal of models after the >= 90-day deprecation window.
- **MINOR (`v1.Y.0`)**: Adding a new model, replacing a model artifact, or marking a model `deprecated: true`.
- **PATCH (`v1.0.Z`)**: Metadata/card/description/RAM-hint fixes where binary artifacts do not change.

### Deprecation & Retention Policy
- Never delete a model from `main` immediately when retiring it.
- Set `deprecated: true`, `deprecatedAt: "<ISO-8601-UTC>"`, and `replacedBy: "<new-model-id>"` (if superseded) in a `MINOR` release.
- Retain the entry and files on `main` for **>= 90 days** (at least one release cycle) before pruning in a subsequent release. Prior Git tags (`vX.Y.Z`) and `<artifact_sha>` refs remain reachable on HuggingFace indefinitely.

---

## 7. Size & CI Safety Thresholds

Using binary GiB (`1 GB = 1,073,741,824 bytes`, matching `BYTES_PER_GB` in [`client/utils/modelGate.ts`](../../client/utils/modelGate.ts#L18)):

| Gate | Threshold | Exact Bytes | CI Behavior |
|---|---|---|---|
| **Manual Approval Gate** | `> 1 GB` per artifact | `> 1,073,741,824` | CI **pauses / fails** unless explicit human approval (workflow `environment` gate or PR label) is present for adding/updating artifacts > 1 GiB (applies to `Qwen2.5 1.5B`, `DeepSeek-R1 1.5B`, `Phi-4 Mini`). |
| **Per-Artifact Hard Cap** | `<= 3 GB` per artifact | `<= 3,221,225,472` | CI **fails closed** if any single model file exceeds 3 GiB. |
| **Soft Repository Cap** | `<= 10 GB` total repo | `<= 10,737,418,240` | CI sums `sizeBytes` across all active + retained-deprecated files on `main` and **warns/blocks** above 10 GiB (current 8-model set is ~6.7 GB). |
| **Required Auth Secret** | `HF_TOKEN` | — | Write-scoped HF token required only in publish CI/scripts (HF-04/HF-05); never shipped to backend runtime or mobile clients. |

---

## 8. Backend Consumption Contract (HF-06)

Matches existing FastAPI patterns in [`backend/agent/main.py`](../../backend/agent/main.py) (`Depends(verify_api_key)`, `httpx`, `Cache-Control: max-age=300`, `system_settings` DB table).

### 1. Fetching & Configuration
- Backend reads optional env var `VELA_HF_MODEL_MANIFEST_URL` (default: `https://huggingface.co/parth5012/vela-models/resolve/main/manifest.json`, or a pinned tag `.../resolve/v1.0.0/manifest.json` for release-locked environments) via `httpx.AsyncClient` with a bounded timeout (e.g. `10s`) and no HF auth token.
- Note: fetching `manifest.json` from `main` or a tag is safe because every `models[].downloadUrl` **inside** `manifest.json` is itself pinned to `<artifact_sha>`.

### 2. Fail-Closed Pydantic Validation
Before accepting any fetched `manifest.json`, the backend **MUST** validate:
- `version == 1` and `repo == "parth5012/vela-models"`.
- `tag` matches `^v\d+\.\d+\.\d+$`; `models` is non-empty with unique `modelId` and unique `name`.
- Every `downloadUrl` starts with `https://huggingface.co/parth5012/vela-models/resolve/`, does **not** contain `/resolve/main/` or `..`, and ends with `models/<modelId>/<filename>`.
- `sha256` matches `^[a-f0-9]{64}$`.
- `0 < sizeBytes <= 3_221_225_472` and `format` in `{"gguf", "cact", "litertlm", "task"}`.
- If `attributionRequired` is `True`, `attributionText` is a non-empty string.
- On **any** fetch or validation failure: log structured warning, **retain the last-known-good cached manifest**, and never serve an unvalidated or empty manifest.

### 3. Caching Strategy
- **L1 (In-memory TTL)**: Cache validated manifest for `300s`–`900s` with background/stale-while-revalidate refresh and single-flight lock so concurrent client polls do not stampede HuggingFace.
- **L2 (Last-known-good persistence)**: Persist the last validated JSON in `system_settings` (key e.g. `hf_model_manifest_cache`) so cold backend restarts still have a validated fallback if HuggingFace is temporarily unreachable.

### 4. HTTP Endpoints Exposed to Vela Client
Both endpoints use `Depends(verify_api_key)` and set `response.headers["Cache-Control"] = "max-age=300"` (consistent with `/api/tools/manifest` in [`backend/agent/main.py`](../../backend/agent/main.py#L2116-L2143)):

1. **`GET /api/models/manifest`** (Catalog endpoint for `LOCAL_MODELS` replacement):
   - Query params: `include_deprecated: bool = False`, `format: Optional[str] = None`.
   - Returns the validated `manifest.json` payload (`version`, `repo`, `tag`, `generatedAt`, `models[]`).
2. **`GET /api/config/on-device-model`** (Single-model compatibility endpoint for [`fetchRemoteModelConfig`](../../client/utils/modelGate.ts#L223-L286)):
   - Query param: `model_id: Optional[str] = None` (defaults to the primary/recommended model).
   - Projects the matching manifest entry into the exact `ModelArtifactConfig` JSON shape (`modelId`, `name`, `downloadUrl`, `filename`, `format`, `sizeBytes`, `sha256`, `minRamGb`, `minStorageGb`), plus `attributionRequired` / `attributionText` for UI display.
   - Falls back to `legacyFallbackUrl` only if explicitly requested during staged rollout when `downloadUrl` is unavailable.

### 5. Client Verification Boundary (HF-07)
- Client continues to verify `sizeBytes` and raw-byte `sha256` fail-closed via `verifyArtifactIntegrity()` and `recoverCorruptArtifact()` in [`client/utils/modelGate.ts`](../../client/utils/modelGate.ts#L321-L384) before marking a model downloaded in `AsyncStorage`.
