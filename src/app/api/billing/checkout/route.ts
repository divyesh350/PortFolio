/**
 * @file route.ts
 * @description Next.js bridge for POST /api/billing/checkout (Stripe + Razorpay).
 */

import type { NextRequest } from "next/server";
import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function POST(req: NextRequest) {
  return proxyLifeOsToFastApi({
    method: "POST",
    path: "/api/billing/checkout",
    contextLabel: "POST /api/billing/checkout",
    req,
    forwardJsonBody: true,
    unconfiguredMessage:
      "FastAPI backend (FASTAPI_INTERNAL_URL) is required for Stripe/Razorpay checkout.",
  });
}
