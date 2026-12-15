# Self-Service Render Deploy + In-Backend Settings Dashboard — Design

Date: 2026-11-21
Status: Approved for spec review (design sections 1–3 accepted)

## Summary

Let a Vela user deploy their own backend to their own Render account from a one-click GitHub button, then configure all environment variables from a small settings page served by the deployed backend itself. No central control plane, no custody of user credentials, no changes to the Android client.

## Goals

- Onboarding from the GitHub repo: one click to create the backend on the user's Render account.
- After first deploy, every setting (API keys, tokens, toggles) is editable from a web dashboard without visiting Render.
- Settings changes take effect through one explicit deploy action.
- The user keeps ownership of their Render account and their database.

## Non-Goals

- Provisioning a database (user brings their own Postgres/Supabase/Neon URL).
- A central hosted dashboard or any server-side storage of user keys by Vela.
- Vercel deployment.
- Full operations dashboard (logs, metrics, deploy history, restart, rollback) — parked for a future wayfinder map.

## Decisions Log

| # | Decision | Choice |
|---|---|---|
| 1 | Account ownership | Bring-your-own Render account |
| 2 | Platform strategy | Deploy system for Render, not Vercel (Vercel runtime can't hold long agent turns) |
| 3 | Key custody | Scoped Render API key stored encrypted in the user's own database |
| 4 | Database | Bring-your-own; no 30-day expiry warning needed |
| 5 | Dashboard location | Inside each deployed backend, served at `/admin` |
| 6 | First deploy | Existing "Deploy to Render" button; two fields in Render |
| 7 | Admin login | Reuse `VELA_API_KEY` (accept that it is also in the Android app) |
| 8 | Apply behavior | Save first, then explicit "Apply changes" (one deploy) |
| 9 | Settings catalog | New manifest file as single source of truth |
| 10 | Admin UI implementation | Standalone HTML + small JS served by the backend |
| 11 | Page scope | Settings form + pending changes + connect-your-app box; ops dashboard parked |

## User Journey

1. User opens the onboarding doc and clicks the existing Deploy to Render button.
2. Render creates the web service from `render.yaml` and prompts for exactly two values: `DATABASE_URL` and `RENDER_API_KEY` (a scoped key: read/write/delete env vars and trigger deploys for this service only).
3. Render deploys. On first boot the backend reads the injected `RENDER_SERVICE_ID`, stores the Render key encrypted in the user's Postgres, then removes the plaintext `RENDER_API_KEY` env var and redeploys once (idempotent; failure leaves the env var and logs a warning).
4. User opens `https://<service>.onrender.com/admin`, enters `VELA_API_KEY`, and sees the settings form built from the manifest. Secret values are masked.
5. User fills in the keys they need, clicks Save (values written to Render, marked pending), then Apply Changes (one Render deploy). Render swaps traffic with zero downtime.
6. The page shows the backend URL and `VELA_API_KEY` so the user can finish configuring the Android app.

## Architecture / Components

1. **`render.yaml`** — trimmed so only `DATABASE_URL` and `RENDER_API_KEY` use `sync: false`. Render preserves env vars omitted from a Blueprint on later syncs, so API-written settings survive.
2. **`backend/admin/env_manifest.json`** — declarative catalog of every variable: `key`, `label`, `help`, `category`, `required`, `secret`, `validation`, `default`. Generated once from `backend/.env.example`, then maintained by hand. Must cover every variable in `.env.example` (enforced by a test).
3. **`backend/admin/render_api.py`** — thin HTTP client for Render API using the injected `RENDER_SERVICE_ID`:
   - `GET /v1/services/{id}/env-vars` — list current values.
   - `PUT /v1/services/{id}/env-vars/{key}` — set one value.
   - `DELETE /v1/services/{id}/env-vars/{key}` — remove bootstrap plaintext key.
   - `POST /v1/services/{id}/deploys` — trigger deploy.
   - `GET /v1/services/{id}/deploys/{deployId}` — status.
4. **`backend/admin/crypto.py`** — Fernet encryption of the Render key using a key derived from `VELA_API_KEY` (`sha256` → urlsafe base64). Ciphertext stored in the existing `system_settings` table under `render_api_key_encrypted`.
5. **`backend/admin/router.py`** — FastAPI router mounted in `backend/agent/main.py`.
6. **`backend/admin/static/admin.html`** — standalone page (HTML + vanilla JS), no build step.

## Data Flow — Changing a Setting

```text
User edits value in /admin
  → PUT /admin/api/settings  (Bearer VELA_API_KEY)
  → backend writes value via Render API PUT env-vars/{key}
  → backend records pending key in system_settings
  → page shows "pending"
  → user clicks Apply Changes
  → POST /admin/api/apply → Render API POST deploys
  → deploy id stored; page polls GET /admin/api/deploy-status
  → Render promotes the new version with zero downtime
```

## HTTP Surface

- `GET /admin` — page shell. Public (contains no secrets); API calls require the key.
- `GET /admin/api/settings` — manifest + current values (secrets masked) + pending keys + deploy status.
- `PUT /admin/api/settings` — body: `{ "values": [{ "key", "value" }] }`; validates against manifest, writes to Render, marks pending.
- `POST /admin/api/apply` — triggers one deploy of all pending changes.
- `GET /admin/api/deploy-status?deploy_id=...`
- `PUT /admin/api/render-key` — replace stored Render key (writes encrypted value, no deploy needed).

All `/admin/api/*` endpoints use the existing `verify_api_key` dependency (`VELA_API_KEY`). On non-Render environments (`RENDER != "true"`) they return 503 with an explanation; local `.env` development remains unchanged.

## Security

- Scoped Render key: env-var read/write/delete + deploy only. Render API keys can grant permissions across resource types throughout a workspace rather than strictly scoping to a single service, so docs warn users about broader workspace access even with scoped keys (and explain the full-access risk if the plan lacks scoped keys).
- Render key never rendered in the UI or logs; masked values only. `[REDACTED]` on any log line containing a manifest `secret` key.
- Admin page shell is public; all data APIs need `VELA_API_KEY` in `sessionStorage`.
- `VELA_API_KEY` reuse is a known tradeoff: it also lives in the Android client, so a leaked app key grants admin access. Accepted by the product owner.
- Key rotation: when `VELA_API_KEY` changes, decrypt the stored Render key with the old derived key and re-encrypt with the new one in the same save request; otherwise configuration becomes unreadable.
- No Vela-operated server holds user keys.

## Error Handling

- Invalid/expired Render key → actionable error + "Replace Render key" form.
- Apply failure → error and link to Render logs (only needed for debugging).
- Concurrent edits → last save wins; pending set is stored in `system_settings`.
- Bootstrap failure → plaintext env var retained; warning logged; retry on next boot.
- Missing required setting → Save is blocked with a validation message; optional keys may stay unset.

## Testing Strategy (TDD — red → green → refactor)

Blackbox-first: the first ticket writes characterization/contract tests with a fake Render API, before production code exists.

- `backend/tests/test_render_admin_blackbox.py` — full HTTP contract: auth gate, Save → pending → Apply → deploy called exactly once, status polling, non-Render 503, key never returned by API or logs.
- `backend/tests/test_env_manifest.py` — manifest covers `.env.example`, validation rules, secret flags.
- `backend/tests/test_render_crypto.py` — encryption round-trip, rotation re-encrypt, tamper detection.
- `backend/tests/test_admin_page_blackbox.py` — Playwright against local FastAPI + fake Render API: masked secrets, pending list, Apply button, connect-your-app box.
- `python vela_ci.py ci` green before any ticket is closed.

## Rollout / Documentation

- Update `README.md` onboarding section and `docs/agents/domain.md` with the two-field deploy + `/admin` flow.
- Update `FACTORY_LEDGER.md`, `LOG.md`, `DECISIONS.md`, and `LEARNINGS.md` per repo conventions.
- Corrections to this design go through the wayfinder map's Decisions-so-far section.

## Out of Scope / Future Wayfinder Map

- Full ops dashboard: live logs, metrics, deploy history, restart, rollback. Parked as a future wayfinder map; not part of this map's tickets.
- Database provisioning, Vercel support, central dashboard, client changes.
