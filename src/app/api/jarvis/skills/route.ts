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
      path: "/api/jarvis/skills",
      method: "GET",
      contextLabel: "GET /api/jarvis/skills",
    });
  }

  const prisma = getPrisma();
  const skills = await prisma.jarvisSkill.findMany({
    orderBy: [{ isPinnedToDeck: "desc" }, { name: "asc" }],
  });
  return jsonNoStore({
    skills: skills.map((s) => ({
      slug: s.slug,
      name: s.name,
      description: s.description,
      category: s.category,
      defaultModel: s.defaultModel,
      defaultEffort: s.defaultEffort,
      lastRunAt: s.lastRunAt?.toISOString() ?? null,
      lastRunStatus: s.lastRunStatus,
      isPinnedToDeck: s.isPinnedToDeck,
    })),
  });
}
