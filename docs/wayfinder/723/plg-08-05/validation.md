# PLG-08-05 Verification & Closeout (Map #723, issue #728)

Branch: `wf/723-plg-08-suggestion-starters` (HEAD before this ticket: `c1f3b8b`)
Date: 2026-12-20
Host: Windows 10, worktree `D:\data\.t3\worktrees\Vela\t3-4e32adc7-fe44b9f4c39a871c` (also reachable through the `C:\Users\DELL\.t3\...` junction).

## 1. What Was Tested

| Check | Command | Observed Result |
|---|---|---|
| Plugins E2E flow (targeted) | `cd client && npx playwright test e2e/ui/specs/settings.spec.ts` | **5 passed (1.2m)**, including the new `installs a starter plugin, sends its starter, and uninstalls it` (install `device-checks` -> backend `/api/plugins` shows `pluginId: device-checks` -> welcome starter send -> `user:`/`assistant:` transcript + `remaining_turns === 0` -> uninstall via `window.confirm` -> backend starters empty). |
| Full Playwright suite | `python vela_ci.py ci --with-e2e` (e2e/playwright step) | **60 passed (7.8m)**. |
| Full Playwright suite (clean rerun) | `python vela_ci.py e2e` | **60 passed (4.6m)** - green on the final code state after the `node_modules` repair. |
| Backend pytest | `python vela_ci.py ci --with-e2e` (backend/pytest step) | 813 passed, 1 skipped, **2 failed** - both in `tests/test_vela_ci.py` and both pre-existing on `origin/main` (the tests expect `build_steps("backend")` to be `["pytest", "ruff"]`, but `vela_ci.py` has shipped a `scripts-tests` step for several maps; `git show origin/main:vela_ci.py` contains `scripts-tests` too). |
| Backend scripts-tests | `python vela_ci.py ci --with-e2e` | ok (11/11). |
| Backend ruff (changed lines) | `python vela_ci.py _ruff --base origin/main` | Initially 1 finding (`backend/tests/test_plugins_catalog.py:118 I001` import order, introduced by PLG-08-03). Fixed the import order; rerun: **clean on changed lines, 90 pre-existing findings ignored**. |
| Backend architecture boundaries | `cd backend && uv run pytest tests/test_architecture_boundaries.py tests/test_plugins_catalog.py -q` | **15 passed**. |
| Client arch | `cd client && npm run arch:check` | **0 violations** (334 modules, 1244 dependencies). Must run from the `D:` path - see caveats. |
| Client ESLint | `cd client && npm run lint` | **0 errors**, 3590 warnings (all warning-severity rules are already at warn). Six `vela/no-comments` errors from PLG-08-04 code were removed (comments only). |
| Client typecheck | `cd client && NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit` | **Clean** (113.6 s, ~4.9 GB peak). The default 4 GB heap OOMs on this install - see caveats. |
| Client Jest | `python vela_ci.py ci --with-e2e` (client/jest step) | **183 suites / 2041 tests passed, 1 skipped**; the 23 failed suites are all Playwright `e2e/*.spec.ts` files wrongly collected by Jest on Windows - see caveats. No `__tests__` suite failed. |
| Client Jest coverage lane | `python vela_ci.py ci --with-e2e` (client/jest-coverage step) | **Known pre-existing Windows failure**: `'cuj)\.test\.' is not recognized as an internal or external command` (cmd.exe re-parses the `perf\.(benchmark|cuj)\.test\.` ignore pattern when `npx.cmd` is the launcher). Not caused by this branch; not "fixed" by editing coverage config. |
| Corpus | `python vela_ci.py ci --with-e2e` (corpus step) | **ok (38.9 s)**. |
| Bug registry | `python vela_ci.py bugs` | **green**. |

## 2. What Was NOT Tested (Explicit Gaps)

- **Android / native device lane**: not exercised. This map is web-native (plugin catalog, starter cards, settings UI). Per repo policy the only Android host is the user's laptop and no emulator may run on this box; nothing in this map needs it.
- **Visual baselines**: not regenerated. The only UI edits in this ticket add `testID`s (no visual change), and the canonical baselines are generated in the Linux CI container anyway.

## 3. Bugs Found

- None in product code. No `BUGS.toml` entry was needed.

## 4. Changes In This Ticket

- `client/e2e/ui/specs/settings.spec.ts`: new E2E test covering install -> welcome starter send -> uninstall, with backend truth asserted over HTTP (`GET /api/plugins`) and `window.confirm` handled through Playwright's `dialog` event.
- `client/e2e/ui/COVERAGE.md`: row 11 (Settings Hub) now describes the plugins round-trip. Still exactly 20 numbered rows (`npm run e2e:coverage` constraint).
- `client/e2e/loader.ts`: `resetWorld()` now resets `usePluginStore`.
- `client/store/usePluginStore.ts`: new `reset()` action (bumps the mutation sequence so an in-flight server snapshot cannot hydrate after the reset); removed comments flagged by `vela/no-comments`.
- `client/utils/confirmDestructive.ts`: removed a comment flagged by `vela/no-comments`.
- `client/app/settings/plugins.tsx`: `testID`s `plugin-row-<id>`, `plugin-remove-<pluginId>`, `plugin-toggle-<pluginId>` for stable E2E targeting.
- `backend/tests/test_plugins_catalog.py`: import order fixed (ruff I001).

## 5. Environment Caveats (and how each was handled)

1. **`client/node_modules` was a symlink to another checkout whose install was missing `sql.js`**, so the Expo web bundle could not resolve `sql.js` (`db/e2eAdapter.ts`) and every Playwright spec failed to start. Fixed locally by installing dependencies inside this worktree: `pnpm install --frozen-lockfile` first hit a `llama.rn` postinstall failure (GNU tar on Windows cannot extract `C:\...` paths: `tar (child): Cannot connect to C: resolve failed`), so the install was completed with `pnpm install --frozen-lockfile --ignore-scripts`. The shared install in the other checkout was left untouched. The `llama.rn` native artifacts are Android/iOS-only and irrelevant to the web E2E lane.
2. **`npx tsc` resolved to the decoy `tsc` npm package** because the fresh install did not link a `tsc` bin shim; the shim was restored from the shared install's `.bin/`. Separately, `tsc` needs more than the default 4 GB V8 heap on this install (25,768 files, ~4.9 GB peak), so the gate needs `NODE_OPTIONS=--max-old-space-size=8192`. No repo change was made for either.
3. **Jest collects the Playwright specs on Windows**: `testPathIgnorePatterns` uses `"<rootDir>/e2e/"`, and `<rootDir>` is expanded with backslashes on Windows, so the pattern never matches. Pre-existing on `origin/main` (same pattern there). All 23 failures are `e2e/*` suites; every real Jest suite passes.
4. **`jest-coverage` quoting bug** (pre-existing, documented in the map brief): the `perf\.(benchmark|cuj)\.test\.` pattern goes through `npx.cmd` -> cmd.exe, which treats `|` as a pipe.
5. **`npm run arch:check` fails from the `C:` junction path** (`ENOENT ...client\D:\data\...`) because dependency-cruiser mixes the junction cwd with resolved real paths. Running from `D:\data\...` is clean.
6. **Two stale backend tests** (`tests/test_vela_ci.py`) fail on `origin/main` as well; unrelated to this map.
