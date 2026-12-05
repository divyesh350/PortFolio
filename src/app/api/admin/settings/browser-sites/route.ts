/**
 * @file route.ts
 * @description Preferences API for per-site browser apply policy.
 *              LinkedIn cannot be saved as auto-apply. Naukri and LinkedIn
 *              require a risk acknowledgement before any mode other than off.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import {
  clearBrowserSitePause,
  listBrowserSiteConfigs,
  saveBrowserSiteConfig,
} from "@/server/jarvis/browser/session-service";
import {
  BROWSER_PROVIDERS,
  BROWSER_SITES,
  type BrowserSiteId,
} from "@/server/jarvis/browser/constants";

const saveSchema = z.object({
  action: z.literal("save"),
  site: z.enum(BROWSER_SITES),
  mode: z.enum(["off", "assist", "auto_with_review"]),
  dailyCap: z.number().int().min(1).max(50),
  provider: z.enum(BROWSER_PROVIDERS),
  profileName: z.string().trim().max(80).optional(),
  riskAcknowledged: z.boolean().optional(),
});

const pauseSchema = z.object({
  action: z.literal("clear_pause"),
  site: z.enum(BROWSER_SITES),
});

async function guard() {
  try {
    await requireAdminSession();
    return null;
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

export async function GET() {
  const denied = await guard();
  if (denied) return denied;
  const sites = await listBrowserSiteConfigs();
  return NextResponse.json({ sites });
}

export async function POST(req: NextRequest) {
  const denied = await guard();
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  const pause = pauseSchema.safeParse(body);
  if (pause.success) {
    await clearBrowserSitePause(pause.data.site as BrowserSiteId);
    return GET();
  }
  const parsed = saveSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid site policy." },
      { status: 400 },
    );
  }
  try {
    await saveBrowserSiteConfig(parsed.data);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Could not save site policy.",
      },
      { status: 400 },
    );
  }
  return GET();
}
