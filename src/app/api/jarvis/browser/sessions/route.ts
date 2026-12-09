/**
 * @file route.ts
 * @description Admin list & launch endpoint for browser sessions.
 *              Forwards to FastAPI (`FASTAPI_INTERNAL_URL`) when configured;
 *              enforces SSRF validation & returns structured `errorDiagnostic` on fallback.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { requireAdminSession } from "@/server/auth/session";
import { isPrismaMissingSchemaError } from "@/server/db/prisma";
import { listBrowserSessions } from "@/server/jarvis/browser/session-service";
import { validateExternalHttpUrl } from "@/server/net/ssrf-guard";

const SESSION_COOKIE = "portfolio_admin_session";

const startSessionSchema = z.object({
  url: z.string().min(4).max(2000),
  site: z.string().max(120).optional(),
  mode: z.string().max(32).optional(),
  sessionKind: z.string().max(32).optional(),
  goalPrompt: z.string().max(1000).optional(),
  jobApplicationId: z.string().max(120).optional(),
  requestedProvider: z.string().max(40).optional(),
});

export async function GET(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const fastApiBase = getFastApiBaseUrl();
  const activeOnly = req.nextUrl.searchParams.get("active") === "1";

  if (fastApiBase) {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    try {
      const upstream = await fetch(
        `${fastApiBase}/api/jarvis/browser/sessions${activeOnly ? "?active=1" : ""}`,
        {
          headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : {},
          cache: "no-store",
        },
      );
      const data = await upstream.json().catch(() => ({ sessions: [] }));
      return NextResponse.json(data, { status: upstream.status });
    } catch {
      return NextResponse.json({ sessions: [] });
    }
  }

  try {
    const sessions = await listBrowserSessions(activeOnly);
    return NextResponse.json({ sessions });
  } catch (err) {
    if (isPrismaMissingSchemaError(err)) {
      return NextResponse.json({ sessions: [] });
    }
    throw err;
  }
}

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = startSessionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid browser session payload.",
        errorDiagnostic: {
          code: "BROWSER_INVALID_PAYLOAD",
          title: "Invalid Browser Request",
          explanation:
            parsed.error.issues[0]?.message ?? "Provide a valid target URL.",
        },
      },
      { status: 400 },
    );
  }

  const urlCheck = validateExternalHttpUrl(parsed.data.url);
  if (!urlCheck.ok) {
    return NextResponse.json(
      {
        error: urlCheck.reason,
        errorDiagnostic: {
          code: "BROWSER_SSRF_BLOCKED",
          title: "Blocked Unsafe Browser Target",
          explanation: urlCheck.reason,
          remediationAction: {
            label: "Check Browser Settings",
            type: "navigate",
            route: "/admin/settings",
          },
        },
      },
      { status: 400 },
    );
  }

  const fastApiBase = getFastApiBaseUrl();
  if (!fastApiBase) {
    return NextResponse.json(
      {
        error:
          "Docker browser worker requires FastAPI backend (FASTAPI_INTERNAL_URL).",
        errorDiagnostic: {
          code: "FASTAPI_WORKER_REQUIRED",
          title: "Docker Browser Worker Not Connected",
          explanation:
            "Interactive Docker Chromium sessions require the FastAPI + ARQ worker stack. You can open this link directly in your own browser instead.",
          remediationAction: {
            label: "Open in My Browser",
            type: "open_external",
            url: urlCheck.url.toString(),
          },
        },
      },
      { status: 503 },
    );
  }

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  try {
    const upstream = await fetch(`${fastApiBase}/api/jarvis/browser/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}),
      },
      body: JSON.stringify(parsed.data),
      cache: "no-store",
    });
    const data = await upstream.json().catch(() => ({}));
    return NextResponse.json(data, { status: upstream.status });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unable to reach FastAPI worker.";
    return NextResponse.json(
      {
        error: message,
        errorDiagnostic: {
          code: "FASTAPI_UNREACHABLE",
          title: "Docker Browser Worker Unreachable",
          explanation: message,
          remediationAction: {
            label: "Open in My Browser",
            type: "open_external",
            url: urlCheck.url.toString(),
          },
        },
      },
      { status: 503 },
    );
  }
}
