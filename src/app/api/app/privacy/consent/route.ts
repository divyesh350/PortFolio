import { type NextRequest } from "next/server";
import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function GET() {
  return proxyLifeOsToFastApi({
    path: "/api/app/privacy/consent",
    contextLabel: "privacy.consent.read",
    method: "GET",
  });
}

export async function PUT(req: NextRequest) {
  return proxyLifeOsToFastApi({
    path: "/api/app/privacy/consent",
    contextLabel: "privacy.consent.update",
    method: "PUT",
    req,
    forwardJsonBody: true,
  });
}
