/**
 * @file route.ts
 * @description Global browser kill switch. Turning it on cancels open sessions immediately.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { pollBrowserWorker } from "@/server/jarvis/browser/session-service";
import { updateBrowserRuntimeSettings } from "@/server/jarvis/voice-settings-repository";

const bodySchema = z.object({ enabled: z.boolean() });

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid kill switch payload." },
      { status: 400 },
    );
  }
  await updateBrowserRuntimeSettings({
    browserKillSwitch: parsed.data.enabled,
  });
  if (parsed.data.enabled) await pollBrowserWorker();
  return NextResponse.json({ ok: true, enabled: parsed.data.enabled });
}
