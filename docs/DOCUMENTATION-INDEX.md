# JARVIS & Portfolio — documentation index

Canonical reading order for agents and operators (newest first).

| Document                                                                                                                                      | Purpose                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [two-host-production-layout.md](./two-host-production-layout.md)                                                                              | **Current** production URLs (`divyesh` owner + `jarvis` tenants)                 |
| [jarvis-v15-flagship-os-prd.md](./jarvis-v15-flagship-os-prd.md)                                                                              | **Shipped** flagship OS: voice, Tier-1 reads, wiki, Obsidian plugin, HQ terminal |
| [jarvis-v15.1-hud-and-browser-fix-prd.md](./jarvis-v15.1-hud-and-browser-fix-prd.md)                                                          | v15.1 HUD overhaul, 60fps performance, active-session browser agent              |
| [jarvis-v14-agentic-os-prd.md](./jarvis-v14-agentic-os-prd.md)                                                                                | **Shipped** dual-plane ARMS Command Center (tenant + HQ personal/SaaS HQ)        |
| [jarvis-v13-agentic-os-prd.md](./jarvis-v13-agentic-os-prd.md)                                                                                | **Shipped** tenant `/admin` ARMS (skills, artifacts, routers)                    |
| [JARVIS v13 — Three-Plane …](./JARVIS%20v13%20—%20Three-Plane%20SaaS,%20Owner%20HQ%20&%20Multi-Tenant%20Telegram%20(PRD%20+%20System%20De.md) | **Shipped** trust isolation, `owner_api`, Telegram MT (see two-host addendum)    |
| [jarvis-system-design.md](./jarvis-system-design.md)                                                                                          | End-to-end architecture **v1–v15** (§19–§21 for v13–v15)                         |
| [jarvis-v12-prd.md](./jarvis-v12-prd.md)                                                                                                      | Glass-Box, Live Browser, onboarding, SaaS billing (M1–M5)                        |
| [jarvis-v11.1-google-sso-onboarding-prd.md](./jarvis-v11.1-google-sso-onboarding-prd.md)                                                      | Google SSO + waitlist                                                            |
| [jarvis-v11-prd.md](./jarvis-v11-prd.md)                                                                                                      | Self-hosted Docker stack (M1–M6)                                                 |
| [jarvis-v9.1-addendum-a.md](./jarvis-v9.1-addendum-a.md)                                                                                      | Hybrid browser agent & Places                                                    |
| [jarvis-v8-prd.md](./jarvis-v8-prd.md) … [jarvis-v5-prd.md](./jarvis-v5-prd.md)                                                               | Earlier Life OS / Brain / Job Scout eras                                         |
| [jarvis-prd.md](./jarvis-prd.md)                                                                                                              | Baseline isolation & routing rules                                               |

## Repo guides

| Path                                                                                         | Purpose                                         |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| [../README.md](../README.md)                                                                 | Product overview, quick start, commands         |
| [../AGENTS.md](../AGENTS.md)                                                                 | Agent map, CI, architectural invariants         |
| [../backend/README.md](../backend/README.md)                                                 | FastAPI layout, `owner_api`, Alembic, schedules |
| [../src/server/jarvis/README.md](../src/server/jarvis/README.md)                             | TypeScript fallback & test harness              |
| [../infra/cloudflare/setup.md](../infra/cloudflare/setup.md)                                 | Tunnel + Zero Trust (two public hostnames)      |
| [../scripts/job-runner/README.md](../scripts/job-runner/README.md)                           | MacBook Stagehand runner                        |
| [../packages/jarvis-obsidian-plugin/README.md](../packages/jarvis-obsidian-plugin/README.md) | v15 Obsidian plugin bundle (excluded from Next) |

## Migrations (additive chain)

Prisma `prisma/migrations/` and Alembic `backend/alembic/versions/` must stay aligned. Current head: **`0012_jarvis_v15_flagship_os`** (after `0011_jarvis_v14_agentic_os`).
