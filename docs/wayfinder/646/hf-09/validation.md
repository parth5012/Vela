# HF-09 End-to-End Validation Report (Map #646)

> **Ticket**: [HF-09 (#655)](https://github.com/parth5012/Vela/issues/655)  
> **Repository**: [`parth5012/vela-models`](https://huggingface.co/parth5012/vela-models) (Tag `v1.0.0`)  
> **Smoke Script**: [`scripts/validate_hf_hosting.py`](../../../../scripts/validate_hf_hosting.py)

## 1. What Was Tested & Verified

| Check | Command / Target | Observed Result |
|---|---|---|
| **HF Repo Visibility & Gating** | `GET https://huggingface.co/api/models/parth5012/vela-models` | `private: false`, `gated: false`, `disabled: false` |
| **Anonymous Manifest Fetch & Schema** | `GET https://huggingface.co/parth5012/vela-models/resolve/v1.0.0/manifest.json` | Validated schema v1, tag `v1.0.0`, pinned commit revision `c70fae661104bab151c0597919a3466cda01ceb8`, 0 `/resolve/main/` artifact URLs |
| **Live Download + SHA-256 (`needle3.cact`)** | Anonymous download via `manifest.json` `downloadUrl` | `35,335,380` bytes, magic `0x84 0x2A 0xE1 0x05`, SHA-256 `c9d915eca282ed42d1a09b143b592adb4cc6744ffe2d294adf5cfc5548170c38` (exact match) |
| **Live Download + SHA-256 (`SmolLM-135M`)** | Anonymous download via `manifest.json` `downloadUrl` | `105,453,984` bytes, magic `GGUF`, SHA-256 `4e5042ffdf8aa6edb75f2b13177c124a01f411bc7289f9aa14be16b47acac5bb` (exact match) |
| **Size Budget Compliance** | `scripts/validate_hf_hosting.py` | Live hosted: `140,789,364` bytes (`~140.8 MB`); Full 8-model catalog: `6,835,188,276` bytes (`6.37 GiB` <= `10 GiB` soft cap); Largest single artifact: `2,491,874,272` bytes (`2.32 GiB` <= `3 GiB` cap) |
| **Gated / Inaccessible Repo Exclusion** | `LiquidAI/LFM-1.7B-GGUF`, `LiquidAI/LFM-D1-GGUF` | Both returned HTTP `401` and are excluded from `manifest.json` and `scripts/hf_models_catalog.json` |
| **Live Backend Round-Trip** | `ModelManifestService` -> `TestClient` (`/api/models/manifest`, `/api/config/on-device-model`) | Unauthenticated returns `403`; authenticated returns `200`, `Cache-Control: max-age=300`, `ETag: "v1.0.0"`, `minRamGb >= 6.0`, `minStorageGb >= 3.0` |
| **Playwright E2E UI Smoke** | `npx playwright test e2e/ui/specs/{local-ai,setup,settings}.spec.ts` | **11/11 passed** (`1.9m`) against live FastAPI + Expo web |
| **Pipeline Unit & Dry-Run Suite** | `python3 -m unittest discover -s scripts/tests -p "test_*.py" -v` | **11/11 passed** |
| **Client Typecheck, Lint, Arch & Jest** | `tsc --noEmit`, `arch:check`, `eslint`, `jest --coverage --maxWorkers=2` | `tsc` clean, 0 arch violations (319 modules), 0 eslint errors, **170/170 Jest suites passed** (1,941 passed, 1 pre-existing skipped) |
| **Backend CI Stack** | `python3 vela_ci.py ci --stack backend --ruff-base wf/646-654-hosting-docs` (diff vs parent stacked leg) | Green (`pytest` + `scripts-tests` + `ruff` + `bugs`) |

## 2. What Was NOT Tested (Explicit Gaps & Environment Limits)

- **Physical / Emulated Android APK Download & Native JNI Load**: Not executed in this session because the linked Android device host (`DESKTOP-IJO3ROS`, T3 environment `0f8b5665-9725-4688-948d-a35d93fddeb9`) was `unreachable`, no local Android devices were connected (`device_list` empty), and spinning up an emulator on the Debian worker host is prohibited by repo policy. Native `FileSystem.createDownloadResumable` + `expo-file-system` `FileHandle.readBytes` SHA-256 verification on Android hardware should be smoke-tested when building the next APK on `DESKTOP-IJO3ROS`.
- **Bulk Upload of Remaining 6 Catalog Models**: Only `needle3-20layer-cact` and `smollm-135m-instruct-q4km` were published to `parth5012/vela-models` `v1.0.0` (per HF-04 initial rollout scope). The remaining 6 verified catalog entries (`Qwen2.5 0.5B`, `TinyLlama 1.1B`, `Llama 3.2 1B`, `Qwen2.5 1.5B`, `DeepSeek-R1 1.5B`, `Phi-4 Mini`) still fall back cleanly to their upstream URLs until published via `scripts/hf-upload-model.sh` or `.github/workflows/hf-model-publish.yml`.
- **Bugs Filed**: None — no open defects discovered in the verified scope.
