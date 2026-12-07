/**
 * @file route.ts
 * @description Next.js bridge handler for `/api/admin/life-os/tasks/sync`.
 *              Forwards manual Google Tasks sync requests to the v11 FastAPI backend
 *              (`FASTAPI_INTERNAL_URL`) when accessed outside Caddy reverse proxy.
 *
 * @responsibilities
 * - Enforce admin authentication via `proxyLifeOsToFastApi()`.
 * - Forward GET/POST sync calls to FastAPI with cookie propagation.
 * - Return clean JSON fallback / HTTP 503 if FastAPI backend URL is not configured.
 *
 * @dependencies
 * - next/server: NextRequest
 * - @/server/jarvis/life-os/api-helpers: proxyLifeOsToFastApi
 *
 * @usedBy
 * - src/components/admin/life-os/workspace-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-12-07
 */

import type { NextRequest } from "next/server";
import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function GET() {
  return proxyLifeOsToFastApi({
    path: "/api/admin/life-os/tasks/sync",
    contextLabel: "GET /api/admin/life-os/tasks/sync",
    fallbackWhenUnconfigured: {
      connected: false,
      lastSyncAt: null,
      counts: { synced: 0, pendingPush: 0, error: 0 },
    },
  });
}

export async function POST(req: NextRequest) {
  const qs =
    req.nextUrl.searchParams.get("fullResync") === "true"
      ? "?fullResync=true"
      : "";
  return proxyLifeOsToFastApi({
    method: "POST",
    path: `/api/admin/life-os/tasks/sync${qs}`,
    contextLabel: "POST /api/admin/life-os/tasks/sync",
    unconfiguredMessage:
      "FastAPI backend (FASTAPI_INTERNAL_URL) is required for two-way Google Tasks sync.",
  });
}
