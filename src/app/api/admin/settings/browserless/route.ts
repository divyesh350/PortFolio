/**
 * @file route.ts
 * @description Admin Browserless token, proxy, region, and Test button.
 *              Responses never include the full token. A failed test is not stored as verified.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import {
  BROWSERLESS_PROXY_KIND,
  BROWSERLESS_TOKEN_KIND,
  clearBrowserlessSecret,
  getBrowserlessKeyStatus,
  resolveBrowserlessToken,
  saveBrowserlessSecret,
  testBrowserlessToken,
} from "@/server/jarvis/browser/browserless-secret-service";
import {
  getJarvisSettings,
  updateBrowserRuntimeSettings,
} from "@/server/jarvis/voice-settings-repository";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    token: z.string().trim().min(8).optional(),
    proxy: z.string().trim().optional(),
    region: z.enum(["sfo", "lon", "ams"]).optional(),
    sessionMinutes: z.number().int().min(2).max(60).optional(),
    monthlyUnitCap: z.number().int().min(100).max(1_000_000).optional(),
  }),
  z.object({
    action: z.literal("test"),
    token: z.string().trim().min(8).optional(),
    region: z.enum(["sfo", "lon", "ams"]).optional(),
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
    getBrowserlessKeyStatus(),
    getJarvisSettings(),
  ]);
  return NextResponse.json({
    status: {
      configured: status.configured,
      token: {
        source: status.token.source,
        lastFour: status.token.lastFour,
        updatedAt: status.token.updatedAt,
      },
      proxy: {
        source: status.proxy.source,
        lastFour: status.proxy.lastFour,
        updatedAt: status.proxy.updatedAt,
      },
    },
    region: settings.browserlessRegion,
    sessionMinutes: settings.browserSessionMinutes,
    monthlyUnitCap: settings.browserMonthlyUnitCap,
  });
}

export async function POST(req: NextRequest) {
  const denied = await guard();
  if (denied) return denied;
  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid Browserless payload." },
      { status: 400 },
    );
  }
  if (parsed.data.action === "save") {
    if (parsed.data.token) {
      await saveBrowserlessSecret(BROWSERLESS_TOKEN_KIND, parsed.data.token);
    }
    if (parsed.data.proxy) {
      await saveBrowserlessSecret(BROWSERLESS_PROXY_KIND, parsed.data.proxy);
    }
    await updateBrowserRuntimeSettings({
      browserlessRegion: parsed.data.region,
      browserSessionMinutes: parsed.data.sessionMinutes,
      browserMonthlyUnitCap: parsed.data.monthlyUnitCap,
    });
    return GET();
  }
  const settings = await getJarvisSettings();
  const token = parsed.data.token || (await resolveBrowserlessToken());
  const result = await testBrowserlessToken({
    token: token || "",
    region: parsed.data.region || settings.browserlessRegion || "lon",
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}

export async function DELETE(req: NextRequest) {
  const denied = await guard();
  if (denied) return denied;
  const kind = new URL(req.url).searchParams.get("kind");
  if (kind === "proxy") await clearBrowserlessSecret(BROWSERLESS_PROXY_KIND);
  else await clearBrowserlessSecret(BROWSERLESS_TOKEN_KIND);
  return GET();
}
