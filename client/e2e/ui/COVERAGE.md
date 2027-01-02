# E2E Test Coverage Manifest

This document maps all 20 Vela client-surface features from `docs/e2e-verification-spec.md` §2 and `client/e2e/inventory.md` to their corresponding device-free Playwright E2E specs in `client/e2e/ui/specs/`.

> **Maintenance Rule**: After implementing or modifying any feature, update this coverage manifest and re-run/update the visual baselines (`npm run e2e:visual`). `npm run e2e:coverage` enforces that all 20 features have an existing spec file.

## Coverage Matrix (20 Features)

| # | Feature | Planned Spec Path | What is Asserted | Native-Lane Caveat |
|---|---------|-------------------|-------------------|--------------------|
| 1 | Server Setup | `client/e2e/ui/specs/setup.spec.ts`, `client/e2e/ui/specs/connect-and-chat.spec.ts` | First-launch wizard flow, server URL/API key validation, connection check, seeded-config bypass, and a full connect-to-running-backend → chat round-trip. | None (web-native) |
| 2 | Chat Streaming | `client/e2e/ui/specs/chat.spec.ts` | Happy turn stream, SSE error turn (`error`), slow stream (`delay`), exact transcript state and remaining turns counter. | None (web-native) |
| 3 | Thread Management | `client/e2e/ui/specs/threads.spec.ts` | Thread creation, switching, pinning, renaming, and drawer state reflection via `get*State()`. | None (web-native) |
| 4 | Rich Rendering | `client/e2e/ui/specs/rich-rendering.spec.ts` | Markdown formatting, LaTeX formulas, Mermaid diagrams, and code block rendering into the DOM. | None (web-native) |
| 5 | Collapsible Blocks | `client/e2e/ui/specs/collapsible-blocks.spec.ts` | Expand/collapse interaction and content display for thought, intent, tool, and skill blocks. | None (web-native) |
| 6 | Message Actions | `client/e2e/ui/specs/message-actions.spec.ts` | Message action bar actions: copy, branch, share, and raw markdown viewer overlay presentation. | None (web-native) |
| 7 | Safety Tier Badges | `client/e2e/ui/specs/safety-tier-badges.spec.ts` | Tool-call execution cards render correct tier badges (Safe, Confirm, Blocked). | None (web-native) |
| 8 | Tasks | `client/e2e/ui/specs/tasks.spec.ts` | Task listing, status filters, creation, custom 5-field cron validation `(UTC)`, `ACTIVE`/`PAUSED` badges, `⏭` next-run metadata, and detail modal retention controls backed by the E2E in-browser SQLite shim. | None (web SQLite shim) |
| 9 | Task Progress | `client/e2e/ui/specs/task-progress.spec.ts` | Step-by-step task execution progress visualization, status indicators, and themed states. | None (web SQLite shim) |
| 10 | In-App Browser | `client/e2e/ui/specs/browser.spec.ts` | Browser screen navigation, URL bar handling, webview active visibility, and cross-screen overlay concealment. | None (web-visible state) |
| 11 | Settings Hub | `client/e2e/ui/specs/settings.spec.ts` | Navigation to and from the settings hub and all primary sub-screen routes; Plugins sub-screen install → welcome-screen starter send → uninstall round-trip with backend `/api/plugins` truth and `window.confirm` handling. | None (web-native) |
| 12 | Theme & Appearance | `client/e2e/ui/specs/appearance.spec.ts` | Atmosphere themes, accent colors, and font selection persistence and DOM class updates. | None (web-native) |
| 13 | Agent Config | `client/e2e/ui/specs/agent-config.spec.ts` | Model pills selection, custom persona tuning, and temperature slider/input adjustment. | None (web-native) |
| 14 | Google OAuth | `client/e2e/ui/specs/oauth.spec.ts` | Google Workspace card connection status, token stubbing, scope pills, and disconnect flow. | None (web-native) |
| 15 | Briefing | `client/e2e/ui/specs/briefing.spec.ts` | Daily briefing view rendering, watch items list, trigger actions, and briefing history view. | None (web-native) |
| 16 | Cookie Viewer | `client/e2e/ui/specs/cookie-viewer.spec.ts` | Browser session cookie extraction, inspection table, and seeded cookie listing. | None (web-native) |
| 17 | Local AI | `client/e2e/ui/specs/local-ai.spec.ts` | Model selection, download state, and fallback routing label display. | **Native-boundary caveat**: Playwright spec asserts web/mock state; the ADB harness remains the real proof for on-device GGUF/LiteRT model loading and execution. |
| 18 | Device Agent | `client/e2e/ui/specs/device-agent.spec.ts` | Device automation status, permission requirements, and safety-tier confirmation UI. | **Native-boundary caveat**: Playwright spec asserts web/mock state; the ADB harness remains the real proof for Android Accessibility, Shizuku, and JNI actions. |
| 19 | Offline Sync | `client/e2e/ui/specs/offline.spec.ts` | Offline queueing state indicator, queued message retention, and simulated reconnection flush. | **Native-boundary caveat**: Playwright spec asserts web/mock state; the ADB harness remains the real proof for native network listeners and disk persistence across kills. |
| 20 | FCM Push | `client/e2e/ui/specs/fcm.spec.ts` | Push notification registration token display, deep-link handling from notification payloads. | **Native-boundary caveat**: Playwright spec asserts web/mock state; the ADB harness remains the real proof for native Android Firebase notification delivery and system tray interactions. |

