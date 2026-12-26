# E2E Coverage Backlog

> Generated: 2026-12-23 · Branch `t3/e2e-coverage-scout` · Read-only audit, no app changes.
> Sources: `client/app/`, `client/components/`, `client/e2e/ui/COVERAGE.md`,
> `client/e2e/ui/specs/`, `client/e2e/inventory.md`, `docs/e2e-verification-spec.md`,
> `client/e2e/lanes/`, `client/__tests__/`.

## 1. Surface inventory (snapshot)

| Surface | Count | Notes |
|---|---|---|
| Expo Router routes | 28 user-facing routes + 2 `_layout` files | 11 root routes (`/`, `/setup`, `/browser`, `/oauth-callback`, `/omni`, `/briefing`, `/journal`, `/gallery`, `/tasks`, `/task-progress`, `/decisions`) and 17 settings routes. |
| Component files | 57 under `client/components/` | ~45 user-facing components; the rest are styles, shared primitives (`settingsKit`, `PressableScale`), and feed types. |
| Playwright specs | 36 | 34 in `client/e2e/ui/specs/`, plus `chat-flow.spec.ts` and `visual/visual.spec.ts`. |
| Visual baselines | 5 screens | `setup`, `chat-empty`, `chat-thread`, `settings-appearance`, `tasks-empty` (normal + reduced motion). |
| Native lane | 3 functional lanes + visual lane | `critical-path`, `extended-coverage`, `parallel-surface`, `visual-regression` under `client/e2e/lanes/`. |

## 2. Cross-check: COVERAGE.md claims vs. what the specs assert

`npm run e2e:coverage` only enforces that each of the 20 features has an existing spec file. Several rows
claim more than their spec actually exercises.

| Feature | COVERAGE.md claim | Actual assertion in spec | Verdict |
|---|---|---|---|
| Thread Management | "creation, switching, pinning, renaming" | Seeds thread rows with pin flags, switches active thread, creates a thread. No drawer UI, rename, pin/unpin or delete. | Overstated |
| Settings Hub | "all primary sub-screen routes" | Visits `/settings/connection`, `/settings/appearance`, `/settings/notifications`, `/settings/plugins`. 13 settings routes are never opened from the hub. | Overstated |
| Message Actions | "copy, branch, share" | Opens the options modal and toggles raw markdown. No branch, share, regenerate, download, details or copy-code. | Overstated |
| Briefing | "briefing history view" | `briefing.spec.ts` covers settings only; history is covered in `chat-flow.spec.ts` via `/briefing?e2e_seed=briefing`. | Covered elsewhere |
| Local AI / Device Agent / Offline / FCM | web/mock state asserted | Correctly caveated as native-boundary; the ADB lane remains the real proof. | Accurate |

No spec opens these routes at all: `/omni`, `/decisions`, `/oauth-callback`, `/settings/cloud-providers`,
`/settings/permissions`, `/settings/multimodal`, `/settings/extract`, `/settings/checkin`, `/settings/about`.
`/journal` and `/gallery` are only visited in their empty state.

## 3. Class and effort rubric

- **WEB** — coverable by Playwright on Expo web against the scripted backend and `window.__VELA_E2E__`.
- **NATIVE** — needs the ADB device harness (`client/e2e/runner.sh`) or a real device capability.
- **S** — one spec, existing seed hooks and fixtures, ≤ half a day.
- **M** — needs a new E2E seed hook, fixture or several screens, 1–3 days.
- **L** — needs new harness capability or hardware/external service, > 3 days.

## 4. Prioritized backlog (highest risk first)

Priority: **P0** destructive, security, privacy or spend · **P1** unverified core surface ·
**P2** native-only proof · **P3** polish.

