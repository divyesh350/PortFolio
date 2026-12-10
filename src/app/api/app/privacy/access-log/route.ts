import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function GET() {
  return proxyLifeOsToFastApi({
    path: "/api/app/privacy/access-log",
    contextLabel: "privacy.access-log",
    method: "GET",
  });
}