## Extended Features (Wayfinder Maps)

| Feature | Subsystem | Validation |
|---|---|---|
| Floating Overlay (Mini-Chat Bubble) (#596) | `client/components/overlay/` | Unit tests (`client/__tests__/floatingOverlay.test.tsx`), Sync tests (`client/__tests__/quickChatSync.test.ts`) |
| Sync Conflict Detection & Resolution Modal (#600) | `client/components/ui/SyncConflictModal.tsx`, `client/store/useSyncConflictStore.ts` | Unit tests (`client/__tests__/syncConflictStore.test.ts`, `syncConflictDetection.test.ts`, `SyncConflictModal.test.tsx`), CI pass |
| Notification Settings & Quiet Hours (#604) | `client/app/settings/notifications.tsx`, `client/utils/notificationGate.ts` | Unit tests (`client/__tests__/notificationSettings.test.tsx`, `notificationRouting.test.ts`), 50+ unit tests pass |
| Device Agent UI Polish: A11y Modal, Kill Switch, Screen Mirror, Session History (#608) | `client/components/device/`, `client/store/useDeviceSessionStore.ts`, `client/utils/deviceActionExecutor.ts` | Unit tests (`client/__tests__/deviceSessionStore.test.ts`, `killSwitch.test.ts`, `domSimplifier.test.ts`, `safetyConfirmation.test.ts`), 20+ unit tests pass |
| RAM Auto-Config UI: Device Capability Card, Recommendation Banner, Per-Model Overrides (#612) | `client/components/ui/DeviceCapabilityCard.tsx`, `client/components/ui/RecommendationBanner.tsx`, `client/utils/ramDetection.ts`, `client/store/useConfigStore.ts` | Unit & integration tests (`client/__tests__/ramDetection.test.ts`, `ramAutoConfigUI.test.tsx`, `modelOverrides.test.ts`, `localAiScreen.test.tsx`) |
| Task Management Full UI: Custom Cron, Badges, Notification Banner & Retention (#616) | `client/app/tasks.tsx`, `client/utils/cron.ts`, `client/utils/backgroundTasks.ts`, `client/store/useConfigStore.ts` | Unit, blackbox & E2E tests (`cron.test.ts`, `backgroundTasks.test.ts`, `taskManagementBlackbox.test.tsx`, `tasksScreen.test.tsx`, `tasks.spec.ts`) |
| Onboarding Multi-Step Walkthrough (#620 / #623) | `client/app/setup.tsx`, `client/components/onboarding/`, `client/app/_layout.tsx`, `client/app/settings/` | Unit, integration & E2E tests (`onboardingFlow.test.tsx`, `setup.test.tsx`, `setup.spec.ts`, `connect-and-chat.spec.ts`) |
| Liquid Decision Models (`d1`) (#683) | `backend/utils/liquid_decisions.py`, `backend/tools/liquid_decision.py`, `client/utils/providers/liquidDecisions.ts`, `client/utils/liquidDecisionTool.ts`, `client/components/chat/LiquidDecisionCard.tsx`, `client/app/decisions.tsx` | Backend pytest (`test_liquid_decisions.py`, `test_liquid_decision_tool.py`, `test_sse_spec.py`) + Client Jest (`liquidDecisionsProvider.test.ts`, `liquidDecisionTool.test.tsx`, `liquidDecisionUI.test.tsx`, `liquidDecisionIntegration.test.tsx`, `localLlm.test.ts`, `cloudProvidersScreen.test.tsx`, `localAiScreen.test.tsx`) |
| Self-Service Render Deploy & `/admin` Dashboard (#713) | `backend/admin/` (`bootstrap.py`, `crypto.py`, `env_manifest.json`, `manifest.py`, `render_api.py`, `router.py`, `static/admin.html`), `render.yaml` | Backend blackbox & Playwright E2E (`backend/tests/test_admin_page_blackbox.py`, `backend/tests/test_render_admin_blackbox.py`, `backend/tests/test_render_crypto.py`, `backend/tests/test_env_manifest.py`) |
| Client Lints & User-Facing Performance Metrics | `client/eslint-rules/`, `client/scripts/design-lint.mjs`, `client/utils/metrics*.ts`, `client/utils/chatTurnMetrics.ts`, `client/db/messageMetricsRepository.ts`, `client/store/useTurnMetricsStore.ts`, `client/components/perf/PerformanceHud.tsx`, `client/components/chat/MessageMetricsChip.tsx`, `client/app/settings/performance.tsx`, `client/app/settings/cloud-providers.tsx`, `client/app/browser.tsx`, `client/app/gallery.tsx`, `client/app/task-progress.tsx` | Unit & E2E (`__tests__/eslint-rules/*.test.ts`, `__tests__/eslintConfig.test.ts`, `__tests__/performanceUi.test.tsx`, `client/e2e/ui/specs/performance.spec.ts`): master performance switch (default off) gating the HUD and chip, HUD compact/expanded/hide + `/browser` suppression, detailed mode toggle, live health probe, DB size measurement, inline copy diagnostics feedback, Clear metrics confirmation modal + clean reload state, `Copy message stats`, DB read-back of settled turn metrics, and post-reload aggregate snapshot persistence |
| Suggestion Starters Plugin (#723) | `client/app/settings/plugins.tsx`, `client/app/settings/messaging.tsx`, `client/store/usePluginStore.ts`, `client/utils/pluginStarters.ts` | Unit & contract tests (`client/__tests__/pluginStarters.test.ts`, `client/__tests__/usePluginStore.test.ts`), Playwright (`client/e2e/ui/specs/settings.spec.ts`) |
| Personas / Preset Agents Plugin (PLG-01 / #729) | `backend/plugins/`, `backend/db/models.py`, `backend/agent/main.py`, `client/store/usePluginStore.ts`, `client/db/pluginRepository.ts`, `client/app/settings/plugins.tsx` | Backend blackbox/store/boundaries (`test_persona_plugin_blackbox.py`, `test_plugin_boundaries.py`, `test_plugin_store_fetch.py`), Client Jest (`pluginPersonas.test.ts`), Playwright (`client/e2e/ui/specs/plugins.spec.ts`) |
| Skills Pack Plugin (PLG-02 / #735) | `backend/plugins/` (`manifest.py`, `registry.py`, `service.py`, `bundled_skills.json`), `backend/agent/prompt.py`, `backend/agent/main.py`, `backend/scripts/generate_skills_fixture.py`, `client/store/usePluginStore.ts`, `client/app/settings/plugins.tsx` | Backend blackbox/boundaries (`test_skills_plugin_blackbox.py`, `test_plugin_boundaries.py`, `test_architecture_boundaries.py`), Client Jest (`pluginSkills.test.ts`), Playwright (`client/e2e/ui/specs/plugins.spec.ts`) |
| Google Workspace Plugin (PLG-03 / #741) | `backend/plugins/` (`manifest.py`, `registry.py`, `service.py`, `bundled_gworkspace.json`), `backend/utils/auth_gate.py`, `backend/agent/graph.py`, `backend/agent/main.py`, `backend/scripts/generate_gworkspace_fixture.py`, `client/utils/agents.ts`, `client/store/usePluginStore.ts`, `client/app/settings/plugins.tsx` | Backend blackbox/boundaries (`test_gworkspace_plugin_blackbox.py`, `test_plugin_boundaries.py`, `test_architecture_boundaries.py`), Client Jest (`pluginGworkspace.test.ts`), Playwright (`client/e2e/ui/specs/plugins.spec.ts`) |
| Shizuku Privileged Ops Plugin (PLG-04 / #747) | `backend/plugins/` (`manifest.py`, `registry.py`, `service.py`, `bundled_shizuku.json`), `backend/agent/state.py`, `backend/agent/graph.py`, `backend/agent/main.py`, `backend/scripts/generate_shizuku_bundle.py`, `client/store/usePluginStore.ts`, `client/app/settings/plugins.tsx` | Backend blackbox/boundaries (`test_shizuku_plugin_blackbox.py`, `test_tools_shizuku.py`, `test_plugin_boundaries.py`, `test_architecture_boundaries.py`), Client Jest (`pluginShizuku.test.ts`), Playwright (`client/e2e/ui/specs/plugins.spec.ts`) |
| Web + Code Utilities Plugin (PLG-06 / #759) | `backend/plugins/` (`manifest.py`, `registry.py`, `service.py`, `bundled_utilities.json`), `backend/agent/graph.py`, `backend/agent/main.py`, `client/utils/toolRegistry.ts`, `client/store/usePluginStore.ts`, `client/app/settings/plugins.tsx` | Backend blackbox/boundaries (`test_utilities_plugin_blackbox.py`, `test_plugin_boundaries.py`, `test_architecture_boundaries.py`), Client Jest (`pluginUtilities.test.ts`, `toolRegistry.test.ts`), Playwright (`client/e2e/ui/specs/plugins.spec.ts`) |
| Device Agent Plugin (PLG-07 / #765) | `backend/plugins/` (`manifest.py`, `registry.py`, `service.py`, `bundled_device_agent.json`), `backend/agent/graph.py`, `backend/agent/main.py`, `client/store/usePluginStore.ts`, `client/app/settings/device-agent.tsx` | Backend blackbox/boundaries (`test_device_agent_plugin_blackbox.py`, `test_plugin_boundaries.py`, `test_architecture_boundaries.py`), Client Jest (`pluginDeviceAgent.test.ts`), Playwright (`client/e2e/ui/specs/plugins.spec.ts`, `client/e2e/ui/specs/device-agent-permissions.spec.ts`) |
| Persona Tool Configurator (PLG-09 / #777) | `backend/plugins/` (`manifest.py`, `registry.py`, `service.py`), `backend/db/` (`models.py`, `session.py`, `migrations.py`), `backend/scripts/migrate.py`, `backend/agent/graph.py`, `backend/agent/main.py`, `client/utils/agents.ts`, `client/store/usePluginStore.ts`, `client/app/settings/agent.tsx` | Backend blackbox/boundaries (`test_tool_configurator_blackbox.py`, `test_plugin_boundaries.py`, `test_architecture_boundaries.py`), Client Jest (`pluginToolConfigurator.test.ts`, `agentSettingsScreen.test.tsx`, `usePluginStore.test.ts`), Playwright (`client/e2e/ui/specs/agent-config.spec.ts`) |


## Edge-case specs (added 2026-12-20)

Cross-feature failure and boundary scenarios, each runnable via `python vela_ci.py e2e`:

| Area | Spec Path | What is Asserted |
|---|---|---|
| Chat edge cases | `client/e2e/ui/specs/chat-edge.spec.ts` | Whitespace-only input is blocked; a double-tapped send dispatches exactly one turn; Stop aborts a delayed stream and the thread stays usable; a reload mid-stream restores history with no stuck spinner. |
| Hostile model output | `client/e2e/ui/specs/hostile-content.spec.ts` | `<script>` in a reply never executes; `javascript:` links never become executable anchors. |
| Input extremes | `client/e2e/ui/specs/input-extremes.spec.ts` | A 7k+ character message and emoji ZWJ / RTL text round-trip exactly through composer, store, and SQLite. |
| Navigation fallbacks | `client/e2e/ui/specs/deep-link-fallback.spec.ts` | An unknown route renders the unmatched-route page; a push deep link to a missing thread never leaves a blank screen. |
| First-run empty states | `client/e2e/ui/specs/first-run-empty.spec.ts` | Tasks, journal, and gallery each explain the empty state and offer a primary action. |
| Layout extremes | `client/e2e/ui/specs/layout-extremes.spec.ts` | At 360x640 with the largest font the composer and send control stay on screen; settings rows stay reachable. |
| Notification settings | `client/e2e/ui/specs/notifications-settings.spec.ts` | Quiet-hours toggle reveals the time window; a channel switch flips its checked state. |
| Shizuku setup | `client/e2e/ui/specs/shizuku.spec.ts` | The Shizuku guide renders a status and an action without crashing (native binding stays an ADB-harness item). |
| Device-agent permissions | `client/e2e/ui/specs/device-agent-permissions.spec.ts` | Changing a capability tier from Blocked persists in the config store. |
| Suggestion starters | `client/e2e/ui/specs/suggestion-starters.spec.ts` | Adding a starter grows the list and shows the new label (removal needs a native Alert, ADB-harness item). |
| Browser URL hardening | `client/e2e/ui/specs/browser-unsafe-url.spec.ts` | A `javascript:` URL is never navigated to by the in-app browser. |
| Tasks edge cases | `client/e2e/ui/specs/tasks-edge.spec.ts` | Toggling a task's active switch persists a paused status in SQLite. |
| Chat race conditions | `client/e2e/ui/specs/chat-races.spec.ts` | Double-tap Send (sequential & same-tick), Stop mid-stream, Retry twice (plus same-tick double-tap), cross-thread abort race (Thread A keeps only partial reply while Thread B stays usable), and Stop mid-stream followed immediately by a new Send. |
| Offline queue persistence | `client/e2e/ui/specs/offline-persistence.spec.ts` | Single and multi-message offline queues persist in SQL.js across page reload while backend is unreachable, flush in a single batch on reconnect with zero duplicate pushes, and leave live chat usable online. |
| Offline queue conflict resolution | `client/e2e/ui/specs/offline-conflict.spec.ts` | An edit queued offline plus a newer server revision of the same message id opens the conflict modal on reconnect. Keep Server, Keep Both and Keep Local each persist the chosen version, leave no duplicate or lost message rows, and converge on the next flush. |
| Starter plugin packs | `client/e2e/ui/specs/plugin-starters.spec.ts` | Installing the Suggestion Starters pack adds its three cards to the chat welcome starters and the Installed Starters card; uninstalling removes them from both and from backend truth. A plugin starter sends its card text through the real backend. |
| Chat regenerate | `client/e2e/ui/specs/chat-regenerate.spec.ts` | Regenerating a reply replaces the old assistant text with a fresh turn. |
| Thread options | `client/e2e/ui/specs/threads-edge.spec.ts` | Renaming and pinning a thread through the options modal persists in the chat store. |
| Tasks CRUD | `client/e2e/ui/specs/tasks-crud.spec.ts` | Editing a seeded task title persists in SQLite. |
| Browser history | `client/e2e/ui/specs/browser-history.spec.ts` | URL-bar navigation updates browser state; the back control matches history availability (real WebView history is ADB-harness). |
| Connection test | `client/e2e/ui/specs/connection-test.spec.ts` | An unreachable server shows an inline connection error. |
| Danger-zone reset | `client/e2e/ui/specs/danger-reset.spec.ts` | Cancelling both confirmation steps keeps the configuration intact. |
| Settings sweep | `client/e2e/ui/specs/settings-sweep.spec.ts` | Permissions, multimodal, extract, cloud providers, check-in, and about screens each render. |
| Replay onboarding | `client/e2e/ui/specs/replay-onboarding.spec.ts` | Replaying the wizard reopens it at step 1 of 5 while the saved configuration survives. |
| Branch conversation | `client/e2e/ui/specs/message-branch.spec.ts` | Branching from a message creates a new active thread and keeps the original thread in the store. |
| Accessibility labels | `client/e2e/ui/specs/accessibility.spec.ts` | On chat, drawer, tasks, settings hub and browser, every visible interactive control has an accessible name; headings are non-empty and unique per level; landmark structure is sane. |
| Setup wizard error paths | `client/e2e/ui/specs/setup-error-paths.spec.ts` | Invalid server URL (404) and wrong API key (401) show inline errors; editing the key clears the stale error; valid values recover through the local-model skip back to chat; a missing API key is reported after the URL is filled. |
| Danger-zone reset confirmation | `client/e2e/ui/specs/danger-reset-confirm.spec.ts` | Two-step reset modal cancels preserve config/threads/messages; final Reset wipes config and chat stores, aborts active stream, navigates to `/setup`, and persists across reload. |
| Permissions hub (web) | `client/e2e/ui/specs/permissions-hub.spec.ts` | Renders all 8 app permission cards, status pills, rationales, and Manage controls; opens/closes Accessibility Guide modal; toggles Floating Overlay switches; resets Device Agent tiers via `window.confirm` (native OS grants remain ADB-lane-only). |
| Multimodal settings | `client/e2e/ui/specs/multimodal-settings.spec.ts` | Verifies `cloudPrivacyConsent` switch and `maxImagesPerMessage` pills (`1`, `2`, `3`, `5`, `10`) + stepper, reload persistence, attachment limit disabling, and `cloud_privacy_consent` chat gating. |

## Secondary-screen specs (added 2026-12-22)

| Area | Spec Path | What is Asserted |
|---|---|---|
| Populated Journal | `client/e2e/ui/specs/journal.spec.ts` | Check-ins created through `/api/checkins` render their date/win/carrying/note details, pattern cards come from the summary endpoint, a same-day save replaces the row, and entries survive a full reload. The Journal screen has no separate detail route and the backend has no check-in delete endpoint, so those are not asserted. |
| Gallery CRUD | `client/e2e/ui/specs/gallery.spec.ts` | Seeded images render in the grid, the viewer exposes prompt/model/dimensions/steps/seed, pinning survives a reload, deleting returns the empty state, and search filters then clears. Delete is driven through the store action because `Alert.alert` is a no-op on web; the confirm dialog stays an ADB-harness item. |
| Liquid Decisions | `client/e2e/ui/specs/decisions.spec.ts` | The d1 workbench switches question types and execution targets, submitting a choice opens the consent dialog, cancelling updates the card to `Decision Cancelled` with Retry, Clear resets the empty state, and a completed d1 card seeded in chat opens the results screen. |

## Chat & history surface specs (added 2026-12-23)

| Multimodal image attach | `client/e2e/ui/specs/multimodal-attach.spec.ts` | An image stages from the real file picker, previews in the tray, is removable, re-attachable with alt text, sends with text through the real backend, renders on the user bubble, and survives thread switching; staging caps at the configured maximum and disables further picks. |
| Thread export | `client/e2e/ui/specs/thread-export.spec.ts` | Exporting the active thread as Markdown and as JSON produces real downloaded files whose contents carry both roles and the full message text. |
| Regenerate a turn | `client/e2e/ui/specs/regenerate-turn.spec.ts` | Regenerating a failed turn replaces the streamed error with a fresh reply (and clears it from the transcript); regenerating a successful turn swaps the old reply for the new one. |

## Lifecycle specs (added 2026-12-22)

Multi-step state lifecycles for settings, tasks, and the in-app browser, each runnable via `python vela_ci.py e2e`:

| Cloud provider key lifecycle | `client/e2e/ui/specs/settings-cloud-keys.spec.ts` | A bad key shows the inline `/models` 401 error; a good key lists models, stays masked (password field), and persists across reload; an empty key is not saved. |
| Tasks run then delete | `client/e2e/ui/specs/tasks-run-now.spec.ts` | Run Now executes a task against the backend, records a terminal run row (completed/failed) shown in the card, banner, and history modal, and deleting the task leaves no run in progress. |
| Browser quick links | `client/e2e/ui/specs/browser-quick-links.spec.ts` | A quick link URL is saved and restored after reload, the URL bar follows URL-bar navigation (with scheme normalization), and Back/Forward enabled state follows the history flags. |
## Visual baseline suite (advisory)

`client/e2e/visual/visual.spec.ts` runs under `client/playwright.visual.config.ts` at 360x640 in two projects: normal motion and `prefers-reduced-motion: reduce`. Baselines generated in the Linux CI container are canonical; runs on any other platform are advisory. Regenerate with `npm run e2e:visual:update` from `client/`.

| Screen | Baseline name | What is captured |
| Setup wizard | `setup` | First-launch welcome screen |
| Chat, empty | `chat-empty` | Composer and welcome state |
| Chat, thread | `chat-thread` | Seeded two-message transcript |
| Settings, appearance | `settings-appearance` | Color scheme and font controls |
| Settings, performance | `settings-performance` | Empty performance metrics view and threshold counter |
| Tasks, empty | `tasks-empty` | Empty task scheduler |
| Settings hub | `settings-hub` | Grouped settings categories |
| Thread drawer | `thread-drawer` | Open drawer with pinned + active threads |
| Journal | `journal-empty` | Empty journal state |
| Gallery | `gallery-empty` | Empty image gallery |
| Decisions | `decisions-workbench` | Decision workbench with empty results |
| Browser | `browser-loaded` | Browser chrome with a seeded loaded page |
| Message options (reduced motion) | `message-options-reduced` | Bottom sheet opens with no transform while the reduced-motion preference is active |

The `reduced motion: message options opens settled` and `reduced motion: setup connect cards settle immediately` tests also assert that `prefers-reduced-motion: reduce` reaches the app (`matchMedia`), that key content is visible, and that entrance animations settle immediately with zero travel (`transform: none` on the message options sheet, `opacity: 1` and `matrix(1, 0, 0, 1, 0, 0)` on the setup fork cards).
| Chat regenerate | `client/e2e/ui/specs/chat-regenerate.spec.ts` | Regenerating a reply replaces the old assistant text with a fresh turn. |
| Thread options | `client/e2e/ui/specs/threads-edge.spec.ts` | Renaming and pinning a thread through the options modal persists in the chat store. |
| Tasks CRUD | `client/e2e/ui/specs/tasks-crud.spec.ts` | Editing a seeded task title persists in SQLite. |
| Browser history | `client/e2e/ui/specs/browser-history.spec.ts` | URL-bar navigation updates browser state; the back control matches history availability (real WebView history is ADB-harness). |
| Connection test | `client/e2e/ui/specs/connection-test.spec.ts` | An unreachable server shows an inline connection error. |
| Danger-zone reset | `client/e2e/ui/specs/danger-reset.spec.ts` | Cancelling both confirmation steps keeps the configuration intact. |
| Settings sweep | `client/e2e/ui/specs/settings-sweep.spec.ts` | Permissions, multimodal, extract, cloud providers, check-in, and about screens each render. |

## Swarm coverage additions (2026-12-23)

| Browser depth | `client/e2e/ui/specs/browser-depth.spec.ts` | URL-bar navigation syncs the browser store; Back/Forward affordances track history flags and stay clickable; an AI takeover turn opens `/browser` with the "Vela is browsing" banner; a sensitive takeover action shows the Action Approval modal and Deny dismisses it; the persistent WebView is concealed (opacity 0, 1x1, off-screen, pointer-events none) after leaving for chat. **Native-boundary caveat**: Expo web renders an unsupported-WebView notice, so real page loads and history traversal stay an ADB-harness item (B36). |
| Onboarding tour | `client/e2e/ui/specs/onboarding-tour.spec.ts` | Replaying onboarding from Settings keeps the saved connection, opens and closes the local-model step, walks all four feature-tour cards to completion, and a single-card Skip shrinks the deck; saved config survives the replay. |
| JSON extraction settings | `client/e2e/ui/specs/json-extraction.spec.ts` | `/settings/extract` labels the mock engine, disables Extract until schema and source exist, and renders the INVALID SCHEMA, INPUT TOO LARGE and MOCK status badges; a mock run never shows extraction JSON or a confidence badge. **Native-boundary caveat**: success/refusal/parse-failure/engine-error badges need the on-device Needle engine (B27). |
| Omni live session UI | `client/e2e/ui/specs/omni-session.spec.ts` | Connecting state with Send disabled, unreachable backend error state, live `/ws/omni` connected session with real scripted FakeProvider transcript streaming, server-confirmed interrupt, mute/unmute toggle, and clean exit back to chat. Native mic capture, PCM streaming, camera keyframes, and audio playback remain ADB-lane-only. |
| Messaging settings validation & plugin starters | `client/e2e/ui/specs/messaging-settings-edge.spec.ts` | Blocks empty/whitespace starter submissions, adds a custom starter with explicit agent selection persisting across reload and rendering on the chat welcome screen, displays installed backend plugin starters, and exercises dismiss + accept on the web `window.confirm` removal dialog. Native `Alert.alert` dialogs for incomplete form validation and custom starter removal remain ADB-lane-only. |
| Device Agent safety modals & persistence | `client/e2e/ui/specs/device-agent-modals.spec.ts` | Accessibility Service setup modal step transitions and dismiss reset; Screen Mirror simulated fallback, password masking, node inspection, and refresh; dual-trigger kill switch via floating STOP button, latch/reset flow, and ephemeral session history inspect/clear; Auto/Ask/Blocked tier changes persisting across reload; web sideload/overlay fallback guidance. Real Accessibility, Shizuku, hardware volume-key abort, and JNI execution remain ADB-lane-only. |
| Daily briefing interactions | `client/e2e/ui/specs/briefing-daily.spec.ts` | A section toggle and a watch item round-trip through `/api/briefing/config` and survive a fresh app load; deleting a watch item persists; the history screen renders the seeded briefing with its section badges. |
| Personas & response info | `client/e2e/ui/specs/personas.spec.ts` | Selecting Teacher sets the active thread's agent and attributes the reply to Teacher; Response Info reports the configured model plus word/character counts; the action is offered for assistant replies only. |
| Thread lifecycle | `client/e2e/ui/specs/thread-lifecycle.spec.ts` | Deleting the active thread from the drawer asks for confirmation: cancelling keeps it locally and on the server; confirming removes it and the chat returns to the empty state. |

## Backlog coverage specs (added 2026-12-23)

Rows from `docs/e2e-coverage-backlog.md` that now have executable Playwright coverage:

| ID | Area | Spec Path | What is Asserted |
|---|---|---|---|
| B15 | Settings hub click-through | `client/e2e/ui/specs/settings-hub.spec.ts` | Every hub row (all 22 rows across the 9 groups, including duplicate destinations) opens its target screen, asserts the target title while visible, and returns to the hub. Covers gallery and onboarding replay too. |
| B13 | Chat tool consent | `client/e2e/ui/specs/tool-consent.spec.ts` | A scripted `device_setting_put` tool call raises the high-risk Safety Authorization card; Deny Once feeds an error result into the agent loop; Allow Once runs the action and stores the labelled web mock result. The microphone `PermissionRequestCard` is denied on hold-to-speak. |
| B08 | OAuth callback route | `client/e2e/ui/specs/oauth-callback.spec.ts` | Success verdict with account row and persisted `backendConnected` after tokens are stored through the real `/oauth/token` endpoint; error verdict with message; error status wins over a connected backend without polling; missing server config shows the config error. |
| B06 | Image generation | `client/e2e/ui/specs/image-generation.spec.ts` | A persisted generated-image message renders the card with prompt, 512x512/20-step metadata and its gallery action; gallery clear-all deletes nothing without confirmation; a plain attachment never renders the generation card. The consent dialog and in-progress card state are not mounted by any screen yet, and model inference stays native. |
| B22 | RAM auto-config | `client/e2e/ui/specs/ram-auto-config.spec.ts` | Seeded Entry/Mid-Tier/Performance/Flagship RAM values render the matching `DeviceCapabilityCard` badge and recommendation (model, context, max outputs); applying the recommendation persists the preset and one model can be overridden; unreadable RAM shows the unknown fallback and no banner. Real detection stays an ADB-harness item. |
| B24 | Quiet hours | `client/e2e/ui/specs/quiet-hours.spec.ts` | The quiet-hours toggle reveals steppers, a changed 23:00-06:00 window survives reload, and the real notification gate defers alerts inside the window, delivers outside it, pre-approves deferred deliveries, drops disabled channels, and never mutes a zero-duration window. OS delivery stays an ADB-harness item. |
| B02 | Cloud provider routing | `client/e2e/ui/specs/cloud-providers.spec.ts` | A custom OpenAI-compatible endpoint is saved into the config store, set active (cloud mode), and survives a cold reload; an empty key is refused with no state change. |
| B14 | Remaining message actions | `client/e2e/ui/specs/message-actions-extra.spec.ts` | Copy Code Blocks Only writes exactly the fenced code to the clipboard; Response Info reports model/word/character counts; Download as MD closes the sheet and reports the web sharing failure. |
| B19 | Briefing failure & history | `client/e2e/ui/specs/briefing-failure-history.spec.ts` | A real 401 on `PUT /api/briefing/config` raises the Save Failed alert and leaves the server config unchanged; the history screen with zero rows shows its empty state and settings action. |

## Swarm coverage specs (added 2026-12-23)

| Area | Spec Path | What is Asserted |
|---|---|---|
| Daily check-in | `client/e2e/ui/specs/checkin.spec.ts` | A check-in submitted through the check-in API renders every detail field in Journal (date, win, carrying, note, summary pattern cards) and survives a page reopen via the backend merge. Settings disables editing until `vela-checkin` is installed; after install, reminder hour/minute, weekday, and mute persist in both `localStorage` and `GET /api/plugins/installed/vela-checkin/install-config` across reload, and uninstall removes `install-config` (404). |
| Message share | `client/e2e/ui/specs/share-message.spec.ts` | Share on an assistant reply hands the exact full reply text (markdown included) to the web share sheet; user messages do not offer Share. |
| Raw markdown view | `client/e2e/ui/specs/raw-markdown.spec.ts` | Show Raw Markdown replaces the rendered reply with its verbatim source, Show Rendered Markdown restores it, and the toggle only affects the message it was opened on. |
## E2E coverage swarm (2026-12-23): overlay, feed primitives, sync badges

| Floating overlay quick chat (B10) | `client/e2e/ui/specs/overlay.spec.ts` | Bubble expands to the Quick Chat panel; sync badge reflects real `useOfflineStore` state (`Synced`, `Offline`, `Syncing…`, `Pending (N)`, `Sync error`) with matching status colors (covered in `client/__tests__/floatingOverlay.test.tsx`); a delayed reply renders the `TypingIndicator`; minimise/reopen keeps the transcript; a backdrop tap minimises without disabling; close (X) disables the overlay; the Quick Chat thread is pinned in the main thread list and its transcript renders in the main feed. |
| Chat feed primitives (B18) | `client/e2e/ui/specs/feed-primitives.spec.ts` | Multi-day history renders one `DateDividerPill` per day ("Yesterday"/"Today"); a URL in an assistant turn renders a `SourceCard` under "Reference Sources"; a delayed reply shows the composing line before the reply lands. `TypingIndicator` is covered in `overlay.spec.ts`: the Quick Chat streaming row is its production call site (the main feed deliberately keeps the static WF-447-06 composing line). |
| Sync and health badges (B23) | `client/e2e/ui/specs/sync-indicators.spec.ts` | `SyncStatusIndicator`/`HealthIndicator` (one mounted instance) labels track online, offline, queued, syncing and error states; `QueueBadge` shows the pending count, is disabled while syncing, and unmounts when the queue is drained. |