| ID | Surface | Lane | Effort | Risk note | Scenario sketch |
|---|---|---|---|---|---|
| B01 | Settings › About › Danger Zone reset | WEB | S | Irreversible wipe of settings, threads and cached chats. Two-step confirm is the only guard, and no E2E runs it. | Open `/settings/about`, tap Reset, cancel once, then confirm through both modals and assert config/store cleared and `/setup` shown. |
| B02 | Settings › Cloud Providers | WEB | M | Provider API keys and routing decisions touch secrets and spend. Only a Jest screen test exists. | Seed provider keys, test a connection, fetch models, add a custom endpoint, switch the active provider and assert persisted config. |
| B03 | Settings › Permissions hub | WEB (UI) + NATIVE (grant) | M | Privacy-sensitive OS permissions and agent safety tiers. Screen is never opened in E2E. | Open `/settings/permissions`, assert every permission card, reset agent tiers, open the accessibility guide, then prove a real grant on the ADB lane. |
| B04 | Sync conflict resolution modal | WEB | M | Silent data loss if "keep local/server/both" is wrong. Unit-tested only; no E2E seed hook exists. | Seed two conflicting records, open the modal, choose each resolution once and assert the surviving local/backend rows. |
| B05 | Decisions: consent, card, results | WEB | M | Spends money and executes an agent decision. `DecisionConsentDialog`, `LiquidDecisionCard` and `/decisions` have no E2E. | Script a decision tool turn, assert the cost estimate, cancel once, accept, answer each question type, then open `/decisions` and assert the stored result. |
| B06 | Image generation consent/card + gallery clear-all | WEB + NATIVE | M | Paid generation and destructive gallery deletion. Save/share is native. | Script an image-generation turn, assert consent copy and progress card, open `/gallery`, then verify clear-all requires confirmation; save/share on device. |
| B07 | Drawer › Thread options (rename/pin/unpin/delete) | WEB | S | Thread deletion is destructive; `ThreadOptionsModal` has only a Jest test. | Long-press a drawer row, rename it, pin and unpin, delete with confirm and assert the thread list and active thread. |
| B08 | `/oauth-callback` route | WEB | S | A broken callback leaves auth in a confusing half-connected state. | Visit the route with success, error and missing-config params; assert the verdict screen and that token status is persisted or cleared. |
| B09 | Multimodal settings + image attach in chat | WEB (settings) + NATIVE (picker) | S / M | Privacy consent governs whether images leave the device. | Toggle cloud consent, change the image limit, then attach and send an image; assert consent gating and the rendered attachment. |
| B10 | Floating overlay quick chat | WEB | M | Always mounted in `_layout`, but only unit-tested. Breakage affects every screen. | Tap the bubble, send a quick message, minimise, reopen, close and assert sync back into the main thread. |
| B11 | Gallery (non-empty) | WEB | S | Users can lose generated images; viewer and storage controls are unverified. | Seed images, search, open the viewer modal, toggle unlimited storage and assert the filtered grid. |
| B12 | Journal (non-empty) | WEB | S | Daily check-in history and backend refresh are unverified. | Seed check-ins in SQLite, open `/journal`, assert entries and summary, then force a backend refresh. |
| B13 | Chat tool permission request | WEB | S | A tool can run with the wrong approval. `PermissionRequestCard` has no E2E. | Script a tool call that needs confirmation, assert the card, deny once, then allow and assert the tool result. |
| B14 | Remaining message actions | WEB | S | Regenerate and branch mutate conversation history. | For one assistant message, run regenerate, branch, download Markdown, open details and copy a code block. |
| B15 | Settings hub click-through | WEB | S | A dead hub row hides a whole screen. Only 4 of 17 rows are exercised. | Iterate every hub row, assert the target screen title renders, then go back to the hub. |
| B16 | Settings › JSON Extraction | WEB (mock) + NATIVE (engine) | M / L | On-device extraction honesty: mock runs must never show fake JSON or confidence. | Open `/settings/extract`, submit schema and source, assert each status badge and the mock disclaimer; run the real Needle engine on device. |
| B17 | Daily Check-in settings | WEB | S | Reminder scheduling silently fails if settings do not persist. | Change time, weekdays and mute, reload and assert persistence; then save a check-in from the journal. |
| B18 | Chat feed primitives | WEB | S | Low-severity rendering regressions. | Seed a message with sources, a date divider and a delayed reply; assert `SourceCard`, `DateDividerPill` and `TypingIndicator`. |
| B19 | Briefing failure and history states | WEB | S | A silent save failure leaves stale schedule or watch items. | Force `/api/briefing/config` to fail on save, assert an error surface; visit history with zero records and assert the empty state. |
| B20 | Browser depth | WEB | M | AI takeover and overlay concealment are cross-screen behaviours. | Navigate, go back/forward, trigger AI takeover, leave the browser for chat and assert the webview stays concealed. |
| B21 | Onboarding feature tour + local model step | WEB | S | Replay onboarding is the only recovery path for a bad setup. | Replay onboarding, walk the feature tour instead of skipping, and open/close the local-model step. |
| B22 | RAM auto-config card and banner | WEB (mock) + NATIVE (detect) | M / S | Wrong tier recommends an oversized model. Web can only mock RAM. | Seed each device tier, assert `DeviceCapabilityCard`, apply the recommendation, override one model, then check real detection on device. |
| B23 | Sync and health badges | WEB | S | A stale indicator hides a dead backend. | Drive online, offline, queued and syncing states and assert `HealthIndicator`, `SyncStatusIndicator` and `QueueBadge`. |
| B24 | Notifications quiet hours and deferred delivery | WEB (window) + NATIVE (delivery) | S / M | Time-window bugs cause missed or intrusive alerts. | Toggle quiet hours, set a window, assert the time fields; on device assert a notification inside and outside the window. |
| B25 | Voice input, consent and Omni live session | NATIVE | L | Core modality, entirely unverified end to end. | On device, grant mic, record, transcribe, open `/omni`, speak a turn and assert the transcript and spoken reply. |
| B26 | Native image attachment picker | NATIVE | M | Picker and upload path can fail silently. | On device, attach a photo from each source, preview it and send; assert the uploaded attachment. |
| B27 | Local model download, load and inference | NATIVE | L | Only hardware proves GGUF/LiteRT loading; web is mock-only. | Download a model, load it, run a chat turn and a JSON extraction offline, then abort and reload. |
| B28 | Device agent real actions | NATIVE | L | Accessibility, Shizuku and JNI actions are the product's risky core. | On device with Accessibility on, read a screen, tap, type, take a screenshot; repeat through Shizuku and assert safety tiers. |
| B29 | Device agent UI modals | NATIVE | M | Kill switch, mirror and session history are safety controls; unit-only today. | Start a simulated session, open mirror and history, trigger and reset the kill switch, and assert each modal. |
| B30 | Real FCM push delivery | NATIVE | L | Web simulation cannot prove tray delivery or cold-start routing. | Send a real FCM message, tap it with the app foreground, background and killed, and assert thread routing each time. |
| B31 | Offline persistence across kill | NATIVE | M | Web simulation cannot prove disk persistence or native network listeners. | Kill the backend, queue a message, kill and relaunch the app, restore the backend and assert one flush. |
| B32 | Shizuku pairing and privileged operation | NATIVE | M | A failed pairing blocks high-risk device actions. | Pair Shizuku on device, run one privileged action and assert the result and status row. |
| B33 | Notification scheduling and delivery | NATIVE | M | Reminder delivery depends on OS scheduling, not just stored settings. | Set a check-in and briefing time one minute out, background the app and assert both arrive. |
| B34 | Image generation save/share | NATIVE | M | Media-library and share-sheet paths differ per OS. | Generate an image, save it to the device and share it; assert the file and the gallery entry. |
| B35 | Real Google OAuth sign-in | NATIVE | L | Needs Google credentials and an external browser round-trip. | From the Workspace card, complete the real consent flow and assert connected email, scopes and disconnect. |
| B36 | Real WebView navigation and overlay concealment | NATIVE | M | The native WebView can leak over other screens in ways web cannot show. | Open a real page, switch to chat, open the drawer, and assert the webview stays hidden and restores on return. |

