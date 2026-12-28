# JARVIS 2.0 — Operator Runbook

## Environment variables (names only; never commit secrets)

| Variable                                                          | Default                                        | Purpose                                                            |
| ----------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------ |
| `JARVIS_AGENT_RUNTIME`                                            | `v1`                                           | Active turn runtime (`v1` legacy facade or `v2` LangGraph runtime) |
| `JARVIS_AGENT_V2_SHADOW`                                          | `false`                                        | Read-only decision shadow comparison mode                          |
| `JARVIS_AGENT_MAX_FOREGROUND_SECONDS`                             | `30`                                           | Soft foreground budget before delegating                           |
| `JARVIS_AGENT_MAX_BACKGROUND_SECONDS`                             | `600`                                          | Specialist task execution ceiling                                  |
| `JARVIS_AGENT_MAX_STEPS`                                          | `32`                                           | Graph step cap per run                                             |
| `JARVIS_AGENT_MAX_TOOL_CALLS`                                     | `24`                                           | Tool invocation cap per run                                        |
| `JARVIS_AGENT_MAX_BACKGROUND_CONCURRENCY`                         | `2`                                            | Background task slots on small host                                |
| `JARVIS_AGENT_MAX_ATTEMPTS`                                       | `3`                                            | Retry ceiling per delegated task                                   |
| `JARVIS_TASK_HEARTBEAT_SECONDS`                                   | `15`                                           | Worker lease heartbeat cadence                                     |
| `JARVIS_EVENT_RETENTION_DAYS`                                     | `14`                                           | `JarvisEventJournal` retention window (keeps DB `<= 1 GB`)         |
| `JARVIS_COMPOSIO_ENABLED`                                         | `false`                                        | Optional external Composio connector gate                          |
| `PUBLIC_HOST` / `JARVIS_HOST`                                     | `divyesh.mezudion.com` / `jarvis.mezudion.com` | Allowed hosts for `proxy.ts` and `CsrfOriginMiddleware`            |
| `TENANT_JWT_KEY` / `TRUST_PROXY_HEADERS` / `FASTAPI_INTERNAL_URL` | —                                              | Tenant auth & Next.js -> FastAPI proxy                             |
| `JARVIS_TRUSTED_PRIVATE_PROVIDERS` / `GEMINI_BILLING_CONFIRMED`   | —                                              | Explicit allowlist for private prompt processing                   |

## Migration & rollout sequence

1. **Snapshot DB first:** Run tested `pg_dump` backup to Backblaze B2 before any production migration.
2. **Audit scopes (read-only):**
   ```bash
   (cd backend && uv run python scripts/audit_memory_scopes.py --format markdown)
   ```
   Review counts for `(tenantId='default', ownerId='default')` vs SSO `sub` accounts. Do **not** auto-reassign ambiguous legacy rows.
3. **Apply additive migration (`0030_jarvis_v2_agent_runtime`):**
   - Prisma owns deployment DDL: `pnpm exec prisma migrate deploy` (rehearse on disposable PG17 first with `bash scripts/verify-db-migrations.sh`).
   - Verify single Alembic head: `(cd backend && uv run alembic heads)` -> `0030_jarvis_v2_agent_runtime (head)`.
4. **Keep flag off on initial deploy (`JARVIS_AGENT_RUNTIME=v1`), verify health checks:**
   - `GET /api/health`
   - `GET /api/jarvis/memory/stats`
   - `GET /api/jarvis/tasks`
   - `GET /api/jarvis/agents`
   - `GET /api/jarvis/events?after=0`
5. **Opt in gradually:** Enable `JARVIS_AGENT_V2_SHADOW=true` first, verify zero errors/disagreements, then enable `JARVIS_AGENT_RUNTIME=v2` for owner review.

## Rollback

- **Application rollback (zero data loss):** Set `JARVIS_AGENT_RUNTIME=v1` and restart `api` and `worker`. All `0030` tables/columns are additive and ignored by `v1`.
- **Database rollback:** Restore the pre-upgrade snapshot on a separate DB if ever required (never drop live tables containing new user data).

## Compose validation

```bash
CLOUDFLARE_TUNNEL_TOKEN=test docker compose config -q
```

Note: `postgres` now binds `127.0.0.1:5432:5432` (loopback only). Do not expose `3000`, `8000`, or `5432` on `0.0.0.0`.
