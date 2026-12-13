import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { getPrisma } from "@/server/db/prisma";
import {
  jsonNoStore,
  proxyLifeOsToFastApi,
  requireLifeOsAdmin,
} from "@/server/jarvis/life-os/api-helpers";

export async function GET() {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  if (getFastApiBaseUrl()) {
    return proxyLifeOsToFastApi({
      path: "/api/jarvis/artifacts",
      method: "GET",
      contextLabel: "GET /api/jarvis/artifacts",
    });
  }

  const prisma = getPrisma();
  const rows = await prisma.jarvisArtifact.findMany({
    where: { isArchived: false },
    orderBy: { createdAt: "desc" },
    take: 24,
    select: {
      id: true,
      title: true,
      kind: true,
      summary: true,
      tagsJson: true,
      isPinnedApp: true,
      createdAt: true,
    },
  });
  return jsonNoStore({
    artifacts: rows.map((r) => ({
      ...r,
      tags: r.tagsJson,
      createdAt: r.createdAt.toISOString(),
    })),
  });
}
