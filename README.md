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

`vercel.json` configures:

- `buildCommand`: `prisma generate && next build`
- Region: `bom1`
- Long cache for `/models/*`

Set in Vercel **Environment Variables**: `DATABASE_URL`, `DIRECT_DATABASE_URL` (for build/migrate jobs if needed), `AUTH_SECRET`, `NEXT_PUBLIC_APP_URL`.

After first deploy, run migrations against Neon:

```bash
DIRECT_DATABASE_URL="..." pnpm exec prisma migrate deploy
pnpm db:seed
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