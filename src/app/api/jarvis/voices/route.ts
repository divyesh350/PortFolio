/**
 * @file route.ts
 * @description Admin-only endpoint for listing available Murf Falcon 2.1 / Edge voices and
 *              persisting the selected JarvisSettings voice preference.
 *
 * @responsibilities
 * - Enforce admin JWT session via requireAdminSession().
 * - GET: Return merged voice list (Murf Falcon 2.1 + curated presets + Edge fallback) and current JarvisSettings.
 * - PATCH: Validate and update JarvisSettings (activeVoiceProvider, activeVoiceId, voiceCallAutoSend).
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/voice-service.ts: listAvailableVoices
 * - src/server/jarvis/voice-settings-repository.ts: getJarvisSettings, updateJarvisSettings
 * - src/server/validators/provider-secret.schema.ts: updateJarvisVoiceSettingsSchema
 *
 * @usedBy
 * - src/hooks/use-live-voice-call.ts
 * - src/components/admin/jarvis/voice-orb.tsx
 * - src/components/admin/jarvis/live-call-drawer.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { listAvailableVoices } from "@/server/jarvis/voice-service";
import {
  getJarvisSettings,
  updateJarvisSettings,
} from "@/server/jarvis/voice-settings-repository";
import { updateJarvisVoiceSettingsSchema } from "@/server/validators/provider-secret.schema";

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const [voices, settings] = await Promise.all([
      listAvailableVoices(),
      getJarvisSettings(),
    ]);
    return NextResponse.json(
      { voices, settings },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to load voice list.",
      },
      { status: 500 },
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const parsed = updateJarvisVoiceSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ??
            "Invalid voice settings payload.",
        },
        { status: 400 },
      );
    }

    const settings = await updateJarvisSettings(parsed.data);
    return NextResponse.json(
      { settings },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to update voice settings.",
      },
      { status: 500 },
    );
  }
}
