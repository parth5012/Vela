## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).

## Physical device policy

The ADB-connected Android device is the user's personal phone. Ask for approval
and wait for an explicit yes before installing any package other than the app
itself (notably instrumentation / `androidTest` APKs), uninstalling anything, or
deleting device files. Read-only inspection (`logcat`, `pm list`, `run-as ls`)
needs no approval. Full details in `client/AGENTS.md`.

## CI gate

`python vela_ci.py ci` (repo root) is the single definition of green — the same command locally, in GitHub Actions and in agent loops. Run it before reporting any task done. `--stack backend|client|corpus|e2e` narrows it; `--with-e2e` adds the Playwright UI suite; `python vela_ci.py corpus|e2e|bugs` runs one part. The ruff step only gates the lines your change touched.

- A bugfix PR ships a test that fails on the old code and passes after. Record it in `BUGS.toml` — `status = "fixed"` requires `failing_test`.
- Corpus pass floors only rise, and only through `backend/corpus/floors.py`. Never lower a floor or edit a fixture expectation to get green.

## Agent skills

### Issue tracker

Issues and PRDs live as GitHub issues, driven via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage role labels are used as-is: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` plus `docs/adr/` at the repo root. See `docs/agents/domain.md`.

- Edge cases and gotchas: consult [LEARNINGS.md](LEARNINGS.md) before implementing migrations, async lifecycle guards, streaming stores, or native bridges.
- Historical bug catalog: consult and update [BUGS.toml](BUGS.toml) for fixed regressions and required failing tests.
- Reviewer judgement calls: consult [CODING_STANDARDS.md](CODING_STANDARDS.md) during code review for non-mechanical architectural standards.
- UI taste linter: run `npm run design:lint` in `client/` when adding or modifying UI components, screens, tokens, themes, or animations.

### Driving the app in a browser

The client is agent-driveable on Expo web against a scripted LLM: `python vela_ci.py e2e`, or Playwright against the `/_e2e/*` control channel plus `window.__VELA_E2E__`. Use it before claiming a client change works. See `docs/agents/ui-e2e.md`.

- After any feature implementation, update `client/e2e/ui/COVERAGE.md` and the visual baselines (`npm run e2e:visual:update` in `client/`). Note: canonical baselines are generated in the Linux CI container at 360×640; local non-Linux runs are advisory.

## Software Factory & Architecture Enforcement

1. **Context-First Architecture & Operating Kit**:
   - **Read `docs/ARCHITECTURE_CONTRACT.md` before writing code** — every feature and bugfix must respect certified module boundaries and forbidden dependency directions.
   - Follow `docs/FACTORY_PIPELINE.md` for the 8-stage factory workflow (`research → story → blueprint → [human gate] → AFK build → validate → PR → human merge`).
   - Consult `docs/BLUEPRINT_GATE_CHECKLIST.md` for the ≤5-minute human gate review criteria.
   - Refer to `docs/VALIDATOR_CHECKLIST.md` for the per-PR architectural and performance compliance checklist.
   - Record task outcomes in `FACTORY_LEDGER.md` upon completion of each factory-routed task.
2. **Locked Rules**:
   - **Never edit `perf-baseline.json` directly** — baseline updates occur strictly via human-approved ratchet-forward (`perf-ratchet-forward` label). Agents never write the baseline file.
   - **Never auto-merge** — every PR requires human merge approval.
   - **Contract violations are merge blockers** — PRs that fail `npm run arch:check` or introduce forbidden imports must not land.


## Agent E2E Verification — test like Parth (real servers, real flows)

Do not stop at unit tests or "it compiles". Spin up the actual stack and exercise it.

### Web / full stack (local)
1. Start backend (real server): `cd backend && uv run uvicorn main:app --reload --host 127.0.0.1 --port 8000` (or the project's normal backend entrypoint; confirm port/health).
2. Start Expo web client: `cd client && EXPO_PUBLIC_E2E=1 npx expo start --web --port 19006` (or `npm run web`).
3. Connect client to backend (env/base URL as project expects) and manually test the changed flow end-to-end in browser/Playwright: chat, voice, settings, auth/session, streaming — whatever the feature touches. Verify UI result AND backend/API/DB side effect.
4. Quick deterministic harness when useful: `python vela_ci.py e2e` (scripted LLM, Playwright). But for real confidence, also run the real servers and click through the flow.

### Android / mobile verification (MANDATORY routing)
When the feature touches Android/native/mobile:
- **NEVER spawn/start an Android emulator, ADB server, or install emulator tooling on a Debian/low-RAM worker box.** Not capable.
- **Only Android device host = Parth's laptop `DESKTOP-IJO3ROS` (T3 environment `0f8b5665-9725-4688-948d-a35d93fddeb9`).**
- If laptop T3 link is expired/unreachable, ask Parth to re-enable/re-link it (manual unblock). No local fallback.
- Run on laptop via T3: `t3_environment_links` -> `delegate_task` with `target.environmentId="0f8b5665-9725-4688-948d-a35d93fddeb9"`. On laptop session use `device_open` (hostId/deviceId) + returned `agent-device` CLI for launch/relaunch/tap/text/scroll/screenshot/recording; `device_screenshot` to inspect. `ssh/adb/simctl` only for build/install/logs/port-forward or actions agent-device cannot do.
- Real flow: start backend on reachable host, start/connect Expo Android/web server as needed, boot/attach simulator on laptop, install/launch app, connect app to backend, then manually test the full user flow (send message, voice, permissions, offline/error states etc.). Capture screenshots/logs.

### Evidence before "done"
- Show server start + health, the exact flow exercised, pass/fail per step, and screenshots/log/artifact paths.
- If blocked (laptop offline / device unavailable / missing creds), report BLOCKED with exact reason; do not fake PASS.
