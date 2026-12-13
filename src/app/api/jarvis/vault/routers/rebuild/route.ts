import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import {
  proxyLifeOsToFastApi,
  requireLifeOsAdmin,
} from "@/server/jarvis/life-os/api-helpers";

export async function POST() {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  if (!getFastApiBaseUrl()) {
    return Response.json(
      { error: "Router rebuild requires FastAPI + Obsidian vault." },
      { status: 503 },
    );
  }

  return proxyLifeOsToFastApi({
    path: "/api/jarvis/vault/routers/rebuild",
    method: "POST",
    contextLabel: "POST /api/jarvis/vault/routers/rebuild",
  });
}
