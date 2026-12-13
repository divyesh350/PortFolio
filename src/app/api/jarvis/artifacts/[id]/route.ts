import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { getPrisma } from "@/server/db/prisma";
import {
  jsonNoStore,
  proxyLifeOsToFastApi,
  requireLifeOsAdmin,
} from "@/server/jarvis/life-os/api-helpers";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;
  const { id } = await context.params;

  if (getFastApiBaseUrl()) {
    return proxyLifeOsToFastApi({
      path: `/api/jarvis/artifacts/${id}`,
      method: "GET",
      contextLabel: "GET /api/jarvis/artifacts/[id]",
    });
  }

  const prisma = getPrisma();
  const row = await prisma.jarvisArtifact.findFirst({
    where: { id, isArchived: false },
  });
  if (!row) return jsonNoStore({ error: "Not found" }, 404);
  return jsonNoStore({
    id: row.id,
    title: row.title,
    kind: row.kind,
    summary: row.summary,
    content: row.contentText,
    b2ObjectKey: row.b2ObjectKey,
    isPinnedApp: row.isPinnedApp,
    createdAt: row.createdAt.toISOString(),
  });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;
  const { id } = await context.params;

  if (getFastApiBaseUrl()) {
    return proxyLifeOsToFastApi({
      path: `/api/jarvis/artifacts/${id}`,
      method: "DELETE",
      contextLabel: "DELETE /api/jarvis/artifacts/[id]",
    });
  }

  const prisma = getPrisma();
  await prisma.jarvisArtifact.update({
    where: { id },
    data: { isArchived: true, isPinnedApp: false },
  });
  return jsonNoStore({ ok: true });
}
