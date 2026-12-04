# Vela Local Model Inventory & License Audit (`parth5012/vela-models`)

> **Ticket**: HF-02 (`parth5012/Vela#648`) — Model inventory & license audit of `LOCAL_MODELS`  
> **Source of truth audited**: [`client/utils/localLlm.ts`](../../client/utils/localLlm.ts#L222-L316) (`LOCAL_MODELS`, 10 entries)  
> **Destination**: `parth5012/vela-models` (single public, ungated HuggingFace repo under HF-01 `#647` decisions)  
> **Audit method**: Live unauthenticated queries against HuggingFace Hub API (`/api/models/<repo>?blobs=true`, `/api/models/<repo>/tree/main`), raw `README.md`/`LICENSE`/`NOTICE.md`/`config.json`, and HTTP `HEAD` requests on `downloadUrl` (no weight downloads).

---

## 1. Executive Summary

| Metric | Value |
| --- | --- |
| Total `LOCAL_MODELS` entries audited | **10** |
| Eligible to mirror (`mirror`) | **8** |
| Excluded (`exclude`) | **2** (`Liquid LFM 1.7B (GGUF)`, `Liquid LFM-D1 (GGUF)` — HTTP `401` on API & `HEAD`) |
| Combined size of 8 mirrored artifacts | **6,835,188,276 bytes** (**6.37 GiB** / **6.84 GB**) |
| HF-01 soft repo cap (10 GB) | **Pass** (6.84 GB / 10.00 GB; 3.16 GB headroom) |
| Largest single artifact | `Phi-4-mini-instruct-Q4_K_M.gguf` — **2,491,874,272 bytes** (**2.32 GiB** / **2.49 GB**) |
| HF-01 per-artifact cap (3 GB) | **Pass** (all ≤ 2.49 GB) |
| Artifacts > 1 GB requiring manual CI approval | **3** (`Qwen2.5 1.5B (GGUF)`, `DeepSeek-R1 1.5B (GGUF)`, `Phi-4 Mini (GGUF)`) |

### Key Findings

1. **8 of 10 models are accessible, ungated (`gated: false`), and eligible for verbatim mirroring** with verified LFS SHA-256 checksums and exact byte sizes matching between HF API (`siblings` / `tree/main`) and `HEAD` (`x-linked-size` / `x-linked-etag` / CDN `Content-Length`).
2. **2 LiquidAI entries fail with HTTP `401` (`{"error":"Invalid username or password."}`)** on both `/api/models/<repo>` and `HEAD <downloadUrl>`:
   - `LiquidAI/LFM-1.7B-GGUF` (`LFM-1.7B-Q4_K_M.gguf`)
   - `LiquidAI/LFM-D1-GGUF` (`LFM-D1-Q4_K_M.gguf`)
   - Unauthenticated HF returns `401` for private, gated-hidden, or non-existent repos. Listing public `LiquidAI` models via `/api/models?author=LiquidAI` shows newer public repos (`LiquidAI/LFM3-1.7B-GGUF`, `LiquidAI/d1-2B-GGUF`, `LiquidAI/d1-3B-GGUF`, etc.), not `LFM-1.7B-GGUF` or `LFM-D1-GGUF`. Both must be **excluded** from `parth5012/vela-models` per HF-01 policy (and flagged for removal/replacement in `client/utils/localLlm.ts` in a follow-up ticket).
3. **Llama 3.2 1B (GGUF) special compliance handling**: `bartowski/Llama-3.2-1B-Instruct-GGUF` has `gated: false` at the repo level, so `resolve/main/...` succeeds without auth, while its `README.md` YAML frontmatter carries `extra_gated_prompt` containing the full **Llama 3.2 Community License Agreement** and **Llama 3.2 Acceptable Use Policy**. Standalone `LICENSE` / `NOTICE` / `USE_POLICY` files are absent from the quantized repo (the base repo `meta-llama/Llama-3.2-1B-Instruct` has `gated: manual`, `LICENSE.txt`, and `USE_POLICY.md`). When mirroring into `parth5012/vela-models`, Vela **must** bundle `LICENSE`, `NOTICE`, and `USE_POLICY` in `models/llama-3.2-1b/` and prominently display `"Built with Llama"` in the app UI / docs.
4. **Upstream license hygiene gaps to backfill during mirroring**: Several GGUF quant repos omit a standalone `LICENSE` (or `NOTICE.md`) file even though their YAML tag declares `apache-2.0` or `mit` (`QuantFactory/SmolLM-135M-Instruct-GGUF`, `TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF`, `unsloth/Phi-4-mini-instruct-GGUF`, `unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF`). Mirroring scripts should materialize the exact upstream `LICENSE` (and `NOTICE.md` where present, e.g. `microsoft/Phi-4-mini-instruct`) into each `models/<model-id>/` directory.

---

## 2. Summary Inventory Table

| # | `LOCAL_MODELS` Name | Format | Upstream Repo | Upstream Commit SHA | Exact Size (bytes) | Human Size (GiB / GB) | `gated` | License Tag | Redistribution | Eligibility | >1 GB CI Gate |
| --- | --- | --- | --- | --- | ---: | --- | --- | --- | --- | --- | --- |
| 1 | `Needle-3 (20-layer)` | `cact` | `Cactus-Compute/needle3` | `c95d25b4efa1e9601e785d92438e4ade0dbddbf8` | 35,335,380 | 33.70 MiB / 0.035 GB | `false` | `apache-2.0` | `yes` | **mirror** | No |
| 2 | `SmolLM 135M` | `gguf` | `QuantFactory/SmolLM-135M-Instruct-GGUF` | `d36054e030c66b4be24b0c65513ece348db06ba5` | 105,453,984 | 100.57 MiB / 0.105 GB | `false` | `apache-2.0` | `yes` | **mirror** | No |
| 3 | `Qwen2.5 0.5B` | `gguf` | `Qwen/Qwen2.5-0.5B-Instruct-GGUF` | `9217f5db79a29953eb74d5343926648285ec7e67` | 491,400,032 | 468.64 MiB / 0.491 GB | `false` | `apache-2.0` | `yes` | **mirror** | No |
| 4 | `TinyLlama 1.1B` | `gguf` | `TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF` | `52e7645ba7c309695bec7ac98f4f005b139cf465` | 668,788,096 | 637.81 MiB / 0.669 GB | `false` | `apache-2.0` | `yes` | **mirror** | No |
| 5 | `Qwen2.5 1.5B (GGUF)` | `gguf` | `Qwen/Qwen2.5-1.5B-Instruct-GGUF` | `91cad51170dc346986eccefdc2dd33a9da36ead9` | 1,117,320,736 | 1.041 GiB / 1.117 GB | `false` | `apache-2.0` | `yes` | **mirror** | **Yes** |
| 6 | `Llama 3.2 1B (GGUF)` | `gguf` | `bartowski/Llama-3.2-1B-Instruct-GGUF` | `067b946cf014b7c697f3654f621d577a3e3afd1c` | 807,694,464 | 770.28 MiB / 0.808 GB | `false` | `llama3.2` | `yes` (conditional) | **mirror** | No |
| 7 | `Phi-4 Mini (GGUF)` | `gguf` | `unsloth/Phi-4-mini-instruct-GGUF` | `78eb92a46fc37e6b524df991ed9aca9bc6aa7b80` | 2,491,874,272 | 2.321 GiB / 2.492 GB | `false` | `mit` | `yes` | **mirror** | **Yes** |
| 8 | `DeepSeek-R1 1.5B (GGUF)` | `gguf` | `unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF` | `3cb4d15544a2a5e07439592b9a0965b6445fbd34` | 1,117,321,312 | 1.041 GiB / 1.117 GB | `false` | `apache-2.0` / `mit` | `yes` | **mirror** | **Yes** |
| 9 | `Liquid LFM 1.7B (GGUF)` | `gguf` | `LiquidAI/LFM-1.7B-GGUF` | `unknown` (HTTP 401) | `unknown` | `unknown` (`~1.15 GB` in code) | `unknown` | `unknown` | `unknown` | **exclude** | N/A |
| 10 | `Liquid LFM-D1 (GGUF)` | `gguf` | `LiquidAI/LFM-D1-GGUF` | `unknown` (HTTP 401) | `unknown` | `unknown` (`~2.1 GB` in code) | `unknown` | `unknown` | `unknown` | **exclude** | N/A |

---

## 3. Detailed Per-Model Audit

### 1. `Needle-3 (20-layer)`

- **`LOCAL_MODELS` entry**:
  - `name`: `Needle-3 (20-layer)`
  - `downloadUrl`: `https://huggingface.co/Cactus-Compute/needle3/resolve/main/needle3.cact`
  - `filename`: `needle3.cact`
  - `format`: `cact`
  - `contextSize`: `8192`
- **Upstream provenance**:
  - Repo: `Cactus-Compute/needle3`
  - Commit SHA: `c95d25b4efa1e9601e785d92438e4ade0dbddbf8` (confirmed via API `sha` and `HEAD` `x-repo-commit`)
  - Converter / build provenance: Cactus Compute `engine_version: "3.1.0"`, `quantization.method: "cactus-quants"` (`scheme: "embedding=4,mhc=4,default=2"`, `group_size: 128`, `kv_cache_bits: 8`, `activation_bits: 8`, `deployment.format: "cact"` per `config.json`)
- **Artifact size & integrity**:
  - Exact bytes: `35,335,380` (`33.70 MiB` / `0.035 GB`) — verified via `siblings[].size`, `HEAD` 302 `x-linked-size`, and CDN `HEAD` 200 `content-length`
  - LFS SHA-256: `c9d915eca282ed42d1a09b143b592adb4cc6744ffe2d294adf5cfc5548170c38` (matches `x-linked-etag`)
  - Xet hash (HF CDN ETag): `7113b8ae547d87f8fe2a630dfd054beaa0a23017b6117f051ef0895ab97b9e86`
- **Access & licensing**:
  - `gated`: `false` (`private`: `false`; `HEAD` 302 -> 200)
  - License tag: `license:apache-2.0`
  - Upstream repo legal files: `LICENSE` (Apache-2.0, 11,358 bytes), `README.md` (no `NOTICE` or `USE_POLICY`)
  - Redistribution allowed: **yes**
  - Attribution requirements: Apache-2.0 standard — retain `LICENSE` copyright/license notice, include a `NOTICE` attribution if adding one, and state any modifications if the artifact were modified (verbatim mirror has no modifications).
- **Eligibility**: **`mirror`** — Apache-2.0, ungated, 33.70 MiB, critical on-device automation model.

---

### 2. `SmolLM 135M`

- **`LOCAL_MODELS` entry**:
  - `name`: `SmolLM 135M`
  - `downloadUrl`: `https://huggingface.co/QuantFactory/SmolLM-135M-Instruct-GGUF/resolve/main/SmolLM-135M-Instruct.Q4_K_M.gguf`
  - `filename`: `SmolLM-135M-Instruct.Q4_K_M.gguf`
  - `format`: `gguf`
  - `contextSize`: not set in `LOCAL_MODELS` (`undefined`)
- **Upstream provenance**:
  - Repo: `QuantFactory/SmolLM-135M-Instruct-GGUF` (base model: `HuggingFaceTB/SmolLM-135M-Instruct` per `README.md`)
  - Commit SHA: `d36054e030c66b4be24b0c65513ece348db06ba5` (confirmed via API `sha` and `HEAD` `x-repo-commit`)
  - Converter provenance: `QuantFactory` via `llama.cpp` (exact `llama.cpp` commit not recorded in repo `README.md`)
- **Artifact size & integrity**:
  - Exact bytes: `105,453,984` (`100.57 MiB` / `0.105 GB`)
  - LFS SHA-256: `4e5042ffdf8aa6edb75f2b13177c124a01f411bc7289f9aa14be16b47acac5bb` (matches `x-linked-etag`)
  - Xet hash (HF CDN ETag): `f3cc6146a24b552fa5e836cc0a535bc5661b26703defd79ef3dd0cc8d97d33f4`
- **Access & licensing**:
  - `gated`: `false` (`private`: `false`; `HEAD` 302 -> 200)
  - License tag: `license:apache-2.0` (both quant repo and `HuggingFaceTB/SmolLM-135M-Instruct`)
  - Upstream repo legal files: `README.md` only in `QuantFactory/SmolLM-135M-Instruct-GGUF` (no standalone `LICENSE`, `NOTICE`, or `USE_POLICY`; base repo `HuggingFaceTB/SmolLM-135M-Instruct` also has `license:apache-2.0` tag with no standalone `LICENSE` file).
  - Redistribution allowed: **yes**
  - Attribution requirements: Apache-2.0 standard — bundle canonical `Apache-2.0` `LICENSE` text and preserve upstream provenance (`HuggingFaceTB/SmolLM-135M-Instruct` + `QuantFactory/SmolLM-135M-Instruct-GGUF`).
- **Eligibility**: **`mirror`** — Apache-2.0, ungated, 100.57 MiB.

---

### 3. `Qwen2.5 0.5B`

- **`LOCAL_MODELS` entry**:
  - `name`: `Qwen2.5 0.5B`
  - `downloadUrl`: `https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf`
  - `filename`: `qwen2.5-0.5b-instruct-q4_k_m.gguf`
  - `format`: `gguf`
  - `contextSize`: not set in `LOCAL_MODELS` (`undefined`)
- **Upstream provenance**:
  - Repo: `Qwen/Qwen2.5-0.5B-Instruct-GGUF` (official Qwen quant; base model: `Qwen/Qwen2.5-0.5B-Instruct`)
  - Commit SHA: `9217f5db79a29953eb74d5343926648285ec7e67` (confirmed via API `sha` and `HEAD` `x-repo-commit`)
  - Converter provenance: Official Qwen `llama.cpp` quantization (exact `llama.cpp` commit not pinned in `README.md`)
- **Artifact size & integrity**:
  - Exact bytes: `491,400,032` (`468.64 MiB` / `0.491 GB`)
  - LFS SHA-256: `74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db` (matches `x-linked-etag`)
  - Xet hash (HF CDN ETag): `0663b826e09042345d6e2069d9655cd3ae84812d8f39a5894bed7b24fc0e86cc`
- **Access & licensing**:
  - `gated`: `false` (`private`: `false`; `HEAD` 302 -> 200)
  - License tag: `license:apache-2.0`
  - Upstream repo legal files: `LICENSE` (Apache-2.0, 11,343 bytes), `README.md` (no `NOTICE` or `USE_POLICY`)
  - Redistribution allowed: **yes**
  - Attribution requirements: Apache-2.0 standard — retain upstream `LICENSE` file.
- **Eligibility**: **`mirror`** — Apache-2.0, official first-party Qwen repo, ungated, 468.64 MiB.

---

### 4. `TinyLlama 1.1B`

- **`LOCAL_MODELS` entry**:
  - `name`: `TinyLlama 1.1B`
  - `downloadUrl`: `https://huggingface.co/TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF/resolve/main/tinyllama-1.1b-chat-v1.0.Q4_K_M.gguf`
  - `filename`: `tinyllama-1.1b-chat-v1.0.Q4_K_M.gguf`
  - `format`: `gguf`
  - `contextSize`: not set in `LOCAL_MODELS` (`undefined`)
- **Upstream provenance**:
  - Repo: `TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF` (base model: `TinyLlama/TinyLlama-1.1B-Chat-v1.0`)
  - Commit SHA: `52e7645ba7c309695bec7ac98f4f005b139cf465` (confirmed via API `sha` and `HEAD` `x-repo-commit`)
  - Converter provenance: `TheBloke` via `llama.cpp` (`README.md` references compatibility with `llama.cpp` commit `d0cee0d36d5be95a0d9088b674dbb27354107221` or later)
- **Artifact size & integrity**:
  - Exact bytes: `668,788,096` (`637.81 MiB` / `0.669 GB`)
  - LFS SHA-256: `9fecc3b3cd76bba89d504f29b616eedf7da85b96540e490ca5824d3f7d2776a0` (matches `x-linked-etag`)
  - Xet hash (HF CDN ETag): `015c9bb0376d9c3c9dab434ecb3bd57961dce1921a5b1bf134c6f1b824c25c8d`
- **Access & licensing**:
  - `gated`: `false` (`private`: `false`; `HEAD` 302 -> 200)
  - License tag: `license:apache-2.0` (both quant repo and `TinyLlama/TinyLlama-1.1B-Chat-v1.0`)
  - Upstream repo legal files: `README.md` only (no standalone `LICENSE`, `NOTICE`, or `USE_POLICY` in either quant or base repo)
  - Redistribution allowed: **yes**
  - Attribution requirements: Apache-2.0 standard — bundle canonical `Apache-2.0` `LICENSE` text and preserve upstream provenance (`TinyLlama/TinyLlama-1.1B-Chat-v1.0` + `TheBloke`).
- **Eligibility**: **`mirror`** — Apache-2.0, ungated, 637.81 MiB.

---

### 5. `Qwen2.5 1.5B (GGUF)`

- **`LOCAL_MODELS` entry**:
  - `name`: `Qwen2.5 1.5B (GGUF)`
  - `downloadUrl`: `https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf`
  - `filename`: `qwen2.5-1.5b-instruct-q4_k_m.gguf`
  - `format`: `gguf`
  - `contextSize`: not set in `LOCAL_MODELS` (`undefined`)
- **Upstream provenance**:
  - Repo: `Qwen/Qwen2.5-1.5B-Instruct-GGUF` (official Qwen quant; base model: `Qwen/Qwen2.5-1.5B-Instruct`)
  - Commit SHA: `91cad51170dc346986eccefdc2dd33a9da36ead9` (confirmed via API `sha` and `HEAD` `x-repo-commit`)
  - Converter provenance: Official Qwen `llama.cpp` quantization (exact `llama.cpp` commit not pinned in `README.md`)
- **Artifact size & integrity**:
  - Exact bytes: `1,117,320,736` (`1.041 GiB` / `1.117 GB`) — **exceeds 1 GB; requires manual CI approval per HF-01**
  - LFS SHA-256: `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e` (matches `x-linked-etag`)
  - Xet hash (HF CDN ETag): `6ca5463cf24c16cd56d7ad7461524d813b07b3f29889b2fbdbb8286a7e97a14a`
- **Access & licensing**:
  - `gated`: `false` (`private`: `false`; `HEAD` 302 -> 200)
  - License tag: `license:apache-2.0`
  - Upstream repo legal files: `LICENSE` (Apache-2.0, 11,343 bytes), `README.md` (no `NOTICE` or `USE_POLICY`)
  - Redistribution allowed: **yes**
  - Attribution requirements: Apache-2.0 standard — retain upstream `LICENSE` file.
- **Eligibility**: **`mirror`** (requires manual >1 GB approval in upload CI) — Apache-2.0, official Qwen repo, ungated, 1.041 GiB.

---

### 6. `Llama 3.2 1B (GGUF)`

- **`LOCAL_MODELS` entry**:
  - `name`: `Llama 3.2 1B (GGUF)`
  - `downloadUrl`: `https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf`
  - `filename`: `Llama-3.2-1B-Instruct-Q4_K_M.gguf`
  - `format`: `gguf`
  - `contextSize`: not set in `LOCAL_MODELS` (`undefined`)
- **Upstream provenance**:
  - Repo: `bartowski/Llama-3.2-1B-Instruct-GGUF` (base model: `meta-llama/Llama-3.2-1B-Instruct`)
  - Commit SHA: `067b946cf014b7c697f3654f621d577a3e3afd1c` (confirmed via API `sha` and `HEAD` `x-repo-commit`)
  - Converter provenance: `bartowski` using `llama.cpp` release `b3821` with `Llama-3.2-1B-Instruct.imatrix` (explicitly documented in `README.md`)
- **Artifact size & integrity**:
  - Exact bytes: `807,694,464` (`770.28 MiB` / `0.808 GB`)
  - LFS SHA-256: `6f85a640a97cf2bf5b8e764087b1e83da0fdb51d7c9fab7d0fece9385611df83` (matches `x-linked-etag`)
  - Xet hash (HF CDN ETag): `7314cd624de8068beee86215e529a23665ff09e458977e32f30b8149764e7be1`
- **Access & licensing**:
  - `gated`: `false` on `bartowski/Llama-3.2-1B-Instruct-GGUF` (`private`: `false`; `HEAD` 302 -> 200 without credentials). Base repo `meta-llama/Llama-3.2-1B-Instruct` has `gated: "manual"`.
  - License tag: `license:llama3.2` (Llama 3.2 Community License Agreement)
  - Upstream repo legal files:
    - `bartowski/Llama-3.2-1B-Instruct-GGUF`: `README.md` embeds the full Llama 3.2 Community License Agreement and Llama 3.2 Acceptable Use Policy inside `extra_gated_prompt` YAML metadata; no standalone `LICENSE`, `NOTICE`, or `USE_POLICY` files exist in the GGUF repo.
    - Base repo `meta-llama/Llama-3.2-1B-Instruct`: contains `LICENSE.txt` and `USE_POLICY.md` (API tree verified).
  - Redistribution allowed: **yes** (verified redistributable community license under HF-01 policy, subject to compliance terms)
  - Attribution & compliance requirements (Llama 3.2 Community License Agreement):
    1. **Copy of Agreement (`LICENSE`)**: Provide the full Llama 3.2 Community License Agreement with distributed weights (Section 1.b.i(A)).
    2. **Attribution (`NOTICE`)**: Distribute a `NOTICE` file containing the exact required text (Section 1.b.iii):
       `"Llama 3.2 is licensed under the Llama 3.2 Community License, Copyright © Meta Platforms, Inc. All Rights Reserved."`
    3. **Acceptable Use Policy (`USE_POLICY`)**: Include / incorporate the Llama 3.2 Acceptable Use Policy (`https://www.llama.com/llama3_2/use-policy`, Section 1.b.iv).
    4. **`"Built with Llama"` display**: Prominently display `"Built with Llama"` on a related website, user interface, blogpost, about page, or product documentation (Section 1.b.i(B)).
    5. **Model naming**: Any fine-tuned/derived AI model distributed using Llama Materials must start with `"Llama"` (not triggered by verbatim GGUF mirror, still required if ever derived).
    6. **700M MAU commercial threshold**: Entities with >700M monthly active users require a separate Meta license (Section 2).
- **Eligibility**: **`mirror`** — Permitted by HF-01 licensing policy, ungated upstream GGUF artifact, 770.28 MiB; mirroring pipeline **must** write `LICENSE`, `NOTICE`, and `USE_POLICY` into `models/llama-3.2-1b/` and track `"Built with Llama"` UI attribution.

---

### 7. `Phi-4 Mini (GGUF)`

- **`LOCAL_MODELS` entry**:
  - `name`: `Phi-4 Mini (GGUF)`
  - `downloadUrl`: `https://huggingface.co/unsloth/Phi-4-mini-instruct-GGUF/resolve/main/Phi-4-mini-instruct-Q4_K_M.gguf`
  - `filename`: `Phi-4-mini-instruct-Q4_K_M.gguf`
  - `format`: `gguf`
  - `contextSize`: not set in `LOCAL_MODELS` (`undefined`)
- **Upstream provenance**:
  - Repo: `unsloth/Phi-4-mini-instruct-GGUF` (base model: `microsoft/Phi-4-mini-instruct`)
  - Commit SHA: `78eb92a46fc37e6b524df991ed9aca9bc6aa7b80` (confirmed via API `sha` and `HEAD` `x-repo-commit`)
  - Converter provenance: Unsloth Dynamic Quantization (quantized GGUF with Unsloth chat/tokenizer fixes per `README.md`; exact `llama.cpp` version not pinned in `README.md`)
- **Artifact size & integrity**:
  - Exact bytes: `2,491,874,272` (`2.321 GiB` / `2.492 GB`) — **largest artifact; exceeds 1 GB (requires manual CI approval) and stays below 3 GB cap**
  - LFS SHA-256: `88c00229914083cd112853aab84ed51b87bdf6b9ce42f532d8c85c7c63b1730a` (matches `x-linked-etag`)
  - Xet hash (HF CDN ETag): `a76437bf7f769e2366be97a14d1fdd2163f5a49838764ea6834e427102b3ffa0`
- **Access & licensing**:
  - `gated`: `false` (`private`: `false`; `HEAD` 302 -> 200)
  - License tag: `license:mit` (links to `https://huggingface.co/microsoft/Phi-4-mini-instruct/resolve/main/LICENSE`)
  - Upstream repo legal files:
    - `unsloth/Phi-4-mini-instruct-GGUF`: `README.md` only (no standalone `LICENSE` or `NOTICE` file in the GGUF repo).
    - Base repo `microsoft/Phi-4-mini-instruct`: contains `LICENSE` (MIT, `Copyright (c) Microsoft Corporation`) and `NOTICE.md` (BSD 3-Clause third-party notice for `Dao-AILab/flash-attention`, `Copyright (c) 2022`).
  - Redistribution allowed: **yes**
  - Attribution requirements: MIT + third-party notice — bundle both `LICENSE` (MIT, Microsoft Corporation) and `NOTICE.md` (flash-attention BSD 3-Clause notice) from `microsoft/Phi-4-mini-instruct` in `models/phi-4-mini/`.
- **Eligibility**: **`mirror`** (requires manual >1 GB approval in upload CI) — MIT, ungated, 2.321 GiB (<3 GB cap).

---

### 8. `DeepSeek-R1 1.5B (GGUF)`

- **`LOCAL_MODELS` entry**:
  - `name`: `DeepSeek-R1 1.5B (GGUF)`
  - `downloadUrl`: `https://huggingface.co/unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf`
  - `filename`: `DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf`
  - `format`: `gguf`
  - `contextSize`: not set in `LOCAL_MODELS` (`undefined`)
- **Upstream provenance**:
  - Repo: `unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF` (base model: `deepseek-ai/DeepSeek-R1-Distill-Qwen-1.5B`, distilled from Qwen-2.5 series)
  - Commit SHA: `3cb4d15544a2a5e07439592b9a0965b6445fbd34` (confirmed via API `sha` and `HEAD` `x-repo-commit`)
  - Converter provenance: Unsloth `imatrix` quantization (`imatrix_unsloth.dat` present in repo; exact `llama.cpp` version not pinned in `README.md`)
- **Artifact size & integrity**:
  - Exact bytes: `1,117,321,312` (`1.041 GiB` / `1.117 GB`) — **exceeds 1 GB; requires manual CI approval per HF-01**
  - LFS SHA-256: `f3bdf9cf31dee4b57ae4e455a1cb0d01b5c2c1b50d72d3112141c195506c2840` (matches `x-linked-etag`)
  - Xet hash (HF CDN ETag): `9eaff11deac4067c121226822c2b6e4a26ea5f52369f87fb77a1ae5d71232839`
- **Access & licensing**:
  - `gated`: `false` (`private`: `false`; `HEAD` 302 -> 200)
  - License tag: GGUF repo YAML declares `license:apache-2.0` while its README Section 7 and base repo `deepseek-ai/DeepSeek-R1-Distill-Qwen-1.5B` declare `license:mit` (`Copyright (c) 2023 DeepSeek`; distilled from Apache-2.0 Qwen2.5). Both MIT and Apache-2.0 are OSI-permissive.
  - Upstream repo legal files: `README.md` only in GGUF repo; base repo `deepseek-ai/DeepSeek-R1-Distill-Qwen-1.5B` contains `LICENSE` (MIT).
  - Redistribution allowed: **yes**
  - Attribution requirements: Retain DeepSeek MIT `LICENSE` (`Copyright (c) 2023 DeepSeek`) and document Qwen-2.5 Apache-2.0 upstream lineage in `models/deepseek-r1-1.5b/LICENSE` / `NOTICE`.
- **Eligibility**: **`mirror`** (requires manual >1 GB approval in upload CI) — OSI-permissive (`MIT` / `Apache-2.0`), ungated, 1.041 GiB.

---

### 9. `Liquid LFM 1.7B (GGUF)`

- **`LOCAL_MODELS` entry**:
  - `name`: `Liquid LFM 1.7B (GGUF)`
  - `downloadUrl`: `https://huggingface.co/LiquidAI/LFM-1.7B-GGUF/resolve/main/LFM-1.7B-Q4_K_M.gguf`
  - `filename`: `LFM-1.7B-Q4_K_M.gguf`
  - `format`: `gguf`
  - `contextSize`: `8192`
- **Upstream provenance & HTTP verification**:
  - Repo: `LiquidAI/LFM-1.7B-GGUF`
  - `/api/models/LiquidAI/LFM-1.7B-GGUF`: **HTTP `401`** — `{"error":"Invalid username or password."}`
  - `/api/models/LiquidAI/LFM-1.7B-GGUF/tree/main`: **HTTP `401`**
  - `HEAD https://huggingface.co/LiquidAI/LFM-1.7B-GGUF/resolve/main/LFM-1.7B-Q4_K_M.gguf`: **HTTP `401`** (`content-length: 29`)
  - Commit SHA: `unknown` (inaccessible)
- **Artifact size & integrity**:
  - Exact bytes: `unknown` (hardcoded UI hint in `localLlm.ts` is `'~1.15 GB'`)
  - LFS SHA-256: `unknown`
- **Access & licensing**:
  - `gated`: `unknown` (repo is private, deleted, or renamed — public `LiquidAI` listing shows `LiquidAI/LFM3-1.7B-GGUF`, not `LFM-1.7B-GGUF`)
  - License tag / legal files: `unknown`
  - Redistribution allowed: `unknown` (cannot verify redistribution rights)
  - Attribution requirements: `unknown`
- **Eligibility**: **`exclude`** — Fails HF-01 policy ("Exclude models whose redistribution rights cannot be verified (`401`/proprietary)") and cannot be fetched or mirrored unauthenticated. Also currently broken for end-user downloads in Vela.

---

### 10. `Liquid LFM-D1 (GGUF)`

- **`LOCAL_MODELS` entry**:
  - `name`: `Liquid LFM-D1 (GGUF)`
  - `downloadUrl`: `https://huggingface.co/LiquidAI/LFM-D1-GGUF/resolve/main/LFM-D1-Q4_K_M.gguf`
  - `filename`: `LFM-D1-Q4_K_M.gguf`
  - `format`: `gguf`
  - `contextSize`: `8192`
- **Upstream provenance & HTTP verification**:
  - Repo: `LiquidAI/LFM-D1-GGUF`
  - `/api/models/LiquidAI/LFM-D1-GGUF`: **HTTP `401`** — `{"error":"Invalid username or password."}`
  - `/api/models/LiquidAI/LFM-D1-GGUF/tree/main`: **HTTP `401`**
  - `HEAD https://huggingface.co/LiquidAI/LFM-D1-GGUF/resolve/main/LFM-D1-Q4_K_M.gguf`: **HTTP `401`** (`content-length: 29`)
  - Commit SHA: `unknown` (inaccessible)
- **Artifact size & integrity**:
  - Exact bytes: `unknown` (hardcoded UI hint in `localLlm.ts` is `'~2.1 GB'`)
  - LFS SHA-256: `unknown`
- **Access & licensing**:
  - `gated`: `unknown` (repo is private, deleted, or renamed — public `LiquidAI` listing includes `LiquidAI/d1-2B-GGUF`, `LiquidAI/d1-3B-GGUF`, not `LFM-D1-GGUF`)
  - License tag / legal files: `unknown`
  - Redistribution allowed: `unknown` (cannot verify redistribution rights)
  - Attribution requirements: `unknown`
- **Eligibility**: **`exclude`** — Fails HF-01 policy ("Exclude models whose redistribution rights cannot be verified (`401`/proprietary)") and cannot be fetched or mirrored unauthenticated. Also currently broken for end-user downloads in Vela.

---

## 4. Storage Cap & CI Approval Summary

| Bucket | Models | Combined Exact Bytes | Human Size | HF-01 Threshold Check |
| --- | ---: | ---: | --- | --- |
| Total `mirror` set | 8 | 6,835,188,276 | 6.3658 GiB / 6.8352 GB | **Under 10 GB soft cap** |
| Standard CI upload (≤ 1 GB) | 5 (`Needle-3`, `SmolLM 135M`, `Qwen2.5 0.5B`, `TinyLlama 1.1B`, `Llama 3.2 1B`) | 2,108,671,956 | 1.9639 GiB / 2.1087 GB | Auto-eligible |
| Manual CI approval (> 1 GB, ≤ 3 GB) | 3 (`Qwen2.5 1.5B`, `DeepSeek-R1 1.5B`, `Phi-4 Mini`) | 4,726,516,320 | 4.4019 GiB / 4.7265 GB | Requires manual approval |
| Excluded (`401` inaccessible) | 2 (`Liquid LFM 1.7B`, `Liquid LFM-D1`) | — | — | Excluded |

---

## 5. Actionable Recommendations for Next Tickets

1. **Mirroring manifest & legal sidecars**: When populating `parth5012/vela-models`, place each mirrored artifact under `models/<model-id>/<filename>` with `LICENSE` (and `NOTICE` / `USE_POLICY` where applicable), plus root `manifest.json` pinning upstream repo URL, upstream commit SHA, LFS SHA-256, and exact byte size.
2. **Llama 3.2 attribution**: Ensure `models/llama-3.2-1b/` contains `LICENSE`, `NOTICE`, and `USE_POLICY` copied from `meta-llama/Llama-3.2-1B-Instruct` / `bartowski/Llama-3.2-1B-Instruct-GGUF` `extra_gated_prompt`, and verify Vela's model picker / Settings / About UI displays `"Built with Llama"`.
3. **Follow-up on broken `LiquidAI` entries**: In the client wiring ticket, remove or replace `Liquid LFM 1.7B (GGUF)` and `Liquid LFM-D1 (GGUF)` in `client/utils/localLlm.ts` (if Liquid models are still desired later, re-evaluate public repos such as `LiquidAI/LFM3-1.7B-GGUF` or `LiquidAI/d1-2B-GGUF` in a separate license audit, since LiquidAI models often carry custom LFM licenses).

---

## Appendix: Out of Scope / Deferred (Map #646)

Per HF-01 (#647), `SD_MODELS` and `MiniCPM5-2B` are **out of scope** for Map #646. Spot-check status observed during this audit for completeness:

- **`MiniCPM5-2B (LiteRT)`** ([`client/utils/modelGate.ts`](../../client/utils/modelGate.ts#L205-L218)):
  - URL: `https://huggingface.co/litert-community/MiniCPM5-2B/resolve/main/MiniCPM5-2B_int4.litertlm`
  - HF API status: `200`, `gated: false`, `license:apache-2.0`, `1,553,670,064` bytes (`1.45 GiB` / `1.55 GB`), LFS SHA-256 `05b78bb57dd5ded8a76907cc953cbc57d6261ee9fa66fbfca21ae677a897da45`. Deferred (out of scope for Map #646).
- **`SD_MODELS`** ([`client/utils/stableDiffusion.ts`](../../client/utils/stableDiffusion.ts#L72-L103)):
  - `SD 1.5 LCM Q4_0` (`leejet/stable-diffusion.cpp-gguf/sd1.5-lcm-q4_0.gguf`): API returned **HTTP `401`** (`{"error":"Invalid username or password."}`).
  - `SD 1.5 Quantized ONNX` (`ShiftHackZ/Local-Diffusion-Models-SDAI-ONXX/sd1.5-int8-onnx.zip`): API returned **HTTP `401`** (`{"error":"Invalid username or password."}`).
  - `SD 1.5 Q8_0` (`leejet/stable-diffusion.cpp-gguf/sd1.5-q8_0.gguf`): API returned **HTTP `401`** (`{"error":"Invalid username or password."}`).
  - All three `SD_MODELS` remain out of scope for Map #646 and are currently broken (`401`) upstream.
