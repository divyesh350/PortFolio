# Divyesh Bakaraniya — 3D Portfolio + Admin

Next.js 16 portfolio with Three.js (Iron Man Mark 85), GSAP/Lenis motion, and an admin panel for projects & skills. Production database: **Neon PostgreSQL**. Hosting: **Vercel**.

## Quick start

```bash
cp .env.example .env
# Set Neon DATABASE_URL (+ DIRECT_DATABASE_URL for migrations)
pnpm install
pnpm db:generate
pnpm db:migrate   # against Neon or docker compose
pnpm db:seed
pnpm dev
```

- Portfolio: [http://localhost:3000](http://localhost:3000)
- Admin: [http://localhost:3000/admin/login](http://localhost:3000/admin/login)

## Neon setup

1. Create a project at [neon.tech](https://neon.tech).
2. Use the **pooled** connection string for `DATABASE_URL` (serverless / Vercel).
3. Use the **direct** connection string for `DIRECT_DATABASE_URL` (Prisma migrate & seed).
4. Both should include `?sslmode=require`.

## Vercel deployment

`vercel.json` build runs **migrate deploy + idempotent seed** via `scripts/vercel-build.mjs`, then `next build`.

Set in Vercel **Environment Variables**:

| Variable                                         | Purpose                                                |
| ------------------------------------------------ | ------------------------------------------------------ |
| `DATABASE_URL`                                   | Pooled Neon URL (runtime)                              |
| `DIRECT_DATABASE_URL` or `DATABASE_URL_UNPOOLED` | Direct URL for build-time migrate/seed                 |
| `AUTH_SECRET`                                    | JWT signing (min 32 chars)                             |
| `NEXT_PUBLIC_APP_URL`                            | Canonical site URL                                     |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`    | Used only when creating the first admin user on deploy |
| `SKIP_DB_DEPLOY`                                 | Optional `1` to skip migrate/seed on that environment  |

Manual DB sync (same as deploy seed):

```bash
pnpm db:deploy
```

## Optional local Postgres

```bash
docker compose up -d
```

See comments in `docker-compose.yml` — production uses Neon, not Docker.

## Docs for AI agents

- [AGENTS.md](./AGENTS.md) — project map and conventions
- [.cursor/rules/](./.cursor/rules/) — Cursor rules (architecture, Neon/Vercel)

## 3D model

GLB extracted from `docs/Divyesh Bakaraniya – Full-Stack & AI Engineer.html`:

```bash
pnpm extract:model
```

Sketchfab credit remains in the site footer (CC BY 4.0).