## 5. Suggested next six (P0 order)

1. **B01** Danger Zone reset — cheapest destructive-path test.
2. **B04** Sync conflict resolutions — data loss, needs one seed hook.
3. **B07** Thread options rename/pin/delete — closes an overstated COVERAGE row.
4. **B05** Decision consent and results.
5. **B03** Permissions hub.
6. **B10** Floating overlay quick chat.

## 6. Harness gaps that block the backlog

| Gap | Needed by | Suggested fix |
|---|---|---|
| No seed hook for sync conflicts | B04 | Extend `window.__VELA_E2E__` with `seedSyncConflicts` / `getSyncConflictState`. |
| No seed hook for gallery images or journal check-ins | B11, B12 | Add `seedGalleryImages` and `seedCheckins` next to `seedTasks`. |
| No seed hook for decision sessions | B05 | Seed `activeExecution` and `results` in `useDecisionResultsStore`. |
| No overlay or workflow-control hook | B10 | Add `openOverlay` / `getOverlayState`. |
| No RAM capability seeding on web | B22 | Seed a fake device tier through `seedSettings`. |
| Native lanes cover only the original 20 features | B25–B36 | Add voice, attachments, gallery, omni and decisions entries to `client/e2e/lanes/`. |
| Visual baselines cover 5 screens | all WEB rows | Add baselines as each new spec lands (`npm run e2e:visual:update`). |
