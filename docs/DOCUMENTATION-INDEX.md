# JARVIS & Portfolio — documentation index

See [the v17 review](./jarvis-v17-review.md) for changes and outstanding requirements since [the system design baseline](./jarvis-system-design.md#22-current-product-how-every-feature-works). The migration head is **`0029_task_review_graph`**.

Older PRDs are release snapshots. They describe the design at that version. They are not the running architecture.

## Read this first

| Document                                                                         | Purpose                                                                               |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [jarvis-system-design.md](./jarvis-system-design.md)                             | **Current** feature behavior in §22. Sections 1–21 are the v1–v15 lineage.            |
| [jarvis-frameworks-approvals-prd-v3.md](./jarvis-frameworks-approvals-prd-v3.md) | Frameworks, editable approvals, and browser integration requirements.                 |
| [jarvis-v3-baseline.md](./jarvis-v3-baseline.md)                                 | v3 CI, dependency, and duplicate-path inventory.                                      |
| [jarvis-v3-acceptance.md](./jarvis-v3-acceptance.md)                             | v3 A/T/F/PR evidence. Not a rollout or improvement claim.                             |
| [jarvis-v3-swarm-eval.md](./jarvis-v3-swarm-eval.md)                             | Why the read-only swarm stays on ARQ.                                                 |
| [two-host-production-layout.md](./two-host-production-layout.md)                 | **Current** hosts: `divyesh` portfolio + CMS, `jarvis` JARVIS OS. One API on `:8000`. |
| [../README.md](../README.md)                                                     | Product overview, quick start, commands                                               |
| [../backend/README.md](../backend/README.md)                                     | FastAPI layout, routes, scheduler, worker                                             |
| [../AGENTS.md](../AGENTS.md)                                                     | Agent map and invariants                                                              |
| [jarvis-decision-intelligence.md](./jarvis-decision-intelligence.md)             | Perplexity Decider V1.3 routing layer (shadow default)                                |

## Historical PRDs (newest snapshot first)

| Document                                                                                                                                      | Snapshot                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| [jarvis-v15.1-hud-and-browser-fix-prd.md](./jarvis-v15.1-hud-and-browser-fix-prd.md)                                                          | HUD overhaul and browser-agent fix plan on the v15 baseline       |
| [jarvis-v15-flagship-os-prd.md](./jarvis-v15-flagship-os-prd.md)                                                                              | Flagship OS: Gemini Live, Kokoro, Tier-1 reads, wiki, HQ terminal |
| [jarvis-v14-agentic-os-prd.md](./jarvis-v14-agentic-os-prd.md)                                                                                | Dual-plane ARMS Command Center                                    |
| [jarvis-v13-agentic-os-prd.md](./jarvis-v13-agentic-os-prd.md)                                                                                | Tenant `/admin` ARMS                                              |
| [JARVIS v13 — Three-Plane …](./JARVIS%20v13%20—%20Three-Plane%20SaaS,%20Owner%20HQ%20&%20Multi-Tenant%20Telegram%20(PRD%20+%20System%20De.md) | Three-plane trust model and multi-tenant Telegram                 |
| [jarvis-v12-prd.md](./jarvis-v12-prd.md)                                                                                                      | Glass-Box, Live Browser, onboarding, billing                      |
| [jarvis-v11.1-google-sso-onboarding-prd.md](./jarvis-v11.1-google-sso-onboarding-prd.md)                                                      | Google SSO and waitlist                                           |
| [jarvis-v11-prd.md](./jarvis-v11-prd.md)                                                                                                      | Self-hosted Docker stack (M1–M6)                                  |
| [jarvis-v9.1-addendum-a.md](./jarvis-v9.1-addendum-a.md)                                                                                      | Hybrid browser agent and Places                                   |
| [jarvis-v8-prd.md](./jarvis-v8-prd.md) … [jarvis-v5-prd.md](./jarvis-v5-prd.md)                                                               | Life OS, Brain, Job Scout, self-training                          |
| [jarvis-prd.md](./jarvis-prd.md)                                                                                                              | Baseline routing and isolation rules                              |

`docs/superpowers/` holds the December 2026 v12 milestone plans. Treat them as implementation notes for that release.

## Repo guides

| Path                                                         | Purpose                                 |
| ------------------------------------------------------------ | --------------------------------------- |
| [../infra/cloudflare/setup.md](../infra/cloudflare/setup.md) | Tunnel and Access for the two hostnames |
| [neon-singapore-cutover.md](./neon-singapore-cutover.md)     | Neon region cutover runbook             |

## Migrations

Prisma `prisma/migrations/` and Alembic `backend/alembic/versions/` stay aligned.

| Head                               | Adds                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------- |
| `0013_neural_core_telemetry`       | `JarvisExecutionRun`, `JarvisToolCallEvent`                               |
| `0014_jarvis_v16_multiagent_vault` | Provider-secret reshape, Gmail triage, rotation policy, candidate profile |
| `0015_jarvis_chat_sessions`        | `JarvisChatSession`, `JarvisMessage.sessionId`                            |
| `0020_jarvis_dependable_assistant` | Tenant/owner scoping, typed memory metadata, tombstones                   |
| `0021_v16_w1_isolation_tasks`      | Isolation, `ActionOperation`, durable tasks, `LlmUsageEvent`              |
| `0022_jarvis_decision`             | `JarvisDecisionEvent`; `modelPreferences.decision` settings               |
| `0023_embedding_health`            | Embedding health and retry columns                                        |
| `0024_task_dependencies`           | Task scheduling fields and `TaskDependency`                               |
| `0025_drop_persona_single_active`  | Drops `idx_persona_single_active`                                         |
| `0026_skill_learning`              | Skill versions, learning episodes, evaluation results                     |
| `0027_skill_learning_rls`          | FORCE RLS on `SkillVersion`, `LearningEpisode`, `EvaluationResult`        |
| `0028_editable_approvals`          | Proposal drafts, revision binding, and `editableApprovalsEnabled`         |
| **`0029_task_review_graph`**       | `JarvisWorkflowThread` and LangGraph checkpoint tables                    |
