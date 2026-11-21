# Wayfinder 713 — Self-Service Render Deploy + In-Backend Settings Dashboard

Map: [#713 Wayfinder Map: Self-Service Render Deploy + In-Backend Settings Dashboard](https://github.com/parth5012/Vela/issues/713)
Design spec: `docs/superpowers/specs/2026-11-21-render-deploy-control-plane-design.md` (commit 6b7d080)

## Ticket plan

| ID | Issue | Type | Ticket | Depends on |
|----|-------|------|--------|------------|
| RDP-01 | [#714](https://github.com/parth5012/Vela/issues/714) | AFK task | Blackbox test suite for Render deploy control plane | — |
| RDP-02 | [#715](https://github.com/parth5012/Vela/issues/715) | AFK task | Environment manifest + settings catalog | RDP-01 |
| RDP-03 | [#716](https://github.com/parth5012/Vela/issues/716) | AFK task | Encrypted Render key storage + Render API client | RDP-01 |
| RDP-04 | [#717](https://github.com/parth5012/Vela/issues/717) | AFK task | Admin HTTP API (settings, apply, status, key rotation) | RDP-02, RDP-03 |
| RDP-05 | [#718](https://github.com/parth5012/Vela/issues/718) | AFK task | `/admin` page UI | RDP-02, RDP-04 |
| RDP-06 | [#719](https://github.com/parth5012/Vela/issues/719) | AFK task | `render.yaml` trim + onboarding documentation | RDP-03 |
| RDP-07 | [#720](https://github.com/parth5012/Vela/issues/720) | AFK task | E2E verification, standards docs & factory ledger closeout | RDP-05, RDP-06 |

Children are linked as GitHub sub-issues of #713. Dependencies are native GitHub issue dependencies.

## Execution phases

```text
Phase 1: Blackbox contract lock — RDP-01 (intentional RED stage)
Phase 2: Core building blocks — RDP-02, RDP-03 (parallel after RDP-01)
Phase 3: Admin surface — RDP-04, RDP-06 (parallel after RDP-02/03)
Phase 4: Page + closeout — RDP-05 (after RDP-02, RDP-04), RDP-07 (after RDP-05, RDP-06)
```

## Decisions-so-far

- 2026-11-21 — 11 design decisions approved; spec committed as 6b7d080.
- 2026-11-21 — Map created via `gh` CLI; first ticket is blackbox characterization tests; all implementation tickets are AFK with explicit handover sections.

## Out of scope

Full operations dashboard (live logs, metrics, deploy history, restart, rollback) is parked for a future wayfinder map. Also out of scope: database provisioning, Vercel, central dashboard, client changes.
