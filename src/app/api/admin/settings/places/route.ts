/**
 * @file route.ts
 * @description Admin Google Places key, auth mode, and a place-id-only Test call.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import {
  clearPlacesApiKey,
  getPlacesKeyStatus,
  resolvePlacesApiKey,
  savePlacesApiKey,
} from "@/server/jarvis/places/places-secret-service";
import { testPlacesKey } from "@/server/jarvis/places/places-service";
import {
  getJarvisSettings,
  updateBrowserRuntimeSettings,
} from "@/server/jarvis/voice-settings-repository";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save_key"),
    apiKey: z.string().trim().min(8),
  }),
  z.object({
    action: z.literal("set_mode"),
    placesAuthMode: z.enum(["api_key", "oauth", "auto"]),
    googleCloudProjectId: z.string().trim().max(120).optional(),
  }),
  z.object({
    action: z.literal("test"),
    apiKey: z.string().trim().min(8).optional(),
  }),
]);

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
  const [status, settings] = await Promise.all([
    getPlacesKeyStatus(),
    getJarvisSettings(),
  ]);
  return NextResponse.json({
    key: {
      source: status.source,
      lastFour: status.lastFour,
      updatedAt: status.updatedAt,
    },
    placesAuthMode: settings.placesAuthMode,
    googleCloudProjectId: settings.googleCloudProjectId,
  });
}

export async function POST(req: NextRequest) {
  const denied = await guard();
  if (denied) return denied;
  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid Places payload." },
      { status: 400 },
    );
  }
  if (parsed.data.action === "save_key") {
    await savePlacesApiKey(parsed.data.apiKey);
    return GET();
  }
  if (parsed.data.action === "set_mode") {
    await updateBrowserRuntimeSettings({
      placesAuthMode: parsed.data.placesAuthMode,
      googleCloudProjectId: parsed.data.googleCloudProjectId,
    });
    return GET();
  }
  const apiKey = parsed.data.apiKey || (await resolvePlacesApiKey());
  const result = await testPlacesKey({ apiKey: apiKey || "" });
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}

export async function DELETE() {
  const denied = await guard();
  if (denied) return denied;
  await clearPlacesApiKey();
  return GET();
}
