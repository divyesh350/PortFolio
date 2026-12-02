/**
 * @file route.ts
 * @description Admin Google Workspace OAuth2 status, client credential vault, connectivity probe,
 *              and disconnect endpoints (`/api/admin/settings/google`).
 *
 * @responsibilities
 * - Authenticate admin sessions via `requireAdminSession()`.
 * - Return sanitized status without leaking `google_client_secret` or `google_refresh_token`.
 * - Save AES-256-GCM encrypted `google_client_id` & `google_client_secret`.
 * - Probe live Google Calendar/Userinfo read connectivity via `googleAuthorizedFetch`.
 * - Disconnect OAuth (`scope="connection"`) or wipe client credentials (`scope="all"`).
 *
 * @dependencies
 * - next/server, zod
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/google/google-auth
 *
 * @usedBy
 * - src/components/admin/settings/google-workspace-card.tsx
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import {
  clearGoogleWorkspaceCredentials,
  getGoogleWorkspaceStatus,
  GoogleAuthError,
  googleAuthorizedFetch,
  saveGoogleClientCredentials,
} from "@/server/jarvis/google/google-auth";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save_credentials"),
    google_client_id: z.string().trim().optional(),
    google_client_secret: z.string().trim().optional(),
  }),
  z.object({
    action: z.literal("test"),
  }),
]);

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const status = await getGoogleWorkspaceStatus();
    return NextResponse.json({ status });
  } catch (err) {
    console.error("[GET /api/admin/settings/google] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load Google Workspace status." },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Invalid Google Workspace payload.",
      },
      { status: 400 },
    );
  }

  try {
    if (parsed.data.action === "save_credentials") {
      const status = await saveGoogleClientCredentials({
        clientId: parsed.data.google_client_id,
        clientSecret: parsed.data.google_client_secret,
      });
      return NextResponse.json({ success: true, status });
    }

    const startMs = performance.now();
    const res = await googleAuthorizedFetch(
      "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=3",
    );
    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      return NextResponse.json(
        {
          ok: false,
          error:
            errBody?.error?.message ||
            `Google Calendar probe failed (HTTP ${res.status}).`,
        },
        { status: 400 },
      );
    }
    const status = await getGoogleWorkspaceStatus();
    return NextResponse.json({
      ok: true,
      connectedEmail: status.connectedEmail,
      latencyMs: Math.round(performance.now() - startMs),
      status,
    });
  } catch (err) {
    const message =
      err instanceof GoogleAuthError
        ? err.message
        : err instanceof Error
          ? err.message
          : "Google Workspace request failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as {
    scope?: string;
  } | null;
  const scope = body?.scope === "all" ? "all" : "connection";

  try {
    const status = await clearGoogleWorkspaceCredentials({ scope });
    return NextResponse.json({ success: true, status });
  } catch (err) {
    console.error("[DELETE /api/admin/settings/google] Failed:", err);
    return NextResponse.json(
      { error: "Failed to disconnect Google Workspace." },
      { status: 500 },
    );
  }
}
