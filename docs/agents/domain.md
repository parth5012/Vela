# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`CONTEXT.md`** at the repo root, or
- **`CONTEXT-MAP.md`** at the repo root if it exists — it points at one `CONTEXT.md` per context. Read each one relevant to the topic.
- **`docs/adr/`** — read ADRs that touch the area you're about to work in. In multi-context repos, also check `src/<context>/docs/adr/` for context-scoped decisions.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

Single-context repo (most repos):

```
/
├── CONTEXT.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

Multi-context repo (presence of `CONTEXT-MAP.md` at the root):

```
/
├── CONTEXT-MAP.md
├── docs/adr/                          ← system-wide decisions
└── src/
    ├── ordering/
    │   ├── CONTEXT.md
    │   └── docs/adr/                  ← context-specific decisions
    └── billing/
        ├── CONTEXT.md
        └── docs/adr/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `CONTEXT.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal — either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0007 (event-sourced orders) — but worth reopening because…_

## Self-Service Deployment Ownership Model

Vela uses a strict single-tenant, self-service deployment model with **zero Vela-operated control plane or credential custody**:

- **Owner's Render account**: The Owner deploys the backend directly into their own Render account via `render.yaml`.
- **Owner's PostgreSQL database (bring-your-own URL)**: `render.yaml` does not provision a database service; the Owner supplies `DATABASE_URL` pointing to their own PostgreSQL database.
- **Encrypted custody of `RENDER_API_KEY`**: During first-boot bootstrap (`backend/admin/bootstrap.py`), the backend encrypts the Owner's scoped `RENDER_API_KEY` (derived from `VELA_API_KEY` via `backend/admin/crypto.py`) and stores the ciphertext in `system_settings` inside the Owner's own PostgreSQL database (`render_api_key_encrypted`), then deletes the plaintext `RENDER_API_KEY` env var from Render.
- **No central control plane**: All `/admin` configuration and deploy triggers (`backend/admin/router.py`) execute directly from the Owner's deployed backend against the Render API using the Owner's stored credentials—no Vela-hosted server ever holds Owner keys or proxies deployments.
