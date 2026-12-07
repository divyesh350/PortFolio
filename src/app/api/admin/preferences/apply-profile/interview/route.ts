/**
 * @file route.ts
 * @description Next.js thin bridge for `/api/admin/preferences/apply-profile/interview`.
 */

import type { NextRequest } from "next/server";
import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function POST(req: NextRequest) {
  return proxyLifeOsToFastApi({
    method: "POST",
    path: "/api/admin/preferences/apply-profile/interview",
    contextLabel: "POST /api/admin/preferences/apply-profile/interview",
    req,
    forwardJsonBody: true,
  });
}
