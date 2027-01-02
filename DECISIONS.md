# Architectural & Product Decisions

This file tracks architectural and product tradeoff decisions with context, decision, and consequences.

## Index of Decisions

1. [2026-10-22: On-Device AI — Target Device Tier & 6 GB RAM Floor](#2026-10-22-on-device-ai--target-device-tier--6-gb-ram-floor)
2. [2026-10-22: On-Device AI — Model Download Source, Network Policy & Storage Gate](#2026-10-22-on-device-ai--model-download-source-network-policy--storage-gate)
3. [2026-10-22: On-Device AI — Low-RAM Runtime Degradation & Cloud Fallback](#2026-10-22-on-device-ai--low-ram-runtime-degradation--cloud-fallback)
4. [2026-10-22: On-Device AI — Cloud Fallback Policy & Privacy Disclosure](#2026-10-22-on-device-ai--cloud-fallback-policy--privacy-disclosure)
5. [2026-10-22: On-Device AI — Tool-Calling Scope & Security Consent Gates for v0](#2026-10-22-on-device-ai--tool-calling-scope--security-consent-gates-for-v0)
6. [2026-10-22: On-Device AI — Voice Stack Direction for v1 (Bridge Pipeline)](#2026-10-22-on-device-ai--voice-stack-direction-for-v1-bridge-pipeline)
7. [2026-10-22: On-Device AI — Voice Lane Architecture & Latency SLA (WF-03)](#2026-10-22-on-device-ai--voice-lane-architecture--latency-sla-wf-03)
8. [2026-11-19: Device-Free Playwright E2E Harness Architecture & Coverage Contract (Map #669)](#2026-11-19-device-free-playwright-e2e-harness-architecture--coverage-contract-map-669)
9. [2026-12-04: Self-Hosted HuggingFace Model Repository Architecture & Policy (Map #646, HF-01 #647)](#2026-12-04-self-hosted-huggingface-model-repository-architecture--policy-map-646-hf-01-647)
10. [2026-12-15: Self-Service Render Deploy & `/admin` Control Plane (Map #713)](#2026-12-15-self-service-render-deploy--admin-control-plane-map-713)

---

### 2026-10-22: On-Device AI — Target Device Tier & 6 GB RAM Floor

- **Status**: Accepted
- **Context**: On-device MiniCPM5-2B inference requires sufficient RAM for Android OS (~2.5-3 GB), quantized model weights (~1.2-1.5 GB), and KV cache + runtime overhead (~0.5-1 GB).
- **Decision**: Minimum 6 GB RAM floor for local on-device execution. Devices with < 6 GB RAM are classified as `UNSUPPORTED` for local inference and automatically route to cloud gateway.
- **Consequences**: Protects against Android Low Memory Killer (LMK) process termination while covering mainstream mid-range devices (Pixel 6a+, Galaxy A54+, Nothing Phone).

### 2026-10-22: On-Device AI — Model Download Source, Network Policy & Storage Gate

- **Status**: Accepted
- **Context**: The quantized MiniCPM5-2B model artifact is ~1.2-1.5 GB in size.
- **Decision**: Model download URLs are retrieved dynamically from remote config/backend (never hardcoded in client). Downloads default to Wi-Fi only (with explicit user opt-in toggle for cellular). Pre-flight check requires >= 3 GB free storage before initiating download, and artifact SHA-256 checksum is verified before mounting.
- **Consequences**: Avoids accidental user data overages, prevents storage exhaustion crashes, and guarantees file integrity.

### 2026-10-22: On-Device AI — Low-RAM Runtime Degradation & Cloud Fallback

- **Status**: Accepted
- **Context**: Even on 6 GB+ devices, system memory pressure can fluctuate during active multitasking.
- **Decision**: Two-tier graceful degradation strategy:
  1. Under moderate memory warnings, prune KV cache context window from 4096 to 1024 tokens.
  2. If `TRIM_MEMORY_RUNNING_CRITICAL` is received from the OS, halt local inference and fallback to cloud execution with a user notification.
- **Consequences**: Keeps the application responsive without triggering OS process kills.

### 2026-10-22: On-Device AI — Cloud Fallback Policy & Privacy Disclosure

- **Status**: Accepted
- **Context**: When on-device execution cannot proceed (model not downloaded, low RAM, or unsupported hardware), requests may route to remote servers.
- **Decision**: Opt-in cloud fallback with prominent visual indication (a distinct "Cloud Fallback" badge/pill on message turns). Privacy copy explicitly guarantees encrypted transport, zero logging, and no training on user prompts.
- **Consequences**: High transparency for privacy-conscious users with graceful service continuity.

### 2026-10-22: On-Device AI — Tool-Calling Scope & Security Consent Gates for v0

- **Status**: Accepted
- **Context**: On-device AI needs tool capabilities to act as an assistant without introducing prompt injection or unintended device modification risks.
- **Decision**:
  - Scope for v0: Alarms, Calendar, Messages, Clipboard.
  - Read actions: Gated by standard Android runtime OS permissions.
  - Write/Mutating actions (set alarm, schedule event, draft/send message): Require an explicit user confirmation dialog (deny-by-default).
  - Hard cap of maximum 3 tool executions per turn.
- **Consequences**: Prevents unprompted modifications to user device data while enabling safe practical utility.

### 2026-10-22: On-Device AI — Voice Stack Direction for v1 (Bridge Pipeline)

- **Status**: Accepted
- **Context**: Adding voice interaction to Vela on mobile.
- **Decision**: Commit to the Bridge Pipeline for v1: Android SpeechRecognizer / local STT -> local MiniCPM5-2B -> Android TextToSpeech / system TTS. Target latency < 2s total turn time on mid-range phones. Defer tokenizer-free TTS (VoxCPM2) and omni full-duplex models (MiniCPM-o 4.5) to v2 flagship tiers.
- **Consequences**: Achieves reliable, low-latency, battery-conscious voice experience immediately without requiring flagship NPU hardware.

### 2026-10-22: On-Device AI — Voice Lane Architecture & Latency SLA (WF-03)

- **Status**: Accepted
- **Context**: Rigorous evaluation of the three voice lanes (Bridge, Polish/VoxCPM2, Omni/MiniCPM-o 4.5) from WF-08 against the 6 GB RAM floor constraint and latency SLA.
- **Decision**:
  1. **v1 Architecture**: Commit to **Lane 1 (Bridge Pipeline)** completely on-device.
     - STT: Android `SpeechRecognizer` (online/offline system default) or offline `vela-whisper` tiny/base JNI.
     - LLM: On-device MiniCPM5-2B (`.litertlm` INT4 via LiteRT-LM).
     - TTS: Android system `TextToSpeech` or local embedded Piper.
  2. **Latency Budget SLA**:
     - STT Latency: <= 250 ms.
     - LLM TTFT (Time-to-First-Token) & First Chunk: <= 350 ms (first clause chunk at ~8 tokens).
     - TTS Synthesis Start: <= 200 ms.
     - Total Turn Latency: <= 1200 ms (strict target well within the 2000 ms budget).
     - Active RAM: <= 2.1 GB (fits comfortably on 6 GB RAM floor with >1 GB OS/system headroom).
  3. **Flagship / v2 Direction**:
     - Roadmap **Lane 3 (MiniCPM-o 4.5)** via OpenBMB Cloud API (WebSocket 16 kHz PCM streaming) or local on-device inference on flagship devices with >= 16 GB unified RAM.
  4. **Cloud Privacy Disclosure Copy**:
     - Any remote audio processing requires explicit opt-in with user consent copy:
       `"Voice audio will be securely streamed to OpenBMB Cloud API solely for real-time transcription and generation. Audio is processed transiently in memory, never logged, and never used for model training."`
  5. **Child Tickets Groomed for Phase 3**:
     - WF-V01: Local STT integration (`vela-whisper` JNI & Android SpeechRecognizer).
     - WF-V02: Streaming token-to-sentence chunking with barge-in cancellation (`ai-voice-agent` port).
     - WF-V03: System TTS integration & Voice UI waveform visualizer (`vela-voice-ui`).
     - WF-V04: Opt-in MiniCPM-o 4.5 Cloud API WebSocket client with privacy banner.
- **Consequences**: Guarantees snappy, battery-efficient on-device voice turns without risking LMK process kills on 6 GB devices while establishing a clear upgrade path for flagship conversational omni-modality.

### 2026-11-19: Device-Free Playwright E2E Harness Architecture & Coverage Contract (Map #669)

- **Status**: Accepted
- **Context**: Comprehensive E2E test coverage was previously gated on an Android physical device or emulator with ADB, creating friction and preventing automated PR test runs. Map #669 establishes an automated, device-free Playwright harness covering all 20 client features.
- **Decision**:
  1. Scope is locked to the 20 features defined in `docs/e2e-verification-spec.md` §2 and `client/e2e/inventory.md`.
  2. The ADB harness remains completely independent and untouched as the real proof for native Android install and execution.
  3. Playwright covers all 20 features device-free via web-visible state; the 4 native-boundary features assert web/mock state with explicit caveats in `COVERAGE.md`.
  4. Real in-browser SQLite engine (`sql.js` WASM + `drizzle-orm/sql-js`) gated strictly by `EXPO_PUBLIC_E2E === '1'`, seeded via `__VELA_E2E__.seedTasks()`.
  5. Typed hybrid seam: per-domain `__VELA_E2E__` methods + `POST /_e2e/fixture {name}` for server-side state.
  6. Visual regression testing is established as a separate advisory job with committed `toHaveScreenshot()` baselines at 360×640 (normal + reduced motion); never a blocking merge check.
  7. `python vela_ci.py e2e` runs independently and is not folded into the default `python vela_ci.py ci` gate.
  8. Dedicated `e2e` CI job runs on every PR without label gating.
  9. Global `beforeEach(resetWorld)` guarantees test isolation by reseeding backend state, clearing Zustand stores, and wiping the SQLite shim DB.
  10. `FakeProvider` script grammar adds `error` and `delay` turn kinds for deterministic error/timing assertions.
  11. Feature specs live one-per-feature in `client/e2e/ui/specs/` backed by a shared helper module.
  12. `COVERAGE.md` maps every feature to its spec; `npm run e2e:coverage` validates 100% manifest compliance.
  13. Maintenance rule added to `AGENTS.md`: every feature implementation must update `COVERAGE.md` and visual baselines.
- **Consequences**: Enables fast, reliable, device-free CI verification on every pull request while maintaining full integrity of physical device guarantees.

### 2026-12-04: Self-Hosted HuggingFace Model Repository Architecture & Policy (Map #646, HF-01 #647)

- **Status**: Accepted
- **Context**: Vela's Android client currently downloads `LOCAL_MODELS` from 7 unowned third-party HuggingFace repositories (`Cactus-Compute`, `QuantFactory`, `Qwen`, `TheBloke`, `bartowski`, `unsloth`, `LiquidAI`). Upstream `resolve/main` pointers can move, break, or disappear (as already seen with Needle engine archives in `engine.lock.json`, and `LiquidAI/LFM-1.7B-GGUF` / `LiquidAI/LFM-D1-GGUF` returning HTTP 401), and SHA-256 verification is not enforced in the download path.
- **Decision**:
  1. **Ownership & Repository Structure**: Host a single consolidated repository under `parth5012/vela-models` with per-model subfolders (`models/<model-id>/...`) and a root `manifest.json` (can transfer to a dedicated org later if needed).
  2. **Visibility & Gating**: Public and ungated (`gated: false`) so Android clients execute resumable CDN downloads with zero HF account or API token friction.
  3. **Mirroring vs Re-Quantization**: Mirror verified upstream pre-quantized artifacts (`.gguf` `Q4_K_M`, `.cact`) verbatim rather than maintaining a CI quantization farm, recording exact upstream repo URL, commit SHA, and converter provenance in each model card and `manifest.json`.
  4. **Licensing & Attribution Policy**: Allow permissive OSI licenses (`Apache-2.0`, `MIT`) and verified redistributable community licenses (`Llama 3.2 Community License` with required `LICENSE`, `NOTICE`/`USE_POLICY`, and `"Built with Llama"` attribution). Exclude any model whose redistribution rights cannot be verified (`401`/proprietary).
  5. **Initial Model Set & Size Budget**: Target all 8 currently accessible `LOCAL_MODELS` (~6.7 GB total) under a **10 GB soft repo cap** and **3 GB max per-artifact cap**, with manual approval required in CI for artifacts `> 1 GB`. Start rollout with `needle3.cact` / `SmolLM 135M`, keeping legacy upstream fallback for any unmigrated entry. `SD_MODELS` and `MiniCPM5-2B` remain out of scope for Map #646.
  6. **Versioning & Retention**: Use semver Git tags (`vX.Y.Z`) on `main` and immutable revision-pinned download URLs (`/resolve/<tag-or-sha>/...`) in `manifest.json` (never moving `resolve/main` URLs in production manifests). Keep prior tagged releases reachable and mark retired models `deprecated: true` for at least 90 days (one release cycle) before pruning from `main`.
  7. **Checksum & Integrity Policy**: Mandatory fail-closed SHA-256 + byte-size verification in `manifest.json`, `SHA256SUMS`, and the client download path (auto-purge corrupt files and clear download markers on mismatch). Trust `manifest.json` via HTTPS + Vela backend caching + immutable HF Git tags without separate GPG/cosign manifest signing for v1.
- **Consequences**: Eliminates third-party URL fragility and silent checksum drift while keeping client onboarding zero-auth and CI upload tooling lightweight. Requires an HF write token (`HF_TOKEN`) when publishing artifacts in HF-04 and wiring fail-closed SHA-256 verification into `useModelDownload` / `modelGate` in HF-07.

### 2026-12-15: Self-Service Render Deploy & `/admin` Control Plane (Map #713)

- **Status**: Accepted
- **Context**: Requiring users to copy 20+ environment variables into the Render Blueprint setup screen creates high onboarding friction, while operating a Vela-hosted control plane would force Vela to hold user infrastructure credentials. Users need one-click Render deployment with full post-deploy environment management directly from their own backend.
- **Decision**:
  1. **BYO Render Account & Database**: Users deploy into their own Render account via `render.yaml` and supply their own PostgreSQL `DATABASE_URL` (no database provisioning by Vela, no central Vela-operated control plane, no Vercel deployment).
  2. **Minimal `render.yaml` Blueprint**: Reduce `sync: false` prompts to `DATABASE_URL` and `RENDER_API_KEY`, and set `VELA_API_KEY` to `generateValue: true` so first-boot encryption works immediately without asking the user to generate a key.
  3. **Fernet Custody & Pre-Deploy Rotation Backup**: On first boot (`backend/admin/bootstrap.py`), encrypt `RENDER_API_KEY` using a Fernet key derived from `VELA_API_KEY` (`sha256` -> urlsafe base64 in `backend/admin/crypto.py`), store ciphertext in `system_settings` (`render_api_key_encrypted`), delete the plaintext `RENDER_API_KEY` from Render, and trigger one bootstrap redeploy. During `VELA_API_KEY` rotation via `PUT /admin/api/settings`, store the previous ciphertext under `render_api_key_pending_rotation` so pre-restart `apply` / `deploy-status` requests and rollbacks remain decryptable until Render swaps to the new key.
  4. **`env_manifest.json` Single Source of Truth**: Maintain `backend/admin/env_manifest.json` (21 variables) as the canonical catalog (`key`, `label`, `help`, `category`, `required`, `secret`, `validation`, `default`), enforced against `backend/.env.example` by `backend/tests/test_env_manifest.py`.
  5. **Standalone `/admin` HTML + `VELA_API_KEY` Reuse**: Serve a zero-build standalone HTML/vanilla-JS page (`backend/admin/static/admin.html`) at public `GET /admin` with no embedded secrets, and reuse `VELA_API_KEY` (`verify_api_key` bearer auth, kept in browser `sessionStorage`) for all `/admin/api/*` endpoints.
  6. **Save-then-Apply Workflow**: `PUT /admin/api/settings` validates against the manifest, writes values via Render API, and records pending keys (`admin_pending_keys`), while explicit `POST /admin/api/apply` triggers a single zero-downtime Render deploy (`GET /admin/api/deploy-status` polls progress).
  7. **Non-Render 503 Gate**: `require_render_env` rejects `/admin/api/*` requests with HTTP `503` whenever `RENDER != "true"`, preserving local `.env` development unchanged.
- **Consequences**: Users keep full custody of their Render service and Postgres data with a two-field initial deploy and zero client changes. `VELA_API_KEY` reuse means a compromised Android client key also grants `/admin` access (accepted tradeoff for single-tenant simplicity); full operational telemetry (logs, metrics, rollback) remains parked for a future map.


### 2026-12-20: Plugin catalog trust by sha256 pinning, not signatures (Map #723, PLG-08-03 #726)

- **Status**: Accepted
- **Context**: The plugin catalog can be fetched from a remote URL instead of the bundled snapshot, so the backend must decide when remote bytes are trustworthy. The repo already pins artifacts by digest (`corpus/SHA256SUMS`, HuggingFace model manifest `sha256` fields), but has no signing key infrastructure.
- **Decision**:
  1. **Remote fetch is opt-in and doubly gated**: only when `VELA_PLUGIN_CATALOG_URL` starts with `https://` AND `VELA_PLUGIN_CATALOG_SHA256` is a 64-hex digest. The fetched bytes are hashed and compared with `hmac.compare_digest`; any mismatch, network error, invalid JSON, or invalid manifest falls back to the last-known-good in-memory catalog, else the bundled snapshot (logged warning, never a request failure).
  2. **Bundled snapshot is L0**: `backend/plugins/bundled_catalog.json` is validated on first use and is the offline fallback; an invalid bundle is a developer error and raises.
  3. **TTL cache is L1**: in-memory catalog with `VELA_PLUGIN_CATALOG_TTL_SECONDS` (default 300, clamped 30..86400) and a single-flight `threading.Lock`, mirroring `utils/model_manifest.py`. No L2 persistence.
- **Deferred**:
  - Real signature verification (minisign/ed25519) until the cron-system project publishes a signing key; sha256 pinning matches the existing repo trust pattern meanwhile.
  - `system_settings` L2 last-known-good cache: the bundled snapshot is already durable, and an L2 write on a GET would add side effects and test DB noise.
  - DB-backed catalog URL configuration (env-only for now).
- **Consequences**: A compromised remote host cannot inject starters unless it also collides the pinned digest; operators rotate catalogs by updating the pin. Without a signature, trust is still anchored in the deployment's env configuration rather than in a key the catalog publisher controls.

### 2026-12-29: Shizuku Privileged Ops Plugin capability gate (Map #747, PLG-04)

- **Status**: Accepted
- **Context**: `client/utils/shizuku.ts:SHIZUKU_TOOLS` defines the eight allowlisted privileged operations, mirrored by `needsShizuku: true` in `client/utils/toolRegistry.ts` and safety tiers in `client/utils/safetyManager.ts`.
- **Decision**:
  1. **Manifest-level parity**: `backend/plugins/bundled_shizuku.json` (`vela-shizuku`) declares the exact eight tools with `capabilities: {"needsShizuku": true}`. `validate_plugin_manifest()` enforces exact 8-entry parity, `needsShizuku: true` on every Shizuku tool, and `device_agent`-only binding.
  2. **Fail-closed server gate**: `PluginCatalogService.install_plugin()` rejects `vela-shizuku` with `PluginCapabilityError` (HTTP `403`) unless `has_shizuku=true`. `GET /api/tools/manifest`, `POST /api/tools/invoke`, `graph.resolve_agent_tools()`, and `ToolNode` hooks omit/block Shizuku tools with `CAPABILITY_REQUIRED` when `has_shizuku` is absent or false. Existing `pending_tasks` transport is unchanged.
  3. **Client install gate**: `client/app/settings/plugins.tsx` checks live `DeviceAgentNative.getShizukuStatus()`, displays `ShizukuStatusBadge` and `needsShizuku` tool badges, disables install when not ready with a link to `/settings/shizuku`, and forwards `has_shizuku: true` on install when ready.
- **Consequences**: No privileged Shizuku tool can be installed or invoked without explicit Shizuku readiness, while existing per-action consent dialogs and the 3-executions-per-turn cap remain untouched. `has_shizuku` is intentionally client-reported (the server cannot probe Android Binder directly); server checks gate catalog/manifest/invoke UX behind `verify_api_key`, while the real privilege boundary remains the on-device executor's live native Shizuku check plus consent dialogs. Plugin install state (`InstalledPlugin`) is not a runtime invoke precondition.

## 2027-01-02 — Persona Tool Configurator Overlay & Ceiling Semantics (PLG-09 / #777)
- **Decision**: Persist per-user, per-persona tool selections in `user_persona_tools` (`(user_id, persona_id)` composite PK) and enforce `allowed_tools[]` as a hard ceiling with `default_tools[]` as the starting selection.
- **Upgrade semantics**: Revalidate overlays inside `PluginCatalogService.install_plugin()` on upgrade; tools dropped from `allowed_tools` are removed from `selected_tools` and recorded in `disabled_tools` rather than silently kept or dropped without trace.
- **Client merge semantics**: `GET /chat/personas` emits `allowed_tools` and `default_tools` without `selected_tools` so `mergeRemoteAgents()` preserves local user selections when remote payloads carry metadata only, while still revalidating and disabling removed tools if `allowed_tools` narrows.
- **Runtime enforcement**: Enforce overlays both in `resolve_agent_tools()` (LLM binding) and in `get_tool_node()`'s `_check_gated_tool_call()` (blocking deselected tools with `AGENT_NOT_AUTHORIZED` even when invoked directly).
- **Alternatives rejected**: Letting users bind undeclared tools (breaks plugin least-privilege guarantee), storing overlays inside `installed_plugins.manifest_json` (clobbered on upgrade), or overwriting local `selected_tools` on every `/chat/personas` sync.
