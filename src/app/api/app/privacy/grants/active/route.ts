import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function GET() {
  return proxyLifeOsToFastApi({
    path: "/api/app/privacy/grants/active",
    contextLabel: "privacy.grants.active",
    method: "GET",
  });
}

export async function DELETE() {
  return proxyLifeOsToFastApi({
    path: "/api/app/privacy/grants/active",
    contextLabel: "privacy.grants.revoke",
    method: "DELETE",
  });
}
