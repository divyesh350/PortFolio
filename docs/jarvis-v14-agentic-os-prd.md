# Product Requirements Document (PRD): Project JARVIS v14

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

> **Status:** **Shipped** on the v13 three-plane + tenant ARMS baseline (Dec 2026). Apply migrations `0011_jarvis_v14_agentic_os` + Prisma `20261214000000_jarvis_v14_agentic_os` before production. **Successor:** [jarvis-v15-flagship-os-prd.md](./jarvis-v15-flagship-os-prd.md).
>
> **Operational addendum (Dec 2026):** Production uses **two public hostnames** — owner on `divyesh.mezudion.com` (`PUBLIC_HOST` = `HQ_HOST`), tenants on `jarvis.mezudion.com`. See [two-host-production-layout.md](./two-host-production-layout.md). Tables below that reference `hq.mezudion.com` describe the original v14 hostname; substitute `divyesh.mezudion.com` for owner modes.

**Dual-Plane Agentic OS Command Center, Radial Artifacts Ring, Headless Skills Deck & Router-First Second Brain (ARMS Upgrade)**

| Field            | Specification                                                                                                                                                                                                                                                                                            |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Product Name** | Project JARVIS v14 — Dual-Plane Agentic OS Command Center                                                                                                                                                                                                                                                |
| **Baseline**     | Shipped JARVIS v13 ([jarvis-v13-agentic-os-prd.md](./jarvis-v13-agentic-os-prd.md), [Three-Plane PRD](./JARVIS%20v13%20—%20Three-Plane%20SaaS,%20Owner%20HQ%20&%20Multi-Tenant%20Telegram%20(PRD%20+%20System%20De.md), [jarvis-system-design.md](./jarvis-system-design.md), [AGENTS.md](../AGENTS.md)) |
| **Planes**       | Tenants: `jarvis.mezudion.com`. Owner (portfolio + personal + HQ): `divyesh.mezudion.com` (`HQ_HOST` = `PUBLIC_HOST`).                                                                                                                                                                                   |
| **Theme**        | Dark monochrome `cd-*` tokens only (`tests/jarvis-v10-ui-monochrome.test.ts` green)                                                                                                                                                                                                                      |
| **Grid**         | `react-grid-layout` ^2.4.0 with `useContainerWidth` / mounted gating                                                                                                                                                                                                                                     |

## Implementation notes (repo)

- **Migration ordering:** Alembic head after v13 is `0010_jarvis_v13_agentic_os`. Ship v14 additive DDL as **`0011_jarvis_v14_agentic_os.py`** with `down_revision = "0010_jarvis_v13_agentic_os"`, paired with Prisma `prisma/migrations/20261214000000_jarvis_v14_agentic_os/migration.sql`. Do not reuse a `0007` revision id (that chain slot is `0007_telegram_links`).
- **HQ Personal OS bridge (approved):** Owner Personal **HQ shell** hydrates via **`GET /api/owner/personal/command-center`** on `owner_api:8001` (sets `app.current_tenant_id=default` server-side). Owner **daily** personal OS also uses `/admin` on `divyesh.mezudion.com` with `api:8000`. SaaS HQ mode uses **`GET /api/owner/command-center`** only.
- **Starter skill slug:** Tenant seed skill `vault-cleanup` replaces the v13 `workspace-cleanup` slug; existing folders remain scannable.

## 1. Executive summary

JARVIS v14 adds one shared `AgenticCommandCenter.tsx` with `plane: "tenant" | "owner_personal" | "owner_hq"`:

| Mode           | Host                                                    | APIs                                     | Layout persistence                       |
| -------------- | ------------------------------------------------------- | ---------------------------------------- | ---------------------------------------- |
| Tenant         | `jarvis.mezudion.com`                                   | `api:8000`                               | `JarvisSettings.commandCenterLayoutJson` |
| Owner Personal | `divyesh.mezudion.com` (`/admin` + `/hq?mode=personal`) | `api:8000` + `owner_api` personal bridge | `JarvisSettings` (`tenantId=default`)    |
| Owner SaaS HQ  | `divyesh.mezudion.com` `/hq?mode=hq`                    | `owner_api:8001` only                    | `OwnerDashboardConfig.ownerHqLayoutJson` |

ARMS: headless `90-Skills/**/SKILL.md`, unified `JarvisArtifact` + `OwnerOpsArtifact`, router-first `JARVIS.md` + `00-Routers/*.md`, routine `ScheduleWindow.skillSlug` binding, Telegram `/skill` + owner `/hq skill`.

## 2–7. Specifications

Full field-level contracts match the v14 implementation directive (widgets matrix, entitlements, Redis keyspace, API routes, security invariants, file map, M1→M4 milestones). See also v13 ARMS sections in [jarvis-v13-agentic-os-prd.md](./jarvis-v13-agentic-os-prd.md) for shared widget and runner behavior retained in v14.

### Non-negotiable security

- `/api/owner/*` → 404 on `APP_HOST` only (`jarvis.mezudion.com`).
- `jarvis_app` role: **no** DML on `OwnerDashboardConfig`, `OwnerOpsSkill`, `OwnerOpsArtifact`.
- Artifact HTML preview: CSP `default-src 'none'`, iframe **without** `allow-same-origin`.
- `gmail.send` remains hard-blocked; owner `tenant-error-triage` is consent-gated.

## 8. Milestones

| Milestone | Deliverables                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------- |
| **M1**    | `0011` migration, `sizeBytes` quota, owner ops tables + REVOKE, artifact backfill, router index         |
| **M2**    | Entitlements, owner skills runner, schedule skill dispatch, Telegram skill commands                     |
| **M3**    | Dual-plane UI, HQ widgets, personal bridge, `VaultSkillEditorDrawer`, CSP previews                      |
| **M4**    | `tests/jarvis-v14-agentic-os.test.ts`, `backend/tests/test_v14_dual_plane_arms.py`, S11 evals, CI gates |
