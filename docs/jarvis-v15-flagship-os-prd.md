# Product Requirements Document (PRD): Project JARVIS v15

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

> **Status:** **Shipped** on the v14 dual-plane ARMS baseline (Dec 2026). Apply migrations **`0012_jarvis_v15_flagship_os`** + Prisma `20261215000000_jarvis_v15_flagship_os` before production.
>
> **Operational addendum (Dec 2026):** v15 ships on the **two-host** layout — owner + portfolio on `divyesh.mezudion.com`, tenants on `jarvis.mezudion.com`. HQ-only APIs (`/api/owner/terminal/*`, Obsidian container) are served on the owner host. See [two-host-production-layout.md](./two-host-production-layout.md).

**Flagship Agentic OS — Full-Duplex Free-Tier Realtime Voice, Voice-Driven HUD Control, Zero-LLM Tier-1 Fast Paths, Autonomous Skill Mining, Karpathy Living Wiki, Native Obsidian Plugin & Owner Sandboxed Terminal**

| Field                | Specification                                                                                                                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Product Name**     | Project JARVIS v15 — Flagship Agentic OS (Market-Leading Release)                                                                                                                                                                       |
| **Baseline**         | Shipped JARVIS v1–v14 ([jarvis-v14-agentic-os-prd.md](./jarvis-v14-agentic-os-prd.md), [jarvis-v13-agentic-os-prd.md](./jarvis-v13-agentic-os-prd.md), [jarvis-system-design.md](./jarvis-system-design.md), [AGENTS.md](../AGENTS.md)) |
| **Cost Philosophy**  | 100% Free-First & Best-Model Default on existing free/BYOK stack; optional paid Live/Murf upgrades                                                                                                                                      |
| **Target hosts**     | Tenants: `jarvis.mezudion.com`. Owner + portfolio + HQ terminal: `divyesh.mezudion.com`. Tenant `/u/[username]` on `jarvis` **untouched**                                                                                               |
| **Sidecar packages** | `kokoro-js` (Web Worker), `@xterm/xterm` (HQ dynamic import only), `packages/jarvis-obsidian-plugin/` (workspace-excluded)                                                                                                              |

## Implementation notes (repo)

- **Migration ordering:** Alembic head after v14 is `0011_jarvis_v14_agentic_os`. Ship v15 additive DDL as **`0012_jarvis_v15_flagship_os.py`** with `down_revision = "0011_jarvis_v14_agentic_os"`, paired with Prisma `prisma/migrations/20261215000000_jarvis_v15_flagship_os/migration.sql`. Do not reuse revision `0008` (billing ledger).
- **Owner sandbox vault:** HQ `jarvis-agent-sandbox` mounts **Owner Personal** `/vault` **read-only**; approved `/workspace` repos remain writable.
- **Skill graduation:** `lifecycleStage` becomes **proven** after **3** successful manual test runs (`testSuccessCount >= 3`) or explicit user override; a **7-day** review reminder is shown in UI (not a hard gate).
- **Feature flags:** New capabilities default on via `JarvisSettings.tier1FastReadsEnabled` / `wikiAutoCompileEnabled`; Live voice remains opt-in (`voiceEngineMode` default `classic`).

## 1. Product vision (six flagship pillars)

1. **3-Mode Voice** — Gemini 3.8 Live ephemeral tokens + Classic hybrid (shipped) + Kokoro-82M local Web Worker TTS.
2. **Voice-Driven HUD (`ui_command`)** — Open brief, calendar, routes, artifacts while voice stays live.
3. **Tier-1 Fast Reads** — 0-LLM Redis/StateSnapshot reads in &lt;60ms; orb-tethered jobs; Runtime Mode pill.
4. **Skill Discovery (“Mine My Week”)** — Voice dump + 30–90d log miner; 7-day graduation lifecycle.
5. **Living Wiki** — `10-Raw/` → `20-Wiki/` → `30-Outputs/` + root `AGENTS.md` (additive vault layout).
6. **Power-user front doors** — Obsidian plugin (`jvp_...` tokens); Owner HQ sandboxed terminal (`/api/owner/terminal/*` on owner host only).

## 2. Zero-regression contract

See blast-radius matrix in the implementation directive: job apply, Life OS writes, vault paths, host isolation (`/api/owner/*` 404 on tenants), `WRITE_SAFE_MODELS`, and monochrome `cd-*` admin styling remain non-negotiable. All v15 subsystems sit behind additive schema, flags, and SSE event extensions.

## 3. Architecture

```mermaid
flowchart TD
    HUD[CommandCenter HUD] --> Tier0[Tier0 Tier1 Fast Router]
    HUD --> Voice[3-Mode Voice]
    Voice --> Tier0
    Tier0 -->|cache hit| UICmd[ui_command SSE]
    Tier0 -->|else| LG[LangGraph]
    LG --> Store[(PG Redis Vault B2)]
```

## 4. Schema (additive)

- **Tenant RLS:** `JarvisApiToken`, `WikiSourceSync`, `LiveVoiceSession`
- **Columns:** `JarvisSkill` lifecycle fields; `JarvisSettings` voice/runtime/wiki/tier1 fields
- **Owner-only:** `OwnerTerminalSession` — `REVOKE ALL` from `jarvis_app`

## 5. Redis keyspace

| Key                                      | Purpose                          |
| ---------------------------------------- | -------------------------------- |
| `t:{tenantId}:jarvis:briefing:latest:v1` | Morning brief (24h TTL)          |
| `t:{tenantId}:jarvis:calendar:agenda:v1` | Today/tomorrow agenda (600s TTL) |
| `t:{tenantId}:jarvis:jobs:active:v1`     | Active job hash (1h TTL)         |
| `t:{tenantId}:jarvis:jobs:events`        | Pub/sub for job SSE              |
| `owner:hq:terminal:ticket:{nonce}`       | Single-use WS ticket (30s)       |

## 6. API surface (additive)

**Tenant / personal bridge:** `POST /api/jarvis/voice/{live-token,live-tool,live-sync}`, `GET /api/jarvis/jobs/stream`, `POST /api/jarvis/skills/discover`, `POST /api/jarvis/skills/{slug}/feedback`, `POST /api/jarvis/vault/wiki/compile`, `GET|POST|DELETE /api/jarvis/tokens`, `GET /api/jarvis/obsidian-plugin/download`.

**Owner HQ only:** `GET|POST|DELETE /api/owner/terminal/sessions`, `WSS /ws/owner/terminal/{sessionId}`.

## 7. Milestones

| Milestone | Deliverables                                                                                             |
| --------- | -------------------------------------------------------------------------------------------------------- |
| **M1**    | `0012` migration, Tier-1 fast reads, `ui_command`, jobs stream, orb nodes, runtime pill                  |
| **M2**    | Live token/tool/sync, Kokoro worker, `LiveCallStageV3`                                                   |
| **M3**    | Skill miner, graduation UI, wiki compiler + Brain wiki node                                              |
| **M4**    | `jvp_` tokens, Obsidian plugin ZIP, `jarvis-agent-sandbox` + terminal drawer                             |
| **M5**    | `tests/jarvis-v15-flagship-os.test.ts`, `backend/tests/test_v15_flagship_os.py`, S12 evals, full CI gate |

Full field-level contracts match the v15 implementation directive (model governance matrix, entitlements, security invariants). See [DOCUMENTATION-INDEX.md](./DOCUMENTATION-INDEX.md).
