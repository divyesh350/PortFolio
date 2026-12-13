import { getFastApiBaseUrl, fetchFastApiJson } from "@/lib/fastapi-bridge";
import { requireAdminSession } from "@/server/auth/session";
import { getCommandCenterSnapshot } from "@/server/jarvis/v13/command-center-service";

export async function GET() {
  await requireAdminSession();
  if (getFastApiBaseUrl()) {
    const data = await fetchFastApiJson("/api/jarvis/command-center");
    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  }
  const snapshot = await getCommandCenterSnapshot();
  return Response.json(snapshot, {
    headers: { "Cache-Control": "no-store" },
  });
}
