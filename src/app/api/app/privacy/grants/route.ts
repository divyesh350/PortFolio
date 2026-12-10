import { type NextRequest } from "next/server";
import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function POST(req: NextRequest) {
  return proxyLifeOsToFastApi({
    path: "/api/app/privacy/grants",
    contextLabel: "privacy.grants.create",
    method: "POST",
    req,
    forwardJsonBody: true,
    unconfiguredMessage:
      "FastAPI backend (FASTAPI_INTERNAL_URL) is required for support grants.",
  });
}
